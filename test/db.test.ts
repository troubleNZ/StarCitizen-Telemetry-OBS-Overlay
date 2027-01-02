// The MariaDB layer, without a MariaDB (§11, §14).
//
// Two kinds of test live here. The aggregations (session totals, bucketed trends, the
// generated column list) are pure math over plain arrays and are asserted directly. The read
// and write paths run against an injected sink — `DbOptions.connection`, which only these tests
// set — that answers canned SQL, so the column drift `DbWriter.open()` reads per table, the
// schema and proto tags, batching, the 1 Hz throttle, the "no actor means no row" rule and the
// session row are observed rather than trusted. Nothing here opens a socket: `DB_ENABLED` is
// irrelevant, because mysql2's own `createConnection` is never reached.
import { readFileSync } from 'node:fs';
import { catalogue, model, fixtures, quietLogger, snapshotOf, withValues, type Snapshot } from './support.ts';
import {
  DbWriter,
  SessionAccumulator,
  dbColumns,
  dbPromotedColumns,
  dbSqlBlock,
  DB_PROTO_TAG,
  DB_SCHEMA_TAG,
  DB_SCHEMA_VERSION,
  EVENT_KIND,
  expectedColumnsFor,
  requiredTables,
  type DbColumn,
  type DbDrift,
  type DbOptions,
  type SessionSummary,
  type TrendSeries,
  type WindowSummary,
} from '../src/db.ts';
import { type Connect } from '../src/db-store.ts';
import { Connection, type ConnectionOptions, type RowDataPacket, type ResultSetHeader } from 'mysql2';
import assert from 'node:assert/strict';
import test from 'node:test';

const allColumns: DbColumn[] = dbColumns(catalogue);
const promoted: DbColumn[] = dbPromotedColumns(catalogue);

/** A SHOW COLUMNS answer in mysql2's own shape, from the columns this build expects. */
function columnRows(shape: Array<{ name: string; sqlType: string }>): RowDataPacket[] {
  return shape.map((column) => ({ Field: column.name, Type: column.sqlType }) as RowDataPacket);
}

/** One canned SHOW COLUMNS per table, so a test can rewrite exactly one table. */
function tableAnswers(edit: (table: string, shape: Array<{ name: string; sqlType: string }>) => Array<{ name: string; sqlType: string }> = (_: string, shape) => shape): Array<{ match: RegExp; rows: RowDataPacket[] }> {
  return requiredTables().map((table) => ({
    match: new RegExp(`SHOW COLUMNS FROM \`${table}\``),
    rows: columnRows(edit(table, expectedColumnsFor(table, catalogue))),
  }));
}

/** A meta row that names this build, so only the column shapes are under test. */
const schemaRow: Array<{ match: RegExp; rows: RowDataPacket[] }> = [
  { match: /SELECT schema_tag/, rows: [{ schema_tag: DB_SCHEMA_TAG, proto_tag: DB_PROTO_TAG, schema_version: DB_SCHEMA_VERSION } as RowDataPacket] },
];

/** A canned write result: mysql2 hands back a full header, so the sink does too. */
function header(insertId: number, affectedRows: number): ResultSetHeader {
  return { constructor: { name: 'ResultSetHeader' }, insertId, affectedRows, fieldCount: 0, info: '', serverStatus: 0, warningStatus: 0, changedRows: 0 };
}

const baseOptions: DbOptions = {
  driver: 'mariadb',
  host: '127.0.0.1',
  port: 3306,
  name: 'sc_telemetry',
  user: 'sc_telem',
  password: 'x'.repeat(20),
  sampleMs: 1000,
  pruneDays: 90,
};

/** A canned MariaDB: every statement is answered from a script, and every statement is recorded. */
class Sink {
  readonly asked: Array<{ sql: string; values: unknown[] }> = [];
  readonly answers: Array<{ match: RegExp; rows?: RowDataPacket[]; header?: ResultSetHeader; fail?: string }>;

  constructor(answers: Array<{ match: RegExp; rows?: RowDataPacket[]; header?: ResultSetHeader; fail?: string }>) {
    this.answers = answers;
  }

