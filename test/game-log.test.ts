// The game log layer, against the real sample at /home/trbl/shared/Game.log (§ the live folder).
//
// The fixtures here are real lines from that session, trimmed to the parts that matter. The point of
// the test is what the sample proves about the default log level: the game's notices are tagged lines,
// its only "damage" hits are VFX child-effect errors, and it reports no injury at all — so the
// hologram marks are driven by what the log said, never by what telemetry guessed.

import { QUIT_TAG, createGameLog, describeLogSource, damageFor, findWindowsGameRoot, joinPath, parseLogLine, parseRegOutput, resolveGameLog } from '../src/game-log.ts';
import test from 'node:test';
import assert from 'node:assert/strict';

/** A real notification line from the sample. */
const NOTICE = '<2026-12-25T04:53:24.812Z> [Notice] <SHUDEvent_OnNotification> Added notification "Entered People\'s Alliance Jurisdiction: " [4] to queue. New queue size: 1, MissionId: [00000000-0000-0000-0000-000000000000], ObjectiveId: [] [Team_CoreGameplayFeatures][Mission]';

/** The line the game writes when the player closes it — also from the sample. */
const QUIT = '<2026-12-25T05:40:42.871Z> [Notice] <SystemQuit> CSystem::Quit invoked with - cause=30016, reason=User closed the application, exitCode=0, thread id=4392, main thread id=4392 [Team_Unknown][System]';

/** A real VFX error that says "Damage" about a child effect — that is not damage taken. */
const VFX = '<2026-12-25T05:06:34.363Z> [Error] <CSChildEffectLoadError> Failed to load child effect from particle system [Damage_Hit] [Team_Unknown][VFX]';

/** A line that really does report hull damage — the shape the sample would carry if it had any. */
const SHIP_DAMAGE = '<2026-12-25T05:12:01.000Z> [Notice] <OnShipDamage> Hull damage from thruster impact [Team_CoreGameplayFeatures][Ship]';

/** A line that really does report the player's suit hurt. */
const SUIT_DAMAGE = '<2026-12-25T05:12:02.000Z> [Notice] <SuitInjury> Player suit is damaged [Team_CoreGameplayFeatures][Player]';

test('a real notice line parses into its tag, its message and the systems it names', () => {
  const parsed = parseLogLine(NOTICE);
  assert.strictEqual(parsed !== null, true);
  if (parsed === null) return;
  assert.strictEqual(parsed.tag, 'SHUDEvent_OnNotification');
  assert.strictEqual(parsed.system, '[Team_CoreGameplayFeatures][Mission]');
  assert.strictEqual(parsed.text.startsWith('Added notification'), true);
  assert.strictEqual(parsed.text.endsWith('ObjectiveId: []'), true);
});

test('a line the game cut mid-write is not read as a line', () => {
  assert.strictEqual(parseLogLine('<2026-12-25T04:53:24.812Z> [Notice] <SHUDEvent_OnNotifica'), null);
});

test('the sample\'s only "Damage" hits are VFX errors, and they are not damage taken', () => {
  const parsed = parseLogLine(VFX);
  assert.strictEqual(parsed !== null, true);
  if (parsed === null) return;
  assert.strictEqual(damageFor(parsed), null);
});

test('the game\'s own quit line ends the session', () => {
  assert.strictEqual(QUIT_TAG, 'SystemQuit');
  const parsed = parseLogLine(QUIT);
  assert.strictEqual(parsed !== null, true);
});

test('a line that really does report ship damage reads as the ship\'s', () => {
  const parsed = parseLogLine(SHIP_DAMAGE);
  assert.strictEqual(parsed !== null, true);
  if (parsed !== null) assert.strictEqual(damageFor(parsed), 'ship');
});

test('a suit injury reads as the player\'s, not the ship\'s', () => {
  const parsed = parseLogLine(SUIT_DAMAGE);
  assert.strictEqual(parsed !== null, true);
  if (parsed !== null) assert.strictEqual(damageFor(parsed), 'suit');
});

