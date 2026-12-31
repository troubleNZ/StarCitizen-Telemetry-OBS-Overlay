// The database schema, written once as logical tables and rendered for both MariaDB and SQLite.
//
// The app never creates or alters a table: the generated SQL under `deploy/` is the player's
// setup step. Keeping one logical description here means the MariaDB `deploy/db-init.sql`, the
// SQLite `deploy/db-init.sqlite.sql`, and the numbered migration all come from the same column
// lists, and the boot drift check compares a live table against that same description. The
// telemetry tables are `snapshot`, `session`, `event` and `meta`; the game-log archive projects
// into `log_session`, `log_record` and `log_damage`. The `event` table is the telemetry-stream
// table, not a game-log record table.

import type { Catalogue, FieldDef, ThresholdRule } from './catalogue.ts';

export type DbDialect = 'mariadb' | 'sqlite';

/** The tag the committed SQL was generated at, recorded in `meta.proto_tag` (§14). */
export const DB_PROTO_TAG = 'sc-5.0.4';
export const DB_SCHEMA_TAG = 'telemetry-overlay';
/**
 * Schema version recorded in `meta.schema_version`. Version 1 is the pre-log-table shape;
 * version 2 adds `schema_version` itself and the three game-log tables. Existing MariaDB
 * installations move from 1 to 2 with `deploy/db-migrate-2.sql`; fresh files are built at 2.
 */
export const DB_SCHEMA_VERSION = 2;

export interface SchemaMigration {
  version: number;
  description: string;
}

export const SCHEMA_MIGRATIONS: SchemaMigration[] = [
  { version: 1, description: 'snapshot, session, event and meta tables at proto tag sc-5.0.4' },
  { version: 2, description: 'adds meta.schema_version and the log_session, log_record and log_damage tables' },
];

