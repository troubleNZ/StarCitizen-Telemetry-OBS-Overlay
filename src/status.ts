// The status payload: one object, three consumers (the console card, `GET /api/telemetry-status`,
// and the WS `status` frame).
//
// The connection states are the SDK's own vocabulary (§3.1), plus the two things the SDK cannot
// report: a stream that is open but frozen (`sequence` not advancing), and a frame with no `actor`
// (the player is in menus, which is not a lost connection).

import type { Snapshot, SnapshotMode } from './snapshot.ts';
import type { Coverage } from './layout.ts';
import type { LookBounds } from './look.ts';
import type { PanelDef } from './panels.ts';
import type { GameLogInfo } from './game-log.ts';
import type { UpdateDetail } from './version.ts';
import type { LaunchDetail } from './browser.ts';

/**
 * What the log layer knows about the live game folder. The shape is `game-log.ts`'s — it is the
 * only module that reads the file — and this is the alias the console and the WS frame read.
 * Nothing here is invented: `linesRead` counts real lines, and the damage and injury marks on the
 * holograms come only from lines that actually reported damage.
 */
export type LogStatus = GameLogInfo;

export type ConnectionState =
  | 'connected'
  | 'no-passphrase'
  | 'unauthorized'
  | 'rate-limited'
  | 'unavailable'
  | 'frozen'
  | 'error'
  | 'off';

export interface ConnectionDetail {
  state: ConnectionState;
  /** What to do about it, in the player's words, not the wire's. */
  advice: string;
  /** Last `header.sequence` seen, or `null` before the first frame. */
  lastSeq: number | null;
  /** When the last frame arrived, UTC ms, or `null`. */
  lastFrameAt: number | null;
  /** Frames received per second over the last few seconds. */
  framesPerSecond: number;
  /** The gRPC status code behind an error state, when there is one. */
  code: string | null;
}

export interface DbDetail {
  enabled: boolean;
  /** Which adapter the writer opened: SQLite (the fresh default) or MariaDB (existing configs). */
  driver: 'sqlite' | 'mariadb';
  /** Boot's read-only drift check (§14.7). */
  ok: boolean;
  /** Columns or tables the live database is missing or has with the wrong type. */
  missing: string[];
  /** Where the fix lives, when there is one. */
  migrate: string | null;
  /** Rows written since boot, for the console's "is it actually writing" check. */
  rowsWritten: number;
  /** The schema version the live database reports, or `null` when it is absent/unreadable. */
  schemaVersion: number | null;
  /** Archived game-log feed/damage rows projected into the DB since boot. */
  logRowsWritten: number;
  /** The last archive projection failure, when one happened; `null` when projection is healthy. */
  logError: string | null;
  note: string;
}

export interface ModelDetail {
  /** `veh_class` values with a cached edge list. */
  cached: string[];
  /** The class the wall is currently showing, and whether it has a model. */
  current: string | null;
  hasModel: boolean;
  /** Cache age in ms, or `null` when there is no cache. */
  ageMs: number | null;
  /**
   * Every cached edge list by the `.glb` capture it came from, so the console names the actual
   * model rather than a count (§5: the cache is the player's own, and "which one" is answerable).
   */
  files: { cls: string; capture: string }[];
  /**
   * What the ship card is drawing right now: `model` for a cached hull, `figure` for the imported
   * pilot figure, `none` for nothing at all — never a stand-in. `label` is what the card calls
   * itself, so the console and the wall cannot drift apart on the name.
   */
  drawing: { source: 'model' | 'figure' | 'none'; label: string };
}

export interface MockDetail {
  /** Whether the mock replay is feeding the wall right now. `.env` seeds it; the console switches it. */
  enabled: boolean;
  /** The capture the replay is on, as a basename, or `null` when it is not running. */
  fixture: string | null;
  /** What the player should read from it — the game is not the source, or how to switch it on. */
  note: string;
}

export interface OnFootDetail {
  /** Whether ship-only panels are left off the wall while the player is on foot. */
  hideShip: boolean;
  /** Whether the 2x2 ship/pilot hologram stays on the wall on foot even when ship panels hide. */
  alwaysShowHolo: boolean;
}

export interface StatusPayload {
  connection: ConnectionDetail;
  /** The consent record's effect (§12.1): where the bridge is pushing, or "nothing leaves the game PC". */
  consent: ConsentDetail;
  coverage: Coverage;
  /**
   * The look's own bounds — corner radius, edge thickness and accent strength — which the console's
   * sliders render from rather than hard-code. The current values travel in `Wall.theme` (the same
   * channel that carries colours), so a card that wants to know what the wall paints reads the
   * theme; these bounds are the one answer about what it may ask for.
   */
  look: LookBounds;
  /** Panels the layout names that the wall could not place, and fields with no data. */
  unplaced: string[];
  noData: string[];
  mode: SnapshotMode;
  db: DbDetail;
  models: ModelDetail;
  /** The live game log layer: which live folder is being read, and what it has reported. */
  log: LogStatus;
  /** The mock replay: whether it is feeding the wall, and which capture it is on. */
  mock: MockDetail;
  /** The on-foot display switch, read by the Settings card and applied to every composed wall. */
  onFoot: OnFootDetail;
  /**
   * The version check: this build against the release published beside the code in `version.txt`.
   * Both numbers ship with the app — never `.env`, which a player keeps across versions — and
   * the check makes no network request. `needed` is what lights the console's update alert.
   */
  update: UpdateDetail;
  /**
   * One launch, both halves: which pages this app is set to open at launch (`OPEN_PAGES`, moved at
   * run time by the Settings card) and what the launch that already happened did. `src/browser.ts`
   * writes the answer once the server is listening and this app is the only process that can know
   * it, so the card and the boot log print one answer — a player running with `LOG_LEVEL=error`
   * still reads the fact, including why nothing was opened. The mode travels beside the answer
   * because the card offers the choice and reports the result on the same card, and an option row
   * and a result row must not disagree about which pages a launch takes.
   */
  launch: LaunchDetail;
  /** The `user.cfg` lines the player must have set (§9), printed verbatim. */
  userCfg: string[];
}

export interface ConsentDetail {
  /** Whether the cross-device push has been agreed to (§12.1). */
  agreed: boolean;
  /** The address the bridge pushes to, or `null` when nothing leaves the game PC. */
  target: string | null;
  /** When the agreement was made, UTC ms, or `null`. */
  at: number | null;
}

export interface ConsentRecord {
  agreed: boolean;
  target: string | null;
  at: number | null;
}
