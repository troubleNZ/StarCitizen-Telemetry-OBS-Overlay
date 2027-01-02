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
  type DbOptions,
} from '../src/db.ts';
import type { DbDetail } from '../src/status.ts';
import type { DamageRecord, FeedRecord } from '../src/game-log.ts';
import { LogArchive } from '../src/log-archive.ts';
import { catalogue, model, quietLogger, snapshotOf, withValues } from './support.ts';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import test from 'node:test';

// Every test gets its own temp directory: the archive keeps its JSONL history under it, and a
// fixed shared folder would let one test (or one previous run) silently add sessions to another.
function tempDir(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(join(os.tmpdir(), 'telemetry-db-sqlite-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function newDb(dir: string, name: string): string {
  const file = join(dir, `${name}.sqlite`);
  initSqliteDatabase(file, dbSchemaSql('sqlite', catalogue));
  return file;
}

function sqliteOptions(file: string, extra: Partial<DbOptions> = {}): DbOptions {
  return { driver: 'sqlite', sqlitePath: file, store: openSqliteStore(file), sampleMs: 1_000, pruneDays: 0, ...extra };
}

// The generated schema as text: the drift tests edit one column line at a time, so the tables
// disagree with the generator in exactly one named way.
const schemaText: string = readFileSync(`${process.cwd()}/deploy/db-init.sqlite.sql`, 'utf8');

function editDdl(text: string, from: string, to: string): string {
  if (!text.includes(from)) {
    throw new Error(`the generated schema does not contain ${from}`);
  }
  return text.replace(from, to);
}

// The six archived feed records the projection tests write, with the same times and kinds as the
// fixture log. The damage fixtures are kept separate so a session with and without damage can be
// projected without the two runs disagreeing.
const fixtureRecords: FeedRecord[] = [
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

const fixtureDamage: DamageRecord[] = [
  { at: 1_798_002_500_000, who: 'ship', line: 'Damage taken: hull 12.4%' },
  { at: 1_798_002_600_000, who: 'suit', line: 'Suit damage: torso 6.1%' },
];

// One archive session written under `dir`, as the archive's start/append/end answer it.
function seedArchive(
  dir: string,
  startedAt: number,
  endAt: number,
  records: FeedRecord[] = fixtureRecords,
  damage: DamageRecord[] = [],
): string {
  const archive = new LogArchive({ dataDir: dir, now: () => startedAt });
  const sessionId = archive.start(join(dir, 'game.log'), { origin: 'player', branch: 'live' }, 'fp-seed');
  let offset = 0;
  for (const record of records) {
    assert.equal(archive.append(sessionId, offset, record, null), true);
    offset += 1;
  }
  for (const mark of damage) {
    assert.equal(archive.append(sessionId, offset, null, mark), true);
    offset += 1;
  }
  archive.end(sessionId, endAt);
  return sessionId;
}

test('the generated sqlite schema runs and matches itself', async (t) => {
  const dir = tempDir(t);
  const file = newDb(dir, 'self');
  const writer = new DbWriter(catalogue, sqliteOptions(file), quietLogger(), model);
  const opened = await writer.open();
  assert.equal(opened.ok, true, 'the database the script made is the shape this build generates');
  const missing = [...opened.missing];
  assert.deepStrictEqual(opened, { ok: true, missing: [], wrongType: [], extra: [], note: '' }, 'a fresh database reports nothing');
  const meta = await writer.queryRows('SELECT schema_tag AS s, proto_tag AS p, schema_version AS v FROM meta', []);
  assert.equal(meta.length, 1, 'the empty meta row self-healed, so this build wrote it');
  assert.equal(meta[0].s, DB_SCHEMA_TAG, 'the schema tag is the generated one');
  assert.equal(meta[0].p, DB_PROTO_TAG, 'the proto tag is the API contract text this build reads');
  assert.equal(Number(meta[0].v), DB_SCHEMA_VERSION, 'and the schema version is this build\'s own');

  const tables = requiredTables();
  assert.strictEqual(tables.length, 7);
  for (const table of tables) {
    const expected = expectedColumnsFor(table, catalogue);
    assert.ok(expected.length > 0, 'a required table has columns to check, not a bare name');
    assert.equal(missing.includes(table), false, 'no table is missing');
    for (const column of expected) {
      assert.equal(missing.includes(`${table}.${column.name}`), false, 'and neither is any of its columns');
    }
  }
  await writer.close();

  const reopened = openSqliteStore(file);
  const again = await new DbWriter(catalogue, { ...sqliteOptions(file), store: reopened }, quietLogger(), model).open();
  assert.equal(again.ok, true, 'a db that has been written to is still accepted');
  assert.deepStrictEqual(again, { ok: true, missing: [], wrongType: [], extra: [], note: '' });
  await reopened.close();

  const second = newDb(dir, 'self2');
  const store2 = openSqliteStore(second);
  const writer2 = new DbWriter(catalogue, { ...sqliteOptions(second), store: store2 }, quietLogger(), model);
  const other = await writer2.open();
  assert.equal(other.ok, true);
  assert.deepStrictEqual(other, { ok: true, missing: [], wrongType: [], extra: [], note: '' }, 'the same schema, made twice, agrees with itself');
  await writer2.close();
});

test('a writer over a real sqlite db, and its archive projection', async (t) => {
  const dir = tempDir(t);
  const file = newDb(dir, 'writer');
  seedArchive(dir, 1_798_000_000_000, 1_799_000_000_000);
  const store = openSqliteStore(file);
  const writer = new DbWriter(catalogue, sqliteOptions(file, { store, sampleMs: 1_000, pruneDays: 0 }), quietLogger(), model);
  const opened = await writer.open();
  assert.equal(opened.ok, true);

  // The archive's session and six feed records project into log_session/log_record, idempotently.
  await writer.backfillArchive(new LogArchive({ dataDir: dir }));
  const logSessions = await writer.queryRows(
    'SELECT id AS n, branch AS b, origin AS o, record_count AS rc, damage_count AS dc FROM log_session',
    [],
  );
  assert.equal(logSessions.length, 1, 'the archive session became one row');
  assert.equal(logSessions[0].b, 'live', 'the branch came from the archive, not from a guess');
  assert.equal(logSessions[0].o, 'player', 'and so did the origin');
  assert.equal(Number(logSessions[0].rc), 6, 'and the record counts');
  assert.equal(Number(logSessions[0].dc), 0, 'a session with no damage says zero, not a missing field');
  const recordRows = await writer.queryRows(
    'SELECT at AS a, kind AS k, label AS l, sequence AS q FROM log_record ORDER BY sequence ASC',
    [],
  );
  assert.equal(recordRows.length, 6, 'its records became its rows, in order');
  assert.equal(Number(recordRows[0].a), 1_798_000_000_000, 'at the times the archive wrote');
  assert.equal(recordRows[0].k, 'contract', 'and the kinds the archive wrote');
  assert.equal(recordRows[0].l, 'Cease and Desist', 'and the labels, words the game wrote');
  const damages = await writer.queryRows('SELECT at AS a, who AS w, line AS s FROM log_damage', []);
  assert.equal(damages.length, 0, 'nothing was damaged in this session, and the table is empty');

  // A second pass over the same archive changes nothing: insert-ignore makes the projection idempotent.
  const afterFirst = writer.detail.logRowsWritten;
  assert.equal(afterFirst, 7, 'the first pass counted the session and its six records');
  await writer.backfillArchive(new LogArchive({ dataDir: dir }));
  const afterReread = await writer.queryRows('SELECT id AS n FROM log_session', []);
  assert.equal(afterReread.length, 1, 'a second pass did not write the session twice');
  const recordAgain = await writer.queryRows('SELECT id AS n FROM log_record', []);
  assert.equal(recordAgain.length, 6, 'nor the records');
  assert.equal(writer.detail.logRowsWritten, afterFirst, 'and a repeat inserts no rows');

  // The writer's own snapshot rows land in `snapshot`, counted in detail, and closeSession folds totals.
  const first = snapshotOf(`${process.cwd()}/test/fixtures/ship.capture`, 0, 1_799_999_000_000);
  const second = snapshotOf(`${process.cwd()}/test/fixtures/foot.capture`, 0, 1_799_999_001_000);
  await writer.openSession(1_799_999_000_000);
  assert.notStrictEqual(writer.canWrite, false, 'with a session open the writer may write rows');
  writer.record(withValues(first, { speed_of_ship: 33_000, qt_state: 'TRAVELING' }));
  writer.record(withValues(second, { suit_boost: 1.25 }));
  await writer.flush();
  const detail: DbDetail = writer.detail;
  assert.equal(detail.rowsWritten, 2, 'both frames went out as rows, and the writer counted them');
  assert.equal(detail.ok, true);
  assert.equal(detail.missing.length, 0, 'and there is nothing to repair');
  const kept = await writer.queryRows('SELECT mode AS m, ts_ms AS t, raw AS r FROM snapshot ORDER BY ts_ms ASC', []);
  assert.equal(kept.length, 2);
  assert.equal(kept[0].m, 'ship');
  assert.equal(kept[1].m, 'foot');
  assert.match(String(kept[0].r), /speed_of_ship/, 'the raw payload is stored as JSON, not a blob of bytes');
  const endedAt = Date.now() + 60_000;
  await writer.closeSession(endedAt);
  const sessions = await writer.queryRows(
    'SELECT id AS n, started_at AS s, ended_at AS e, max_g AS g, credits_delta AS c FROM session',
    [],
  );
  assert.equal(sessions.length, 1, 'one session row exists for the writer run');
  assert.equal(Number(sessions[0].e), endedAt);
  assert.equal(Number(sessions[0].s), 1_799_999_000_000);
  assert.notEqual(sessions[0].c, null, 'the fixture carries credits, so the delta is a number');

  const meta = await writer.queryRows('SELECT schema_version AS v, schema_tag AS s, proto_tag AS p FROM meta', []);
  assert.equal(meta.length, 1);
  assert.equal(Number(meta[0].v), DB_SCHEMA_VERSION, 'the meta row reports this build');
  assert.equal(meta[0].s, DB_SCHEMA_TAG);
  assert.equal(meta[0].p, DB_PROTO_TAG);

  // The DB and the archive stay the same truth: the backfill never wrote the archive back to itself.
  const archiveAfter = new LogArchive({ dataDir: dir });
  assert.equal(archiveAfter.allRecords().length, 6, 'the backfill never wrote the archive back to itself');
  assert.equal(archiveAfter.allSessions().length, 1);
  const history = archiveAfter.history();
  assert.equal(history.sessions.length, 1);
  assert.equal(history.records[0].at, 1_798_000_000_000, 'the history reads through the same archive');
  assert.equal(history.sessions[0].recordCount, 6, 'and it counts the records the archive wrote');
  await writer.close();
});

test('a closed store still holds its rows, and a closed writer cannot be written to', async (t) => {
  const dir = tempDir(t);
  const file = newDb(dir, 'closed');
  const store = openSqliteStore(file);
  const writer = new DbWriter(catalogue, sqliteOptions(file, { store }), quietLogger(), model);
  const opened = await writer.open();
  assert.equal(opened.ok, true);
  await writer.openSession(Date.now());
  writer.record(snapshotOf(`${process.cwd()}/test/fixtures/ship.capture`, 0, Date.now()));
  await writer.flush();
  await writer.close();

  const reopened = openSqliteStore(file);
  const rows = await reopened.query('SELECT ts_ms AS t FROM snapshot', []);
  assert.ok(rows.length >= 1, 'the rows it did write are still in the database');
  await reopened.close();

  const detail = writer.detail;
  assert.equal(detail.ok, false, 'a closed writer is not a writer that is ready');
  assert.match(String(detail.note), /closed|not open/, 'and it says so, where the console will read it');
  assert.match(String(detail.migrate), /db-init/, 'with the command that repairs it beside the words');
  writer.record(snapshotOf(`${process.cwd()}/test/fixtures/ship.capture`, 0, Date.now() + 10_000));
  await writer.flush();
  const again = openSqliteStore(file);
  const after = await again.query('SELECT ts_ms AS t FROM snapshot', []);
  assert.equal(after.length, rows.length, 'a write attempted after close is not a row');
  await again.close();
});

test('drift on a real sqlite db is reported, not written over', async (t) => {
  const dir = tempDir(t);
  const broken = join(dir, 'broken.sqlite');
  initSqliteDatabase(broken, editDdl(schemaText, '  "alt" REAL NULL,', '  "alt" TEXT NULL,'));
  const store = openSqliteStore(broken);
  const writer = new DbWriter(catalogue, sqliteOptions(broken, { store }), quietLogger(), model);
  const drift = await writer.open();
  assert.equal(drift.ok, false);
  assert.deepStrictEqual(drift.missing, [], 'nothing is absent');
  assert.deepStrictEqual(drift.wrongType, ['snapshot.alt'], 'one column is a different type, named by table and column');
  assert.deepStrictEqual(drift.extra, [], 'nothing else is there');
  assert.match(drift.note, /never creates or alters tables|the app never/, 'the reason names the fix, in the words the app uses');
  assert.equal(writer.canWrite, false, 'a drifted db means no writes, and the writer says so');
  const detail = writer.detail;
  assert.deepStrictEqual(detail.missing, ['snapshot.alt'], 'the console reads one merged list');
  assert.match(String(detail.migrate), /db-init/, 'and it is pointed at the command that repairs it');
  assert.strictEqual(writer.record(snapshotOf(`${process.cwd()}/test/fixtures/ship.capture`, 0, Date.now())), undefined);
  await writer.flush();
  const snapshots = await store.query('SELECT ts_ms AS t FROM snapshot', []);
  assert.equal(snapshots.length, 0, 'no row is written to a drifted table');
  await store.close();

  const missingFile = join(dir, 'missing.sqlite');
  initSqliteDatabase(missingFile, editDdl(schemaText, '  "alt" REAL NULL,\n', ''));
  const missingStore = openSqliteStore(missingFile);
  const missingWriter = new DbWriter(catalogue, sqliteOptions(missingFile, { store: missingStore }), quietLogger(), model);
  const missing = await missingWriter.open();
  assert.equal(missing.ok, false);
  assert.deepStrictEqual(missing.missing, ['snapshot.alt'], 'the absent column is named');
  assert.deepStrictEqual(missing.wrongType, [], 'and nothing else');
  assert.match(missing.note, /never creates or alters tables|the app never/);
  assert.equal(missingWriter.canWrite, false, 'so it is not a writer that may write rows');
  await missingWriter.close();

  const extraFile = join(dir, 'extra.sqlite');
  initSqliteDatabase(extraFile, editDdl(schemaText, '  "raw" TEXT NULL,', '  "raw" TEXT NULL,\n  "old_field" TEXT NULL,'));
  const extraStore = openSqliteStore(extraFile);
  const extraWriter = new DbWriter(catalogue, sqliteOptions(extraFile, { store: extraStore }), quietLogger(), model);
  const extraDrift = await extraWriter.open();
  assert.equal(extraDrift.ok, true, 'an extra column is not a refused db');
  assert.deepStrictEqual(extraDrift.extra, ['snapshot.old_field'], 'named, so the console can show it');
  assert.equal(extraWriter.canWrite, true, 'and the writer still writes');
  await extraWriter.close();
});

test('the prune window keeps recent rows and drops old ones, and zero keeps everything', async (t) => {
  const dir = tempDir(t);
  const file = newDb(dir, 'prune');
  const now = Date.now();
  seedArchive(dir, 1_700_000_000_000, 1_700_010_000_000, fixtureRecords, fixtureDamage);
  const store = openSqliteStore(file);
  const writer = new DbWriter(catalogue, sqliteOptions(file, { store, sampleMs: 1_000, pruneDays: 1 }), quietLogger(), model);
  assert.equal(writer.detail.enabled, true, 'the options say writes, and the writer agrees');
  assert.equal((await writer.open()).ok, true);
  await writer.backfillArchive(new LogArchive({ dataDir: dir }));

  const seededSessions = await writer.queryRows('SELECT id AS n FROM log_session', []);
  assert.equal(seededSessions.length, 1, 'the seeded session row is there before any pruning');
  const seededRecords = await writer.queryRows('SELECT id AS n FROM log_record', []);
  assert.equal(seededRecords.length, 6, 'and so are its six feed records');
  const seededDamage = await writer.queryRows('SELECT id AS n FROM log_damage', []);
  assert.equal(seededDamage.length, 2, 'and its two damage marks');

  await writer.openSession(now);
  assert.notStrictEqual(writer.canWrite, false, 'a session opened at now is a session that may be written to');
  const recent = snapshotOf(`${process.cwd()}/test/fixtures/ship.capture`, 0, now);
  writer.record({ ...recent, gameTimeUnixMs: now });
  await writer.flush();
  const rows = await writer.queryRows('SELECT ts_ms AS t FROM snapshot', []);
  assert.equal(rows.length, 1, 'the writer\'s own row is there before any pruning');
  assert.ok(Number(rows[0].t) >= now, 'its own row is dated now');

  await writer.prune();
  const keptSnapshots = await writer.queryRows('SELECT session_id AS s, ts_ms AS t FROM snapshot', []);
  assert.equal(keptSnapshots.length, 1, 'the recent row is not touched by the window');
  assert.ok(Number(keptSnapshots[0].t) >= now, 'and it is a row inside the window');
  assert.deepStrictEqual(await writer.queryRows('SELECT id AS n FROM log_damage', []), [], 'old damage rows leave first');
  assert.deepStrictEqual(await writer.queryRows('SELECT id AS n FROM log_record', []), [], 'old feed records leave with them');
  assert.deepStrictEqual(await writer.queryRows('SELECT id AS n FROM log_session', []), [], 'and their ended session goes');
  await writer.prune();
  assert.deepStrictEqual(await writer.queryRows('SELECT id AS n FROM log_record', []), [], 'a second pass changes nothing');
  await writer.close();

  // pruneDays 0 turns retention off: the same backfill and snapshot are kept across prune().
  const dir2 = tempDir(t);
  const file2 = newDb(dir2, 'prune-off');
  seedArchive(dir2, 1_700_000_000_000, 1_700_010_000_000, fixtureRecords, fixtureDamage);
  const offStore = openSqliteStore(file2);
  const off = new DbWriter(catalogue, sqliteOptions(file2, { store: offStore, sampleMs: 1_000, pruneDays: 0 }), quietLogger(), model);
  assert.equal(off.detail.enabled, true, 'the options say writes');
  assert.equal((await off.open()).ok, true);
  assert.equal(off.detail.note, '', 'and no note about a window, which is what turning it off means');
  assert.equal(off.canWrite, true, 'the writer may write rows');
  await off.backfillArchive(new LogArchive({ dataDir: dir2 }));
  await off.openSession(Date.now());
  await off.prune();
  assert.equal((await off.queryRows('SELECT id AS n FROM log_record', [])).length, 6, 'nothing was pruned, which is what the option means');
  assert.equal((await off.queryRows('SELECT id AS n FROM log_damage', [])).length, 2, 'no damage row was pruned either');
  const recentOff = snapshotOf(`${process.cwd()}/test/fixtures/ship.capture`, 0, Date.now());
  off.record({ ...recentOff, gameTimeUnixMs: Date.now() });
  await off.flush();
  assert.equal((await off.queryRows('SELECT ts_ms AS t FROM snapshot', [])).length, 1, 'the writer still wrote its own row');
  await off.close();
});

test('a schema-one db asks for the migration by name', async (t) => {
  const dir = tempDir(t);
  // The v1 shape: snapshot/meta/session/event with no meta.schema_version and no log tables.
  const logAt = schemaText.indexOf('CREATE TABLE IF NOT EXISTS "log_session"');
  assert.ok(logAt > 0, 'the generated schema has the v2 log tables');
  const v1 = editDdl(
    schemaText.slice(0, logAt).trimEnd() + '\n',
    '  "created_at" INTEGER NOT NULL,\n  "schema_version" INTEGER NOT NULL DEFAULT 2\n',
    '  "created_at" INTEGER NOT NULL\n',
  );
  const file = join(dir, 'schema-1.sqlite');
  initSqliteDatabase(file, v1);
  const store = openSqliteStore(file);
  const writer = new DbWriter(catalogue, sqliteOptions(file, { store }), quietLogger(), model);
  const opened = await writer.open();
  assert.equal(opened.ok, false, 'a version 1 db is not a shape this build may write to');
  assert.deepStrictEqual(
    opened.missing,
    ['meta.schema_version', 'log_session', 'log_record', 'log_damage'],
    'the missing pieces are named, not guessed',
  );
  const detail = writer.detail;
  assert.equal(detail.ok, false, 'the schema version is what the app reads before it writes');
  assert.equal(Number(detail.schemaVersion), 1, 'this is schema one');
  assert.match(String(detail.note), /schema_version is missing|schema version 1/, 'the note names the field, not a guess');
  assert.match(String(detail.migrate), /db-migrate-2\.sqlite\.sql/, 'the migration is named by its own file');
  assert.match(String(detail.migrate), /db-init/, 'and the alternative, which is the other fix');
  await writer.close();
});

test('the 1 Hz rule and the no-actor rule are the writer\'s, on a real db', async (t) => {
  const dir = tempDir(t);
  const file = newDb(dir, 'rate');
  const store = openSqliteStore(file);
  const writer = new DbWriter(catalogue, sqliteOptions(file, { store, sampleMs: 5, pruneDays: 0 }), quietLogger(), model);
  const opened = await writer.open();
  assert.equal(opened.ok, true);
  const baseReceived = 1_799_999_000_000;
  const snapshot = snapshotOf(`${process.cwd()}/test/fixtures/ship.capture`, 0, baseReceived);
  const tsA = Number(snapshot.gameTimeUnixMs);
  await writer.openSession(baseReceived);
  writer.record(snapshot);
  await writer.flush();
  const rows = await writer.queryRows('SELECT ts_ms AS t FROM snapshot', []);
  assert.equal(rows.length, 1, 'the first row is written');
  assert.equal(Number(rows[0].t), tsA, 'at the snapshot\'s own game clock');

  writer.record(snapshotOf(`${process.cwd()}/test/fixtures/ship.capture`, 0, baseReceived + 1));
  assert.equal(writer.pending, 0, 'the second frame inside the sample window is dropped before queuing');
  await writer.flush();
  const throttled = await writer.queryRows('SELECT ts_ms AS t FROM snapshot', []);
  assert.equal(throttled.length, 1, 'the second frame inside the sample window is never written');
  assert.equal(Number(throttled[0].t), tsA);

  const lateSnapshot = {
    ...snapshotOf(`${process.cwd()}/test/fixtures/ship.capture`, 0, baseReceived + 50),
    gameTimeUnixMs: tsA + 50,
  };
  assert.strictEqual(writer.record(lateSnapshot), undefined, 'record() has no row count to return');
  await writer.flush();
  const lateRows = await writer.queryRows('SELECT ts_ms AS t FROM snapshot ORDER BY ts_ms ASC', []);
  assert.equal(lateRows.length, 2, 'a frame outside the window writes too');
  assert.equal(Number(lateRows[1].t), tsA + 50, 'at the snapshot\'s own time');

  const menu = withValues(snapshotOf(`${process.cwd()}/test/fixtures/menu.capture`, 0, baseReceived + 5_000), {});
  assert.equal(menu.actorPresent, false);
  assert.strictEqual(writer.record(menu), undefined);
  await writer.flush();
  const afterMenu = await writer.queryRows('SELECT ts_ms AS t FROM snapshot', []);
  assert.equal(afterMenu.length, 2, 'a frame with no actor is not a row, and the row count did not move');

  await writer.closeSession(tsA + 50);
  const sessions = await writer.queryRows(
    'SELECT id AS n, ended_at AS e, duration_s AS d, credits_delta AS c FROM session',
    [],
  );
  assert.equal(sessions.length, 1, 'the session row is there');
  assert.equal(Number(sessions[0].e), tsA + 50, 'at the time it asked for');
  assert.equal(Number(sessions[0].d), 0, 'the game clock is earlier than the wall start, so duration clamps to zero');
  assert.equal(Number(sessions[0].c), 0, 'the fixture credits did not change over the run');
  await writer.close();
});

test('an unreadable sqlite db is named, not started wrong', async (t) => {
  const dir = tempDir(t);
  const file = join(dir, 'never-created.sqlite');
  const writer = new DbWriter(catalogue, { driver: 'sqlite', sqlitePath: file, sampleMs: 1_000, pruneDays: 0 }, quietLogger(), model);
  const opened = await writer.open();
  assert.equal(opened.ok, false, 'the app refuses to guess a database that is not there');
  assert.match(opened.note, /not found|run `npm run db-init`/, 'and names the step that creates it');
  assert.strictEqual(opened.missing.length, 0, 'no table drift is claimed for a file that does not exist');
  const detail = writer.detail;
  assert.equal(detail.ok, false);
  assert.match(String(detail.note), /never creates tables|not found/, 'the card repeats the reason, in the same words');
  assert.match(String(detail.migrate), /db-init/, 'and the command that runs it');
  await writer.close();
});

test('a closed writer reports its rows, and nothing else can write', async (t) => {
  const dir = tempDir(t);
  const file = join(dir, 'closed-again.sqlite');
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
  assert.strictEqual(
    writer.record(snapshotOf(`${process.cwd()}/test/fixtures/ship.capture`, 0, 1_799_999_000_000)),
    undefined,
    'writing through the writer answers nothing — the rows are counted in detail, not returned',
  );
  await writer.flush();
  const detail = writer.detail;
  assert.equal(detail.rowsWritten, 1, 'one row, and the writer counted it');
  assert.strictEqual(detail.missing.length, 0, 'a short list of drifts is a short list, not a pass');
  assert.equal(detail.logRowsWritten, 0, 'nothing went through the archive path, which is the truth here');
  assert.equal(detail.note, '', 'the writer reports nothing else, because nothing went wrong');
  assert.equal(detail.enabled, true, 'the config says writes');
  assert.equal(detail.logError, null, 'the archive never failed, so there is nothing to report');
  await writer.close();
  const detail2 = writer.detail;
  assert.equal(detail2.ok, false, 'a closed writer is not a writer that is ready');
  assert.match(String(detail2.note), /closed|not open/, 'and it says so, where the console will read it');
  assert.match(String(detail2.migrate), /db-init/, 'with the command that repairs it beside the words');
  assert.strictEqual(
    writer.record(snapshotOf(`${process.cwd()}/test/fixtures/ship.capture`, 0, Date.now())),
    undefined,
    'a write attempted after close is not a row',
  );
  await writer.flush();
  assert.strictEqual(
    writer.record(snapshotOf(`${process.cwd()}/test/fixtures/foot.capture`, 0, Date.now() + 1)),
    undefined,
    'a queued row does not become a row after a close, and the writer says nothing in return',
  );
  await writer.flush();
  const reopened = openSqliteStore(file);
  const snapshots = await reopened.query('SELECT ts_ms AS t FROM snapshot', []);
  assert.equal(snapshots.length, 1, 'a close stops the writer, and it does not lose the rows it already wrote');
  await reopened.close();
});
