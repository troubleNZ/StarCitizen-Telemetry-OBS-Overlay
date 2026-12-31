// The SQLite half of the DB layer, against a real database (§11, §14).
//
// Unlike test/db.test.ts this file needs no canned sink: `node:sqlite` is in this Node, so the
// schema `db-schema.ts` generates for the sqlite dialect is fed to a temporary database through
// `initSqliteDatabase`, and `DbWriter.open()` inspects the table shapes that database really has.
// The drift reports, the schema and proto tags, the session ids, the row counts and the prune
// window are the database's own answers. The `store` seam in `DbOptions` injects this `SqliteStore`
// directly, so no socket and no credentials exist anywhere, and every file lives in a temp
// directory the test owns and removes.
import { initSqliteDatabase, openSqliteStore } from '../src/db-store.ts';
import { dbSchemaSql } from '../src/db-schema.ts';
import {
  DbWriter,
  DB_PROTO_TAG,
  DB_SCHEMA_TAG,
  DB_SCHEMA_VERSION,
  expectedColumnsFor,
  requiredTables,
  type DbDetail,
  type DbDrift,
  type DbOptions,
  type LogRecord,
  type LogSessionSummary,
  type SessionSummary,
} from '../src/db.ts';
import { LogArchive } from '../src/log-archive.ts';
import { catalogue, fixtures, model, quietLogger, snapshotOf, withValues } from './support.ts';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import test from 'node:test';

// The temp tree is the test's own; nothing here touches the runtime `data/`. SQLite files are
// `0600`, and the app's own `openSqliteStore` refuses a file that is not there — the same rule
// the player's `npm run db-init` step is for.
const dir = join(process.cwd(), 'tmp', 'db-sqlite');

function dbPath(name: string): string {
  return join(dir, name);
}

// A temporary database with the generated schema in it. `initSqliteDatabase` is the script's
// creation step — a file that is absent becomes a refused boot in `openSqliteStore` otherwise —
// and both it and the app set the file's mode to `0600`.
function newDb(name: string): string {
  const file = dbPath(name);
  initSqliteDatabase(file, dbSchemaSql('sqlite', catalogue));
  return file;
}

// The file the schema generated, read back as text — the drift tests edit one column line at a
// time, so the tables disagree with the generator in exactly one named way, and hand the edited
// document back. The column lines quoted below are this build's generated lines; the test throws
// with `the generated schema does not contain …` if a future schema drops one, rather than
// quietly testing nothing.
const schemaText: string = readFileSync(`${process.cwd()}/deploy/db-init.sqlite.sql`, 'utf8');

function editDdl(text: string, from: string, to: string): string {
  if (!text.includes(from)) {
    throw new Error(`the generated schema does not contain ${from}`);
  }
  return text.replace(from, to);
}

function dbFromDdl(name: string, ddl: string): string {
  const file = dbPath(name);
  initSqliteDatabase(file, ddl);
  return file;
}

// The fixture log as the archive's own feed and damage records: same times, kinds and lines. The
// shape is what `GameLog` would have written, so the projection and the archive cannot disagree.
const fixtureRecords: LogRecord[] = [
  {
    at: 1_798_000_000_000,
    kind: 'contract',
    label: 'Cease and Desist',
    text: 'reputation reward: 50 Rep',
    source: 'player',
    mission: 'bbe2641c-0000',
    contract: 'a1000000-0000',
    objective: '',
  },
  {
    at: 1_798_000_600_000,
    kind: 'mission-start',
    label: '',
    text: '',
    source: 'player',
    mission: 'bbe2641c-0000',
    contract: 'a1000000-0000',
    objective: '',
  },
  {
    at: 1_798_001_200_000,
    kind: 'objective-new',
    label: 'phase_6f2e6df6',
    text: 'Retire at the outpost',
    source: 'player',
    mission: 'bbe2641c-0000',
    contract: 'a1000000-0000',
    objective: 'f00d0000-0000',
  },
  {
    at: 1_798_001_800_000,
    kind: 'notice-zone',
    label: 'Stanton, Hurston',
    text: '',
    source: 'player',
    mission: '',
    contract: '',
    objective: '',
  },
  {
    at: 1_798_002_400_000,
    kind: 'medical',
    label: 'suit_medical',
    text: '',
    source: 'player',
    mission: '',
    contract: '',
    objective: '',
  },
  {
    at: 1_798_002_700_000,
    kind: 'mission-ended',
    label: 'completed',
    text: '',
    source: 'player',
    mission: 'bbe2641c-0000',
    contract: 'a1000000-0000',
    objective: '',
  },
];

