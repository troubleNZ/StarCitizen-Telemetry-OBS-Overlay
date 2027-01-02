// The persistent game-log archive: parsed mission/damage records survive restarts without
// duplicating lines, replacement starts a new session, and the history API is bounded.
import { appendFileSync, chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createGameLog, logFingerprint, type LogFs } from '../src/game-log.ts';
import { HISTORY_RECORD_CAP, HISTORY_SESSION_CAP, LogArchive } from '../src/log-archive.ts';

const NOTICE = '<2026-12-27T21:29:47.467Z> [Notice] <SHUDEvent_OnNotification> Added notification "Entering Armistice Zone - Combat Prohibited: " [1] to queue. New queue size: 1, MissionId: [00000000-0000-0000-0000-000000000000], ObjectiveId: [] [Team_CoreGameplayFeatures][Missions][Comms]';
const CONTRACT = '<2026-12-27T21:38:26.938Z> [Notice] <SHUDEvent_OnNotification> Added notification "Contract Accepted:  Cease and Desist - (Dinkar Domingo) <EM4>[50 Rep]</EM4>: " [4] to queue. New queue size: 1, MissionId: [bbe2641c-f750-40dc-b6f8-a3af242e4a93], ObjectiveId: [] [Team_CoreGameplayFeatures][Missions][Comms]';
const MISSION_END = '<2026-12-27T21:42:42.696Z> [Notice] <MissionEnded> Received MissionEnded push message for: mission_id bbe2641c-f750-40dc-b6f8-a3af242e4a93 - mission_state MISSION_STATE_COMPLETED [Team_GameServices][Missions]';
const SHIP_DAMAGE = '<2026-12-25T05:12:01.000Z> [Notice] <OnShipDamage> Hull damage from thruster impact [Team_CoreGameplayFeatures][Ship]';
const SUIT_DAMAGE = '<2026-12-25T05:12:02.000Z> [Notice] <SuitInjury> Player suit is damaged [Team_CoreGameplayFeatures][Player]';
const VFX = '<2026-12-25T05:06:34.363Z> [Error] <CSChildEffectLoadError> Failed to load child effect from particle system [Damage_Hit] [Team_Unknown][VFX]';

interface MemFs {
  content: Map<string, string>;
}

function memFs(mem: MemFs): LogFs {
  return {
    exists: (file) => mem.content.has(file),
    list: (folder) => {
      const names = new Set<string>();
      for (const file of mem.content.keys()) {
        if (!file.startsWith(`${folder}/`)) continue;
        const rest = file.slice(folder.length + 1);
        const at = rest.indexOf('/');
        names.add(at < 0 ? rest : rest.slice(0, at));
      }
      return [...names];
    },
    read: (file, from) => {
      const bytes = Buffer.from(mem.content.get(file) ?? '', 'utf8');
      return { bytes: bytes.slice(from), size: bytes.length, fingerprint: logFingerprint(bytes) };
    },
  };
}

function tempDir(): string {
  return mkdtempSync(path.join(os.tmpdir(), 'telemetry-log-archive-'));
}

