// The game log layer: the game's own `game.log`, read from the live game folder.
//
// The game writes this file at `<root>\<branch>\Logs\game.log`. On Windows `<root>` comes from the
// registry — `HKCU:\System\GameConfigStore\Children`, where `MatchedExeFullPath` is the game's own
// executable — which is what `Get-GameRootDirFromRegistry` does, ported here. On Linux nothing is
// ever guessed: the player names the folder in the console's live-folder field ("Select the 'Star
// Citizen' folder containing 'Live'" — the game's own wording, from `Open-LiveFolder`).
//
// The registry's root is not where the log is: the install root holds a branch folder — `Live` or
// `Legacy`, and on a player's own library spelled however they spelled it, e.g. `LIVE` — and the log
// is inside that branch. So the folder question descends by listing what is actually there rather
// than joining a guessed spelling: a `Live`-named child is opened, a branch with no `Logs\game.log`
// in it is refused naming the branch, and a root with no branch inside it is refused with the reason
// the player can act on. Auto-detection is only ever possible where the registry can answer AND the
// app is the game's own machine (`127.0.0.1`): a project opened across a LAN is on the streaming
// machine, whose registry knows nothing about the game's install.
//
// The log is a transcript of the game's own notices (`<time> [Level] <Tag> message [Team][System]`),
// not a game-state feed. What it says feeds three things: the events card (a tagged notice at
// a time, verbatim), the mission record the Dashboard card prints — contracts, mission and
// objective states, the zone and comms notices — and the damage/injury marks on the holograms.
// A line counts as damage only when the game itself said so; when the log reports none, the
// holograms carry no marks. They are never filled from telemetry-derived state — the telemetry's
// damage flags are a guess about what hurt the ship, not a record that it was hurt.
//
// The parsing is grounded in the real sample at `/home/trbl/shared/Game.log` (7,855 lines): its tags
// are notices like `SHUDEvent_OnNotification` and `AttachmentReceived`; its only "damage" hits are
// VFX child-effect `[Error]` lines, and it has no health, injury or shield lines at all. A session
// that never flew under fire really does report no marks, and this module says so rather than
// inventing some.
//
// The file is one the game appends to while it runs, so it is tailed: each read takes only the bytes
// after the last read. A line cut at a read boundary is kept until the game finishes writing it; a
// file that got smaller (the game rotated it) is re-read from 0 and the info says so.

import { statSync, readFileSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createLogger, type Logger } from './logger.ts';

export interface GameLogEvent {
  /** When the game wrote it, UTC ms, or `null` when the line carried no timestamp. */
  time: number | null;
  /** The tag the game wrote, e.g. `SHUDEvent_OnNotification`. */
  tag: string;
  /** The message the game wrote, verbatim and single-line. */
  text: string;
  /** The system names the line carries, e.g. `[Team_CoreGameplayFeatures][Inventory]`. */
  system: string;
}

export interface GameLogInfo {
  /** Where the folder came from: the registry, the player's field, or nothing. */
  source: 'windows-registry' | 'player' | 'none';
  root: string | null;
  /** The branch folder the log was found in, spelled as the disk spells it, or `null`. */
  branch?: string | null;
  /** The log file itself. */
  file: string | null;
  /**
   * The live-branch folders under `root`, by full path and spelled as the disk spells them. The
   * card offers these to open, because a library root with a `LIVE` inside it is the common shape.
   */
  liveFolders?: string[];
  /** Is the file being followed right now? */
  watching: boolean;
  linesRead: number;
  events: GameLogEvent[];
  /** Lines that reported damage to the ship, verbatim. */
  shipDamageLines: string[];
  /** Lines that reported injury to the player's suit or body, verbatim. */
  suitDamageLines: string[];
  /** Structured injuries parsed from the game's own medical notices, one per body part. */
  injuries: InjuryRecord[];
  /** The same damage marks in structured form: time, ship/suit, and the verbatim line. */
  damage: DamageRecord[];
  /** The mission record — contracts, mission and objective states, zone and comms notices —
     oldest first, each line the game's own words. Read on every line, kept below FEED_CAP. */
  feed: FeedRecord[];
  /** The archive session the live reading is being written to, or `null` when none is open. */
  sessionId?: string | null;
  /** Whether this machine could find the install on its own at all, and what stopped it. */
  autoDetect?: boolean;
  note?: string;
  error: string | null;
}

/** A tag the game wrote. `SHUDEvent_OnNotification` is a notification; the rest is the log's own. */
const TAG_KEEP = /^(?:SHUDEvent_OnNotification|AccountLoginCharacterStatus_Character|ItemPortItemParked|LandingArea_UnregisterFromExternalSystems_StowingVehicle|CInsuranceComponent::ResolveInsurancePromise|AttachmentReceived|SystemQuit|SystemInitiated_ShenCloud|ClientShutdown|CloudClientRequestShutdown|GameVersion)$/;

/* The kinds the mission reader knows, exactly — the card prints these words, and a line the
   reader does not classify here is not recorded at all, so this list is the whole truth of
   what the Dashboard can say. */
