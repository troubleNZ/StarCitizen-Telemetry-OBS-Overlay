// MariaDB store — the trends and session statistics the live wall cannot show.
//
// One writer, on the machine running OBS (§14.1). Under the shipped default (`BRIDGE_MODE=local`)
// the path is the game's own port -> this server -> these tables; under split it is game -> bridge
// -> `POST /api/bridge/state` -> this server -> the same tables. Either way the game PC never logs
// in, and there is no second copy of the data to keep in sync.
//
// The app never creates or changes a table (§14.8): `deploy/db-init.sql` is the player's job, and
// boot only ever reads. `SHOW COLUMNS snapshot` is compared against the same generated column list
// that shipped SQL came from, and on a mismatch writes are switched off with a console message
// rather than silently corrupting the shape or crashing the overlay.
//
// Writes are 1 Hz (`DB_SAMPLE_MS`), batched into one INSERT per flush — never the 20 Hz stream
// rate. Rows whose frame carries no `actor` are skipped: a menu frame is not a second of play.

import { createConnection } from 'mysql2';
import type { Connection, ConnectionOptions, QueryError, QueryValues, ResultSetHeader, RowDataPacket } from 'mysql2';
import type { Catalogue, FieldDef, ThresholdRule } from './catalogue.ts';
import type { RawValue, Snapshot, SnapshotMode } from './snapshot.ts';
import type { DbDetail } from './status.ts';
import type { Logger } from './logger.ts';
import type { SchemaModel } from './schema.ts';
import { enumState } from './schema.ts';

/** The tag the committed SQL was generated at, recorded in `meta.proto_tag` (§14). */
export const DB_PROTO_TAG = 'sc-5.0.4';
export const DB_SCHEMA_TAG = 'telemetry-overlay';

/** Root message every catalogue path is written against. */
const ROOT = 'sc.game.telemetry.v1.TelemetryStreamResponse';

export interface DbOptions {
  host: string;
  port: number;
  name: string;
  user: string;
  password: string;
  /** Write rate. Never the stream rate. */
  sampleMs: number;
  /** Rows older than this are deleted on the boot prune (§14.9). */
  pruneDays: number;
  /**
   * The connection to talk to. Only the DB tests set this — a sink that answers canned SQL, so the
   * write path (batching, throttle, session rows) is testable without a live MariaDB (§11).
   */
  connection?: Connect;
}

/** A MariaDB connection. Tests hand this a sink that answers canned SQL; the app uses mysql2's own. */
export type Connect = (options: ConnectionOptions) => Connection;

/** A column of the `snapshot` table, and the catalogue field it carries when it is a promoted one. */
export interface DbColumn {
  name: string;
  /** The SQL type as written in `deploy/db-init.sql`. */
  sqlType: string;
  /** The comment line the generator emits, carrying id, unit and thresholds. */
  comment: string;
  /** The catalogue field id, or `null` for the fixed bookkeeping columns. */
  field: string | null;
  /**
   * The multiplier the column's unit is stated after, or `null` when the column holds the value
   * exactly as the catalogue gives it.
   *
   * `fields.toml` states units the player reads (`hull` is `%`, `speed_kmh` is km/h) while the
   * stream carries the raw value (`hull` 0..1, speed in m/s), so the writer multiplies on the way
   * in. A column named `_kmh` that held m/s would be a trap for every chart drawn off it.
   */
  multiply: number | null;
}

/**
 * The promoted (trendable) set, in the order the generator emits them: sorted by field id, so a
 * diff of the generated block is reviewable and a new field lands in a predictable place.
 *
 * This is a curated selection, not a rule over the catalogue: `fields.toml` says nothing about
 * which fields are worth a column of their own, so the list lives here and the generator validates
 * every id against the catalogue. `qt_state` is in it because the session row needs the quantum-
 * travel timeline, which no numeric column can give.
 */
