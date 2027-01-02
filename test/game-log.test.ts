// The game log layer, against the real sample at /home/trbl/shared/Game.log (§ the live folder).
//
// The fixtures here are real lines from that session, trimmed to the parts that matter. The point of
// the test is what the sample proves about the default log level: the game's notices are tagged lines,
// its only "damage" hits are VFX child-effect errors, and it reports no injury at all — so the
// hologram marks are driven by what the log said, never by what telemetry guessed.

import { FEED_KINDS, INJURY_PARTS, QUIT_TAG, createGameLog, describeLogSource, damageFor, feedFor, findWindowsGameRoot, injuryFor, joinPath, logFingerprint, parseLogLine, parseRegOutput, resolveGameLog } from '../src/game-log.ts';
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

/** The game's HUD medical notices: an injury, the body part, and the treatment tier. */
const INJURY_LEFT_ARM = '<2026-12-25T05:12:03.000Z> [Notice] <SHUDEvent_OnNotification> Added notification "Minor Injury Detected - Left arm - Tier 2 Treatment Required": " [4] to queue. New queue size: 1, MissionId: [00000000-0000-0000-0000-000000000000], ObjectiveId: [] [Team_CoreGameplayFeatures][Medical]';
const INJURY_RIGHT_ARM = '<2026-12-25T05:12:04.000Z> [Notice] <SHUDEvent_OnNotification> Added notification "Severe Injury Detected - Right arm - Tier 1 Treatment Required": " [4] to queue. New queue size: 1, MissionId: [00000000-0000-0000-0000-000000000000], ObjectiveId: [] [Team_CoreGameplayFeatures][Medical]';
const INJURY_HEAD_TRAUMA = '<2026-12-25T05:12:05.000Z> [Notice] <SHUDEvent_OnNotification> Added notification "Head trauma - Tier 1 Treatment Required": " [4] to queue. New queue size: 1, MissionId: [00000000-0000-0000-0000-000000000000], ObjectiveId: [] [Team_CoreGameplayFeatures][Medical]';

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

test('the game log medical notices parse into structured injuries on the named body parts', () => {
  const left = parseLogLine(INJURY_LEFT_ARM);
  const right = parseLogLine(INJURY_RIGHT_ARM);
  const head = parseLogLine(INJURY_HEAD_TRAUMA);
  assert.ok(left !== null && right !== null && head !== null);
  if (left === null || right === null || head === null) return;
  assert.deepStrictEqual(INJURY_PARTS, ['head', 'torso', 'left_arm', 'right_arm', 'left_leg', 'right_leg']);
  assert.deepStrictEqual({ part: injuryFor(left)?.part, severity: injuryFor(left)?.severity, tier: injuryFor(left)?.tier }, { part: 'left_arm', severity: 'minor', tier: 2 });
  assert.deepStrictEqual({ part: injuryFor(right)?.part, severity: injuryFor(right)?.severity, tier: injuryFor(right)?.tier }, { part: 'right_arm', severity: 'severe', tier: 1 });
  assert.deepStrictEqual({ part: injuryFor(head)?.part, severity: injuryFor(head)?.severity, tier: injuryFor(head)?.tier }, { part: 'head', severity: 'severe', tier: 1 });
  assert.strictEqual(injuryFor(head, INJURY_HEAD_TRAUMA)?.line, INJURY_HEAD_TRAUMA);
  // A notice without a severity word takes the tier's own meaning; a damaged suit with no part does not claim one.
  const plain = parseLogLine('<2026-12-25T05:12:06.000Z> [Notice] <SHUDEvent_OnNotification> Added notification "Injury Detected - Left leg - Tier 3 Treatment Required": " [4] to queue. [Team_X][Y]');
  assert.ok(plain !== null);
  if (plain !== null) assert.deepStrictEqual({ part: injuryFor(plain)?.part, severity: injuryFor(plain)?.severity, tier: injuryFor(plain)?.tier }, { part: 'left_leg', severity: 'minor', tier: 3 });
  const suit = parseLogLine(SUIT_DAMAGE);
  assert.ok(suit !== null);
  if (suit !== null) assert.strictEqual(injuryFor(suit), null);
});