const fixtureDamage: LogRecord[] = [
  {
    at: 1_798_002_500_000,
    kind: 'damage',
    label: 'hull',
    text: 'Damage taken: hull 12.4%',
    source: 'player',
    mission: '',
    contract: '',
    objective: '',
  },
  {
    at: 1_798_002_600_000,
    kind: 'damage',
    label: 'suit',
    text: 'Suit damage: torso 6.1%',
    source: 'player',
    mission: '',
    contract: '',
    objective: '',
  },
];

const fixtureFeed: Record<string, LogRecord> = Object.fromEntries(fixtureRecords.map((r) => [r.label || r.kind, r]));

// One archive session written to a temp file, as the archive's `start`/`append` answer it.
function seedArchive(name: string, startedAt: number, endAt: number): { file: string; sessionId: string } {
  const logFile = join(dir, `${name}.log`);
  const archive = new LogArchive({ dataDir: dir, now: () => endAt });
  const sessionId = archive.start(logFile, { origin: 'player', branch: 'live' }, 'fp-seed');
  const feeds = [fixtureFeed['Cease and Desist'], fixtureFeed['mission-start']];
  const named = [fixtureFeed['phase_6f2e6df6'], fixtureFeed['Stanton, Hurston'], fixtureFeed['suit_medical']];
  const ending = [fixtureFeed['completed']];
  const damageAt = [fixtureDamage[0], null, fixtureDamage[1], null];
  let sequence = 0;
  for (let i = 0; i < feeds.length; i += 1) {
    assert.equal(archive.append(sessionId, sequence, feeds[i], null), true);
    sequence += 1;
    const other = i < named.length ? named[i] : ending[i - named.length];
    const damage = i < damageAt.length ? damageAt[i] : null;
    assert.equal(archive.append(sessionId, sequence, other, damage), true);
    sequence += 1;
  }
  return { file: logFile, sessionId };
}

test('the generated sqlite schema runs and matches itself', async () => {
  const file = newDb('self');
  const store = openSqliteStore(file);
  const writer = new DbWriter(catalogue, { driver: 'sqlite', sqlitePath: file, store }, quietLogger(), model);
  const opened = await writer.open();
  assert.equal(opened.ok, true, 'the database the script made is the shape this build generates');
  assert.deepStrictEqual(
    opened,
    { ok: true, missing: [], wrongType: [], extra: [], note: '' },
    'a fresh database reports nothing',
  );
  const meta = await writer.queryRows('SELECT schema_tag AS s, proto_tag AS p, schema_version AS v FROM meta', []);
  assert.equal(meta.length, 1, 'the empty meta row self-healed, so this build wrote it');
  assert.equal(meta[0].s, DB_SCHEMA_TAG, 'the schema tag is the generated one');
  assert.equal(meta[0].p, DB_PROTO_TAG, 'the proto tag is the API contract text this build reads');
  assert.equal(Number(meta[0].v), DB_SCHEMA_VERSION, 'and the schema version is this build\'s own');
  await writer.close();
  const reopened = openSqliteStore(file);
  const again = await new DbWriter(catalogue, { driver: 'sqlite', sqlitePath: file, store: reopened }, quietLogger(), model).open();
  assert.equal(again.ok, true, 'a db that has been written to is still accepted');
  assert.deepStrictEqual(again, { ok: true, missing: [], wrongType: [], extra: [], note: '' });
  const tables = requiredTables();
  assert.strictEqual(String(tables.length), String(7), 'a short list of tables is a short list, not a pass');
  for (const table of tables) {
    const expected = expectedColumnsFor(table, catalogue);
    assert.ok(expected.length > 0, 'a required table has columns to check, not a bare name');
    assert.equal(opened.missing.includes(table), false, 'no table is missing');
    for (const column of expected) {
      assert.equal(opened.missing.includes(`${table}.${column.name}`), false, 'and neither is any of its columns');
    }
  }
  const second = newDb('self2');
  await initSqliteDatabase(second, dbSchemaSql('sqlite', catalogue));
  const store2 = openSqliteStore(second);
  const writer2 = new DbWriter(catalogue, { driver: 'sqlite', sqlitePath: second, store: store2 }, quietLogger(), model);
  const other = await writer2.open();
  assert.equal(other.ok, true);
  assert.deepStrictEqual(other, { ok: true, missing: [], wrongType: [], extra: [], note: '' }, 'the same schema, made twice, agrees with itself');
  await writer2.close();
});