  query(sql: string, values: unknown[], callback: (error: Error | null, result: RowDataPacket[] | ResultSetHeader) => void): void {
    this.asked.push({ sql, values });
    const answer = this.answers.find((entry) => entry.match.test(sql));
    if (answer === undefined) {
      callback(null, header(0, 0));
      return;
    }
    if (answer.fail !== undefined) {
      callback(new Error(answer.fail), header(0, 0));
      return;
    }
    callback(null, answer.rows ?? answer.header ?? header(0, 0));
  }

  end(): void {}
}

/** The statements a sink was asked to run, in order. */
function asked(sink: Sink, prefix: string): Array<{ sql: string; values: unknown[] }> {
  return sink.asked.filter((entry) => entry.sql.startsWith(prefix));
}

/** A writer wired to a sink instead of a socket. The app never builds one of these. */
function writer(sink: Sink, options: DbOptions = baseOptions): DbWriter {
  const connect: Connect = (_: ConnectionOptions) => sink as unknown as Connection;
  return new DbWriter(catalogue, { ...options, connection: connect }, quietLogger(), model);
}

/** A healthy table: the shipped shape, the current proto tag, and a session row that opens. */
const healthy: Array<{ match: RegExp; rows?: RowDataPacket[]; header?: ResultSetHeader; fail?: string }> = [
  ...tableAnswers(),
  ...schemaRow,
  { match: /INSERT INTO session/, header: header(42, 1) },
  { match: /DELETE FROM/, header: header(0, 7) },
];

/** A sink that answers a healthy table plus this test's own statements. */
function sinkFor(extra: Array<{ match: RegExp; rows?: RowDataPacket[]; header?: ResultSetHeader; fail?: string }> = []): Sink {
  return new Sink([...healthy, ...extra]);
}

/** A snapshot received at a chosen wall clock, for the throttle tests. */
function at(snapshot: Snapshot, receivedAt: number): Snapshot {
  return { ...snapshot, receivedAt };
}

test('the generated column list is the one the shipped SQL carries', () => {
  assert.strictEqual(promoted.length, 26);
  assert.strictEqual(allColumns.length, 31);
  // Bookkeeping first, then one column per promoted field, then the raw blob.
  assert.deepEqual(allColumns.slice(0, 4).map((column) => column.name), ['session_id', 'ts_ms', 'seq', 'mode']);
  assert.strictEqual(allColumns[allColumns.length - 1].name, 'raw');
  assert.strictEqual(allColumns[allColumns.length - 1].field, null);
  const sql = dbSqlBlock(catalogue);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS snapshot/);
  for (const column of allColumns) assert.match(sql, new RegExp(`\\b${column.name}\\b`));
  const committed = readFileSync(`${import.meta.dirname}/../deploy/db-init.sql`, 'utf8');
  assert.ok(committed.includes(sql));
  assert.strictEqual(DB_PROTO_TAG, 'sc-5.0.4');
  assert.strictEqual(DB_SCHEMA_TAG, 'telemetry-overlay');
});

test('a promoted column stores the unit its own comment states, not the wire unit', () => {
  const db = writer(sinkFor());
  const hull = allColumns.find((column) => column.field === 'hull');
  const speed = allColumns.find((column) => column.field === 'speed');
  const qt = allColumns.find((column) => column.field === 'qt_state');
  const uec = allColumns.find((column) => column.field === 'uec');
  if (hull === undefined || speed === undefined || qt === undefined || uec === undefined) {
    throw new Error('the generated table is missing a column this test names');
  }
  // `hull` is 0..1 on the wire and `DECIMAL(6,3)` with `unit=%` in the comment, so 1 is 100 %.
  assert.strictEqual(db.cellFor(hull, 1), 100);
  assert.strictEqual(db.cellFor(hull, 0.5), 50);
  // Raw m/s ×3.6, which is what `unit=km/h` promises. The column is named for the unit too.
  assert.strictEqual(db.cellFor(speed, 200), 720);
  assert.strictEqual(speed.name, 'speed_kmh');
  assert.ok(hull.comment.includes('unit=%'));
  assert.ok(speed.comment.includes('unit=km/h'));
  // A missing or non-finite value is a NULL, never a zero that would read as "empty at 0".
  assert.strictEqual(db.cellFor(hull, null), null);
  assert.strictEqual(db.cellFor(speed, Infinity), null);
  assert.strictEqual(db.cellFor(uec, 12345), 12345);
  // Enum columns hold the de-prefixed state word, so a chart label needs no catalogue lookup.
  assert.strictEqual(db.cellFor(qt, 'QUANTUM_TRAVEL_STATE_TRAVELING'), 'TRAVELING');
  // A tri-state object has no scalar to store.
  assert.strictEqual(db.cellFor(qt, { enabled: true, active: true }), null);
});