export const FEED_KINDS = [
  'contract', // a contract accepted — the SHUD's own "Contract Accepted:" notice
  'contract-changed', // the game replaced the contract while playing ("Contract Changed")
  'mission-start', // the mission begun — the mission log's own MissionStart comms line
  'mission-ended', // the mission ended — MissionEnded, <EndMission>, and the state it reached
  'objective-new', // an objective the SHUD announced — "New Objective: Go to Campsite"
  'objective-upserted', // an objective the mission services handed the player, still in progress
  'objective-complete', // an objective completed — the push message or the HUD's own notice
  'objective-failed', // an objective failed or abandoned
  'objective-updated', // the mission log rewrote an objective's display entry
  'phase-notice', // the mission's current phase — the id=phase_… lines the mission log keeps
  'notice-zone', // a zone notice the HUD raised — Ungoverned Jurisdiction, Armistice, ...
  'notice-channel', // the comms channel joined or left — the ship's own radio
  'notice-reward', // a reward the HUD showed on its own — the "[50 Rep]" beside a contract
  'medical', // medical inventory token flow — putting things back, never injury by itself
  'ship-destroyed', // a ship destroyed — <Vehicle Destroyed>, the game's own reason and killer
  'respawn-scheduled', // a respawn scheduled — [EASpawn] ScheduleRespawn, with the game's reason
  'respawn-done', // the respawn performed — [EASpawn] PerformRespawn, the player by name
];

/* One line of the mission record. `label` is the thing's own name where the line names one —
   the contract's title, the objective's words the HUD showed, the comms channel — and empty
   where the line only names an id. `text` is the game's own words for anything else the row
   needs (the reward amount, a zone's "Combat Prohibited"), kept verbatim because the wording
   is the game's, not ours. `mission`, `contract` and `objective` carry the ids the line names,
   empty when it does not; the game's all-zero ids mean "no mission" and are kept as empty.
   `at` is the line's own time in UTC ms, 0 when the line carried none. */
export interface FeedRecord {
  at: number;
  kind: string;
  label: string;
  text: string;
  source: string;
  mission: string;
  contract: string;
  objective: string;
}

/** One structured damage mark, kept beside the verbatim line so the archive and DB can project it. */
export interface DamageRecord {
  at: number;
  who: 'ship' | 'suit';
  line: string;
}

/** The body parts the game's medical notices name, in the pilot hologram's vocabulary. */
export const INJURY_PARTS = ['head', 'torso', 'left_arm', 'right_arm', 'left_leg', 'right_leg'] as const;
export type InjuryPart = typeof INJURY_PARTS[number];

/** One injury the game's log reported. The latest record per part is kept until the file changes. */
export interface InjuryRecord {
  at: number;
  part: InjuryPart;
  /** minor, moderate, severe or critical (or unknown when the notice names none). */
  severity: string;
  /** The medical tier the notice named: 1 the best, 3 a med pen; 0 when the line named none. */
  tier: number;
  line: string;
}

/* The cap on kept records. A long session logs a few hundred mission lines; the card shows
   the newest rows of the list, and the list stays oldest-first so the story reads in order. */
const FEED_CAP = 400;

/** Tags that name damage to the ship or to the player. Nothing here guesses. */
const DAMAGE_TAGS = /(?:^|::)(?:Damage|Damaged|Destroyed|Wrecked|Exploded)$/;
const SHIP_DAMAGE_WORDS = /\b(?:hull|ship|shield|armor)\b.*\bdamage\b|\bdamage\b.*\b(?:hull|ship|shield|armor)\b/i;
const SUIT_DAMAGE_WORDS = /\b(?:suit|injury|injuri[sz]ed?|trauma|medical|body|helmet)\b/i;

/** The line the game writes when it closes. Nothing after it belongs to this session. */
export const QUIT_TAG = 'SystemQuit';

/** The registry's own name for the game's executable. `StarCitizen.exe` sits under `Live\Binaries`. */
const GAME_EXE = 'starcitizen.exe';

/** The words the player sees when the folder is missing — the game's own words. */
export const GAME_FOLDER_QUESTION = "Select the 'Star Citizen' folder containing 'Live'";

export function parseLogLine(line: string): GameLogEvent | null {
  const match = /^<(\d{4}-\d{2}-\d{2}T[\d:.]+Z)>\s+\[(Notice|Warning|Error|Fatal)\]\s+<([^>]+)>(.*)$/.exec(line);
  if (match === null) return null;
  const at = Date.parse(match[1]);
  const rest = match[4] ?? '';
  const systemMatch = /((?:\[[^\]]+\])+)\s*$/.exec(rest);
  const system = systemMatch?.[1] ?? '';
  const text = (systemMatch === null ? rest : rest.slice(0, systemMatch.index)).trim();
  return {
    time: Number.isNaN(at) ? null : at,
    tag: match[3],
    text,
    system,
  };
}

/** Does this line report damage, and to whom? Only the game's own words count. */
export function damageFor(event: GameLogEvent): 'ship' | 'suit' | null {
  if (DAMAGE_TAGS.test(event.tag)) return event.text.toLowerCase().includes('suit') ? 'suit' : 'ship';
  const haystack = `${event.tag} ${event.text}`;
  if (SHIP_DAMAGE_WORDS.test(haystack)) return 'ship';
  // A suit word alone is not a record of injury — "body" appears in ordinary notices. The line
  // has to say the damage happened, which is why the VFX `[Damage_Hit]` errors answer null:
  // they name neither the suit nor the player.
  if (SUIT_DAMAGE_WORDS.test(haystack) && /\bdamage|destroyed|injur|trauma/i.test(haystack)) return 'suit';
  return null;
}

/** One parsed line's structured damage mark, or `null` when the line reports none. */
export function damageRecordFor(event: GameLogEvent, line: string): DamageRecord | null {
  const who = damageFor(event);
  if (who === null) return null;
  return { at: event.time ?? 0, who, line };
}

/* The game's HUD medical notices read like:
     Added notification "Minor Injury Detected - Left arm - Tier 2 Treatment Required" ...
   Older or shorter logs may just say "Head trauma - Tier 1"; the parser accepts both and maps
   the named body region to the pilot hologram's six marker places. */