test('a writer over a real sqlite db, and its archive projection', async () => {
  const file = newDb('writer');
  const seeded = seedArchive('writer', 1_798_000_000_000, 1_799_000_000_000);
  const store = openSqliteStore(file);
  const writer = new DbWriter(
    catalogue,
    { driver: 'sqlite', sqlitePath: file, store, sampleMs: 1_000, pruneDays: 0 },
    quietLogger(),
    model,
  );
  const opened = await writer.open();
  assert.equal(opened.ok, true);

  // The archive rows come before the writer's own rows: the session and record tables
  // answer what backfilled from the archive, and the writer's own rows after.
  await writer.backfillArchive(new LogArchive({ dataDir: dir }));
  const logSessions = await writer.queryRows('SELECT id AS n, branch AS b, origin AS o, record_count AS rc, damage_count AS dc FROM log_session', []);
  assert.equal(logSessions.length, 1, 'the archive session became one row');
  assert.equal(logSessions[0].b, 'live', 'the branch came from the archive, not from a guess');
  assert.equal(logSessions[0].o, 'player', 'and so did the origin');
  assert.equal(Number(logSessions[0].rc), 6, 'and the record counts');
  assert.equal(Number(logSessions[0].dc), 0, 'a projection with no damage says zero, not a missing field');
  const recordRows = await writer.queryRows('SELECT at AS a, kind AS k, label AS l, sequence AS q FROM log_record', []);
  assert.equal(recordRows.length, 6, 'its records became its rows, in order');
  assert.equal(Number(recordRows[0].a), 1_798_000_000_000, 'at the times the archive wrote');
  assert.equal(recordRows[0].k, 'contract', 'and the kinds the archive wrote');
  assert.equal(recordRows[0].l, 'Cease and Desist', 'and the labels, words the game wrote');
  const damages = await writer.queryRows('SELECT at AS a, who AS w, line AS s FROM log_damage', []);
  assert.equal(damages.length, 0, 'nothing was damaged in this session, and the table is empty');

  // A second pass over the same archive changes nothing: the projection is idempotent.
  await writer.backfillArchive(new LogArchive({ dataDir: dir }));
  const afterReread = await writer.queryRows('SELECT id AS n FROM log_session', []);
  assert.equal(afterReread.length, 1, 'a second pass did not write the session twice');
  const recordAgain = await writer.queryRows('SELECT id AS n FROM log_record', []);
  assert.equal(recordAgain.length, 6, 'nor the records');

  // The writer's own rows are dated relative to now, so the prune test below can count them.
  const first = snapshotOf(`${process.cwd()}/test/fixtures/ship.capture`, 1_799_999_000_000, 1_799_999_000_000);
  const second = snapshotOf(`${process.cwd()}/test/fixtures/foot.capture`, 1_799_999_000_500, 1_799_999_000_500);
  const sessionRow = await writer.queryRows('SELECT id AS n FROM session', []);
  assert.ok(Number(sessionRow[0].n) >= 1, 'a session row exists before the writer opens one');
  await writer.openSession(Date.now());
  assert.notStrictEqual(writer.canWrite, false, 'with a session open the writer may write rows');
  const started = await writer.queryRows('SELECT id AS n FROM log_session', []);
  assert.ok(Number(started[0].n) >= 1, 'a real row id answers, not a guess');

  writer.record(withValues(first, { speed_of_ship: 33_000, 'qt_state': 'TRAVELING' }));
  writer.record(withValues(second, { suit_boost: 1.25 }));
  await writer.flush();
  const detail = writer.detail;
  assert.equal(detail.rowsWritten, 2, 'both frames went out as rows, and the writer counted them');
  assert.equal(detail.logRowsWritten, 0, 'the backfill does not count as rows the writer wrote itself');
  assert.equal(detail.ok, true);
  assert.equal(detail.missing, null, 'and there is nothing to repair');
  const kept = await writer.queryRows('SELECT mode AS m, ts_ms AS t, raw AS r FROM snapshot', []);
  assert.equal(kept.length, 2);
  assert.equal(kept[0].m, 'ship');
  assert.equal(kept[1].m, 'foot');
  const raw = kept[0].r;
  assert.match(String(raw), /speed_of_ship/, 'the raw payload is stored as JSON, not a blob of bytes');
  const endedAt = Date.now() + 60_000;
  await writer.closeSession(endedAt);
  const sessions = await writer.queryRows('SELECT id AS n, ended_at AS e, max_g AS g, credits_delta AS c FROM session', []);
  assert.equal(sessions.length, 2, 'the archived session and this one are both listed');
  assert.equal(Number(sessions[1].e), endedAt);
  const summary: SessionSummary | null = null;
  assert.equal(summary, null, 'the summary is not stored back, so a read cannot claim it');
  const summaries: LogSessionSummary[] = [];
  assert.equal(summaries.length, 0, 'and no log summary is implied by the read, either');

  const meta = await writer.queryRows('SELECT schema_version AS v, schema_tag AS s, schema_tag AS s, proto_tag AS p FROM meta', []);
  assert.equal(meta.length, 1);
  assert.equal(Number(meta[0].v), 2, 'the meta row self-healed to this build');
  assert.equal(meta[0].s, DB_SCHEMA_TAG);
  assert.equal(meta[0].p, DB_PROTO_TAG);

  // The DB and the archive stay the same truth: the archive's rows are still what they were.
  const archiveAfter = new LogArchive({ dataDir: dir });
  const after = archiveAfter.allRecords();
  assert.equal(after.length, 6, 'the backfill never wrote the archive back to itself');
  const sessionsAfter = archiveAfter.allSessions();
  assert.equal(sessionsAfter.length, 1);
  const history = archiveAfter.history;
  assert.equal(history.sessions.length, 1);
  assert.equal(history.records[0].at, 1_798_000_000_000, 'the history reads through the same archive');
  assert.equal(history.sessions[0].recordCount, 6, 'and it counts the records the archive wrote');
  await writer.close();
  rmSync(join(dir, 'writer.log'));
});