test('a healthy database reads as no drift across every table the app writes to', async () => {
  const db = writer(new Sink([...tableAnswers(), ...schemaRow]));
  const clean = await db.open();
  assert.strictEqual(clean.ok, true);
  assert.deepEqual(clean.missing, []);
  assert.deepEqual(clean.wrongType, []);
  assert.deepEqual(clean.extra, []);
  assert.strictEqual(db.canWrite, true);
});

test('a missing column is named as table.column and switches writes off', async () => {
  // The version-1 database has no raw blob in the snapshot table; the refusal names that column.
  const db = writer(new Sink([...tableAnswers((table, shape) => table === 'snapshot' ? shape.slice(0, -1) : shape), ...schemaRow]));
  const drift = await db.open();
  assert.strictEqual(drift.ok, false);
  assert.deepEqual(drift.missing, ['snapshot.raw']);
  assert.deepEqual(drift.wrongType, []);
  assert.match(drift.note, /the app never creates or alters tables/);
  assert.strictEqual(db.canWrite, false);
});

test('a wrong type is caught by name, so the console can point at the column to change', async () => {
  const db = writer(new Sink([...tableAnswers((table, shape) => table === 'snapshot'
    ? shape.map((column) => column.name === 'hull' ? { name: 'hull', sqlType: 'int(11)' } : column)
    : shape), ...schemaRow]));
  const wrong = await db.open();
  assert.strictEqual(wrong.ok, false);
  assert.deepEqual(wrong.wrongType, ['snapshot.hull']);
  assert.deepEqual(wrong.missing, []);
  assert.strictEqual(db.canWrite, false);
});

test('an extra column is a note, not a blocker: the writer only ever writes the columns it knows', async () => {
  const db = writer(new Sink([...tableAnswers((table, shape) => table === 'meta'
    ? [...shape, { name: 'legacy', sqlType: 'varchar(64)' }]
    : shape), ...schemaRow]));
  const extra = await db.open();
  assert.strictEqual(extra.ok, true);
  assert.deepEqual(extra.extra, ['meta.legacy']);
  assert.strictEqual(db.canWrite, true);
});

test('an unreadable table switches writes off instead of creating one', async () => {
  const sink = new Sink([{ match: /SHOW COLUMNS/, fail: 'table does not exist' }]);
  const db = writer(sink);
  const drift = await db.open();
  assert.strictEqual(drift.ok, false);
  // A table that cannot be read is reported as missing — the refusal names the tables and the
  // version, never the driver's own error text, which carries no fact the player could act on.
  assert.match(drift.note, /the app never creates or alters tables/);
  assert.match(drift.note, /meta table is missing/);
  assert.deepEqual(drift.missing, requiredTables());
  assert.strictEqual(db.canWrite, false);
  // No connection means no writes at all, and no INSERT is ever attempted.
  await db.openSession(1_700_000_000_000);
  assert.strictEqual(db.session, null);
  db.record(snapshotOf(`${fixtures}/ship.capture`, 0));
  await db.flush();
  assert.strictEqual(asked(sink, 'INSERT').length, 0);
});