test('restarting on an unchanged log resumes the same session and appends nothing twice', () => {
  const dir = tempDir();
  try {
    const file = '/games/Star Citizen/Live/Logs/game.log';
    const mem: MemFs = { content: new Map([[file, `${NOTICE}\n${CONTRACT}\n${SHIP_DAMAGE}\n`]]) };
    const fs = memFs(mem);
    let clock = 1_000_000;
    const now = () => { clock += 1000; return clock; };
    const archive1 = new LogArchive({ dataDir: dir, now });
    const first = createGameLog({ at: 'here', root: '/games/Star Citizen', fs, archive: archive1 });
    first.step();
    const sessionId = first.info.sessionId;
    assert.ok(sessionId !== null && sessionId !== undefined);
    assert.strictEqual(archive1.history().sessions.length, 1);
    assert.strictEqual(archive1.history(sessionId ?? undefined).records.length, 3);
    assert.strictEqual(archive1.history().records.some((record) => record.type === 'damage' && record.who === 'ship'), true);
    /* a raw VFX error the reader classified as nothing is never stored */
    mem.content.set(file, `${NOTICE}\n${CONTRACT}\n${SHIP_DAMAGE}\n${VFX}\n`);
    first.step();
    assert.strictEqual(archive1.history(sessionId ?? undefined).records.length, 3);

    const archive2 = new LogArchive({ dataDir: dir, now });
    const second = createGameLog({ at: 'here', root: '/games/Star Citizen', fs, archive: archive2 });
    second.step();
    assert.strictEqual(second.info.sessionId, sessionId, 'the same untouched file resumes its session');
    assert.strictEqual(archive2.history().sessions.length, 1, 'no second session is started');
    assert.strictEqual(archive2.history(sessionId ?? undefined).records.length, 3, 'no records are appended twice');
    assert.strictEqual(second.info.feed.length, 2, 'the live mission records are hydrated from the archive');
    assert.strictEqual(second.info.damage.length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a truncated or replaced log after restart starts a new session and closes the previous one', () => {
  const dir = tempDir();
  try {
    const file = '/games/Star Citizen/Live/Logs/game.log';
    const mem: MemFs = { content: new Map([[file, `${NOTICE}\n${CONTRACT}\n`]]) };
    const fs = memFs(mem);
    let clock = 2_000_000;
    const now = () => { clock += 1000; return clock; };
    const archive1 = new LogArchive({ dataDir: dir, now });
    const first = createGameLog({ at: 'here', root: '/games/Star Citizen', fs, archive: archive1 });
    first.step();
    const oldSession = first.info.sessionId ?? '';
    /* the file is replaced with a shorter one whose first line differs: the old larger offset
       must not skip it, and the old session must close */
    mem.content.set(file, `${MISSION_END}\n${SUIT_DAMAGE}\n`);
    const archive2 = new LogArchive({ dataDir: dir, now });
    const second = createGameLog({ at: 'here', root: '/games/Star Citizen', fs, archive: archive2 });
    second.step();
    assert.notStrictEqual(second.info.sessionId, oldSession);
    assert.strictEqual(second.info.linesRead, 2);
    const payload = archive2.history();
    assert.strictEqual(payload.sessions.length, 2);
    assert.strictEqual(payload.selected, second.info.sessionId);
    assert.strictEqual(payload.records.length, 2);
    const old = payload.sessions.find((session) => session.id === oldSession);
    assert.ok(old !== undefined && old.endedAt !== null, 'the replaced session is closed');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('history is bounded per session and best-effort reports a truncated final JSONL line', () => {
  const dir = tempDir();
  try {
    const archive = new LogArchive({ dataDir: dir, now: () => 5_000_000 });
    const id = archive.start('/log', { origin: 'player', branch: 'LIVE' }, 'fp');
    for (let i = 0; i < HISTORY_RECORD_CAP + 5; i += 1) {
      assert.strictEqual(archive.append(id, i * 10, {
        at: 1000 + i,
        kind: 'medical',
        label: '',
        text: `subject ${i}`,
        source: 'game-log',
        mission: '',
        contract: '',
        objective: '',
      }, null), true);
    }
    const payload = archive.history(id);
    assert.strictEqual(payload.totalRecords, HISTORY_RECORD_CAP + 5);
    assert.strictEqual(payload.records.length, HISTORY_RECORD_CAP);
    assert.strictEqual(payload.truncated, true);
    assert.strictEqual(payload.records[payload.records.length - 1].type === 'feed' && payload.records[payload.records.length - 1].sequence, HISTORY_RECORD_CAP + 5);
    assert.strictEqual(archive.sessionsList().length <= HISTORY_SESSION_CAP, true);
    /* a crash mid-append leaves a partial final line; the loader ignores it and says so */
    appendFileSync(path.join(dir, 'game-log-history.jsonl'), '{"type":"feed","session":"broken');
    const reloaded = new LogArchive({ dataDir: dir, now: () => 5_001_000 });
    assert.strictEqual(reloaded.warning.includes('truncated final'), true);
    assert.strictEqual(reloaded.history(id).records.length, HISTORY_RECORD_CAP, 'the partial line is not a record');
    /* the next append starts after a newline, so it is a valid line beside the ignored one */
    assert.strictEqual(reloaded.append(id, 999999, {
      at: 9999,
      kind: 'contract',
      label: 'After crash',
      text: '',
      source: 'game-log',
      mission: '',
      contract: '',
      objective: '',
    }, null), true);
    const after = new LogArchive({ dataDir: dir, now: () => 5_002_000 });
    assert.strictEqual(after.history(id).records.some((record) => record.type === 'feed' && record.label === 'After crash'), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('deleting the history file clears archived history; private POSIX modes are requested', () => {
  const dir = tempDir();
  try {
    const archive = new LogArchive({ dataDir: dir, now: () => 7_000_000 });
    const id = archive.start('/log', { origin: 'player', branch: 'LIVE' }, 'fp');
    archive.append(id, 0, {
      at: 1,
      kind: 'contract',
      label: 'kept',
      text: '',
      source: 'game-log',
      mission: '',
      contract: '',
      objective: '',
    }, null);
    const historyFile = path.join(dir, 'game-log-history.jsonl');
    assert.strictEqual(existsSync(historyFile), true);
    assert.strictEqual(existsSync(path.join(dir, 'game-log-history.state.json')), true);
    if (process.platform !== 'win32') {
      assert.strictEqual(statSync(historyFile).mode & 0o077, 0);
      assert.strictEqual(statSync(path.join(dir, 'game-log-history.state.json')).mode & 0o077, 0);
      /* a loosened file is not silently claimed private by the archive loader */
      chmodSync(historyFile, 0o644);
    }
    rmSync(historyFile);
    const fresh = new LogArchive({ dataDir: dir, now: () => 7_001_000 });
    assert.deepStrictEqual(fresh.history().sessions, []);
    assert.strictEqual(fresh.history().records.length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('opening a different folder closes the old session and starts a new one; clearing the folder ends it', () => {
  const dir = tempDir();
  try {
    const mem: MemFs = {
      content: new Map([
        ['/a/Live/Logs/game.log', `${NOTICE}\n`],
        ['/b/Live/Logs/game.log', `${CONTRACT}\n${MISSION_END}\n`],
      ]),
    };
    const fs = memFs(mem);
    const archive = new LogArchive({ dataDir: dir, now: () => 8_000_000 });
    const tailer = createGameLog({ at: 'here', root: '/a', fs, archive });
    tailer.step();
    const first = tailer.info.sessionId;
    tailer.setRoot('/b');
    assert.strictEqual(archive.history(first ?? undefined).sessions[0].endedAt, 8_000_000);
    tailer.step();
    const second = tailer.info.sessionId;
    assert.notStrictEqual(second, first);
    assert.strictEqual(archive.history(second ?? undefined).records.length, 2);
    tailer.setRoot('');
    assert.strictEqual(archive.sessionsList().find((session) => session.id === second)?.endedAt !== null, true);
    assert.strictEqual(tailer.info.sessionId, null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