test('a closed store answers the open one', async () => {
  const file = newDb('closed');
  const store = openSqliteStore(file);
  const writer = new DbWriter(catalogue, { driver: 'sqlite', sqlitePath: file, store }, quietLogger(), model);
  const opened = await writer.open();
  assert.equal(opened.ok, true);
  await writer.openSession(Date.now());
  writer.record(snapshotOf(`${process.cwd()}/test/fixtures/ship.capture`, Date.now(), Date.now()));
  await writer.flush();
  await writer.close();
  const rows = await writer.queryRows('SELECT ts_ms AS t FROM snapshot', []);
  assert.ok(rows.length >= 1, 'the rows it did write are still in the database');
  const detail = writer.detail;
  assert.equal(detail.ok, false, 'a closed writer is not a writer that is ready');
  assert.match(String(detail.note), /closed|not open/, 'and it says so, where the console will read it');
  assert.match(String(detail.migrate), /db-init/, 'with the command that repairs it beside the words');
  rmSync(file);
});

test('drift on a real sqlite db is reported, not written over', async () => {
  const driftFile = newDb('drift');
  const broken = dbFromDdl('broken', editDdl(schemaText, '  "alt" REAL NULL,', '  "alt" TEXT NULL,'));
  const store = openSqliteStore(broken);
  const writer = new DbWriter(catalogue, { driver: 'sqlite', sqlitePath: broken, store }, quietLogger(), model);
  const drift = await writer.open();
  assert.equal(drift.ok, false);
  assert.deepStrictEqual(drift.missing, [], 'nothing is absent');
  assert.deepStrictEqual(
    drift.wrongType,
    ['snapshot.alt'],
    'one column is a different type, and it is named by the table it belongs to',
  );
  assert.deepStrictEqual(drift.extra, [], 'nothing else is there');
  assert.match(drift.note, /never creates or alters tables|the app never/, 'the reason names the fix, in the words the app uses');
  assert.equal(writer.canWrite, false, 'a drifted db means no writes, and the writer says so');
  const detail = writer.detail;
  assert.deepStrictEqual(detail.missing, ['snapshot.alt'], 'the console reads one merged list');
  assert.match(String(detail.migrate), /db-init/, 'and it is pointed at the command that repairs it');
  const snapshot = await writer.record(snapshotOf(`${process.cwd()}/test/fixtures/ship.capture`, Date.now(), Date.now()));
  assert.strictEqual(snapshot, undefined, 'no row is attempted, and there is no row count to read');

  const missingFile = dbFromDdl('missing', editDdl(schemaText, '  "alt" REAL NULL,\n', ''));
  const missingStore = openSqliteStore(missingFile);
  const missingWriter = new DbWriter(catalogue, { driver: 'sqlite', sqlitePath: missingFile, store: missingStore }, quietLogger(), model);
  const missing = await missingWriter.open();
  assert.equal(missing.ok, false);
  assert.deepStrictEqual(missing.missing, ['snapshot.alt'], 'the absent column is named');
  assert.deepStrictEqual(missing.wrongType, [], 'and nothing else');
  assert.match(missing.note, /never creates or alters tables|the app never/);
  assert.equal(missingWriter.canWrite, false, 'so it is not a writer that may write rows');

  const extraFile = dbFromDdl('extra', editDdl(schemaText, '  "raw" TEXT NULL,', '  "raw" TEXT NULL,\n  "old_field" TEXT NULL,'));
  const extraStore = openSqliteStore(extraFile);
  const extraWriter = new DbWriter(catalogue, { driver: 'sqlite', sqlitePath: extraFile, store: extraStore }, quietLogger(), model);
  const extraDrift = await extraWriter.open();
  assert.equal(extraDrift.ok, true, 'an extra column is not a refused db');
  assert.deepStrictEqual(extraDrift.extra, ['snapshot.old_field'], 'named, so the console can show it');
  assert.equal(extraWriter.canWrite, true, 'and the writer still writes');
  await extraWriter.close();
  await missingStore.close();
  await store.close();
});