test('a proto tag from another build switches writes off with the tag named', async () => {
  const sink = new Sink([
    ...tableAnswers(),
    { match: /SELECT schema_tag/, rows: [{ schema_tag: 'other', proto_tag: 'sc-4.0.0' } as RowDataPacket] },
  ]);
  const db = writer(sink);
  const drift = await db.open();
  assert.ok(db.detail.ok === false);
  assert.match(drift.note, /proto_tag sc-4\.0\.0/);
  assert.strictEqual(db.canWrite, false);
  await db.openSession(1_700_000_000_000);
  assert.strictEqual(db.session, null);
});

test('rows are queued, not written per frame: one INSERT carries the whole batch', async () => {
  // The tables have to be healthy first — the batch is only attempted once open() said so.
  const sink = sinkFor([
    ...tableAnswers(),
    { match: /INSERT IGNORE INTO `snapshot`/, header: header(0, 3) },
  ]);
  const db = writer(sink);
  await db.open();
  await db.openSession(1_700_000_000_000);
  const ship = snapshotOf(`${fixtures}/ship.capture`, 0);
  for (let n = 0; n < 3; n += 1) db.record(at(ship, 1_700_000_000_000 + n * 1000));
  assert.strictEqual(db.pending, 3);
  await db.flush();
  assert.strictEqual(db.pending, 0);
  assert.strictEqual(db.detail.rowsWritten, 3);
  const inserts = asked(sink, 'INSERT IGNORE INTO `snapshot`');
  assert.strictEqual(inserts.length, 1);
  // One row is the bookkeeping cells, one per value column, plus the raw blob.
  assert.strictEqual(inserts[0].values.length, 3 * allColumns.length);
  assert.strictEqual(inserts[0].values[0], 42);
});

test('the throttle is real: two frames inside one sample window write one row', async () => {
  const sink = sinkFor([
    ...tableAnswers(),
    { match: /INSERT IGNORE INTO `snapshot`/, header: header(0, 2) },
  ]);
  const db = writer(sink);
  await db.open();
  await db.openSession(1_700_000_000_000);
  const ship = snapshotOf(`${fixtures}/ship.capture`, 0);
  db.record(at(ship, 1_700_000_000_000));
  db.record(at(ship, 1_700_000_000_100));
  db.record(at(ship, 1_700_000_000_200));
  db.record(at(ship, 1_700_000_001_000));
  assert.strictEqual(db.pending, 2);
  await db.flush();
  assert.strictEqual(db.detail.rowsWritten, 2);
});

test('a frame with no actor is not a row of play', async () => {
  const sink = sinkFor();
  const db = writer(sink);
  await db.open();
  await db.openSession(1_700_000_000_000);
  const menu = snapshotOf(`${fixtures}/menu.capture`, 0);
  assert.strictEqual(menu.actorPresent, false);
  db.record(menu);
  assert.strictEqual(db.pending, 0);
  await db.flush();
  assert.strictEqual(db.detail.rowsWritten, 0);
  assert.strictEqual(asked(sink, 'INSERT IGNORE INTO `snapshot`').length, 0);
});

test('a failed batch is counted and logged, and the wall keeps running', async () => {
  const sink = sinkFor([
    ...tableAnswers(),
    { match: /INSERT IGNORE INTO `snapshot`/, fail: 'read-only file system' },
  ]);
  const db = writer(sink);
  await db.open();
  await db.openSession(1_700_000_000_000);
  const ship = snapshotOf(`${fixtures}/ship.capture`, 0);
  db.record(at(ship, 1_700_000_000_000));
  await db.flush();
  assert.strictEqual(db.writesFailed, 1);
  assert.strictEqual(db.detail.rowsWritten, 0);
  // The queue is dropped rather than replayed forever: a dead DB must not grow memory.
  assert.strictEqual(db.pending, 0);
  assert.strictEqual(db.canWrite, true);
});