export const PROMOTED_FIELDS: Array<{ id: string; column: string }> = [
  { id: 'ambient_radiation', column: 'ambient_radiation' },
  { id: 'alt', column: 'alt' },
  { id: 'body_temp', column: 'body_temp' },
  { id: 'boost_reserves', column: 'boost_reserves' },
  { id: 'crime_stat', column: 'crime_stat' },
  { id: 'ext_temp', column: 'ext_temp' },
  { id: 'gravity', column: 'gravity' },
  { id: 'h2_fuel', column: 'h2_fuel' },
  { id: 'heart_rate', column: 'heart_rate' },
  { id: 'heading', column: 'heading' },
  { id: 'hull', column: 'hull' },
  { id: 'hunger', column: 'hunger' },
  { id: 'oxygen', column: 'oxygen' },
  { id: 'packet_loss', column: 'packet_loss' },
  { id: 'ping', column: 'ping' },
  { id: 'pressure', column: 'pressure' },
  { id: 'qt_dist', column: 'qt_dist' },
  { id: 'qt_eta', column: 'qt_eta' },
  { id: 'qt_fuel', column: 'qt_fuel' },
  { id: 'qt_state', column: 'qt_state' },
  { id: 'health', column: 'health' },
  { id: 'shields', column: 'shields' },
  { id: 'speed', column: 'speed_kmh' },
  { id: 'thirst', column: 'thirst' },
  { id: 'uec', column: 'uec' },
  { id: 'vsi', column: 'vsi' },
];

/** The fixed bookkeeping columns, in SQL order, before the promoted block. */
const FIXED_COLUMNS: DbColumn[] = [
  { name: 'session_id', sqlType: 'BIGINT', comment: 'session row id; one connected run', field: null, multiply: null },
  { name: 'ts_ms', sqlType: 'BIGINT', comment: 'game clock UTC ms; the primary key', field: null, multiply: null },
  { name: 'seq', sqlType: 'INT', comment: 'header.sequence, 0 when the frame carried no header', field: null, multiply: null },
  {
    name: 'mode',
    sqlType: "ENUM('ship','foot','none')",
    comment: 'seat state at the sample',
    field: null,
    multiply: null,
  },
];

/** The detail-only column after the promoted block. Never filtered, only read for detail. */
const RAW_COLUMN: DbColumn = {
  name: 'raw',
  sqlType: 'JSON',
  comment: 'full snapshot; detail views only, never filtered',
  field: null,
  multiply: null,
};

/** SQL type for one promoted field, chosen from the catalogue so the DB cannot lie about a value. */
export function dbSqlType(field: FieldDef): string {
  // aUEC balances pass 2^31 comfortably, so the balance is a 64-bit integer.
  if (field.id === 'uec') return 'BIGINT';
  // Crime status is a bounded counter, not a balance.
  if (field.id === 'crime_stat') return 'INT';
  // Enum columns carry the de-prefixed state word, not the ordinal.
  if (field.kind === 'Enum') return 'VARCHAR(16)';
  return 'DOUBLE';
}

/** The comment the generator writes beside a promoted column, so the SQL is readable on its own. */
export function dbColumnComment(field: FieldDef): string {
  const parts = [`id=${field.id}`];
  if (field.unit !== undefined) parts.push(`unit=${field.unit}`);
  if (field.precision !== undefined) parts.push(`p=${field.precision}`);
  const threshold: ThresholdRule | undefined = field.threshold;
  if (threshold !== undefined) {
    if (threshold.low !== undefined) parts.push(`low=${thresholdText(threshold.low)}`);
    if (threshold.high !== undefined) parts.push(`high=${thresholdText(threshold.high)}`);
  }
  return parts.join(' ');
}

function thresholdText(side: { warning: number | undefined; danger: number | undefined; critical: number | undefined }): string {
  const parts: string[] = [];
  if (side.warning !== undefined) parts.push(`w${side.warning}`);
  if (side.danger !== undefined) parts.push(`d${side.danger}`);
  if (side.critical !== undefined) parts.push(`c${side.critical}`);
  return parts.join('/');
}

/** The promoted block, generated from the catalogue and validated against it. */
export function dbPromotedColumns(catalogue: Catalogue): DbColumn[] {
  const out: DbColumn[] = [];
  for (const entry of PROMOTED_FIELDS) {
    const field = catalogue.byId[entry.id];
    if (field === undefined) {
      throw new Error(`db: promoted field ${entry.id} is not in the catalogue`);
    }
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(entry.column)) {
      throw new Error(`db: column name ${entry.column} is not a legal MariaDB identifier`);
    }
    out.push({
      name: entry.column,
      sqlType: dbSqlType(field),
      comment: dbColumnComment(field),
      field: entry.id,
      multiply: field.transform === undefined ? null : field.transform.multiply ?? null,
    });
  }
  return out;
}

