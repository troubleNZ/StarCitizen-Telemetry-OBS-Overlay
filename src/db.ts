// Database writer — telemetry snapshots, sessions, stream events and the archived game-log projection.
//
// One writer, on the machine running OBS (§14.1). The writer talks to a small async store
// (`src/db-store.ts`): MariaDB through mysql2 or SQLite through Node's built-in `node:sqlite`. Both
// dialects share the logical schema in `src/db-schema.ts`; ignore syntax, column inspection and
// transaction spelling live in the adapters, not here.
//
// The app never creates or changes a table (§14.8): `deploy/db-init.sql`,
// `deploy/db-init.sqlite.sql` and the numbered migrations are the player's setup step. Boot only
// reads the live table shapes and compares them with the generated schema; on any drift writes are
// switched off with a useful message rather than silently corrupting the shape or crashing the wall.
//
// Writes are 1 Hz (`DB_SAMPLE_MS`), batched into one insert per flush — never the 20 Hz stream rate.
// Rows whose frame carries no `actor` are skipped: a menu frame is not a second of play. The
// game-log archive is projected separately, insert-ignore idempotently, and a projection failure is
// reported in the DB card without ever blocking or losing the archive file.

import type { Catalogue } from './catalogue.ts';
import type { RawValue, Snapshot, SnapshotMode } from './snapshot.ts';
import type { DbDetail } from './status.ts';
import type { Logger } from './logger.ts';
import type { SchemaModel } from './schema.ts';
import { enumState } from './schema.ts';
import type { AppConfig } from './config.ts';
import {
  DB_PROTO_TAG,
  DB_SCHEMA_TAG,
  DB_SCHEMA_VERSION,
  dbColumns,
  expectedColumnsFor,
  requiredTables,
  sqliteAffinity,
  sqliteTypeOf,
  type DbColumn,
  type DbDialect,
} from './db-schema.ts';
import { createDbStore, type Connect, type DbColumnInfo, type DbStore, type DbValue } from './db-store.ts';
import type { ArchiveChange, ArchivedRecord, LogArchive, LogSessionSummary } from './log-archive.ts';

export {
  DB_PROTO_TAG,
  DB_SCHEMA_TAG,
  DB_SCHEMA_VERSION,
  PROMOTED_FIELDS,
  dbColumnComment,
  dbColumns,
  dbPromotedColumns,
  dbSqlBlock,
  dbSqlType,
  expectedColumnsFor,
  requiredTables,
  sqliteAffinity,
} from './db-schema.ts';
export type { DbColumn, DbDialect } from './db-schema.ts';
export type { DbStore, DbValue } from './db-store.ts';

/** Root message every catalogue path is written against. */
const ROOT = 'sc.game.telemetry.v1.TelemetryStreamResponse';

export interface DbOptions {
  driver: DbDialect;
  host?: string;
  port?: number;
  name?: string;
  user?: string;
  password?: string;
  /** The SQLite file under the app's data directory. */
  sqlitePath?: string;
  /** Write rate. Never the stream rate. */
  sampleMs: number;
  /** Rows older than this are deleted on the boot prune (§14.9); 0 keeps everything. */
  pruneDays: number;
  /** MariaDB test seam: a sink instead of a real mysql2 connection. */
  connection?: Connect;
  /** Direct store injection for tests and scripts; the app builds one from `driver`. */
  store?: DbStore;
  /** Platform seam for SQLite file modes. */
  platform?: NodeJS.Platform;
}

/** Build the writer's options from the app config. */
export function dbOptions(config: AppConfig): DbOptions {
  return {
    driver: config.dbDriver,
    host: config.dbHost,
    port: config.dbPort,
    name: config.dbName,
    user: config.dbUser,
    password: config.dbPassword,
    sqlitePath: config.dbSqlitePath,
    sampleMs: config.dbSampleMs,
    pruneDays: config.dbPruneDays,
  };
}

/** Types MariaDB reports for a column, accepted for each declared SQL type. */
const TYPE_MATCH: Record<string, RegExp> = {
  BIGINT: /^bigint/i,
  INT: /^int/i,
  DOUBLE: /^(double|float)/i,
  JSON: /^(json|longtext|text)/i,
  TEXT: /^(text|tinytext|mediumtext|longtext|varchar|char)/i,
  VARCHAR: /^(char|varchar|string)/i,
  ENUM: /^enum/i,
};