const INJURY_PART_MATCHERS: [InjuryPart, RegExp][] = [
  ['left_arm', /\bleft\s+(?:upper\s+|lower\s+|fore\s*)?(?:arm|shoulder|hand)\b|\barm\s*(?:on\s*)?left\b/],
  ['right_arm', /\bright\s+(?:upper\s+|lower\s+|fore\s*)?(?:arm|shoulder|hand)\b|\barm\s*(?:on\s*)?right\b/],
  ['left_leg', /\bleft\s+(?:upper\s+|lower\s+)?(?:leg|thigh|calf|shin|knee|foot|ankle)\b|\bleg\s*(?:on\s*)?left\b/],
  ['right_leg', /\bright\s+(?:upper\s+|lower\s+)?(?:leg|thigh|calf|shin|knee|foot|ankle)\b|\bleg\s*(?:on\s*)?right\b/],
  ['head', /\bhead(?:\s+trauma)?\b|\bcranium\b|\bskull\b/],
  ['torso', /\btorso\b|\bchest\b|\babdomen\b|\bwaist\b/],
];

function injuryPartOf(text: string): InjuryPart | null {
  for (const [part, pattern] of INJURY_PART_MATCHERS) {
    if (pattern.test(text)) return part;
  }
  return null;
}

function severityForTier(tier: number): string {
  if (tier === 1) return 'severe';
  if (tier === 2) return 'moderate';
  if (tier === 3) return 'minor';
  return 'unknown';
}

function tierForSeverity(severity: string): number {
  if (severity === 'severe' || severity === 'critical') return 1;
  if (severity === 'moderate') return 2;
  if (severity === 'minor') return 3;
  return 0;
}

/** One parsed medical notice, or `null` when the line is not an injury notification. */
export function injuryFor(event: GameLogEvent, line = event.text): InjuryRecord | null {
  const text = event.text.replace(/[-_/]+/g, ' ').replace(/\s+/g, ' ').trim();
  const lower = text.toLowerCase();
  const detected = /\binjury\s+detected\b/.test(lower);
  const trauma = /\btrauma\b/.test(lower);
  const wounded = /\binjur(?:y|ies|ed)\b|\btrauma\b|\bwound\b|\bmedical\b/.test(lower);
  const tierMatch = /\btier\s*([0-9]+)\b/.exec(lower);
  if (!detected && !(trauma && wounded)) {
    // A bare "Tier 2" line still counts when the same notification names an injury word and a part.
    if (!(tierMatch !== null && wounded)) return null;
  }
  const part = injuryPartOf(lower);
  if (part === null) return null;
  const severityMatch = /\b(minor|moderate|severe|critical)\b/.exec(lower);
  const tier = tierMatch === null ? 0 : Number(tierMatch[1]);
  const severity = severityMatch === null ? severityForTier(tier) : severityMatch[1];
  return {
    at: event.time ?? 0,
    part,
    severity,
    tier: tier === 0 ? tierForSeverity(severity) : tier,
    line,
  };
}

/** Keep the newest injury for each body part, in the pilot's part order. */
function recordInjury(list: InjuryRecord[], record: InjuryRecord): void {
  const at = list.findIndex((existing) => existing.part === record.part);
  if (at >= 0) list.splice(at, 1);
  list.push(record);
  list.sort((a, b) => INJURY_PARTS.indexOf(a.part) - INJURY_PARTS.indexOf(b.part));
}

/**
 * The fingerprint of a log's opening line. It is stable while the game appends to the same file
 * and changes when the game replaces `game.log` with a new session's file. A file with no complete
 * line yet has no fingerprint, because its opening line is still being written.
 */
export function logFingerprint(bytes: Buffer): string {
  const newline = bytes.indexOf(0x0a);
  if (newline < 0) return '';
  const first = bytes.subarray(0, Math.min(newline, 512));
  return createHash('sha256').update(first).digest('hex');
}

/* An id the line names. The mission services write `mission_id`, the HUD writes `MissionId:
   [uuid]`, the end-of-mission line writes `MissionId[uuid]` — one pattern for all three. An
   all-zero id is the game's own "no mission", so it answers empty rather than a placeholder. */
/* An id the line names. The mission services write `mission_id`, the HUD writes `MissionId:
   [uuid]`, the end-of-mission line writes `MissionId[uuid]` — one pattern for all three. A
   phase's id is spelled `phase_…` beside `objective_id`, so the prefix is kept: naming the
   phase is the fact, not a mangled uuid. An all-zero id is the game's own "no mission". */
const FEED_ID = (name: string) => new RegExp(String.raw`${name}[ _]?id[:\s\[]*((?:phase_)?[0-9a-fA-F-]{8}[0-9a-fA-F-]*)`, 'i');
const ZERO_ID = /^0{8}-0{4}-/;

function idOf(re: RegExp, text: string): string {
  const match = re.exec(text);
  if (match === null) return '';
  return ZERO_ID.test(match[1]) ? '' : match[1];
}

/* The words inside the HUD's own markup. A notification's text is quoted, its emphasis is
   `<EM4>…</EM4>`, and the queue bookkeeping after the closing quote is not part of it. */
const NOTICE_QUOTED = /Added notification "([^"]*)/;
const NOTICE_EMPHASIS = /<EM4>\[([^\]]*)\]<\/EM4>/;

function noticeOf(text: string): { clean: string; reward: string } {
  const quoted = NOTICE_QUOTED.exec(text);
  if (quoted === null) return { clean: '', reward: '' };
  const emphasis = NOTICE_EMPHASIS.exec(quoted[1]);
  const clean = quoted[1].replace(NOTICE_EMPHASIS, '').replace(/:\s+$/, '').trim();
  return { clean, reward: emphasis === null ? '' : emphasis[1].trim() };
}