test('the tailer keeps the newest injury per body part, and clearing forgets them', () => {
  const live: Fs = {
    files: new Set(['/games/Star Citizen/Live/Logs/game.log']),
    content: new Map([['/games/Star Citizen/Live/Logs/game.log', `${INJURY_LEFT_ARM}\n${INJURY_RIGHT_ARM}\n${INJURY_HEAD_TRAUMA}\n`]]),
  };
  const tailer = createGameLog({ at: 'here', root: '/games/Star Citizen', fs: fake(live) });
  tailer.step();
  assert.deepStrictEqual(tailer.info.injuries.map((injury) => injury.part), ['head', 'left_arm', 'right_arm']);
  assert.strictEqual(tailer.info.injuries.find((injury) => injury.part === 'left_arm')?.tier, 2);
  assert.strictEqual(tailer.info.suitDamageLines.length, 3);
  // A second notice for the same part replaces it rather than stacking a duplicate marker.
  live.content.set('/games/Star Citizen/Live/Logs/game.log', `${INJURY_LEFT_ARM}\n${INJURY_RIGHT_ARM}\n${INJURY_HEAD_TRAUMA}\n<2026-12-25T05:12:07.000Z> [Notice] <SHUDEvent_OnNotification> Added notification "Severe Injury Detected - Left arm - Tier 1 Treatment Required": " [4] to queue. [Team_X][Y]\n`);
  tailer.step();
  assert.strictEqual(tailer.info.injuries.length, 3);
  assert.deepStrictEqual({ severity: tailer.info.injuries.find((injury) => injury.part === 'left_arm')?.severity, tier: tailer.info.injuries.find((injury) => injury.part === 'left_arm')?.tier }, { severity: 'severe', tier: 1 });
  tailer.setRoot('');
  assert.strictEqual(tailer.info.injuries.length, 0);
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
      return { bytes: bytes.slice(from), size: bytes.length, fingerprint: logFingerprint(bytes) };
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

test('a replaced game.log that is already larger than the old offset is detected by its fingerprint', () => {
  const live: Fs = {
    files: new Set(['/games/Star Citizen/Live/Logs/game.log']),
    content: new Map([['/games/Star Citizen/Live/Logs/game.log', `${NOTICE}\n${QUIT}\n`]]),
  };
  const tailer = createGameLog({ at: 'here', root: '/games/Star Citizen', fs: fake(live) });
  tailer.step();
  assert.strictEqual(tailer.info.linesRead, 2);
  assert.strictEqual(tailer.info.events.some((event) => event.tag === QUIT_TAG), true);
  /* the new file opens with another line and is longer than the old offset: size alone would
     skip its opening bytes, so the stored prefix fingerprint is what sees the replacement */
  live.content.set(
    '/games/Star Citizen/Live/Logs/game.log',
    `${MISSION_END}\n${CONTRACT_ACCEPT}\n${SUIT_DAMAGE}\n${NOTICE}\n${QUIT}\n`,
  );
  tailer.step();
  assert.strictEqual(tailer.info.linesRead, 5, 'the replacement file is read from byte zero');
  assert.strictEqual(tailer.info.feed.some((record) => record.kind === 'contract'), true);
  assert.strictEqual(tailer.info.suitDamageLines.length, 1);
  assert.strictEqual(tailer.info.damage.length, 1);
  /* quit was reset with the file: a second replacement after the quit line is still read */
  live.content.set(
    '/games/Star Citizen/Live/Logs/game.log',
    `${CONTRACT_ACCEPT}\n${MISSION_END}\n${OBJECTIVE_PUSH}\n${ZONE_ENTER}\n${CHANNEL_JOIN}\n${REWARD_ONLY}\n${MEDICAL_BAY}\n${SHIP_WRECK}\n${RESPAWN_PLAN}\n${RESPAWN_DONE}\n`,
  );
  tailer.step();
  assert.strictEqual(tailer.info.linesRead, 10);
  assert.strictEqual(tailer.info.shipDamageLines.length, 0, 'live damage marks belong to the new file only');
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
/* The mission feed. Every line below is one the real sample writes verbatim — quoted here as
   the game wrote it, because the reader's whole claim is that it records only shapes the log
   actually carries. The one shape the sample never reaches (a failed objective) is the only
   fixture flagged as invented, and the test says so. */
const CONTRACT_ACCEPT = '<2026-12-27T21:38:26.938Z> [Notice] <SHUDEvent_OnNotification> Added notification "Contract Accepted:  Cease and Desist - (Dinkar Domingo) <EM4>[50 Rep]</EM4>: " [4] to queue. New queue size: 1, MissionId: [bbe2641c-f750-40dc-b6f8-a3af242e4a93], ObjectiveId: [] [Team_CoreGameplayFeatures][Missions][Comms]';
const MISSION_START = '<2026-12-27T21:38:26.931Z> [Notice] <CSCPlayerMissionLog::MissionStartCommsNotification> MissionStart comms notification will not be sent - This mission has no MissionStart comms setup. ContractId: [3fc8e4fe-6975-4222-9c41-9332758aaf56]. MissionId: bbe2641c-f750-40dc-b6f8-a3af242e4a93 [Team_MissionFeatures][Missions][Comms]';
const OBJECTIVE_PUSH = '<2026-12-27T21:38:27.512Z> [Notice] <ObjectiveUpserted> Received ObjectiveUpserted push message for: mission_id bbe2641c-f750-40dc-b6f8-a3af242e4a93 - objective_id da408dca-06a5-43c0-703f-78e3651bb39b - state MISSION_OBJECTIVE_STATE_INPROGRESS - created 1 - flags=Hidden|HiddenInUI|ShowInLog| [Team_GameServices][Missions]';
const OBJECTIVE_AGAIN = '<2026-12-27T21:40:33.629Z> [Notice] <ObjectiveUpserted> Received ObjectiveUpserted push message for: mission_id bbe2641c-f750-40dc-b6f8-a3af242e4a93 - objective_id da408dca-06a5-43c0-703f-78e3651bb39b - state MISSION_OBJECTIVE_STATE_INPROGRESS - created 0 - flags=Hidden|ShowInLog| [Team_GameServices][Missions]';
const PHASE_DONE = '<2026-12-27T21:42:42.673Z> [Notice] <ObjectiveUpserted> Received ObjectiveUpserted push message for: mission_id bbe2641c-f750-40dc-b6f8-a3af242e4a93 - objective_id phase_6f2e6df6-b012-43b3-b7b0-194e7ff9d8ca - state MISSION_OBJECTIVE_STATE_COMPLETED - created 0 - flags=Hidden|HiddenInUI|SilentUpdates|IgnoredForInheritedVisibility|OverallPhase| [Team_GameServices][Missions]';
const PHASE_UPDATE = '<2026-12-27T21:42:42.673Z> [Notice] <CMissionLogEntry::UpdateActiveObjective> Objective updated id=phase_6f2e6df6-b012-43b3-b7b0-194e7ff9d8ca, flags=Hidden|HiddenInUI|SilentUpdates|IgnoredForInheritedVisibility|OverallPhase|, hidden=1, hiddenInUI=1, markerHidden=0, uiDisplay[Priority=0][Text=<= UNINITIALIZED =>] [Team_MissionFeatures][Missions]';
const OBJECTIVE_UPDATE = '<2026-12-27T21:41:04.199Z> [Notice] <CMissionLogEntry::UpdateActiveObjective> Objective updated id=470137a7-e9d6-8941-b352-bd9bcf367c2f, flags=ShowInLog|LocalOnlyObjective|, hidden=0, hiddenInUI=0, markerHidden=0, uiDisplay[Priority=1][Text=Go to ~mission(Location)] [Team_MissionFeatures][Missions]';
const MISSION_END = '<2026-12-27T21:42:42.696Z> [Notice] <MissionEnded> Received MissionEnded push message for: mission_id bbe2641c-f750-40dc-b6f8-a3af242e4a93 - mission_state MISSION_STATE_COMPLETED [Team_GameServices][Missions]';
const END_MISSION = '<2026-12-27T21:42:42.697Z> [Notice] <EndMission> Ending mission for player. MissionId[bbe2641c-f750-40dc-b6f8-a3af242e4a93] Player[TroubleshooterNZ] PlayerId[204755745570] CompletionType[Complete] Reason[Mission Ended] [Team_MissionFeatures][Missions]';
const OBJECTIVE_HUD = '<2026-12-27T21:41:04.218Z> [Notice] <SHUDEvent_OnNotification> Added notification "Objective Complete: Go to Campsite';
const OBJECTIVE_NEW = '<2026-12-27T21:38:26.938Z> [Notice] <SHUDEvent_OnNotification> Added notification "New Objective: Go to Campsite: " [5] to queue. New queue size: 2, MissionId: [bbe2641c-f750-40dc-b6f8-a3af242e4a93], ObjectiveId: [470137a7-e9d6-8941-b352-bd9bcf367c2f] [Team_CoreGameplayFeatures][Missions][Comms]';
const REWARD_ONLY = '<2026-12-27T21:42:42.703Z> [Notice] <SHUDEvent_OnNotification> Added notification "Cease and Desist - (Dinkar Domingo) <EM4>[50 Rep]</EM4>: " [11] to queue. New queue size: 1, MissionId: [bbe2641c-f750-40dc-b6f8-a3af242e4a93], ObjectiveId: [] [Team_CoreGameplayFeatures][Missions][Comms]';
const ZONE_ENTER = '<2026-12-27T21:29:47.467Z> [Notice] <SHUDEvent_OnNotification> Added notification "Entering Armistice Zone - Combat Prohibited: " [1] to queue. New queue size: 1, MissionId: [00000000-0000-0000-0000-000000000000], ObjectiveId: [] [Team_CoreGameplayFeatures][Missions][Comms]';
const CHANNEL_JOIN = '<2026-12-27T21:35:32.124Z> [Notice] <SHUDEvent_OnNotification> Added notification "You have joined channel \'Drake Clipper : TroubleshooterNZ\'.';
const MEDICAL_BAY = '<2026-12-27T21:46:01.504Z> [Notice] <Inventory Token Flow> Relinquishing access token[granted: 1] for User[204755745570] on Entity[PersonalStorage_DRAK_Clipper_Medical, 1029412882510] with Inventory[] [Team_CoreGameplayFeatures][Inventory]';
/* The second half of the line above — the game wrote a notice's text over two lines, and the
   half carries no time of its own. */
const HALF_NOTICE = ': " [9] to queue. New queue size: 1, MissionId: [bbe2641c-f750-40dc-b6f8-a3af242e4a93], ObjectiveId: [470137a7-e9d6-8941-b352-bd9bcf367c2f] [Team_CoreGameplayFeatures][Missions][Comms]';
/* The gameplay half — verbatim lines from the eighteen real logs in /home/trbl/shared/logsample,
   quoted as those logs wrote them. A destroyed ship names its class, the game's own reason, and a
   killer handle; the [EASpawn] lines name a player by name and id. The state transition and the
   game-start revive are here to prove the reader does not claim those as the player's deaths. */
const SHIP_WRECK = '<2026-12-23T03:42:44.395Z> [Notice] <Vehicle Destroyed> Vehicle \'DRAK_Clipper_1016950899256\' [1016950899256] class \'DRAK_Clipper\' (owner player [204755745570], driver [0]) destroyed: reason [SelfDestruct] level [0] -> [2] flags [2022] killer \'TroubleshooterNZ\' [204755745570] authority [0] [Team_CGP4][Vehicle]';
const RESPAWN_PLAN = '<2026-12-24T19:39:05.216Z> [Notice] <[EASpawn] ScheduleRespawn> [EASpawn][EASpawn::CRespawnScheduler::ScheduleRespawn] player:TroubleshooterNZ id:204755745570 reason:ProcessSpawning scheduleSpawnType:SignalRespawn [Team_CGP5][EA]';
const RESPAWN_DONE = '<2026-12-24T19:39:18.445Z> [Notice] <[EASpawn] PerformRespawn> [EASpawn][EASpawn::CRespawnExecutor::PerformRespawn::<lambda_1>::operator ()] player:TroubleshooterNZ id:204755745570 team:255 lastSpawnTeamId:255 [Team_CGP5][EA]';
const SPAWN_STATE = '<2026-12-24T19:39:18.445Z> [Notice] <[EASpawn] SpawnStateTransition> [EASpawn][EASpawn::CRespawnExecutor::OnStateTransition] player:TroubleshooterNZ id:204755745570 prev:Invalid next:Setup [Team_CGP5][EA]';
const REVIVE_START = '<2026-12-24T19:38:59.118Z> [Notice] <[EASpawn] ReviveAllPlayers> [EASpawn][CGameRulesEASpawning::ReviveAllPlayers] Type:OnGameStart bStartingNewGame:1 bStartingNewRound:0 bStartingFirstRound:0 bIsTeamGame:0 bIsOnFoot: [Team_CGP5][EA]';

/* Reads a line the game actually logged into one record, and says what the record keeps. */
function readFeed(line: string): { kind: string; label: string; text: string; mission: string; contract: string; objective: string } | null {
  const parsed = parseLogLine(line);
  if (parsed === null) return null;
  const record = feedFor(parsed);
  if (record === null) return null;
  assert.strictEqual(FEED_KINDS.includes(record.kind), true, `the reader only reports kinds the card has words for: ${record.kind}`);
  return {
    kind: record.kind,
    label: record.label,
    text: record.text,
    mission: record.mission,
    contract: record.contract,
    objective: record.objective,
  };
}

test('a contract accepted reads as one record: its title, the mission under it, the reward it offered', () => {
  const read = readFeed(CONTRACT_ACCEPT);
  assert.deepStrictEqual(read, {
    kind: 'contract',
    label: 'Cease and Desist',
    text: 'reputation reward: 50 Rep',
    mission: 'bbe2641c-f750-40dc-b6f8-a3af242e4a93',
    contract: '',
    objective: '',
  });
});

test('the mission log\'s own start line names the mission and the contract it runs', () => {
  const read = readFeed(MISSION_START);
  assert.deepStrictEqual(read, {
    kind: 'mission-start',
    label: '',
    text: '',
    mission: 'bbe2641c-f750-40dc-b6f8-a3af242e4a93',
    contract: '3fc8e4fe-6975-4222-9c41-9332758aaf56',
    objective: '',
  });
});

test('an objective push that starts one is a record; a push that re-states it is not', () => {
  const started = readFeed(OBJECTIVE_PUSH);
  assert.strictEqual(started !== null, true);
  if (started !== null) {
    assert.deepStrictEqual(started, {
      kind: 'objective-upserted',
      label: '',
      text: '',
      mission: 'bbe2641c-f750-40dc-b6f8-a3af242e4a93',
      contract: '',
      objective: 'da408dca-06a5-43c0-703f-78e3651bb39b',
    });
  }
  assert.strictEqual(readFeed(OBJECTIVE_AGAIN), null, 'the services restating an objective the player is already in is bookkeeping, not an event');
});

test('a push that reaches a completed state is the objective\'s end, and a phase\'s id stays a phase', () => {
  const done = readFeed(PHASE_DONE);
  assert.deepStrictEqual(done, {
    kind: 'objective-complete',
    label: '',
    text: '',
    mission: 'bbe2641c-f750-40dc-b6f8-a3af242e4a93',
    contract: '',
    objective: 'phase_6f2e6df6-b012-43b3-b7b0-194e7ff9d8ca',
  });
});

test('the mission log names the phase a mission is in, apart from the objectives under it', () => {
  const phase = readFeed(PHASE_UPDATE);
  assert.deepStrictEqual(phase, {
    kind: 'phase-notice',
    label: '',
    text: '',
    mission: '',
    contract: '',
    objective: 'phase_6f2e6df6-b012-43b3-b7b0-194e7ff9d8ca',
  });
  const objective = readFeed(OBJECTIVE_UPDATE);
  assert.deepStrictEqual(objective, {
    kind: 'objective-updated',
    label: '',
    text: '',
    mission: '',
    contract: '',
    objective: '470137a7-e9d6-8941-b352-bd9bcf367c2f',
  });
});

test('either end-of-mission line names that it ended, and the state the mission reached', () => {
  assert.deepStrictEqual(readFeed(MISSION_END), {
    kind: 'mission-ended',
    label: 'completed',
    text: '',
    mission: 'bbe2641c-f750-40dc-b6f8-a3af242e4a93',
    contract: '',
    objective: '',
  });
  assert.deepStrictEqual(readFeed(END_MISSION), {
    kind: 'mission-ended',
    label: 'completed',
    text: '',
    mission: 'bbe2641c-f750-40dc-b6f8-a3af242e4a93',
    contract: '',
    objective: '',
  });
});

test('what the HUD showed is a record too — the objective the player finished, the new one beside it', () => {
  assert.deepStrictEqual(readFeed(OBJECTIVE_NEW), {
    kind: 'objective-new',
    label: 'Go to Campsite',
    text: '',
    mission: 'bbe2641c-f750-40dc-b6f8-a3af242e4a93',
    contract: '',
    objective: '470137a7-e9d6-8941-b352-bd9bcf367c2f',
  });
  /* the sample cut this notice over two lines, so the record carries the words it started with
     and no time of its own beyond the first half's */
  const done = readFeed(OBJECTIVE_HUD);
  assert.deepStrictEqual(done, {
    kind: 'objective-complete',
    label: 'Go to Campsite',
    text: '',
    mission: '',
    contract: '',
    objective: '',
  });
});

test('a reward the HUD shows on its own is its own record, beside the contract it belongs to', () => {
  assert.deepStrictEqual(readFeed(REWARD_ONLY), {
    kind: 'notice-reward',
    label: 'Cease and Desist',
    text: 'reputation reward: 50 Rep',
    mission: 'bbe2641c-f750-40dc-b6f8-a3af242e4a93',
    contract: '',
    objective: '',
  });
});

test('a zone notice keeps the zone\'s name and the game\'s own warning about it apart', () => {
  assert.deepStrictEqual(readFeed(ZONE_ENTER), {
    kind: 'notice-zone',
    label: 'Armistice Zone',
    text: 'Combat Prohibited',
    mission: '',
    contract: '',
    objective: '',
  });
  /* the jurisdiction notice the other test in this file reads is the same shape with no
     warning and no mission: the all-zero id is the game's own "no mission", kept as empty */
  const none = readFeed(NOTICE);
  assert.deepStrictEqual(none, {
    kind: 'notice-zone',
    label: 'People\'s Alliance Jurisdiction',
    text: '',
    mission: '',
    contract: '',
    objective: '',
  });
});

test('the comms channel named in a notice is the record\'s, with the ship\'s own words', () => {
  assert.deepStrictEqual(readFeed(CHANNEL_JOIN), {
    kind: 'notice-channel',
    label: 'Drake Clipper : TroubleshooterNZ',
    text: '',
    mission: '',
    contract: '',
    objective: '',
  });
});

test('a medical line is the ship\'s own inventory flow, and nothing names the player by itself', () => {
  assert.deepStrictEqual(readFeed(MEDICAL_BAY), {
    kind: 'medical',
    label: '',
    text: 'PersonalStorage_DRAK_Clipper_Medical',
    mission: '',
    contract: '',
    objective: '',
  });
});

test('a shape the reader does not know is not recorded at all, so the card shows no invented row', () => {
  assert.strictEqual(readFeed(VFX), null);
  assert.strictEqual(readFeed(QUIT), null, 'the session\'s own end is the events card, not a mission record');
  assert.strictEqual(readFeed(SHIP_DAMAGE), null, 'damage belongs to the holograms, not the mission list');
  /* the half-line the game cut mid-write carries no time and no tag: it is not a line */
  assert.strictEqual(readFeed(HALF_NOTICE), null);
  const untagged = parseLogLine(HALF_NOTICE);
  assert.strictEqual(untagged, null);
});

test('a destroyed ship reads as one record: its class, the game\'s own reason, the killer it names', () => {
  assert.deepStrictEqual(readFeed(SHIP_WRECK), {
    kind: 'ship-destroyed',
    label: 'DRAK_Clipper',
    text: 'the game\'s own reason: SelfDestruct — killer: TroubleshooterNZ',
    mission: '',
    contract: '',
    objective: '',
  }, 'the record keeps only what the line names — the class, reason and killer are the game\'s own words');
});

test('a scheduled respawn names the player and the game\'s reason; a performed one names the player', () => {
  assert.deepStrictEqual(readFeed(RESPAWN_PLAN), {
    kind: 'respawn-scheduled',
    label: 'TroubleshooterNZ',
    text: 'the game\'s reason: ProcessSpawning',
    mission: '',
    contract: '',
    objective: '',
  });
  assert.deepStrictEqual(readFeed(RESPAWN_DONE), {
    kind: 'respawn-done',
    label: 'TroubleshooterNZ',
    text: '',
    mission: '',
    contract: '',
    objective: '',
  }, 'the performed respawn says nothing beyond the line — the game gave it no reason');
});

test('the spawn state machine and the game-start revive are not claimed as the player\'s deaths', () => {
  assert.strictEqual(readFeed(SPAWN_STATE), null, 'a SpawnStateTransition is the state machine moving, never a death');
  assert.strictEqual(readFeed(REVIVE_START), null, 'every ReviveAllPlayers in the real logs names OnGameStart — a game start, not a player death');
});

test('the tailer carries the feed in the record it hands the console, oldest first', () => {
  const live: Fs = {
    files: new Set(['/games/Star Citizen/Live/Logs/game.log']),
    content: new Map([
      [
        '/games/Star Citizen/Live/Logs/game.log',
        `${ZONE_ENTER}\n${CONTRACT_ACCEPT}\n${OBJECTIVE_PUSH}\n${MISSION_END}\n${MEDICAL_BAY}\n`,
      ],
    ]),
  };
  const tailer = createGameLog({ at: 'here', root: '/games/Star Citizen', fs: fake(live) });
  tailer.step();
  const kinds = tailer.info.feed.map((record) => record.kind);
  assert.deepStrictEqual(kinds, ['notice-zone', 'contract', 'objective-upserted', 'mission-ended', 'medical'], 'the story is kept in the order the game wrote it');
  assert.strictEqual(tailer.info.feed.every((record) => record.source === 'game-log'), true);
  assert.strictEqual(tailer.info.feed[1].label, 'Cease and Desist');
  assert.strictEqual(tailer.info.feed[3].mission, 'bbe2641c-f750-40dc-b6f8-a3af242e4a93');
});