test('the registry scan takes the game\'s own exe and names its parent\'s parent', () => {
  const reg = [
    'HKCU\\System\\GameConfigStore\\Children\\00000001',
    '    MatchedExeFullPath    REG_SZ    C:\\Users\\trbl\\Documents\\Star Citizen\\Live\\Binaries\\StarCitizen.exe',
    '    OtherKey    REG_SZ    C:\\Users\\trbl\\Documents\\Other\\Binaries\\Other.exe',
  ].join('\n');
  assert.strictEqual(parseRegOutput(reg), 'C:\\Users\\trbl\\Documents\\Star Citizen');
});

test('another game\'s entry is not read as ours', () => {
  const reg = '    MatchedExeFullPath    REG_SZ    C:\\Games\\Other\\Binaries\\Other.exe';
  assert.strictEqual(parseRegOutput(reg), null);
});

test('the root is the exe\'s parent\'s parent, and a shallow path has none', () => {
  assert.strictEqual(joinPath('C:\\Users\\trbl\\Documents\\Star Citizen', ['Live', 'Logs', 'game.log']), 'C:\\Users\\trbl\\Documents\\Star Citizen\\Live\\Logs\\game.log');
  const shallow = parseRegOutput('    MatchedExeFullPath    REG_SZ    C:\\StarCitizen.exe');
  assert.strictEqual(shallow, null);
});

/* the fs and the registry are seams: tests never read a real game folder and never shell out */
interface Fs {
  files: Set<string>;
  content: Map<string, string>;
}

function fake(fs: Fs) {
  return {
    exists: (path: string) => fs.files.has(path),
    /* the names inside a folder, derived from the files that exist below it — the shape a real
       listing answers, which is what makes the live branch under a library root findable. */
    list: (path: string) => {
      const children = new Set<string>();
      for (const file of fs.files) {
        if (!file.startsWith(`${path}/`)) continue;
        const rest = file.slice(path.length + 1);
        const at = rest.indexOf('/');
        children.add(at < 0 ? rest : rest.slice(0, at));
      }
      return [...children];
    },
    read: (path: string, from: number) => {
      const bytes = Buffer.from(fs.content.get(path) ?? '', 'utf8');
      return { bytes: bytes.slice(from), size: bytes.length };
    },
  };
}

const LIVE: Fs = {
  files: new Set(['/games/Star Citizen/Live/Logs/game.log']),
  content: new Map([['/games/Star Citizen/Live/Logs/game.log', `${NOTICE}\n${QUIT}\n`]]),
};

test('a folder is a live folder only when the game has written into it', () => {
  const found = resolveGameLog('/games/Star Citizen', fake(LIVE));
  assert.strictEqual(found.file, '/games/Star Citizen/Live/Logs/game.log');
  assert.strictEqual(found.error, null);
});

test('an empty folder is refused with the reason, not a guess', () => {
  const found = resolveGameLog('  ', fake(LIVE));
  assert.strictEqual(found.file, null);
  assert.strictEqual(found.error, 'no live game folder');
});

test('a folder with no log in it is refused, and the reason names it', () => {
  const found = resolveGameLog('/games/Nowhere', fake(LIVE));
  assert.strictEqual(found.file, null);
  assert.strictEqual(found.error !== null, true);
  if (found.error !== null) assert.strictEqual(found.error.includes('/games/Nowhere'), true);
});

/* the shape the player described: a library root at `Q:\games\StarCitizen` whose live branch is
   spelled `LIVE`. The listing descends by what is actually there, so the log is reached in the
   branch's own spelling — never a joined guess — and the branch found is reported beside it. */