test('a session opens with a row and closes with the totals folded into it', async () => {
  const sink = sinkFor([
    ...tableAnswers(),
    // The id the session row is pinned to is the INSERT's own insertId; MariaDB hands back a
    // ResultSetHeader, so the sink does too.
    { match: /INSERT INTO session/, header: header(42, 1) },
    { match: /UPDATE `session`/, header: header(0, 1) },
  ]);
  const db = writer(sink);
  await db.open();
  await db.openSession(1_700_000_000_000);
  assert.strictEqual(db.session, 42);
  const ship = snapshotOf(`${fixtures}/ship.capture`, 0);
  db.record(at(ship, 1_700_000_000_000));
  await db.closeSession(1_700_000_005_000);
  assert.strictEqual(db.session, null);
  // Closing twice does not write a second UPDATE.
  await db.closeSession(1_700_000_006_000);
  const updates = asked(sink, 'UPDATE `session`');
  assert.strictEqual(updates.length, 1);
  // Thirteen totals plus the id the UPDATE is pinned to.
  assert.strictEqual(updates[0].values.length, 15);
  assert.strictEqual(updates[0].values[14], 42);
});

test('the session totals are the units the stream itself sends, integrated over the real spacing', () => {
  const accum = new SessionAccumulator(model);
  const ship = snapshotOf(`${fixtures}/ship.capture`, 0);
  // 200 m/s for one second per sample: the integral is metres, and the column is already in metres.
  for (let n = 0; n < 4; n += 1) {
    accum.observe(withValues(ship, { speed: 200, hull: 1 - n * 0.1, gravity: 3 + n }), 1000);
  }
  const summary: SessionSummary = accum.finish(1_700_000_004_000, 1_700_000_000_000);
  assert.strictEqual(summary.distanceM, 800);
  assert.strictEqual(summary.maxSpeedKmh, 720);
  assert.strictEqual(summary.minHull, 70);
  assert.strictEqual(summary.endHull, 70);
  assert.strictEqual(summary.durationS, 4);
  assert.strictEqual(summary.maxG, 6);
  // The same frame repeated spends nothing: a delta of 0, not a null that would read as "no data".
  assert.strictEqual(summary.creditsDelta, 0);
  assert.strictEqual(summary.deaths, 0);
  assert.strictEqual(summary.revives, 0);
  assert.ok(summary.shipName !== null);
  // A frame that carries no credits at all has no delta to report.
  const blind = new SessionAccumulator(model);
  blind.observe(withValues(ship, { uec: null }), 1000);
  assert.strictEqual(blind.finish(1_700_000_001_000, 1_700_000_000_000).creditsDelta, null);
});

test('a quantum jump is counted once, on the way out of travel', () => {
  const accum = new SessionAccumulator(model);
  const ship = snapshotOf(`${fixtures}/ship.capture`, 0);
  const states = ['QUANTUM_TRAVEL_STATE_OFF', 'QUANTUM_TRAVEL_STATE_ALIGNING', 'QUANTUM_TRAVEL_STATE_TRAVELING', 'QUANTUM_TRAVEL_STATE_TRAVELING', 'QUANTUM_TRAVEL_STATE_IDLE'];
  for (const state of states) accum.observe(withValues(ship, { qt_state: state }), 1000);
  const summary = accum.finish(1_700_000_005_000, 1_700_000_000_000);
  assert.strictEqual(summary.qtSeconds, 2);
  assert.strictEqual(summary.qtJumps, 1);
  // A run still in travel has not jumped yet, so it counts no jump.
  const mid = new SessionAccumulator(model);
  mid.observe(withValues(ship, { qt_state: 'QUANTUM_TRAVEL_STATE_TRAVELING' }), 1000);
  assert.strictEqual(mid.finish(1_700_000_001_000, 1_700_000_000_000).qtJumps, 0);
});

test('events become event rows, and only the kinds the table names', async () => {
  const sink = sinkFor([{ match: /INSERT IGNORE INTO `event`/, header: header(0, 1) }]);
  const db = writer(sink);
  await db.open();
  await db.openSession(1_700_000_000_000);
  const ship = snapshotOf(`${fixtures}/ship.capture`, 0);
  const withEvents: Snapshot = { ...ship, events: [{ type: 'ACTOR_DEAD', at: 1_700_000_000_500 }, { type: 'NOT_A_KIND', at: 1_700_000_000_600 }] };
  db.record(at(withEvents, 1_700_000_000_000));
  await db.flush();
  const inserts = asked(sink, 'INSERT IGNORE INTO `event`');
  assert.strictEqual(inserts.length, 1);
  // One row is four cells, and the kind the table does not name is dropped.
  assert.strictEqual(inserts[0].values.length, 4);
  assert.strictEqual(EVENT_KIND.ACTOR_DEAD, 'death');
});