export function typeAccepts(declared: string, reported: string): boolean {
  const base = declared.replace(/\(.*/, '').toUpperCase();
  const pattern = TYPE_MATCH[base] ?? new RegExp(`^${base}`, 'i');
  return pattern.test(reported);
}

/** Does a reported live column type satisfy the logical column for this dialect? */
export function columnTypeMatches(dialect: DbDialect, expectedSqlType: string, reported: string): boolean {
  if (dialect === 'sqlite') {
    return sqliteAffinity(sqliteTypeOf(expectedSqlType)) === sqliteAffinity(reported);
  }
  return typeAccepts(expectedSqlType, reported);
}

/** The declared width of a column, used to keep a stored word inside it. */
function columnWidth(sqlType: string): number {
  const match = /\((\d+)\)/.exec(sqlType);
  return match === null ? 255 : Number(match[1]);
}

/** What the boot drift check found, shaped for the console card (§14.7). */
export interface DbDrift {
  ok: boolean;
  /** Missing tables or columns, named `table` or `table.column`. */
  missing: string[];
  wrongType: string[];
  extra: string[];
  note: string;
}

/** One queued row of the `snapshot` table. */
export interface SnapshotRow {
  session: number;
  ts: number;
  seq: number;
  mode: SnapshotMode;
  cells: DbValue[];
  raw: string;
}

/** One queued row of the `event` table (telemetry stream events, not game-log records). */
export interface EventRow {
  ts: number;
  session: number;
  kind: string;
  /** The player's own name only, never another player's identity (§14.6). */
  actor: string | null;
}

/** The event vocabulary the telemetry `event` table's `kind` column uses. */
export const EVENT_KIND: Record<string, string> = {
  ACTOR_SPAWN: 'spawn',
  ACTOR_DEAD: 'death',
  ACTOR_RESPAWN: 'revive',
  ACTOR_ENTER_SEAT: 'seated',
  ACTOR_LEAVE_SEAT: 'left_seat',
  ACTOR_DOWNED: 'downed',
};

/** What a closed run aggregates to, in the order the `session` row's columns appear. */
export interface SessionSummary {
  endedAt: number;
  durationS: number;
  distanceM: number;
  qtJumps: number;
  qtSeconds: number;
  creditsDelta: number | null;
  deaths: number;
  revives: number;
  maxG: number | null;
  maxSpeedKmh: number | null;
  minHull: number | null;
  endHull: number | null;
  shipName: string | null;
  systemsVisited: string;
}

/** A bucketed sparkline for one promoted column, oldest first. */
export interface TrendSeries {
  column: string;
  ts: number[];
  value: number[];
}

/** One closed run as the `session` table holds it, camel-cased for the console (§14.4). */
export interface SessionRow {
  id: number;
  startedAt: number;
  endedAt: number | null;
  durationS: number;
  distanceM: number;
  qtJumps: number;
  qtSeconds: number;
  creditsDelta: number | null;
  deaths: number;
  revives: number;
  maxG: number | null;
  maxSpeedKmh: number | null;
  minHull: number | null;
  endHull: number | null;
  shipName: string | null;
  systemsVisited: string;
}

/** The totals of every closed run inside a window (§14.4's `GET /api/stats/summary`). */
export interface WindowSummary {
  sessions: number;
  durationS: number;
  distanceM: number;
  qtJumps: number;
  qtSeconds: number;
  creditsDelta: number | null;
  deaths: number;
  revives: number;
  maxG: number | null;
  maxSpeedKmh: number | null;
}

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

/** The running totals a closed run needs, kept here so closing needs no table scan. */
export class SessionAccumulator {
  private readonly model: SchemaModel;
  private samples = 0;
  private distanceM = 0;
  private qtSeconds = 0;
  private qtJumps = 0;
  private deaths = 0;
  private revives = 0;
  private firstUec: number | null = null;
  private lastUec: number | null = null;
  private maxG: number | null = null;
  private maxSpeedKmh: number | null = null;
  private minHull: number | null = null;
  private endHull: number | null = null;
  private shipName: string | null = null;
  private systems: string[] = [];
  private lastQtState: string | null = null;

  constructor(model: SchemaModel) {
    this.model = model;
  }

  /** Fold one sampled snapshot into the totals. `sampleMs` is the row's real spacing. */
  observe(snapshot: Snapshot, sampleMs: number): void {
    this.samples += 1;
    const number = (fieldId: string): number | null => {
      const value = snapshot.values[fieldId];
      return typeof value === 'number' && Number.isFinite(value) ? value : null;
    };
    const speed = number('speed');
    if (speed !== null) {
      // `speed` is the raw m/s the stream carries — the catalogue's ×3.6 belongs to the wall, not to
      // the snapshot — so the integral is already metres and only the column needs converting.
      this.distanceM += speed * (sampleMs / 1000);
      const kmh = speed * 3.6;
      this.maxSpeedKmh = this.maxSpeedKmh === null ? kmh : Math.max(this.maxSpeedKmh, kmh);
    }
    const gravity = number('gravity');
    if (gravity !== null) this.maxG = this.maxG === null ? gravity : Math.max(this.maxG, gravity);
    const hull = number('hull');
    if (hull !== null) {
      // `hull` is 0..1 on the wire and the `snapshot` table stores it as %, so the session row does
      // too: a chart that reads one and then the other cannot step between two units.
      const percent = hull * 100;
      this.minHull = this.minHull === null ? percent : Math.min(this.minHull, percent);
      this.endHull = percent;
    }
    const uec = number('uec');
    if (uec !== null) {
      if (this.firstUec === null) this.firstUec = uec;
      this.lastUec = uec;
    }
    const state = snapshot.values['qt_state'];
    if (typeof state === 'string') {
      const word = enumState(this.model, state);
      const traveling = word === 'TRAVELING';
      if (traveling) this.qtSeconds += sampleMs / 1000;
      // A jump is counted on the way out, so a session still in travel counts it at close.
      if (this.lastQtState === 'TRAVELING' && !traveling) this.qtJumps += 1;
      this.lastQtState = word;
    }
    const name = snapshot.values['veh_name'];
    if (typeof name === 'string' && name !== '') this.shipName = name;
    const system = snapshot.values['location_system'];
    if (typeof system === 'string' && system !== '' && !this.systems.includes(system)) {
      this.systems.push(system);
    }
    for (const event of snapshot.events) {
      if (event.type === 'ACTOR_DEAD') this.deaths += 1;
      if (event.type === 'ACTOR_RESPAWN') this.revives += 1;
    }
  }

  /** Close the run. Duration is wall clock, so a paused session still costs real time. */
  finish(endedAt: number, startedAt: number): SessionSummary {
    return {
      endedAt,
      durationS: Math.max(0, (endedAt - startedAt) / 1000),
      distanceM: this.distanceM,
      qtJumps: this.qtJumps,
      qtSeconds: this.qtSeconds,
      creditsDelta: this.firstUec === null || this.lastUec === null ? null : this.lastUec - this.firstUec,
      deaths: this.deaths,
      revives: this.revives,
      maxG: this.maxG,
      maxSpeedKmh: this.maxSpeedKmh,
      minHull: this.minHull,
      endHull: this.endHull,
      shipName: this.shipName,
      systemsVisited: this.systems.join(',').slice(0, 255),
    };
  }
}

const LOG_SESSION_COLUMNS = ['id', 'started_at', 'ended_at', 'origin', 'branch', 'record_count', 'damage_count', 'total_records'];
const LOG_RECORD_COLUMNS = ['session_id', 'sequence', 'at', 'kind', 'label', 'text', 'source', 'mission', 'contract', 'objective'];
const LOG_DAMAGE_COLUMNS = ['session_id', 'sequence', 'at', 'who', 'line'];

export class DbWriter {
  private readonly catalogue: Catalogue;
  private readonly columns: DbColumn[];
  private readonly options: DbOptions;
  private readonly logger: Logger;
  private readonly model: SchemaModel;
  private store: DbStore | undefined = undefined;
  private drift: DbDrift = { ok: false, missing: [], wrongType: [], extra: [], note: 'not opened' };
  private closed = false;
  private protoTagMatches = false;
  private schemaTagMatches = false;
  private schemaVersion: number | null = null;
  private migrationNeeded = false;
  private sessionId: number | null = null;
  private startedAt = 0;
  private lastSampleAt = 0;
  private queued: SnapshotRow[] = [];
  private queuedEvents: EventRow[] = [];
  private rowsWritten = 0;
  private failedWrites = 0;
  private logRowsWritten = 0;
  private logError: string | null = null;
  private projection: Promise<void> = Promise.resolve();
  private accum: SessionAccumulator;

  constructor(catalogue: Catalogue, options: DbOptions, logger: Logger, model: SchemaModel) {
    this.catalogue = catalogue;
    this.columns = dbColumns(catalogue);
    this.options = options;
    this.logger = logger;
    this.model = model;
    this.accum = new SessionAccumulator(model);
  }

  /** The `snapshot` columns that carry a catalogue value, in the order they appear in `cells`. */
  get valueColumns(): DbColumn[] {
    return this.columns.filter((column) => column.field !== null);
  }

  get session(): number | null {
    return this.sessionId;
  }

  /** Rows still waiting for a flush, for the console's "is it actually writing" check. */
  get pending(): number {
    return this.queued.length;
  }

  get writesFailed(): number {
    return this.failedWrites;
  }

  /** Whether the live tables are the shape this build was generated against. */
  get canWrite(): boolean {
    return this.store !== undefined && this.drift.ok;
  }

  get detail(): DbDetail {
    const ok = this.canWrite;
    const note = this.closed
      ? this.drift.note === '' ? 'database writer is closed' : `${this.drift.note}; database writer is closed`
      : this.drift.note;
    return {
      enabled: true,
      ok,
      missing: [...this.drift.missing, ...this.drift.wrongType],
      migrate: ok ? null : this.migrateHint(),
      rowsWritten: this.rowsWritten,
      note,
      driver: this.options.driver,
      schemaVersion: this.schemaVersion,
      logRowsWritten: this.logRowsWritten,
      logError: this.logError,
    };
  }

  private migrateHint(): string {
    if (this.options.driver === 'sqlite') {
      if (this.migrationNeeded) return `deploy/db-migrate-${DB_SCHEMA_VERSION}.sqlite.sql (or delete the file and re-run npm run db-init)`;
      return 'run `npm run db-init` to create or repair the SQLite file and schema';
    }
    if (this.migrationNeeded) return `deploy/db-migrate-${DB_SCHEMA_VERSION}.sql`;
    return 'deploy/db-init.sql, or a numbered deploy/db-migrate-<n>.sql';
  }

  private q(name: string): string {
    return (this.store?.dialect ?? this.options.store?.dialect ?? this.options.driver) === 'sqlite'
      ? `"${name}"`
      : `\`${name}\``;
  }

  /** Connect, read every required table's shape, and check the meta schema/proto pins. */
  async open(): Promise<DbDrift> {
    let store: DbStore;
    try {
      store = this.options.store ?? createDbStore({
        driver: this.options.driver,
        sqlitePath: this.options.sqlitePath,
        connection: this.options.connection,
        connectionOptions: this.options.driver === 'mariadb'
          ? {
              host: this.options.host ?? '127.0.0.1',
              port: this.options.port ?? 3306,
              database: this.options.name ?? 'sc_telemetry',
              user: this.options.user ?? '',
              password: this.options.password ?? '',
              connectTimeout: 5000,
            }
          : undefined,
        platform: this.options.platform,
      });
    } catch (error) {
      this.store = undefined;
      this.drift = {
        ok: false,
        missing: [],
        wrongType: [],
        extra: [],
        note: `${messageOf(error)}; the app never creates tables`,
      };
      return this.drift;
    }
    this.store = store;

    // A connection failure is not a missing table: close it and report the unreadable database.
    try {
      await store.query('SELECT 1', []);
    } catch (error) {
      await store.close().catch(() => undefined);
      this.store = undefined;
      this.drift = {
        ok: false,
        missing: [],
        wrongType: [],
        extra: [],
        note: `${messageOf(error)}; the app never creates tables`,
      };
      return this.drift;
    }

    const missing: string[] = [];
    const wrongType: string[] = [];
    const extra: string[] = [];
    const noteParts: string[] = [];
    const tableColumns = new Map<string, DbColumnInfo[]>();

    for (const table of requiredTables()) {
      let liveColumns: DbColumnInfo[] = [];
      try {
        liveColumns = await store.describeColumns(table);
      } catch {
        liveColumns = [];
      }
      tableColumns.set(table, liveColumns);
      if (liveColumns.length === 0) {
        missing.push(table);
        continue;
      }
      const live = new Map<string, string>();
      for (const column of liveColumns) live.set(column.name, column.type);
      const expected = expectedColumnsFor(table, this.catalogue);
      for (const column of expected) {
        const reported = live.get(column.name);
        if (reported === undefined) {
          missing.push(`${table}.${column.name}`);
          continue;
        }
        if (!columnTypeMatches(store.dialect, column.sqlType, reported)) {
          wrongType.push(`${table}.${column.name}`);
        }
      }
      const expectedNames = new Set(expected.map((column) => column.name));
      for (const name of live.keys()) {
        if (!expectedNames.has(name)) extra.push(`${table}.${name}`);
      }
    }

    const metaColumns = tableColumns.get('meta') ?? [];
    const metaPresent = metaColumns.length > 0;
    const metaComplete = metaPresent && !missing.some((name) => name === 'meta' || name.startsWith('meta.'));
    let metaReadable = true;
    if (metaComplete) {
      try {
        const rows = await store.query('SELECT schema_tag, proto_tag, schema_version FROM meta LIMIT 1', []);
        if (rows.length === 0) {
          if (missing.length === 0 && wrongType.length === 0) {
            await store.execute(
              'INSERT INTO meta (schema_tag, proto_tag, created_at, schema_version) VALUES (?, ?, ?, ?)',
              [DB_SCHEMA_TAG, DB_PROTO_TAG, Date.now(), DB_SCHEMA_VERSION],
            );
            this.schemaTagMatches = true;
            this.protoTagMatches = true;
            this.schemaVersion = DB_SCHEMA_VERSION;
          } else {
            this.schemaVersion = null;
            noteParts.push('meta has no schema row; run the init or migration after fixing the table shapes');
          }
        } else {
          const row = rows[0];
          const schemaTag = String(row.schema_tag ?? '');
          const protoTag = String(row.proto_tag ?? '');
          this.schemaTagMatches = schemaTag === DB_SCHEMA_TAG;
          this.protoTagMatches = protoTag === DB_PROTO_TAG;
          const version = Number(row.schema_version);
          this.schemaVersion = Number.isFinite(version) ? version : null;
          if (!this.schemaTagMatches) noteParts.push(`tables were built for schema_tag ${schemaTag || 'unset'}, this build is ${DB_SCHEMA_TAG}`);
          if (!this.protoTagMatches) noteParts.push(`tables were built at proto_tag ${protoTag || 'unset'}, this build is ${DB_PROTO_TAG}`);
          if (this.schemaVersion !== DB_SCHEMA_VERSION) {
            noteParts.push(`schema_version is ${this.schemaVersion ?? 'unset'}, this build needs ${DB_SCHEMA_VERSION}`);
          }
        }
      } catch (error) {
        metaReadable = false;
        noteParts.push(`meta table unreadable (${messageOf(error)})`);
      }
    } else if (metaPresent) {
      // A version 1 database has meta without schema_version: it needs the numbered migration.
      this.schemaVersion = 1;
      noteParts.push(`meta.schema_version is missing (schema version 1; this build needs ${DB_SCHEMA_VERSION})`);
    } else {
      noteParts.push('meta table is missing');
    }

    this.migrationNeeded = missing.some((name) => name.startsWith('log_session') || name.startsWith('log_record') || name.startsWith('log_damage'))
      || missing.some((name) => name === 'meta.schema_version')
      || (this.schemaVersion !== null && this.schemaVersion < DB_SCHEMA_VERSION);
    const columnsOk = missing.length === 0 && wrongType.length === 0;
    const pinsOk = metaReadable && this.schemaTagMatches && this.protoTagMatches && this.schemaVersion === DB_SCHEMA_VERSION;
    const ok = columnsOk && pinsOk;
    const noteLines: string[] = [];
    if (!columnsOk) {
      noteLines.push(`required schema version ${DB_SCHEMA_VERSION} does not match (${missing.length} missing, ${wrongType.length} wrong type); the app never creates or alters tables`);
    }
    if (noteParts.length > 0) noteLines.push(...noteParts);
    this.drift = {
      ok,
      missing,
      wrongType,
      extra,
      note: noteLines.join('; '),
    };
    if (ok) await this.prune();
    return this.drift;
  }

  /** Start a connected run. The row is opened with NULLs and aggregated at close (§14). */
  async openSession(startedAt: number): Promise<void> {
    if (!this.canWrite || this.store === undefined) return;
    try {
      const result = await this.store.execute('INSERT INTO session (started_at) VALUES (?)', [startedAt]);
      this.sessionId = Number(result.insertId);
      this.startedAt = startedAt;
      this.lastSampleAt = 0;
      this.accum = new SessionAccumulator(this.model);
    } catch (error) {
      this.logger.warn('db', 'session open failed', messageOf(error));
    }
  }

  /** Queue one snapshot if it is a new sample and the frame carried an `actor`. */
  record(snapshot: Snapshot): void {
    if (!this.canWrite || this.sessionId === null) return;
    if (!snapshot.actorPresent) return;
    if (snapshot.receivedAt - this.lastSampleAt < this.options.sampleMs) return;
    this.lastSampleAt = snapshot.receivedAt;
    const ts = snapshot.gameTimeUnixMs ?? snapshot.universeTimeMs;
    const cells: DbValue[] = [];
    for (const column of this.valueColumns) {
      cells.push(this.cellFor(column, snapshot.values[column.field ?? ''] ?? null));
    }
    this.queued.push({
      session: this.sessionId,
      ts,
      seq: snapshot.seq ?? 0,
      mode: snapshot.mode,
      cells,
      raw: JSON.stringify(snapshot.values),
    });
    this.accum.observe(snapshot, this.options.sampleMs);
    for (const event of snapshot.events) {
      const kind = EVENT_KIND[event.type];
      if (kind === undefined) continue;
      this.queuedEvents.push({ ts: event.at, session: this.sessionId, kind, actor: null });
    }
  }

  /** One INSERT for everything queued since the last flush, or nothing when the queue is empty. */
  async flush(): Promise<void> {
    await this.flushSnapshots();
    await this.flushEvents();
  }

  private async insertIgnoreChunked(table: string, columns: string[], rows: DbValue[][]): Promise<number> {
    const store = this.store;
    if (store === undefined || rows.length === 0) return 0;
    const perChunk = Math.max(1, Math.floor(400 / Math.max(1, columns.length)));
    let total = 0;
    for (let at = 0; at < rows.length; at += perChunk) {
      total += await store.insertIgnore(table, columns, rows.slice(at, at + perChunk));
    }
    return total;
  }

  async flushSnapshots(): Promise<void> {
    if (this.store === undefined || this.queued.length === 0) return;
    const batch = this.queued;
    this.queued = [];
    const names = this.columns.map((column) => column.name);
    const rows: DbValue[][] = [];
    for (const row of batch) {
      const values: DbValue[] = [row.session, row.ts, row.seq, row.mode];
      for (const cell of row.cells) values.push(cell);
      values.push(row.raw);
      rows.push(values);
    }
    try {
      this.rowsWritten += await this.insertIgnoreChunked('snapshot', names, rows);
    } catch (error) {
      this.failedWrites += 1;
      this.logger.warn('db', 'snapshot batch failed', messageOf(error));
    }
  }

  async flushEvents(): Promise<void> {
    if (this.store === undefined || this.queuedEvents.length === 0) return;
    const batch = this.queuedEvents;
    this.queuedEvents = [];
    const rows: DbValue[][] = [];
    for (const row of batch) rows.push([row.ts, row.session, row.kind, row.actor]);
    try {
      await this.insertIgnoreChunked('event', ['ts_ms', 'session_id', 'kind', 'actor'], rows);
    } catch (error) {
      this.failedWrites += 1;
      this.logger.warn('db', 'event batch failed', messageOf(error));
    }
  }

  /** Aggregate the run into its `session` row. Idempotent: a closed session is not reopened. */
  async closeSession(endedAt: number): Promise<void> {
    if (this.store === undefined || this.sessionId === null) return;
    const summary = this.accum.finish(endedAt, this.startedAt);
    const names = [
      'ended_at',
      'duration_s',
      'distance_travelled_m',
      'qt_jumps',
      'qt_seconds',
      'credits_delta',
      'deaths',
      'revives',
      'max_g',
      'max_speed_kmh',
      'min_hull',
      'end_hull',
      'ship_name',
      'systems_visited',
    ];
    const set = names.map((name) => `${this.q(name)} = ?`).join(', ');
    try {
      await this.store.execute(
        `UPDATE ${this.q('session')} SET ${set} WHERE ${this.q('id')} = ?`,
        [
          summary.endedAt,
          summary.durationS,
          summary.distanceM,
          summary.qtJumps,
          summary.qtSeconds,
          summary.creditsDelta,
          summary.deaths,
          summary.revives,
          summary.maxG,
          summary.maxSpeedKmh,
          summary.minHull,
          summary.endHull,
          summary.shipName,
          summary.systemsVisited,
          this.sessionId,
        ],
      );
    } catch (error) {
      this.logger.warn('db', 'session close failed', messageOf(error));
    }
    this.sessionId = null;
  }

  /** Drop rows older than `pruneDays`, children before parents for the log foreign keys. */
  async prune(): Promise<void> {
    if (this.store === undefined || this.options.pruneDays <= 0) return;
    const cutoff = Date.now() - this.options.pruneDays * 86_400_000;
    const statements: Array<{ table: string; sql: string }> = [
      { table: 'log_damage', sql: 'DELETE FROM log_damage WHERE at < ?' },
      { table: 'log_record', sql: 'DELETE FROM log_record WHERE at < ?' },
      { table: 'log_session', sql: 'DELETE FROM log_session WHERE ended_at IS NOT NULL AND ended_at < ?' },
      { table: 'snapshot', sql: 'DELETE FROM snapshot WHERE ts_ms < ?' },
      { table: 'event', sql: 'DELETE FROM event WHERE ts_ms < ?' },
    ];
    for (const entry of statements) {
      try {
        await this.store.execute(entry.sql, [cutoff]);
      } catch (error) {
        this.logger.warn('db', `prune of ${entry.table} failed`, messageOf(error));
      }
    }
  }

  private async upsertLogSession(store: DbStore, session: LogSessionSummary): Promise<number> {
    const values: DbValue[] = [
      session.id,
      session.startedAt,
      session.endedAt,
      session.origin === '' ? null : session.origin,
      session.branch === '' ? null : session.branch.slice(0, 64),
      session.recordCount,
      session.damageCount,
      session.totalRecords,
    ];
    const inserted = await store.insertIgnore('log_session', LOG_SESSION_COLUMNS, [values]);
    await store.execute(
      `UPDATE ${this.q('log_session')} SET ${this.q('ended_at')} = ?, ${this.q('origin')} = ?, ${this.q('branch')} = ?, ${this.q('record_count')} = ?, ${this.q('damage_count')} = ?, ${this.q('total_records')} = ? WHERE ${this.q('id')} = ?`,
      [session.endedAt, session.origin === '' ? null : session.origin, session.branch === '' ? null : session.branch.slice(0, 64), session.recordCount, session.damageCount, session.totalRecords, session.id],
    );
    return inserted;
  }

  private logRecordRow(record: ArchivedRecord): DbValue[] {
    if (record.type === 'feed') {
      const optional = (value: string, width: number): string | null => value === '' ? null : value.slice(0, width);
      return [
        record.session,
        record.sequence,
        record.at,
        record.kind.slice(0, 32),
        optional(record.label, 255),
        record.text === '' ? null : record.text,
        optional(record.source, 32),
        optional(record.mission, 64),
        optional(record.contract, 64),
        optional(record.objective, 80),
      ];
    }
    return [record.session, record.sequence, record.at, record.who, record.line === '' ? null : record.line];
  }

  private enqueueProjection(work: () => Promise<void>): Promise<void> {
    const run = this.projection.then(work, work);
    this.projection = run.then(() => undefined, () => undefined);
    return run;
  }

  private noteLogFailure(error: unknown): void {
    this.logError = messageOf(error);
    this.logger.warn('db', 'game-log projection failed; the archive file is safe', this.logError);
  }

  /**
   * Backfill the archive's sessions and records on DB startup, insert-ignore idempotently. The
   * caller subscribes to new archive changes separately; this method is safe to run again.
   */
  async backfillArchive(archive: LogArchive): Promise<void> {
    if (!this.canWrite || this.store === undefined) return;
    const sessions = archive.allSessions();
    const records = archive.allRecords();
    try {
      await this.enqueueProjection(async () => {
        const store = this.store;
        if (store === undefined) return;
        await store.transaction(async () => {
          let added = 0;
          const sessionRows = sessions.map((session) => [
            session.id,
            session.startedAt,
            session.endedAt,
            session.origin === '' ? null : session.origin,
            session.branch === '' ? null : session.branch.slice(0, 64),
            session.recordCount,
            session.damageCount,
            session.totalRecords,
          ] as DbValue[]);
          added += await this.insertIgnoreChunked('log_session', LOG_SESSION_COLUMNS, sessionRows);
          for (const session of sessions) await this.upsertLogSession(store, session);
          const feedRows: DbValue[][] = [];
          const damageRows: DbValue[][] = [];
          for (const record of records) {
            if (record.type === 'feed') feedRows.push(this.logRecordRow(record));
            else damageRows.push(this.logRecordRow(record));
          }
          added += await this.insertIgnoreChunked('log_record', LOG_RECORD_COLUMNS, feedRows);
          added += await this.insertIgnoreChunked('log_damage', LOG_DAMAGE_COLUMNS, damageRows);
          this.logRowsWritten += added;
          this.logError = null;
        });
      });
    } catch (error) {
      this.noteLogFailure(error);
    }
  }

  /** Follow one new archive change (a session summary or one newly appended record). */
  projectArchiveChange(change: ArchiveChange): void {
    if (!this.canWrite || this.store === undefined) return;
    void this.enqueueProjection(async () => {
      const store = this.store;
      if (store === undefined) return;
      await store.transaction(async () => {
        let added = await this.upsertLogSession(store, change.session);
        if (change.record !== undefined) {
          const table = change.record.type === 'feed' ? 'log_record' : 'log_damage';
          const columns = table === 'log_record' ? LOG_RECORD_COLUMNS : LOG_DAMAGE_COLUMNS;
          added += await store.insertIgnore(table, columns, [this.logRecordRow(change.record)]);
        }
        this.logRowsWritten += added;
        this.logError = null;
      });
    }).catch((error) => this.noteLogFailure(error));
  }

  /** Wait for queued log projections, so tests and shutdown can observe their result. */
  async flushProjection(): Promise<void> {
    await this.projection;
  }

  /** A bucketed sparkline for one promoted column, oldest first. */
  async series(column: string, seconds: number, buckets: number): Promise<TrendSeries> {
    const found = this.columns.find((candidate) => candidate.name === column);
    if (found === undefined || found.field === null) {
      throw new Error(`db: ${column} is not a trendable column`);
    }
    if (this.store === undefined) throw new Error('db: not connected');
    const to = Date.now();
    const from = to - seconds * 1000;
    const rows = await this.store.query(
      `SELECT ts_ms, ${this.q(column)} FROM snapshot WHERE ts_ms >= ? AND ts_ms <= ? ORDER BY ts_ms ASC`,
      [from, to],
    );
    const ts: number[] = [];
    const value: number[] = [];
    if (rows.length > 0) {
      const width = Math.max(1, Math.floor((to - from) / Math.max(1, buckets)));
      let sum = 0;
      let count = 0;
      let bucketStart = from;
      for (const row of rows) {
        const at = Number(row.ts_ms);
        while (count > 0 && at >= bucketStart + width) {
          ts.push(bucketStart);
          value.push(sum / count);
          sum = 0;
          count = 0;
          bucketStart += width;
        }
        const cell = row[column];
        if (typeof cell === 'number') {
          sum += cell;
          count += 1;
        }
      }
      if (count > 0) {
        ts.push(bucketStart);
        value.push(sum / count);
      }
    }
    return { column: found.name, ts, value };
  }

  /** Closed runs, newest first, straight from the `session` table (§14.4). */
  async sessions(limit: number): Promise<SessionRow[]> {
    if (this.store === undefined) return [];
    const rows = await this.store.query(
      `SELECT id, started_at, ended_at, duration_s, distance_travelled_m, qt_jumps, qt_seconds, credits_delta, deaths, revives, max_g, max_speed_kmh, min_hull, end_hull, ship_name, systems_visited FROM ${this.q('session')} ORDER BY started_at DESC LIMIT ?`,
      [Math.max(1, Math.min(100, limit))],
    );
    const found: SessionRow[] = [];
    for (const row of rows) {
      found.push({
        id: Number(row.id),
        startedAt: Number(row.started_at),
        endedAt: row.ended_at === null ? null : Number(row.ended_at),
        durationS: row.duration_s === null ? 0 : Number(row.duration_s),
        distanceM: row.distance_travelled_m === null ? 0 : Number(row.distance_travelled_m),
        qtJumps: row.qt_jumps === null ? 0 : Number(row.qt_jumps),
        qtSeconds: row.qt_seconds === null ? 0 : Number(row.qt_seconds),
        creditsDelta: row.credits_delta === null ? null : Number(row.credits_delta),
        deaths: row.deaths === null ? 0 : Number(row.deaths),
        revives: row.revives === null ? 0 : Number(row.revives),
        maxG: row.max_g === null ? null : Number(row.max_g),
        maxSpeedKmh: row.max_speed_kmh === null ? null : Number(row.max_speed_kmh),
        minHull: row.min_hull === null ? null : Number(row.min_hull),
        endHull: row.end_hull === null ? null : Number(row.end_hull),
        shipName: row.ship_name === null ? null : String(row.ship_name),
        systemsVisited: row.systems_visited === null ? '' : String(row.systems_visited),
      });
    }
    return found;
  }

  /** One run's totals over a window, summed across the `session` rows inside it (§14.4). */
  async summary(seconds: number): Promise<WindowSummary | null> {
    if (this.store === undefined) return null;
    const from = Date.now() - seconds * 1000;
    const rows = await this.store.query(
      `SELECT started_at, duration_s, distance_travelled_m, qt_jumps, qt_seconds, credits_delta, deaths, revives, max_g, max_speed_kmh FROM ${this.q('session')} WHERE started_at >= ?`,
      [from],
    );
    if (rows.length === 0) return null;
    const summary: WindowSummary = {
      sessions: rows.length,
      durationS: 0,
      distanceM: 0,
      qtJumps: 0,
      qtSeconds: 0,
      creditsDelta: null,
      deaths: 0,
      revives: 0,
      maxG: null,
      maxSpeedKmh: null,
    };
    for (const row of rows) {
      summary.durationS += row.duration_s === null ? 0 : Number(row.duration_s);
      summary.distanceM += row.distance_travelled_m === null ? 0 : Number(row.distance_travelled_m);
      summary.qtJumps += row.qt_jumps === null ? 0 : Number(row.qt_jumps);
      summary.qtSeconds += row.qt_seconds === null ? 0 : Number(row.qt_seconds);
      summary.deaths += row.deaths === null ? 0 : Number(row.deaths);
      summary.revives += row.revives === null ? 0 : Number(row.revives);
      if (row.credits_delta !== null) {
        summary.creditsDelta = (summary.creditsDelta ?? 0) + Number(row.credits_delta);
      }
      if (row.max_g !== null) summary.maxG = Math.max(summary.maxG ?? 0, Number(row.max_g));
      if (row.max_speed_kmh !== null) summary.maxSpeedKmh = Math.max(summary.maxSpeedKmh ?? 0, Number(row.max_speed_kmh));
    }
    return summary;
  }

  /** The systems the current run has seen, for the console's session card. */
  get systemsVisited(): string {
    return this.accum.finish(this.startedAt, this.startedAt).systemsVisited;
  }

  async close(): Promise<void> {
    const store = this.store;
    if (store === undefined) return;
    await this.flush();
    await this.projection;
    this.store = undefined;
    await store.close();
    this.closed = true;
  }

  /** Run a read query through the store; used by probe/prune scripts. */
  async queryRows(sql: string, values: DbValue[] = []): Promise<Record<string, unknown>[]> {
    if (this.store === undefined) throw new Error('db: not connected');
    return this.store.query(sql, values);
  }

  /** The value to store for one catalogue field, or `null` when there is nothing to store. */
  cellFor(column: DbColumn, value: RawValue): DbValue {
    if (value === null || value === undefined) return null;
    if (typeof value === 'boolean') return value ? 1 : 0;
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) return null;
      // The column's unit is the one its comment states, i.e. after the catalogue's transform.
      const scaled = column.multiply === null ? value : value * column.multiply;
      return Number.isFinite(scaled) ? scaled : null;
    }
    if (typeof value === 'string') {
      // Enum columns hold the de-prefixed state word, so a chart label needs no catalogue lookup.
      const text = enumState(this.model, value);
      const width = columnWidth(column.sqlType);
      return text.length > width ? text.slice(0, width) : text;
    }
    return null;
  }
}
