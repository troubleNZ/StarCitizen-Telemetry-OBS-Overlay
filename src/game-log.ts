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
// not a game-state feed. What it says feeds exactly two things: the events card (a tagged notice at
// a time, verbatim) and the damage/injury marks on the holograms. A line counts as damage only when
// the game itself said so; when the log reports none, the holograms carry no marks. They are never
// filled from telemetry-derived state — the telemetry's damage flags are a guess about what hurt the
// ship, not a record that it was hurt.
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
  /** Whether this machine could find the install on its own at all, and what stopped it. */
  autoDetect?: boolean;
  note?: string;
  error: string | null;
}

/** A tag the game wrote. `SHUDEvent_OnNotification` is a notification; the rest is the log's own. */
const TAG_KEEP = /^(?:SHUDEvent_OnNotification|AccountLoginCharacterStatus_Character|ItemPortItemParked|LandingArea_UnregisterFromExternalSystems_StowingVehicle|CInsuranceComponent::ResolveInsurancePromise|AttachmentReceived|SystemQuit|SystemInitiated_ShenCloud|ClientShutdown|CloudClientRequestShutdown|GameVersion)$/;

/** Tags that name damage to the ship or to the player. Nothing here guesses. */
const DAMAGE_TAGS = /(?:^|::)(?:Damage|Damaged|Destroyed|Wrecked|Exploded)$/;
const SHIP_DAMAGE_WORDS = /\b(?:hull|ship|shield|armor)\b.*\bdamage\b|\bdamage\b.*\b(?:hull|ship|shield|armor)\b/i;
const SUIT_DAMAGE_WORDS = /\b(?:suit|injury|injuri[sz]ed?|medical|body|helmet)\b/i;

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
  if (SUIT_DAMAGE_WORDS.test(haystack) && /\bdamage|destroyed|injur/i.test(haystack)) return 'suit';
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
  /** The bytes after `from`, and the file's whole size, so a rotation is detectable. */
  read: (path: string, from: number) => { bytes: Buffer; size: number };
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
    return { bytes: bytes.slice(from), size: bytes.length };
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

  /* where the next read starts in the file, and whether the game already quit — both belong to
     the reading, and `setRoot` resets them when the player names another folder. */
  let offset = 0;
  let quit = false;

  function setRoot(root: string): string | null {
    const trimmed = root.trim();
    /* naming a folder starts a new reading. What another folder said, or what this one said
       before the player changed their mind, is not this folder's: the marks on the holograms
       follow the file that is open now, so an empty field means no marks. */
    info.events = [];
    info.shipDamageLines = [];
    info.suitDamageLines = [];
    info.linesRead = 0;
    info.watching = false;
    offset = 0;
    quit = false;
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
    offset = 0;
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

  function step(): void {
    discover();
    if (info.file === null || quit) return;
    let read = fs.read(info.file, offset);
    if (read.size < offset) {
      /* the game rotated the file; start over rather than lose the new half */
      offset = 0;
      read = fs.read(info.file, 0);
    }
    /* a line the game cut mid-write is held back to the byte until the next step */
    const last = read.bytes.lastIndexOf(0x0a);
    if (last < 0) return;
    const text = read.bytes.slice(0, last + 1).toString('utf8');
    offset = offset + last + 1;
    const lines = text.split(/\r?\n/);
    const complete = lines.slice(0, lines.length - 1);
    if (complete.length === 0) return;
    info.watching = true;
    info.linesRead += complete.length;
    for (const line of complete) {
      const event = parseLogLine(line);
      if (event === null) continue;
      if (event.tag === QUIT_TAG) quit = true;
      const who = damageFor(event);
      if (who === 'ship') pushBounded(info.shipDamageLines, line, 20);
      if (who === 'suit') pushBounded(info.suitDamageLines, line, 20);
      if (TAG_KEEP.test(event.tag)) pushBounded(info.events, event, keep);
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