test('a trend is bucketed oldest-first with the mean of each bucket', async () => {
  const now = Date.now();
  const rows: RowDataPacket[] = [];
  for (let n = 0; n < 6; n += 1) rows.push({ ts_ms: now - 5500 + n * 1000, hull: n } as RowDataPacket);
  const db = writer(sinkFor([{ match: /SELECT ts_ms/, rows }]));
  await db.open();
  const series: TrendSeries = await db.series('hull', 6, 3);
  assert.strictEqual(series.column, 'hull');
  assert.strictEqual(series.ts.length, 3);
  assert.deepEqual(series.value, [0.5, 2.5, 4.5]);
  // A column that is not a trendable one is refused rather than answered with an empty chart.
  await assert.rejects(db.series('nope', 6, 3), /not a trendable column/);
});

test('the session card and the window summary read the table without inventing rows', async () => {
  const open: RowDataPacket = { id: 1, started_at: 1, ended_at: null, duration_s: null, distance_travelled_m: null, qt_jumps: null, qt_seconds: null, credits_delta: null, deaths: null, revives: null, max_g: null, max_speed_kmh: null, min_hull: null, end_hull: null, ship_name: null, systems_visited: null } as RowDataPacket;
  const closed: RowDataPacket = { id: 2, started_at: 2, ended_at: 9, duration_s: 8, distance_travelled_m: 1600, qt_jumps: 2, qt_seconds: 4, credits_delta: 250, deaths: 1, revives: 1, max_g: 5, max_speed_kmh: 720, min_hull: 40, end_hull: 100, ship_name: '325A', systems_visited: 'Orison,Hammond' } as RowDataPacket;
  const db = writer(sinkFor([
    { match: /FROM `session` ORDER BY/, rows: [closed, open] },
    { match: /FROM `session` WHERE/, rows: [open, closed] },
  ]));
  await db.open();
  const sessions = await db.sessions(5);
  assert.strictEqual(sessions.length, 2);
  assert.strictEqual(sessions[0].id, 2);
  assert.strictEqual(sessions[0].shipName, '325A');
  assert.strictEqual(sessions[0].systemsVisited, 'Orison,Hammond');
  // An open session has no totals yet: nulls stay null rather than becoming zeros.
  assert.strictEqual(sessions[1].endedAt, null);
  assert.strictEqual(sessions[1].durationS, 0);
  assert.strictEqual(sessions[1].maxG, null);
  const summary: WindowSummary | null = await db.summary(60);
  if (summary === null) throw new Error('two sessions inside the window produced no summary');
  assert.strictEqual(summary.sessions, 2);
  assert.strictEqual(summary.distanceM, 1600);
  assert.strictEqual(summary.creditsDelta, 250);
  assert.strictEqual(summary.maxSpeedKmh, 720);
  assert.strictEqual(summary.maxG, 5);
  // An empty window is no summary at all, which is what the console prints as "no data".
  const empty = writer(sinkFor([{ match: /FROM `session` WHERE/, rows: [] }]));
  await empty.open();
  assert.strictEqual(await empty.summary(60), null);
});

test('retention is explicit: rows older than the window are deleted at boot, and never when it is off', async () => {
  const onSink = sinkFor();
  const on = writer(onSink);
  await on.open();
  // Children before parents, so a log row never points at a session this prune just deleted.
  assert.deepEqual(asked(onSink, 'DELETE FROM').map((entry) => entry.sql.replace(/ WHERE.*/, '')), [
    'DELETE FROM log_damage',
    'DELETE FROM log_record',
    'DELETE FROM log_session',
    'DELETE FROM snapshot',
    'DELETE FROM event',
  ]);
  const offSink = sinkFor();
  const off = writer(offSink, { ...baseOptions, pruneDays: 0 });
  await off.open();
  assert.strictEqual(asked(offSink, 'DELETE FROM').length, 0);
});