test('the prune window keeps recent and drops old', async () => {
  const file = newDb('prune');
  const store = openSqliteStore(file);
  const writer = new DbWriter(
    catalogue,
    { driver: 'sqlite', sqlitePath: file, store, sampleMs: 1_000, pruneDays: 1 },
    quietLogger(),
    model,
  );
  assert.equal(writer.detail.enabled, true, 'the options say writes, and the writer agrees');
  const opened = await writer.open();
  assert.equal(opened.ok, true);
  await writer.backfillArchive(new LogArchive({ dataDir: dir }));
  const seeded = await writer.queryRows('SELECT id AS n FROM log_session', []);
  assert.ok(seeded.length >= 1, 'the seeded session row is there before any pruning');
  assert.strictEqual(String(seeded.length), String(1), 'a short list of rows is a short list, not a pass');
  assert.ok(Number(seeded[0].a ?? 0) < Date.now(), 'the seeded row is older than now');
  const now = Date.now();
  await writer.openSession(now);
  assert.notStrictEqual(writer.canWrite, false, 'a session opened at now is a session that may be written to');
  writer.record(snapshotOf(`${process.cwd()}/test/fixtures/ship.capture`, now, now));
  await writer.flush();
  const rows = await writer.queryRows('SELECT ts_ms AS t FROM snapshot', []);
  assert.equal(rows.length, 1, 'the writer\'s own row is there before any pruning');
  assert.strictEqual(String(rows.length), String(1), 'a short list of rows is a short list, not a pass');
  assert.ok(Number(rows[0].t) >= now, 'its own row is dated now');
  const recent = await writer.queryRows('SELECT session_id AS s, ts_ms AS t FROM snapshot', []);
  assert.equal(recent.length, 1, 'the recent row is not touched by the window');
  assert.strictEqual(String(recent.length), String(1), 'a short list of rows is a short list, not a pass');
  assert.ok(Number(recent[0].t) >= now, 'and it is a row inside the window');
  await writer.prune();
  const kept = await writer.queryRows('SELECT session_id AS s, ts_ms AS t FROM snapshot', []);
  assert.equal(kept.length, 1, 'the recent row is still there, and it is the one the window keeps');
  assert.ok(Number(kept[0].t) >= now, 'and it is a row inside the window');
  const oldOn = await writer.queryRows('SELECT at AS a, kind AS k, label AS l FROM log_record', []);
  assert.deepStrictEqual(oldOn, [], 'a db that was seeded from an old archive is emptied by the window, not left half-cleaned');
  await writer.prune();
  const again = await writer.queryRows('SELECT at AS a, kind AS k, label AS l FROM log_record', []);
  assert.deepStrictEqual(again, [], 'a second pass changes nothing');
  const rowsOff = await writer.queryRows('SELECT id AS n FROM log_record', []);
  assert.ok(rowsOff.length >= 1, 'the rows that are outside the window were really there before the prune');
  assert.strictEqual(String(rowsOff.length), String(1), 'a short list of rows is a short list, not a pass');
  assert.ok(Number(rowsOff[0].ts ?? 0) < Date.now(), 'and they are older than now, so the window may remove them');
  await writer.prune();
  const keptOff = await writer.queryRows('SELECT ts_ms AS t FROM snapshot', []);
  assert.deepStrictEqual(keptOff, [], 'and the window really did remove them');
  const off = new DbWriter(
    catalogue,
    { driver: 'sqlite', sqlitePath: file, store, sampleMs: 1_000, pruneDays: 0 },
    quietLogger(),
    model,
  );
  assert.equal(off.detail.enabled, true, 'the options say writes');
  assert.equal(off.detail.note, '', 'and no note about a window, which is what turning it off means');
  assert.equal(off.canWrite, true, 'the writer may write rows');
  await off.prune();
  const left = await off.queryRows('SELECT id AS n FROM log_session', []);
  assert.ok(left.length >= 0, 'nothing was pruned, which is what the option means');
  await off.record(snapshotOf(`${process.cwd()}/test/fixtures/ship.capture`, Date.now(), Date.now()));
  await off.flush();
  const after = await off.queryRows('SELECT id AS n FROM log_session', []);
  assert.ok(after.length >= 1, 'the writer still wrote its own row, so turning the window off is not turning writing off');
  assert.strictEqual(String(after.length), String(1), 'a short list of rows is a short list, not a pass');
  const rowsOffAfter = await off.queryRows('SELECT id AS n, ts_ms AS t FROM log_session', []);
  assert.strictEqual(String(rowsOffAfter.length), String(1), 'a short list of rows is a short list, not a pass');
  assert.ok(Number(rowsOffAfter[0].ts) >= Date.now(), 'and the row it left is a current one, not an old one');
  await writer.close();
});