/** A column of the `snapshot` table, and the catalogue field it carries when it is a promoted one. */
export interface DbColumn {
  name: string;
  /** The SQL type as written in MariaDB SQL and rendered tightly for SQLite by affinity. */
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

/** One logical column, written once and rendered for either dialect. */
export interface LogicalColumn {
  name: string;
  /** MariaDB SQL type (`BIGINT`, `INT`, `DOUBLE`, `VARCHAR(n)`, `TEXT`, `JSON`, `ENUM(...)`). */
  sqlType: string;
  nullable: boolean;
  comment?: string;
  /** Rendered as a SQL default, e.g. `'none'`, `0`, `2`. */
  default?: string;
  autoIncrement?: boolean;
}

export interface LogicalIndex {
  name: string;
  columns: string[];
  unique?: boolean;
}

export interface LogicalForeignKey {
  name: string;
  columns: string[];
  refTable: string;
  refColumns: string[];
  onDelete?: string;
}

export interface LogicalTable {
  name: string;
  columns: LogicalColumn[];
  primaryKey?: string[];
  indexes?: LogicalIndex[];
  foreignKeys?: LogicalForeignKey[];
  comment?: string;
}

/** Translate a MariaDB-ish logical type to the SQLite declared type. */
export function sqliteTypeOf(sqlType: string): string {
  const base = sqlType.replace(/\(.*/, '').toUpperCase();
  if (base === 'BIGINT' || base === 'INT' || base === 'INTEGER') return 'INTEGER';
  if (base === 'DOUBLE' || base === 'FLOAT' || base === 'REAL') return 'REAL';
  if (base === 'JSON' || base === 'ENUM' || base === 'TEXT') return 'TEXT';
  if (base === 'VARCHAR' || base === 'CHAR' || base === 'CLOB') return 'TEXT';
  return 'TEXT';
}

/** SQLite type affinity, used to normalize both the expected and PRAGMA-reported type. */
export function sqliteAffinity(sqlType: string): string {
  const upper = sqlType.toUpperCase();
  if (upper.includes('INT')) return 'INTEGER';
  if (upper.includes('CHAR') || upper.includes('CLOB') || upper.includes('TEXT')) return 'TEXT';
  if (upper === '' || upper.includes('BLOB')) return 'BLOB';
  if (upper.includes('REAL') || upper.includes('FLOA') || upper.includes('DOUB')) return 'REAL';
  return 'NUMERIC';
}

function tableFromColumns(name: string, columns: DbColumn[], primaryKey: string[], indexes: LogicalIndex[], comment: string): LogicalTable {
  return {
    name,
    columns: columns.map((column) => {
      const required = column.name === 'session_id' || column.name === 'ts_ms' || column.name === 'seq';
      return {
        name: column.name,
        sqlType: column.sqlType,
        nullable: !required,
        comment: column.comment,
        default: column.name === 'mode' ? "'none'" : undefined,
      };
    }),
    primaryKey,
    indexes,
    comment,
  };
}

/** The snapshot table as a logical table for the given dialect. */
export function snapshotTable(catalogue: Catalogue): LogicalTable {
  return tableFromColumns(
    'snapshot',
    dbColumns(catalogue),
    ['ts_ms'],
    [{ name: 'idx_session', columns: ['session_id'] }],
    'one row per second of gameplay; never written at stream rate',
  );
}

/** The fixed tables, in creation order; log tables come after their parent. */
export function fixedTables(): LogicalTable[] {
  return [
    {
      name: 'meta',
      columns: [
        { name: 'schema_tag', sqlType: 'VARCHAR(32)', nullable: false },
        { name: 'proto_tag', sqlType: 'VARCHAR(32)', nullable: false },
        { name: 'created_at', sqlType: 'BIGINT', nullable: false },
        { name: 'schema_version', sqlType: 'INT', nullable: false, default: String(DB_SCHEMA_VERSION) },
      ],
    },
    {
      name: 'session',
      columns: [
        { name: 'id', sqlType: 'BIGINT', nullable: false, autoIncrement: true },
        { name: 'started_at', sqlType: 'BIGINT', nullable: false },
        { name: 'ended_at', sqlType: 'BIGINT', nullable: true },
        { name: 'duration_s', sqlType: 'DOUBLE', nullable: true },
        { name: 'distance_travelled_m', sqlType: 'DOUBLE', nullable: true, comment: 'metres travelled, summed from position deltas' },
        { name: 'qt_jumps', sqlType: 'INT', nullable: true },
        { name: 'qt_seconds', sqlType: 'DOUBLE', nullable: true },
        { name: 'credits_delta', sqlType: 'BIGINT', nullable: true },
        { name: 'deaths', sqlType: 'INT', nullable: true },
        { name: 'revives', sqlType: 'INT', nullable: true },
        { name: 'max_g', sqlType: 'DOUBLE', nullable: true },
        { name: 'max_speed_kmh', sqlType: 'DOUBLE', nullable: true },
        { name: 'min_hull', sqlType: 'DOUBLE', nullable: true },
        { name: 'end_hull', sqlType: 'DOUBLE', nullable: true },
        { name: 'ship_name', sqlType: 'VARCHAR(64)', nullable: true, comment: 'the ship flown, for a chart label' },
        { name: 'systems_visited', sqlType: 'VARCHAR(255)', nullable: true, comment: 'comma-joined system display names' },
      ],
      primaryKey: ['id'],
      indexes: [{ name: 'idx_started', columns: ['started_at'] }],
      comment: 'one row per connected run; aggregated at close, never per row',
    },
    {
      name: 'event',
      columns: [
        { name: 'ts_ms', sqlType: 'BIGINT', nullable: false },
        { name: 'session_id', sqlType: 'BIGINT', nullable: true },
        { name: 'kind', sqlType: 'VARCHAR(16)', nullable: true, comment: 'spawn, death, revive, seated, left_seat, downed' },
        { name: 'actor', sqlType: 'VARCHAR(64)', nullable: true, comment: "the player's own name only, never another player's identity" },
      ],
      indexes: [
        { name: 'idx_ts', columns: ['ts_ms'] },
        { name: 'idx_session', columns: ['session_id'] },
      ],
      comment: 'one row per telemetry event, so a chart can locate a death; not a game-log table',
    },
    {
      name: 'log_session',
      columns: [
        { name: 'id', sqlType: 'VARCHAR(96)', nullable: false },
        { name: 'started_at', sqlType: 'BIGINT', nullable: false },
        { name: 'ended_at', sqlType: 'BIGINT', nullable: true },
        { name: 'origin', sqlType: 'VARCHAR(32)', nullable: true },
        { name: 'branch', sqlType: 'VARCHAR(64)', nullable: true },
        { name: 'record_count', sqlType: 'INT', nullable: false, default: '0' },
        { name: 'damage_count', sqlType: 'INT', nullable: false, default: '0' },
        { name: 'total_records', sqlType: 'INT', nullable: false, default: '0' },
      ],
      primaryKey: ['id'],
      indexes: [{ name: 'idx_log_session_started', columns: ['started_at'] }],
      comment: 'one row per archived game-log session; no local full paths are stored',
    },
    {
      name: 'log_record',
      columns: [
        { name: 'id', sqlType: 'BIGINT', nullable: false, autoIncrement: true },
        { name: 'session_id', sqlType: 'VARCHAR(96)', nullable: false },
        { name: 'sequence', sqlType: 'INT', nullable: false },
        { name: 'at', sqlType: 'BIGINT', nullable: false },
        { name: 'kind', sqlType: 'VARCHAR(32)', nullable: false },
        { name: 'label', sqlType: 'VARCHAR(255)', nullable: true },
        { name: 'text', sqlType: 'TEXT', nullable: true },
        { name: 'source', sqlType: 'VARCHAR(32)', nullable: true },
        { name: 'mission', sqlType: 'VARCHAR(64)', nullable: true },
        { name: 'contract', sqlType: 'VARCHAR(64)', nullable: true },
        { name: 'objective', sqlType: 'VARCHAR(80)', nullable: true },
      ],
      primaryKey: ['id'],
      indexes: [
        { name: 'uq_log_record_session_seq', columns: ['session_id', 'sequence'], unique: true },
        { name: 'idx_log_record_at', columns: ['at'] },
        { name: 'idx_log_record_kind', columns: ['kind'] },
        { name: 'idx_log_record_mission', columns: ['mission'] },
        { name: 'idx_log_record_contract', columns: ['contract'] },
        { name: 'idx_log_record_objective', columns: ['objective'] },
      ],
      foreignKeys: [
        { name: 'fk_log_record_session', columns: ['session_id'], refTable: 'log_session', refColumns: ['id'], onDelete: 'CASCADE' },
      ],
      comment: 'archived parsed mission/feed records; kind is free text so future FEED_KINDS need no schema change',
    },
    {
      name: 'log_damage',
      columns: [
        { name: 'id', sqlType: 'BIGINT', nullable: false, autoIncrement: true },
        { name: 'session_id', sqlType: 'VARCHAR(96)', nullable: false },
        { name: 'sequence', sqlType: 'INT', nullable: false },
        { name: 'at', sqlType: 'BIGINT', nullable: false },
        { name: 'who', sqlType: 'VARCHAR(8)', nullable: false },
        { name: 'line', sqlType: 'TEXT', nullable: true },
      ],
      primaryKey: ['id'],
      indexes: [
        { name: 'uq_log_damage_session_seq', columns: ['session_id', 'sequence'], unique: true },
        { name: 'idx_log_damage_at', columns: ['at'] },
        { name: 'idx_log_damage_who', columns: ['who'] },
      ],
      foreignKeys: [
        { name: 'fk_log_damage_session', columns: ['session_id'], refTable: 'log_session', refColumns: ['id'], onDelete: 'CASCADE' },
      ],
      comment: 'archived structured ship/suit damage marks, with the game line verbatim',
    },
  ];
}

/** Every logical table in creation order: snapshot, meta, session, event, then the log tables. */
export function schemaTables(catalogue: Catalogue): LogicalTable[] {
  return [snapshotTable(catalogue), ...fixedTables()];
}

/** The required tables for the current schema version, in drift-check order. */
export function requiredTables(): string[] {
  return ['snapshot', 'meta', 'session', 'event', 'log_session', 'log_record', 'log_damage'];
}

/** The expected columns for one table at the current schema version. */
export function expectedColumnsFor(tableName: string, catalogue: Catalogue): Array<{ name: string; sqlType: string }> {
  const table = schemaTables(catalogue).find((candidate) => candidate.name === tableName);
  if (table === undefined) return [];
  if (tableName === 'snapshot') {
    return dbColumns(catalogue).map((column) => ({ name: column.name, sqlType: column.sqlType }));
  }
  return table.columns.map((column) => ({ name: column.name, sqlType: column.sqlType }));
}

/** The log-only tables, used by the numbered migration. */
function logTables(): LogicalTable[] {
  return fixedTables().filter((table) => table.name.startsWith('log_'));
}

function sqliteColumnLine(column: LogicalColumn, table: LogicalTable): string {
  const type = sqliteTypeOf(column.sqlType);
  const parts: string[] = [`  "${column.name}" ${type}`];
  if (column.autoIncrement) {
    parts.push('NOT NULL PRIMARY KEY AUTOINCREMENT');
  } else {
    parts.push(column.nullable ? 'NULL' : 'NOT NULL');
    if (column.default !== undefined) parts.push(`DEFAULT ${column.default}`);
  }
  return parts.join(' ');
}

function mariadbColumnLine(column: LogicalColumn): string {
  let line = `  ${column.name} ${column.sqlType}`;
  if (!column.nullable) line += ' NOT NULL';
  if (column.autoIncrement) line += ' AUTO_INCREMENT';
  if (column.nullable) line += ' NULL';
  if (column.default !== undefined) line += ` DEFAULT ${column.default}`;
  if (column.comment !== undefined && column.comment !== '') {
    line += ` COMMENT '${column.comment.replace(/'/g, "''")}'`;
  }
  return line;
}

/** Render one logical table and its indexes for the requested dialect. */
export function renderTable(table: LogicalTable, dialect: DbDialect): string {
  if (dialect === 'sqlite') {
    const lines: string[] = [];
    for (const column of table.columns) lines.push(sqliteColumnLine(column, table));
    const autoPk = table.columns.some((column) => column.autoIncrement);
    if (table.primaryKey !== undefined && table.primaryKey.length > 0 && !autoPk) {
      lines.push(`  PRIMARY KEY (${table.primaryKey.map((name) => `"${name}"`).join(', ')})`);
    }
    for (const foreign of table.foreignKeys ?? []) {
      const onDelete = foreign.onDelete === undefined ? '' : ` ON DELETE ${foreign.onDelete}`;
      lines.push(
        `  CONSTRAINT "${foreign.name}" FOREIGN KEY (${foreign.columns.map((name) => `"${name}"`).join(', ')}) REFERENCES "${foreign.refTable}" (${foreign.refColumns.map((name) => `"${name}"`).join(', ')})${onDelete}`,
      );
    }
    const out = [`CREATE TABLE IF NOT EXISTS "${table.name}" (`, lines.join(',\n'), ');'];
    for (const index of table.indexes ?? []) {
      const unique = index.unique === true ? 'UNIQUE ' : '';
      out.push(
        `CREATE ${unique}INDEX IF NOT EXISTS "${table.name}_${index.name}" ON "${table.name}" (${index.columns.map((name) => `"${name}"`).join(', ')});`,
      );
    }
    return out.join('\n');
  }

  const lines: string[] = table.columns.map(mariadbColumnLine);
  if (table.primaryKey !== undefined && table.primaryKey.length > 0) {
    lines.push(`  PRIMARY KEY (${table.primaryKey.join(', ')})`);
  }
  for (const index of table.indexes ?? []) {
    const unique = index.unique === true ? 'UNIQUE KEY' : 'KEY';
    lines.push(`  ${unique} ${index.name} (${index.columns.join(', ')})`);
  }
  for (const foreign of table.foreignKeys ?? []) {
    const onDelete = foreign.onDelete === undefined ? '' : ` ON DELETE ${foreign.onDelete}`;
    lines.push(
      `  CONSTRAINT ${foreign.name} FOREIGN KEY (${foreign.columns.join(', ')}) REFERENCES ${foreign.refTable} (${foreign.refColumns.join(', ')})${onDelete}`,
    );
  }
  const tail = table.comment === undefined ? '' : ` COMMENT '${table.comment.replace(/'/g, "''")}'`;
  return [`CREATE TABLE IF NOT EXISTS ${table.name} (`, lines.join(',\n'), `)${tail};`].join('\n');
}

/** The generated `CREATE TABLE … snapshot` block, as committed in `deploy/db-init.sql`. */
export function dbSqlBlock(catalogue: Catalogue): string {
  return renderTable(snapshotTable(catalogue), 'mariadb');
}

/** The SQLite rendering of the snapshot table, for the generated SQLite init file. */
export function dbSqliteSqlBlock(catalogue: Catalogue): string {
  return renderTable(snapshotTable(catalogue), 'sqlite');
}

/** One table's CREATE statement(s) for either dialect. */
export function dbTableBlock(name: string, dialect: DbDialect, catalogue: Catalogue): string {
  const table = schemaTables(catalogue).find((candidate) => candidate.name === name);
  if (table === undefined) throw new Error(`db: no logical table named ${name}`);
  return renderTable(table, dialect);
}

/** All tables in creation order for a fresh database. */
export function dbSchemaSql(dialect: DbDialect, catalogue: Catalogue): string {
  return schemaTables(catalogue).map((table) => renderTable(table, dialect)).join('\n\n') + '\n';
}

/** The numbered migration from one schema version to the next, rendered for either dialect. */
export function dbMigrationSql(version: number, dialect: DbDialect, catalogue: Catalogue): string {
  if (version !== 2) throw new Error(`db: no migration numbered ${version}`);
  const header = [
    `-- deploy/db-migrate-${version}${dialect === 'sqlite' ? '.sqlite.sql' : '.sql'}`,
    `-- Migrates an existing schema version 1 database to version ${version}: adds meta.schema_version`,
    '-- and the game-log archive tables (log_session, log_record, log_damage). The app never runs',
    '-- this automatically; the player applies it once. Fresh installs use the init file instead.',
    '',
  ];
  if (dialect === 'sqlite') {
    const tables = logTables();
    return [
      ...header,
      'ALTER TABLE "meta" ADD COLUMN "schema_version" INTEGER NOT NULL DEFAULT 2;',
      'UPDATE "meta" SET "schema_version" = 2;',
      '',
      tables.map((table) => renderTable(table, 'sqlite')).join('\n\n'),
      '',
    ].join('\n');
  }
  const tables = logTables();
  return [
    ...header,
    'ALTER TABLE meta ADD COLUMN IF NOT EXISTS schema_version INT NOT NULL DEFAULT 2;',
    'UPDATE meta SET schema_version = 2;',
    '',
    tables.map((table) => renderTable(table, 'mariadb')).join('\n\n'),
    '',
  ].join('\n');
}

/** Full SQLite init DDL: the whole schema, no accounts or privileges. */
export function dbSqliteInitSql(catalogue: Catalogue): string {
  return [
    '-- deploy/db-init.sqlite.sql — SQLite schema for telemetry-overlay.',
    '-- Applied once by `npm run db-init` (Node creates the file privately, sets WAL and foreign_keys).',
    '-- The app never creates or alters a table: an absent file/schema is reported until this has run.',
    '',
    dbSchemaSql('sqlite', catalogue),
  ].join('\n');
}

/** Full MariaDB init schema block, used by the committed deploy/db-init.sql generator. */
export function dbMariaDbSchemaSql(catalogue: Catalogue): string {
  return schemaTables(catalogue).map((table) => renderTable(table, 'mariadb')).join('\n\n');
}

/** A convenience for scripts and tests: every dialect's init DDL. */
export function dbAllSchemas(catalogue: Catalogue): Record<DbDialect, string> {
  return {
    mariadb: dbMariaDbSchemaSql(catalogue),
    sqlite: dbSqliteInitSql(catalogue),
  };
}