/* A contract line reads "Title - (Who offered it)"; the title alone is the name. */
function contractTitle(words: string): string {
  const cut = / - \([^)]*\)/.exec(words);
  return cut === null ? words.trim() : words.slice(0, cut.index).trim();
}

/* The mission record reader. Every shape here is one the real sample at `test/Game.log`
   actually writes — see docs/event-feed.md — and a line none of them matches is not recorded
   at all, so the card never shows a row the game did not write. The state pushes and the HUD
   notices are read separately on purpose: the `<UpdateNotificationItem>` lines only repeat a
   notice the SHUD line already carried, with the game's own fade actions beside them. */
export function feedFor(event: GameLogEvent): FeedRecord | null {
  const at = event.time ?? 0;
  const text = event.text;
  const tag = event.tag;

  const make = (kind: string, label: string, more: string, mission: string, contract: string, objective: string): FeedRecord => ({
    at,
    kind,
    label,
    text: more,
    source: 'game-log',
    mission,
    contract,
    objective,
  });

  if (tag === 'MissionEnded' || tag === 'EndMission') {
    const mission = idOf(FEED_ID('mission'), text);
    const state = /mission_state\s+([A-Z_]+)|CompletionType\[([^\]]*)\]/.exec(text);
    const reached = state === null ? '' : (state[1] ?? state[2] ?? '').toLowerCase().replace(/^mission_state_/, '');
    const label = reached.includes('completed') || reached === 'complete' ? 'completed' : reached.includes('failed') || reached.includes('abandon') ? 'failed' : '';
    return make('mission-ended', label, '', mission, '', '');
  }

  if (tag.includes('MissionStartComms')) {
    return make('mission-start', '', '', idOf(FEED_ID('mission'), text), idOf(FEED_ID('contract'), text), '');
  }

  if (tag === 'ObjectiveUpserted') {
    const state = /state\s+([A-Z_]+)/.exec(text);
    if (state === null) return null;
    const created = /created\s+(\d)/.exec(text);
    const again = created !== null && created[1] === '0';
    const mission = idOf(FEED_ID('mission'), text);
    const objective = idOf(FEED_ID('objective'), text);
    if (state[1].includes('COMPLETED')) return make('objective-complete', '', '', mission, '', objective);
    if (state[1].includes('FAILED') || state[1].includes('ABANDON')) return make('objective-failed', '', '', mission, '', objective);
    // A push that re-states an objective the player is already in (the sample does this at
    // 21:40:33 for a still-hidden one) is the services' bookkeeping, not a record.
    if (again) return null;
    return make('objective-upserted', '', '', mission, '', objective);
  }

  if (tag === 'CMissionLogEntry::UpdateActiveObjective') {
    const named = /id=(phase_)?([0-9a-fA-F-]{8}[0-9a-fA-F-]*)/.exec(text);
    if (named === null) return null;
    const id = `${named[1] ?? ''}${named[2]}`;
    if (named[1] !== undefined && named[1] !== '') return make('phase-notice', '', '', '', '', id);
    return make('objective-updated', '', '', '', '', id);
  }

  /* Medical: the sample's medical lines are all the ship's own inventory-token flow — the
     player taking or putting back an item in a compartment named Medical. That is not injury,
     so the record keeps no invented label; the subject's own name is the game's words. */
  if (tag === 'Inventory Token Flow') {
    if (!/[Mm]edical/.test(text)) return null;
    const subject = /(?:Inventory|Entity)\[([A-Za-z0-9_]+_medical[A-Za-z0-9_]*)/i.exec(text);
    if (subject === null) return null;
    return make('medical', '', subject[1], '', '', '');
  }

  if (tag === 'SHUDEvent_OnNotification') {
    const notice = noticeOf(text);
    if (notice.clean === '') return null;
    const words = notice.clean;
    const reward = notice.reward;
    const accepted = /^Contract Accepted:\s*(.*)$/is.exec(words);
    if (accepted !== null) {
      const title = contractTitle(accepted[1]);
      return make('contract', title, reward === '' ? '' : `reputation reward: ${reward}`, idOf(FEED_ID('Mission'), text), '', '');
    }
    const changed = /^Contract Changed:\s*(.*)$/is.exec(words);
    if (changed !== null) return make('contract-changed', contractTitle(changed[1]), '', idOf(FEED_ID('Mission'), text), '', '');
    const announced = /^New Objective:\s*(.*)$/is.exec(words);
    if (announced !== null) return make('objective-new', announced[1].trim(), '', idOf(FEED_ID('Mission'), text), '', idOf(FEED_ID('Objective'), text));
    const done = /^Objective Complete:\s*(.*)$/is.exec(words);
    if (done !== null) return make('objective-complete', done[1].trim(), '', idOf(FEED_ID('Mission'), text), '', idOf(FEED_ID('Objective'), text));
    const failed = /^Objective Failed:\s*(.*)$/is.exec(words);
    if (failed !== null) return make('objective-failed', failed[1].trim(), '', idOf(FEED_ID('Mission'), text), '', idOf(FEED_ID('Objective'), text));
    const channel = /channel '([^']*)'/i.exec(words);
    if (channel !== null) return make('notice-channel', channel[1], '', '', '', '');
    const zone = /^(Entered|Entering|Left|Leaving)\s+(.*)$/i.exec(words);
    if (zone !== null) {
      /* "Entering Armistice Zone - Combat Prohibited" — the zone's name and the game's own
         warning about it are two facts, so the row keeps the name and quotes the warning. */
      const parts = zone[2].split(/ - /);
      return make('notice-zone', parts[0].trim(), parts.slice(1).join(' - ').trim(), '', '', '');
    }
    // The reward the HUD shows by itself, beside a contract it never re-announces ("Cease
    // and Desist … [50 Rep]" at mission's end). Same markup as an accepted contract's.
    if (reward !== '') return make('notice-reward', contractTitle(words), `reputation reward: ${reward}`, idOf(FEED_ID('Mission'), text), '', '');
    return null;
  }
  /* A ship destroyed, the game's own reason. The line names the class, the owner and driver
     ids, and the killer by handle — "killer 'X'" is a kill *credit*, not a death tag, and the
     only "kills" the real logs ever write are this handle and a contract title. */
  if (tag === 'Vehicle Destroyed') {
    const vessel = /^Vehicle\s+'([^']+)'[^']*class\s+'([^']*)'/.exec(text);
    if (vessel === null) return null;
    const detail = (name: RegExp): string => {
      const found = name.exec(text);
      return found === null ? '' : found[1];
    };
    const reason = detail(/destroyed:\s*reason\s+\[([^\]]*)\]/);
    const killer = detail(/killer\s+'([^']*)'/);
    return make(
      'ship-destroyed',
      vessel[2] === '' ? vessel[1] : vessel[2],
      killer === '' ? `the game's own reason: ${reason}` : `the game's own reason: ${reason} — killer: ${killer}`,
      '',
      '',
      '',
    );
  }
  /* The [EASpawn] lines: a scheduled respawn names the player and the game's reason for the
     spawn, a performed one names the player by name and id. SpawnStateTransition and ReviveAll
     Players are the state machine's and a game-start's — neither is claimed as the player's
     death, and the census says ReviveAllPlayers only ever fired at a game start. */
  if (tag === '[EASpawn] ScheduleRespawn' || tag === '[EASpawn] PerformRespawn') {
    const player = /player:([^\s]+)\s+id:(\d+)/.exec(text);
    if (player === null) return null;
    const why = /reason:([^\s]+)/.exec(text);
    if (tag === '[EASpawn] ScheduleRespawn') {
      return make('respawn-scheduled', player[1], why === null ? '' : `the game's reason: ${why[1]}`, '', '', '');
    }
    return make('respawn-done', player[1], '', '', '', '');
  }

  return null;
}