/** Every `snapshot` column, in SQL order: fixed, promoted, raw. */
export function dbColumns(catalogue: Catalogue): DbColumn[] {
  return [...FIXED_COLUMNS, ...dbPromotedColumns(catalogue), RAW_COLUMN];
}

/** The generated `CREATE TABLE … snapshot` block, as committed in `deploy/db-init.sql`. */
export function dbSqlBlock(catalogue: Catalogue): string {
  const columns = dbColumns(catalogue);
  const lines = columns.map((column) => {
    const comment = column.comment === '' ? '' : ` COMMENT '${column.comment.replace(/'/g, "''")}'`;
    const required = column.name === 'session_id' || column.name === 'ts_ms' || column.name === 'seq';
    const head = `${column.name} ${column.sqlType}${required ? ' NOT NULL' : ' NULL'}`;
    return column.name === 'mode' ? `${head} DEFAULT 'none'${comment}` : `${head}${comment}`;
  });
  return [
    'CREATE TABLE IF NOT EXISTS snapshot (',
    ...lines.map((line, index) => `  ${line}${index === lines.length - 1 ? '' : ','}`),
    '  PRIMARY KEY (ts_ms),',
    '  KEY idx_session (session_id)',
    ") COMMENT 'one row per second of gameplay; never written at stream rate';",
  ].join('\n');
}

/** Types MariaDB reports for a column, accepted for each declared SQL type. */
const TYPE_MATCH: Record<string, RegExp> = {
  BIGINT: /^bigint/i,
  INT: /^int/i,
  DOUBLE: /^(double|float)/i,
  JSON: /^(json|longtext|text)/i,
  VARCHAR: /^(char|varchar|string)/i,
  ENUM: /^enum/i,
};