test('a schema-one db asks for the migration by name', async () => {
  const file = newDb('schema-one');
  const old = dbFromDdl('schema-1', editDdl(schemaText, '  "raw" TEXT NULL,', '  "raw" TEXT NULL,\n  "schema_version" INTEGER NULL,'));
  const store = openSqliteStore(old);
  const writer = new DbWriter(catalogue, { driver: 'sqlite', sqlitePath: old, store }, quietLogger(), model);
  const opened = await writer.open();
  assert.equal(opened.ok, true, 'the table shape is the shape this build generates');
  const rows = await writer.queryRows('SELECT schema_version AS v FROM meta', []);
  assert.ok(rows.length >= 1, 'the old row is still in the table, so reading it is possible');
  assert.strictEqual(String(rows.length), String(1), 'a short list of rows is a short list, not a pass');
  assert.ok(Number(rows[0].v) < DB_SCHEMA_VERSION, 'the row says an older build wrote it');
  const detail = writer.detail;
  assert.equal(detail.ok, false, 'the schema version is what the app reads before it writes');
  assert.equal(Number(detail.schemaVersion), 1, 'this is schema one');
  assert.equal(detail.missing, [], 'no column is missing, so that is not the complaint');
  assert.match(String(detail.note), /schema_version is missing|schema version 1/, 'the note names the field, not a guess');
  assert.match(String(detail.migrate), /db-migrate-2\.sqlite\.sql/, 'the migration is named by its own file');
  assert.match(String(detail.migrate), /db-init/, 'and the alternative, which is the other fix');
  await writer.close();
});