export function gameRootFromExe(exe: string): string | null {
  const parts = exe.split('\\');
  // SC-VRse's `(Get-Item exe.Directory.FullName).Parent.Parent`: the exe's own directory, then two
  // levels up from that — three path components off the exe's full name. A shallow path has no
  // grandparent, and the answer is null, not a guess.
  if (parts.length < 4) return null;
  const named = parts.slice(0, parts.length - 3);
  return named.length === 0 ? null : named.join('\\');
}

/** The registry is shell. It stays injectable so tests and non-Windows machines never shell out. */
export interface RegRunner {
  run: (args: string[]) => { exitCode: number; stdout: string };
}

const DEFAULT_REG: RegRunner = {
  run: (args: string[]) => {
    const done = spawnSync('reg', args);
    return { exitCode: done.status ?? 1, stdout: String(done.stdout ?? '') };
  },
};

/** What to ask the registry for. The same keys SC-VRse asks with. */
const REG_QUERY = ['query', 'HKCU\\System\\GameConfigStore\\Children', '/s', '/f', 'MatchedExeFullPath'];

/** The registry scan, ported from `Get-GameRootDirFromRegistry`: the entry whose exe is the game's. */
export function findWindowsGameRoot(reg: RegRunner = DEFAULT_REG): string | null {
  const done = reg.run(REG_QUERY);
  if (done.exitCode !== 0) return null;
  return parseRegOutput(done.stdout);
}

/** The lines `reg query` writes for `MatchedExeFullPath`, one of which is the game's own. */
export function parseRegOutput(stdout: string): string | null {
  for (const line of stdout.split(/\r?\n/)) {
    const match = /MatchedExeFullPath\s+REG_SZ\s+(.+)$/.exec(line);
    if (match === null) continue;
    const exe = match[1].trim();
    if (!exe.toLowerCase().endsWith(GAME_EXE)) continue;
    const root = gameRootFromExe(exe);
    if (root !== null) return root;
  }
  return null;
}

/** Join with the separator the path already uses, so a `C:\` root never gets mangled here. */
export function joinPath(root: string, parts: string[]): string {
  const sep = root.includes('\\') ? '\\' : '/';
  let joined = root;
  for (const part of parts) joined = `${joined}${sep}${part}`;
  return joined;
}

/**
 * The branch folders the game writes into. `Live` and `Legacy` are the game's own two names,
 * matched case-insensitively because a player's own library may spell either of them `LIVE`;
 * `PTU` is deliberately absent — the game's `Open-LiveFolder` dialog offers the two, and guessing
 * a third branch is exactly what a wrong guess would put a log in.
 */
const BRANCH_NAMES = ['live', 'legacy'];

/** Is this path a folder this machine can read at all? */
export interface LogFs {
  exists: (path: string) => boolean;
  /** The names inside a folder, as they are on disk, or `[]` when it is not a folder. */
  list: (path: string) => string[];
  /**
   * The bytes after `from`, the file's whole size and the prefix fingerprint of its opening line.
   * The fingerprint is what distinguishes a rotated file from the same file still being appended.
   */
  read: (path: string, from: number) => { bytes: Buffer; size: number; fingerprint?: string };
}