function typeAccepts(declared: string, reported: string): boolean {
  const base = declared.replace(/\(.*/, '');
  const pattern = TYPE_MATCH[base] ?? new RegExp(`^${base}`, 'i');
  return pattern.test(reported);
}

/** The declared width of a column, used to keep a stored word inside it. */
function columnWidth(sqlType: string): number {
  const match = /\((\d+)\)/.exec(sqlType);
  return match === null ? 255 : Number(match[1]);
}

/** What the boot drift check found, shaped for the console card (§14.7). */
export interface DbDrift {
  ok: boolean;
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
  /** The promoted cells, in the order `valueColumns()` hands out. */
  cells: QueryValues[];
  raw: string;
}

/** One queued row of the `event` table. */
export interface EventRow {
  ts: number;
  session: number;
  kind: string;
  /** The player's own name only, never another player's identity (§14.6). */
  actor: string | null;
}

/** The event vocabulary the `event` table's `kind` column uses. */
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

export class DbWriter {
  private readonly columns: DbColumn[];
  private readonly options: DbOptions;
  private readonly logger: Logger;
  private readonly model: SchemaModel;
  private connection: Connection | undefined = undefined;
  private drift: DbDrift = { ok: false, missing: [], wrongType: [], extra: [], note: 'not opened' };
  private protoTagMatches = false;
  private sessionId: number | null = null;
  private startedAt = 0;
  private lastSampleAt = 0;
  private queued: SnapshotRow[] = [];
  private queuedEvents: EventRow[] = [];
  private rowsWritten = 0;
  private failedWrites = 0;
  private accum: SessionAccumulator;

  constructor(columns: DbColumn[], options: DbOptions, logger: Logger, model: SchemaModel) {
    this.columns = columns;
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
    return this.connection !== undefined && this.drift.ok && this.protoTagMatches;
  }

  get detail(): DbDetail {
    return {
      enabled: true,
      ok: this.drift.ok && this.protoTagMatches,
      missing: [...this.drift.missing, ...this.drift.wrongType],
      migrate: this.drift.ok ? null : 'deploy/db-init.sql, or a numbered deploy/db-migrate-<n>.sql',
      rowsWritten: this.rowsWritten,
      note: this.drift.note,
    };
  }

  /** Connect, read the live table shapes, and record what the `meta` table says the tags are. */
  async open(): Promise<DbDrift> {
    const connection = (this.options.connection ?? createConnection)(this.connectionOptions());
    // The probe reads through the same path as every other query, so the connection is live before
    // the first read; on an unreadable table it is closed and left unset, which is what switches
    // writes off.
    this.connection = connection;
    try {
      const rows = await this.queryRows('SHOW COLUMNS OF snapshot', []);
      this.drift = this.compareDrift(rows);
    } catch (error) {
      this.drift = {
        ok: false,
        missing: [],
        wrongType: [],
        extra: [],
        note: `snapshot table unreadable (${messageOf(error)}); the app never creates tables`,
      };
      this.connection = undefined;
      connection.end();
      return this.drift;
    }
    try {
      const meta = await this.queryRows('SELECT schema_tag, proto_tag FROM meta', []);
      if (meta.length === 0) {
        await this.queryHeader('INSERT INTO meta (schema_tag, proto_tag, created_at) VALUES (?, ?, ?)', [
          DB_SCHEMA_TAG,
          DB_PROTO_TAG,
          Date.now(),
        ]);
        this.protoTagMatches = true;
      } else {
        const tag = String(meta[0].proto_tag ?? '');
        this.protoTagMatches = tag === DB_PROTO_TAG;
        if (!this.protoTagMatches) {
          this.drift.note = `tables were built at proto_tag ${tag || 'unset'}, this build is ${DB_PROTO_TAG}`;
        }
      }
    } catch (error) {
      this.protoTagMatches = false;
      this.drift.note = `meta table unreadable (${messageOf(error)})`;
    }
    await this.prune();
    return this.drift;
  }

  /** Start a connected run. The row is opened with NULLs and aggregated at close (§14). */
  async openSession(startedAt: number): Promise<void> {
    if (!this.canWrite) return;
    try {
      const result = await this.queryHeader('INSERT INTO session (started_at) VALUES (?)', [startedAt]);
      this.sessionId = Number(result.insertId);
      this.startedAt = startedAt;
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
    const cells: QueryValues[] = [];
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

  async flushSnapshots(): Promise<void> {
    if (this.connection === undefined || this.queued.length === 0) return;
    const batch = this.queued;
    this.queued = [];
    const names = this.columns.map((column) => `\`${column.name}\``).join(', ');
    const group = `(${this.columns.map(() => '?').join(', ')})`;
    const groups = batch.map(() => group).join(', ');
    const values: QueryValues[] = [];
    for (const row of batch) {
      values.push(row.session, row.ts, row.seq, row.mode);
      for (const cell of row.cells) values.push(cell);
      values.push(row.raw);
    }
    try {
      const result = await this.queryHeader(`INSERT IGNORE INTO snapshot (${names}) VALUES ${groups}`, values);
      this.rowsWritten += Number(result.affectedRows);
    } catch (error) {
      this.failedWrites += 1;
      this.logger.warn('db', 'snapshot batch failed', messageOf(error));
    }
  }

  async flushEvents(): Promise<void> {
    if (this.connection === undefined || this.queuedEvents.length === 0) return;
    const batch = this.queuedEvents;
    this.queuedEvents = [];
    const values: QueryValues[] = [];
    for (const row of batch) values.push(row.ts, row.session, row.kind, row.actor);
    const groups = batch.map(() => '(?, ?, ?, ?)').join(', ');
    try {
      await this.queryHeader(`INSERT IGNORE INTO event (ts_ms, session_id, kind, actor) VALUES ${groups}`, values);
    } catch (error) {
      this.failedWrites += 1;
      this.logger.warn('db', 'event batch failed', messageOf(error));
    }
  }

  /** Aggregate the run into its `session` row. Idempotent: a closed session is not reopened. */
  async closeSession(endedAt: number): Promise<void> {
    if (this.connection === undefined || this.sessionId === null) return;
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
    const set = names.map((name) => `\`${name}\` = ?`).join(', ');
    try {
      await this.queryHeader(
        `UPDATE session SET ${set} WHERE id = ?`,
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

  /** Drop rows older than `pruneDays`. Explicit, so retention is visible in the shipped SQL. */
  async prune(): Promise<void> {
    if (this.connection === undefined || this.options.pruneDays <= 0) return;
    const cutoff = Date.now() - this.options.pruneDays * 86_400_000;
    for (const table of ['snapshot', 'event']) {
      try {
        await this.queryHeader(`DELETE FROM ${table} WHERE ts_ms < ?`, [cutoff]);
      } catch (error) {
        this.logger.warn('db', `prune of ${table} failed`, messageOf(error));
      }
    }
  }

  /** A bucketed sparkline for one promoted column, oldest first. */
  async series(column: string, seconds: number, buckets: number): Promise<TrendSeries> {
    const found = this.columns.find((candidate) => candidate.name === column);
    if (found === undefined || found.field === null) {
      throw new Error(`db: ${column} is not a trendable column`);
    }
    const to = Date.now();
    const from = to - seconds * 1000;
    const rows = await this.queryRows(
      `SELECT ts_ms, \`${column}\` FROM snapshot WHERE ts_ms >= ? AND ts_ms <= ? ORDER BY ts_ms ASC`,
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
    if (this.connection === undefined) return [];
    const rows = await this.queryRows(
      `SELECT id, started_at, ended_at, duration_s, distance_travelled_m, qt_jumps, qt_seconds, credits_delta, deaths, revives, max_g, max_speed_kmh, min_hull, end_hull, ship_name, systems_visited FROM session ORDER BY started_at DESC LIMIT ?`,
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
    if (this.connection === undefined) return null;
    const from = Date.now() - seconds * 1000;
    const rows = await this.queryRows(
      `SELECT started_at, duration_s, distance_travelled_m, qt_jumps, qt_seconds, credits_delta, deaths, revives, max_g, max_speed_kmh FROM session WHERE started_at >= ?`,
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
    if (this.connection === undefined) return;
    const connection = this.connection;
    this.connection = undefined;
    await this.flush();
    connection.end();
  }

  connectionOptions(): ConnectionOptions {
    return {
      host: this.options.host,
      port: this.options.port,
      database: this.options.name,
      user: this.options.user,
      password: this.options.password,
      connectTimeout: 5000,
    };
  }

  /** Live `SHOW COLUMNS` against the generated list: names, and types that no longer match. */
  compareDrift(rows: RowDataPacket[]): DbDrift {
    const live = new Map<string, string>();
    for (const row of rows) live.set(String(row.Field), String(row.Type));
    const missing: string[] = [];
    const wrongType: string[] = [];
    for (const column of this.columns) {
      const reported = live.get(column.name);
      if (reported === undefined) {
        missing.push(column.name);
        continue;
      }
      if (!typeAccepts(column.sqlType, reported)) wrongType.push(column.name);
    }
    const expected = new Set(this.columns.map((column) => column.name));
    const extra = [...live.keys()].filter((name) => !expected.has(name)).sort();
    const ok = missing.length === 0 && wrongType.length === 0;
    return {
      ok,
      missing,
      wrongType,
      extra,
      note: ok ? '' : `snapshot table does not match the shipped SQL: ${missing.length + wrongType.length} column(s)`,
    };
  }

  /** The value to store for one catalogue field, or `null` when there is nothing to store. */
  cellFor(column: DbColumn, value: RawValue): QueryValues {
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

  async queryRows(sql: string, values: QueryValues): Promise<RowDataPacket[]> {
    const connection = this.connection;
    if (connection === undefined) throw new Error('db: not connected');
    return new Promise((ok, fail) => {
      connection.query(sql, values, (error: QueryError | null, result: RowDataPacket[]) => {
        if (error !== null) {
          fail(error);
          return;
        }
        ok(result);
      });
    });
  }

  async queryHeader(sql: string, values: QueryValues): Promise<ResultSetHeader> {
    const connection = this.connection;
    if (connection === undefined) throw new Error('db: not connected');
    return new Promise((ok, fail) => {
      connection.query(sql, values, (error: QueryError | null, result: ResultSetHeader) => {
        if (error !== null) {
          fail(error);
          return;
        }
        ok(result);
      });
    });
  }
}