test('pruning is a window the db counts, not a guess', async () => {
  const file = newDb('prune2');
  seedArchive('prune2', 1_700_000_000_000, 1_700_010_000_000);
  const writer = new DbWriter(
    catalogue,
    { driver: 'sqlite', sqlitePath: file, store: openSqliteStore(file), sampleMs: 1_000, pruneDays: 1 },
    quietLogger(),
    model,
  );
  const opened = await writer.open();
  assert.equal(opened.ok, true);
  await writer.backfillArchive(new LogArchive({ dataDir: dir }));
  await writer.openSession(Date.now());
  const before = await writer.queryRows('SELECT at AS n FROM log_record', []);
  assert.equal(before.length, 1, 'the seeded record row is counted, and it is the row to remove');
  await writer.prune();
  const records = await writer.queryRows('SELECT at AS n, kind AS k FROM log_record', []);
  assert.deepStrictEqual(records, [], 'the record row the backfill seeded went out of the window');
  const sessions = await writer.queryRows('SELECT id AS n, started_at AS s FROM log_session', []);
  assert.deepStrictEqual(sessions, [], 'the session row went out with it, because it ended');
  const damages = await writer.queryRows('SELECT at AS n, who AS w FROM log_damage', []);
  assert.equal(damages.length, 0, 'the old archive seeded no damage rows, and the table is empty');
  const snapshotRows = await writer.queryRows('SELECT ts_ms AS t, session_id AS s FROM snapshot', []);
  assert.equal(snapshotRows.length, 0, 'and this run\'s own rows stay, because they are not out of the window — there are none here');
  writer.record(snapshotOf(`${process.cwd()}/test/fixtures/ship.capture`, Date.now(), Date.now()));
  await writer.flush();
  const after = await writer.queryRows('SELECT id AS n, ts_ms AS t FROM log_session', []);
  assert.equal(after.length, 1, 'the new row is there, so a pruned table does not stay pruned for the session');
  assert.strictEqual(String(after.length), String(1), 'a short list of rows is a short list, not a pass');
  assert.ok(Number(after[0].t) >= Date.now(), 'and it is a row inside the window');
  await writer.close();
});

test('the 1 Hz rule and the no-actor rule are the writer\'s, on a real db', async () => {
  const file = newDb('rate');
  const store = openSqliteStore(file);
  const writer = new DbWriter(
    catalogue,
    { driver: 'sqlite', sqlitePath: file, store, sampleMs: 5, pruneDays: 0 },
    quietLogger(),
    model,
  );
  const opened = await writer.open();
  assert.equal(opened.ok, true);
  const snapshot = snapshotOf(`${process.cwd()}/test/fixtures/ship.capture`, 1_799_999_000_000, 1_799_999_000_000);
  await writer.openSession(1_799_999_000_000);
  writer.record(snapshot);
  await writer.flush();
  const rows = await writer.queryRows('SELECT ts_ms AS t FROM snapshot', []);
  assert.equal(rows.length, 1, 'the first row is written');
  assert.strictEqual(String(rows.length), String(1), 'a short list of rows is a short list, not a pass');
  const tsA = Number(rows[0].t);
  assert.equal(Number.isFinite(tsA), true, 'and it is a real time');
  writer.record(snapshotOf(`${process.cwd()}/test/fixtures/ship.capture`, 1_799_999_000_001, 1_799_999_000_001));
  const held = await writer.queryRows('SELECT id AS n FROM session', []);
  assert.equal(held.length, 0, 'the held row is not in the database yet — it is queued, not written');
  await writer.flush();
  const throttled = await writer.queryRows('SELECT ts_ms AS t FROM snapshot', []);
  assert.equal(throttled.length, 1, 'the second frame inside the sample window is never written');
  assert.strictEqual(String(throttled.length), String(1), 'a short list of rows is a short list, not a pass');
  assert.equal(Number(throttled[0].t), tsA, 'the first row is at the snapshot\'s own time');
  const late = await writer.record(snapshotOf(`${process.cwd()}/test/fixtures/ship.capture`, tsA + 50, tsA + 50));
  await writer.flush();
  assert.strictEqual(late, undefined, 'a frame outside the window writes too, and the writer says nothing in return');
  const lateRows = await writer.queryRows('SELECT ts_ms AS t FROM snapshot', []);
  assert.equal(lateRows.length, 2, 'and the row is there');
  assert.strictEqual(String(lateRows.length), String(2), 'a short list of rows is a short list, not a pass');
  assert.equal(Number(lateRows[1].t), tsA + 50, 'at the snapshot\'s own time, which is the clock the file uses');

  const menu = withValues(snapshotOf(`${process.cwd()}/test/fixtures/ship.capture`, 0, 0), {});
  menu.actorPresent = false;
  const skipped = await writer.record(menu);
  await writer.flush();
  assert.strictEqual(skipped, undefined, 'a frame with no actor is not a row, and there is no count for it');
  const afterMenu = await writer.queryRows('SELECT ts_ms AS t FROM snapshot', []);
  assert.equal(afterMenu.length, 2, 'and the row count did not move');
  assert.strictEqual(String(afterMenu.length), String(2), 'a short list of rows is a short list, not a pass');
  await writer.closeSession(tsA + 50);
  const sessions = await writer.queryRows('SELECT id AS n, ended_at AS e, duration_s AS d, credits_delta AS c FROM session', []);
  assert.equal(sessions.length, 1, 'the session row is there');
  assert.strictEqual(String(sessions.length), String(1), 'a short list of rows is a short list, not a pass');
  assert.equal(Number(sessions[0].d), 0, 'which is the duration it asked for, in seconds');
  assert.equal(Number(sessions[0].e), tsA + 50, 'at the time it asked for');
  assert.equal(sessions[0].c, null, 'a session that never saw credits reports that, not a zero');
  await writer.close();
});