const DEFAULT_FS: LogFs = {
  exists: (path: string) => {
    try {
      const kind = statSync(path);
      return kind.isFile();
    } catch {
      return false;
    }
  },
  list: (path: string) => {
    try {
      return readdirSync(path);
    } catch {
      return [];
    }
  },
  read: (path: string, from: number) => {
    const bytes = readFileSync(path);
    return { bytes: bytes.slice(from), size: bytes.length, fingerprint: logFingerprint(bytes) };
  },
};

/** The log's own name, and the folder it is kept in — the game's spelling. */
const LOG_NAME = 'game.log';
const LOG_DIR = 'Logs';

/** Is there a `game.log` under this folder, in `<folder>\Logs\game.log` or `<folder>\game.log`? */
function logUnder(folder: string, fs: LogFs): string | null {
  const direct = joinPath(folder, [LOG_DIR, LOG_NAME]);
  if (fs.exists(direct)) return direct;
  const bare = joinPath(folder, [LOG_NAME]);
  return fs.exists(bare) ? bare : null;
}

/**
 * Which folders inside `root` are live-install branches, by full path and spelled as the disk
 * spells them. This is the answer behind the card's ask: the install root is never the log's
 * folder, so the card can offer a branch the listing actually found.
 */
export function liveFoldersUnder(root: string, fs: LogFs = DEFAULT_FS): string[] {
  const trimmed = root.trim();
  if (trimmed === '') return [];
  const found: string[] = [];
  for (const name of fs.list(trimmed)) {
    const lower = name.toLowerCase();
    let branch = false;
    for (const named of BRANCH_NAMES) if (lower === named) branch = true;
    if (branch) found.push(joinPath(trimmed, [name]));
  }
  return found;
}

/**
 * A live folder is only a live folder if the game has written into it: `Live` wins, `Legacy`
 * is the other branch, and either way there must be a `Logs/game.log` inside.
 */
export interface GameLogOptions {
  /** Where the log is read: this machine (`here`) or the bridge's (`bridge` — it waits). */
  at: 'here' | 'bridge';
  /** A folder named before boot: `.env` on Windows, the console's field at run time. */
  root?: string | null;
  /** How many events to keep, so a long session's log cannot grow the payload without bound. */
  eventKeep?: number;
  /**
   * Where the app is opened. Auto-detection needs the app to BE the game's machine: a project at
   * any other address sits on the streaming machine, whose registry knows nothing about an install
   * the game wrote somewhere else. The host comes from the config, not from a guess.
   */
  appHost?: string;
  /** Over the top of the fs and the registry, so tests and other machines decide what runs. */
  fs?: LogFs;
  registry?: RegRunner;
  logger?: Logger;
  /** The persistent archive this reading appends its parsed records to, when one is enabled. */
  archive?: GameLogArchive;
}

/** The slice of `LogArchive` the tailer uses, kept structural so the log layer stays independent. */
export interface GameLogArchive {
  resume: (file: string) => { file: string; sessionId: string; offset: number; fingerprint: string } | null;
  start: (file: string, meta: { origin: string; branch: string }, fingerprint: string) => string;
  append: (sessionId: string, offset: number, feed: FeedRecord | null, damage: DamageRecord | null) => boolean;
  advance: (sessionId: string, file: string, offset: number, fingerprint: string) => void;
  clear: (endedAt?: number) => void;
  recordsOf?: (sessionId: string) => Array<FeedRecord | DamageRecord | { type: string }>;
}

/** The folder a path names, as its own last component — how a branch folder spells itself. */
function folderNameOf(path: string): string {
  const parts = path.split(/[\\/]/);
  for (let i = parts.length - 1; i >= 0; i -= 1) if (parts[i] !== '') return parts[i];
  return '';
}

/**
 * The live folder under a named path, or the reason there is none. The named path may already be
 * the live folder (the player typed `Q:\games\StarCitizen\LIVE`) or the library root above it
 * (`Q:\games\StarCitizen`, whose `LIVE` child is the live one); both work, and neither is
 * guessed at. The branches that exist are reported even when none has a log, because the card
 * offers one of them as the next step — the refusal is only the end of the road when the folder
 * named has no live branch in it at all.
 */
export interface GameLogFolder {
  file: string | null;
  /** The branch folder `file` was found in, spelled as the disk spells it, or `null`. */
  branch: string | null;
  /** The live-branch folders under the named path, by full path. */
  liveFolders: string[];
  error: string | null;
}

export function resolveGameLog(root: string, fs: LogFs = DEFAULT_FS): GameLogFolder {
  const trimmed = root.trim();
  if (trimmed === '') return { file: null, branch: null, liveFolders: [], error: 'no live game folder' };
  const own = logUnder(trimmed, fs);
  if (own !== null) return { file: own, branch: folderNameOf(trimmed), liveFolders: [], error: null };
  const liveFolders = liveFoldersUnder(trimmed, fs);
  for (const folder of liveFolders) {
    const file = logUnder(folder, fs);
    if (file !== null) return { file, branch: folderNameOf(folder), liveFolders, error: null };
  }
  if (liveFolders.length > 0) {
    return { file: null, branch: null, liveFolders, error: `no game.log in the live branches under ${trimmed}` };
  }
  return { file: null, branch: null, liveFolders: [], error: `no Live or Legacy branch under ${trimmed}` };
}

export interface GameLogState {
  info: GameLogInfo;
  setRoot: (root: string) => string | null;
  step: () => void;
}

export const GAME_LOG_KEEP_DEFAULT = 60;