test('a live branch inside a library root is reached by listing, spelled as it is on disk', () => {
  const library: Fs = {
    files: new Set(['/games/QLibrary/LIVE/Logs/game.log']),
    content: new Map([['/games/QLibrary/LIVE/Logs/game.log', `${NOTICE}\n`]]),
  };
  const found = resolveGameLog('/games/QLibrary', fake(library));
  assert.strictEqual(found.file, '/games/QLibrary/LIVE/Logs/game.log');
  assert.strictEqual(found.branch, 'LIVE');
  assert.deepStrictEqual(found.liveFolders, ['/games/QLibrary/LIVE']);
  assert.strictEqual(found.error, null);
});

test('a typed path that already names the live folder needs no listing above it', () => {
  const typed: Fs = {
    files: new Set(['/games/QLibrary/LIVE/Logs/game.log']),
    content: new Map([['/games/QLibrary/LIVE/Logs/game.log', '']]),
  };
  const found = resolveGameLog('/games/QLibrary/LIVE', fake(typed));
  assert.strictEqual(found.file, '/games/QLibrary/LIVE/Logs/game.log');
  assert.strictEqual(found.branch, 'LIVE');
  assert.strictEqual(found.error, null);
});

test('a branch with no log in it names the branch, not a guess', () => {
  const bare: Fs = {
    files: new Set(['/games/Sandbox/Live/Readme.txt']),
    content: new Map(),
  };
  const found = resolveGameLog('/games/Sandbox', fake(bare));
  assert.strictEqual(found.file, null);
  assert.deepStrictEqual(found.liveFolders, ['/games/Sandbox/Live']);
  if (found.error !== null) assert.strictEqual(found.error, 'no game.log in the live branches under /games/Sandbox');
});

/* the game's own `Open-LiveFolder` dialog offers `Live` and `Legacy`; a third folder a player
   made — `PTU`, a test server — is not one of them, and guessing it is what puts a log in the
   wrong place. The listing knows only the two. */
test('a `PTU` folder is never guessed as a live branch', () => {
  const ptu: Fs = {
    files: new Set(['/games/TestServer/PTU/Logs/game.log']),
    content: new Map(),
  };
  const found = resolveGameLog('/games/TestServer', fake(ptu));
  assert.strictEqual(found.file, null);
  assert.strictEqual(found.liveFolders.length, 0);
  if (found.error !== null) assert.strictEqual(found.error, 'no Live or Legacy branch under /games/TestServer');
});

test('the tailer reads the file once and stops at the quit line', () => {
  const tailer = createGameLog({ at: 'here', root: '/games/Star Citizen', fs: fake(LIVE) });
  assert.strictEqual(tailer.info.root, '/games/Star Citizen');
  tailer.step();
  assert.strictEqual(tailer.info.linesRead, 2);
  assert.strictEqual(tailer.info.events.length >= 1, true);
  const first = tailer.info.events[0];
  assert.strictEqual(first.tag, 'SHUDEvent_OnNotification');
  assert.strictEqual(first.text.includes('Entered People'), true);
  assert.strictEqual(tailer.info.shipDamageLines.length, 0);
  assert.strictEqual(tailer.info.suitDamageLines.length, 0);
  tailer.step();
  assert.strictEqual(tailer.info.linesRead, 2, 'nothing new is read twice');
});

test('the game appends while it runs and only the new part is read', () => {
  const live: Fs = {
    files: new Set(['/games/Star Citizen/Live/Logs/game.log']),
    content: new Map([['/games/Star Citizen/Live/Logs/game.log', `${NOTICE}\n`]]),
  };
  const tailer = createGameLog({ at: 'here', root: '/games/Star Citizen', fs: fake(live) });
  tailer.step();
  assert.strictEqual(tailer.info.linesRead, 1);
  live.content.set('/games/Star Citizen/Live/Logs/game.log', `${NOTICE}\n${QUIT}\n`);
  tailer.step();
  assert.strictEqual(tailer.info.linesRead, 2);
  assert.strictEqual(tailer.info.events.some((event) => event.tag === QUIT_TAG), true);
});