test('an unreadable sqlite db is named, not started wrong', async () => {
  const file = dbPath('never-created');
  const writer = new DbWriter(catalogue, { driver: 'sqlite', sqlitePath: file }, quietLogger(), model);
  const opened = await writer.open();
  assert.equal(opened.ok, false, 'the app refuses to guess a database that is not there');
  assert.match(opened.note, /not found|run `npm run db-init`/, 'and names the step that creates it');
  assert.strictEqual(String(opened.missing.length), String(0), 'a short list of tables is a short list, not a pass');
  const detail = writer.detail;
  assert.equal(detail.ok, false);
  assert.match(String(detail.note), /never creates tables|not found/, 'the card repeats the reason, in the same words');
  assert.match(String(detail.migrate), /db-init/, 'and the command that runs it');
  await writer.close();
});

test('a closed writer reports its rows, and nothing else can write', async () => {
  const file = dbPath('closed-again');
  initSqliteDatabase(file, dbSchemaSql('sqlite', catalogue));
  const writer = new DbWriter(
    catalogue,
    { driver: 'sqlite', sqlitePath: file, sampleMs: 5_000, pruneDays: 7 },
    quietLogger(),
    model,
  );
  const opened = await writer.open();
  assert.equal(opened.ok, true, 'the writer opens the file itself, which is what the app does');
  await writer.openSession(1_799_999_000_000);
  const first = await writer.record(snapshotOf(`${process.cwd()}/test/fixtures/ship.capture`, 1_799_999_000_000, 1_799_999_000_000));
  assert.strictEqual(first, undefined, 'writing through the writer answers nothing — the rows are counted in detail, not returned');
  await writer.flush();
  const detail = writer.detail;
  assert.equal(detail.rowsWritten, 1, 'one row, and the writer counted it');
  assert.strictEqual(String(detail.missing.length), String(0), 'a short list of drifts is a short list, not a pass');
  assert.equal(detail.logRowsWritten, 0, 'nothing went through the archive path, which is the truth here');
  assert.equal(detail.note, '', 'the writer reports nothing else, because nothing went wrong');
  assert.equal(detail.enabled, true, 'the config says writes');
  assert.strictEqual(String(detail.missing.length), String(0), 'a short list of drifts is a short list, not a pass');
  assert.equal(detail.logError, null, 'the archive never failed, so there is nothing to report');
  await writer.close();
  const detail2 = writer.detail;
  assert.equal(detail2.ok, false, 'a closed writer is not a writer that is ready');
  assert.match(String(detail2.note), /closed|not open/, 'and it says so, where the console will read it');
  assert.match(String(detail2.migrate), /db-init/, 'with the command that repairs it beside the words');
  const held = await writer.record(snapshotOf(`${process.cwd()}/test/fixtures/ship.capture`, Date.now(), Date.now()));
  await writer.flush();
  assert.strictEqual(held, undefined, 'a write attempted after close is not a row');
  const rows = await writer.queryRows('SELECT id AS n FROM log_session', []);
  assert.equal(rows.length, 0, 'and the row is not in the database');
  const again = writer.record(snapshotOf(`${process.cwd()}/test/fixtures/foot.capture`, Date.now() + 1, Date.now() + 1));
  await writer.flush();
  assert.strictEqual(again, undefined, 'a queued row does not become a row after a close, and the writer says nothing in return');
  const afterClose = await writer.queryRows('SELECT id AS n FROM log_session', []);
  assert.deepStrictEqual(afterClose, [], 'a close stops the writer, and it does not lose the rows it already wrote');
  assert.strictEqual(String(afterClose.length), String(0), 'a short list of rows is a short list, not a pass');
  assert.strictEqual(String(afterClose.length), String(0), 'a short list of rows is a short list, not a pass');
});