/** The tailer. The info is the truth the console and the wall read; `step` appends what is new. */
export function createGameLog(options: GameLogOptions): GameLogState {
  const fs = options.fs ?? DEFAULT_FS;
  const registry = options.registry ?? DEFAULT_REG;
  const say = options.logger ?? createLogger('game-log');
  const keep = options.eventKeep ?? GAME_LOG_KEEP_DEFAULT;

  const info: GameLogInfo = {
    source: 'none',
    root: null,
    branch: null,
    file: null,
    liveFolders: [],
    watching: false,
    linesRead: 0,
    events: [],
    shipDamageLines: [],
    suitDamageLines: [],
    injuries: [],
    damage: [],
    feed: [],
    sessionId: null,
    /* auto-detection is only ever possible where both halves of the truth agree: the registry is a
       Windows thing, and the game's own install is only known to the machine the game runs on. An
       app opened across a LAN is on the streaming machine, whose registry answers nothing about the
       game — so there the folder is only ever the player's typing, and the note says why. */
    autoDetect: options.at === 'bridge'
      ? false
      : process.platform === 'win32' && (options.appHost ?? '127.0.0.1') === '127.0.0.1',
    note: options.at === 'bridge'
      ? 'the bridge reads the game log on the game PC, so the folder is named there'
      : process.platform === 'win32'
        ? (options.appHost ?? '127.0.0.1') === '127.0.0.1'
          ? 'this machine is where the game runs, so its own registry can find the install folder'
          : `the app is opened at ${options.appHost ?? ''}, which is not where the game runs — its registry knows nothing about the install, so name the live folder`
        : 'this machine is not Windows, so nothing is detected: name the live folder',
    error: options.at === 'bridge' ? 'the bridge reads the game log on the game PC' : null,
  };

  const named = (options.root ?? '').trim();
  if (named !== '') {
    const probe = resolveGameLog(named, fs);
    info.source = 'player';
    info.root = named;
    info.branch = probe.branch;
    info.liveFolders = probe.liveFolders;
    info.file = probe.file;
    info.error = probe.error;
  }

  /* where the next read starts in the file, whether the game already quit, and the opening-line
     fingerprint that tells the same file being appended to from a new session's replacement. */
  let offset = 0;
  let quit = false;
  let fingerprint = '';
  let sessionId: string | null = null;
  let resumeTried = false;

  function resetLive(): void {
    info.events = [];
    info.shipDamageLines = [];
    info.suitDamageLines = [];
    info.injuries = [];
    info.damage = [];
    info.feed = [];
    info.linesRead = 0;
    info.watching = false;
  }

  function resetArchiveReading(): void {
    options.archive?.clear();
    sessionId = null;
    info.sessionId = null;
    offset = 0;
    quit = false;
    fingerprint = '';
    resumeTried = false;
  }

  function startArchiveSession(file: string, fp: string): string | null {
    if (options.archive === undefined) {
      sessionId = null;
      return null;
    }
    const id = options.archive.start(file, {
      origin: info.source === 'none' ? 'unknown' : info.source,
      branch: info.branch ?? '',
    }, fp);
    sessionId = id;
    info.sessionId = id;
    return id;
  }

  function setRoot(root: string): string | null {
    const trimmed = root.trim();
    /* naming a folder starts a new reading. What another folder said, or what this one said
       before the player changed their mind, is not this folder's: the marks on the holograms
       follow the file that is open now, so an empty field means no marks. The archive closes the
       session it was writing and forgets the old cursor: the next file starts a new session. */
    resetLive();
    resetArchiveReading();
    if (trimmed === '') {
      /* the field was cleared: back to no folder, and the discovery path gets another try */
      info.source = 'none';
      info.root = null;
      info.branch = null;
      info.liveFolders = [];
      info.file = null;
      info.error = null;
      discover();
      return null;
    }
    const probe = resolveGameLog(trimmed, fs);
    info.source = 'player';
    info.root = trimmed;
    info.branch = probe.branch;
    /* the branches under the named folder travel with the answer: when the named path is a
       library root and a `LIVE` sits inside it, the card names that folder as the next step. */
    info.liveFolders = probe.liveFolders;
    info.file = probe.file;
    info.error = probe.error;
    return probe.error;
  }

  function discover(): void {
    if (options.at === 'bridge' || info.root !== null) return;
    if (process.platform !== 'win32') {
      info.error = 'no live game folder; the console field takes one';
      return;
    }
    const root = findWindowsGameRoot(registry);
    if (root === null) {
      info.error = 'no game folder in the registry; the console field takes one';
      return;
    }
    info.source = 'windows-registry';
    info.root = root;
    const probe = resolveGameLog(root, fs);
    /* the registry names the install ROOT, not the branch: the log lives inside the `Live` (or
       `Legacy`) folder under it, spelled however the player spelled it. Reaching the log is
       descending by listing what is there, never joining a guessed spelling — and the branches
       found travel with the answer, so the card can say which one it opened. */
    info.branch = probe.branch;
    info.liveFolders = probe.liveFolders;
    info.file = probe.file;
    info.error = probe.error;
  }

  /** Hydrate the live info from the archive's records when a restart resumes the same session. */
  function hydrateFromArchive(id: string): void {
    if (options.archive?.recordsOf === undefined) return;
    for (const raw of options.archive.recordsOf(id)) {
      const record = raw as unknown as { type?: string; kind?: string; who?: string; line?: string };
      if (record.type === 'feed' && record.kind !== undefined) {
        pushBounded(info.feed, raw as FeedRecord, FEED_CAP);
      } else if (record.type === 'damage' && (record.who === 'ship' || record.who === 'suit') && typeof record.line === 'string') {
        const mark = raw as unknown as DamageRecord;
        if (mark.who === 'ship') pushBounded(info.shipDamageLines, mark.line, 20);
        else {
          pushBounded(info.suitDamageLines, mark.line, 20);
          const parsed = parseLogLine(mark.line);
          if (parsed !== null) {
            const injury = injuryFor(parsed, mark.line);
            if (injury !== null) recordInjury(info.injuries, { ...injury, at: mark.at });
          }
        }
        pushBounded(info.damage, mark, 20);
      }
    }
  }

  function step(): void {
    discover();
    const file = info.file;
    if (file === null) return;

    let read = fs.read(file, offset);
    let fp = read.fingerprint;
    let replaced = read.size < offset || (fingerprint !== '' && fp !== undefined && fp !== fingerprint);

    /* First look at a file with no active session: continue the saved cursor when the same
       untouched file is still open, otherwise begin a new archive session. */
    if (sessionId === null && !resumeTried) {
      resumeTried = true;
      const cursor = options.archive?.resume(file) ?? null;
      const matches = cursor !== null
        && read.size >= cursor.offset
        && (cursor.fingerprint === '' || fp === undefined || cursor.fingerprint === fp);
      if (cursor !== null && matches) {
        offset = cursor.offset;
        fingerprint = cursor.fingerprint || fp || '';
        sessionId = cursor.sessionId;
        info.sessionId = sessionId;
        read = fs.read(file, offset);
        fp = read.fingerprint;
        replaced = read.size < offset || (fingerprint !== '' && fp !== undefined && fp !== fingerprint);
        if (!replaced) {
          hydrateFromArchive(sessionId);
          info.watching = true;
        }
      }
      if (sessionId === null || replaced) {
        if (replaced && sessionId !== null) {
          /* the cursor's session belongs to a file that is gone; start a new session for the new file */
        }
        if (replaced) {
          resetLive();
          quit = false;
          offset = 0;
          read = fs.read(file, 0);
          fp = read.fingerprint;
          replaced = false;
        }
        fingerprint = fp ?? '';
        startArchiveSession(file, fingerprint);
      }
    }

    if (replaced) {
      /* the game replaced the file with a new session's log (or shrank it): reset offsets, quit
         state and live data, close the old session and read the new file from its start */
      resetLive();
      quit = false;
      offset = 0;
      read = fs.read(file, 0);
      fp = read.fingerprint;
      fingerprint = fp ?? '';
      startArchiveSession(file, fingerprint);
    }
    if (quit) return;

    if (fp !== undefined && fp !== '' && fingerprint === '') fingerprint = fp;

    const bytes = read.bytes;
    if (bytes.length === 0) return;
    let start = 0;
    let newOffset = offset;
    let processed = 0;
    let archiveOk = true;
    for (let i = 0; i < bytes.length; i += 1) {
      if (bytes[i] !== 0x0a) continue;
      const line = bytes.subarray(start, i).toString('utf8').replace(/\r$/, '');
      const lineOffset = newOffset;
      newOffset += i - start + 1;
      start = i + 1;
      processed += 1;
      const event = parseLogLine(line);
      if (event === null) continue;
      if (event.tag === QUIT_TAG) quit = true;
      let damageRecord: DamageRecord | null = null;
      const who = damageFor(event);
      if (who !== null) {
        damageRecord = { at: event.time ?? 0, who, line };
        if (who === 'ship') pushBounded(info.shipDamageLines, line, 20);
        if (who === 'suit') pushBounded(info.suitDamageLines, line, 20);
        pushBounded(info.damage, damageRecord, 20);
      }
      const injury = injuryFor(event, line);
      if (injury !== null) recordInjury(info.injuries, injury);
      if (TAG_KEEP.test(event.tag)) pushBounded(info.events, event, keep);
      /* the mission reader runs on every parsed line, not only the kept tags: the game's
         notice tags are noise-filtered by TAG_KEEP, but a contract or an objective push is
         still a record the Dashboard should show */
      const record = feedFor(event);
      if (record !== null) pushBounded(info.feed, record, FEED_CAP);
      if (sessionId !== null && options.archive !== undefined) {
        if (!options.archive.append(sessionId, lineOffset, record, damageRecord)) archiveOk = false;
      }
    }
    if (processed === 0) return;
    offset = newOffset;
    info.watching = true;
    info.linesRead += processed;
    if (fp !== undefined && fp !== '') fingerprint = fp;
    /* the archive already appended every record before this cursor move; a failed append leaves
       the cursor behind so a restart re-offers the lines and the loader's dedupe repairs it. */
    if (sessionId !== null && options.archive !== undefined && archiveOk) {
      options.archive.advance(sessionId, file, offset, fingerprint);
    }
    if (quit) say.info('game log: the session ended at the quit line');
  }

  discover();
  return { info, setRoot, step };
}

/** Plain words for the card: where the folder came from, and what it is not. */
export function describeLogSource(info: GameLogInfo): string {
  /* a registry find names the install root; the branch it opened inside is the fact the player
     should see, because typing that folder is what the card would otherwise ask for. */
  if (info.source === 'windows-registry') {
    const branch = info.branch === null || info.branch === '' ? '' : ` — inside the ${info.branch} folder`;
    return `live game folder from the registry: ${info.root ?? ''}${branch}`;
  }
  if (info.source === 'player') return `live game folder: ${info.root ?? ''}`;
  if (info.error !== null) return info.error;
  return 'no live game folder — name it in the field';
}

function pushBounded<T>(list: unknown[], item: T, keep: number): void {
  list.push(item);
  if (list.length > keep) list.splice(0, list.length - keep);
}