test('a half line is held back until the game finishes writing it', () => {
  const live: Fs = {
    files: new Set(['/x/Live/Logs/game.log']),
    content: new Map([['/x/Live/Logs/game.log', `${NOTICE}\n<2026-12-25T05:00:00.000Z> [Notice] <Half`]]),
  };
  const tailer = createGameLog({ at: 'here', root: '/x', fs: fake(live) });
  tailer.step();
  assert.strictEqual(tailer.info.linesRead, 1);
  live.content.set('/x/Live/Logs/game.log', `${NOTICE}\n<2026-12-25T05:00:00.000Z> [Notice] <HalfLine> text [Team_X][Y]\n`);
  tailer.step();
  assert.strictEqual(tailer.info.linesRead, 2, 'the held back line completes on the next read');
});

test('clearing the field ends the reading: the marks follow the file that is open now', () => {
  const live: Fs = {
    files: new Set(['/games/Star Citizen/Live/Logs/game.log', '/other/Live/Logs/game.log']),
    content: new Map([
      ['/games/Star Citizen/Live/Logs/game.log', `${SHIP_DAMAGE}\n${SUIT_DAMAGE}\n${QUIT}\n`],
      ['/other/Live/Logs/game.log', `${SUIT_DAMAGE}\n`],
    ]),
  };
  const tailer = createGameLog({ at: 'here', root: '/games/Star Citizen', fs: fake(live) });
  tailer.step();
  assert.strictEqual(tailer.info.shipDamageLines.length, 1);
  assert.strictEqual(tailer.info.suitDamageLines.length, 1);
  assert.strictEqual(tailer.info.watching, true);
  /* the player cleared the field: no file is open, so nothing is marked */
  assert.strictEqual(tailer.setRoot(''), null);
  assert.strictEqual(tailer.info.root, null);
  assert.strictEqual(tailer.info.file, null);
  assert.strictEqual(tailer.info.linesRead, 0);
  assert.strictEqual(tailer.info.watching, false);
  assert.strictEqual(tailer.info.shipDamageLines.length, 0);
  assert.strictEqual(tailer.info.suitDamageLines.length, 0);
  /* naming another folder reads that file from its start, not from the old byte offset */
  tailer.setRoot('/other');
  assert.strictEqual(tailer.info.suitDamageLines.length, 0, 'a new folder is a new reading');
  tailer.step();
  assert.strictEqual(tailer.info.linesRead, 1, 'the new file is read from its start');
  assert.strictEqual(tailer.info.suitDamageLines.length, 1);
});

test('this machine never finds a game folder on a non-Windows platform', () => {
  const none = createGameLog({ at: 'here', root: null });
  assert.strictEqual(none.info.file, null);
  assert.strictEqual(none.info.error, 'no live game folder; the console field takes one');
  assert.strictEqual(describeLogSource(none.info), 'no live game folder; the console field takes one');
});

test('split mode defers to the bridge on the game PC', () => {
  const split = createGameLog({ at: 'bridge', root: null });
  assert.strictEqual(split.info.error, 'the bridge reads the game log on the game PC');
  assert.strictEqual(split.info.file, null);
});

test('a player-named folder reports where it came from', () => {
  const named = createGameLog({ at: 'here', root: '/games/Star Citizen', fs: fake(LIVE) });
  assert.strictEqual(named.info.source, 'player');
  assert.strictEqual(describeLogSource(named.info), 'live game folder: /games/Star Citizen');
});

test('the registry is only asked on Windows, and the scan is injectable', () => {
  assert.strictEqual(process.platform === 'win32', false);
  const found = findWindowsGameRoot({ run: () => ({ exitCode: 0, stdout: 'MatchedExeFullPath REG_SZ C:\\games\\Star Citizen\\Live\\Binaries\\StarCitizen.exe' }) });
  assert.strictEqual(found, 'C:\\games\\Star Citizen');
});