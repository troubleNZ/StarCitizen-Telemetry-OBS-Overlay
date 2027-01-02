// The Snapshot: one flat, JSON-serializable object per frame, never the frame itself.

// The overlay receives this over WS at 30 fps, so it is deliberately small and deliberately
// flat: every catalogue field id maps to one value, and the renderer never has to know the proto's
// shape. The rules that make that flat form honest are the ones called out in the brief:

//   * Every field is `null` when the frame omits it. Sub-frames are present only while their data
//     applies — `vehicle` while you control a vehicle, `actor` while your character exists, `weapons`
//     while weapon controls are available, `turret` while operating a manned turret. Missing is
//     normal and must never look like an error.
//   * proto3 cannot distinguish "absent" from zero. That distinction is preserved here as `null` vs
//     the value; only the catalogue's `zero_sentinel` decides whether a zero means unknown, and that
//     decision lives in the formatter, not here.
//   * A catalogue `path` may end at a MESSAGE (`Gauge { current, max }`, `Availability { enabled,
//     active }`). Those resolve to their sub-fields, keyed by the proto's own field names, so a
//     panel can draw a bar as well as a number and an IFCS key can tell "not installed" from "off".

import { readPath } from './ingest.ts';
import { resolveChain } from './schema.ts';
import { enumWord } from './schema.ts';
import type { SchemaModel } from './schema.ts';
import { extractValue } from './extract.ts';
import type { Catalogue, FieldDef } from './catalogue.ts';

/** A field's value as it came off the wire. `null` means the frame does not carry it. */
export interface MessageValue {
  [key: string]: RawValue;
}
export type RawValue = number | string | boolean | null | MessageValue | RawValue[];

export type SnapshotMode = 'ship' | 'foot' | 'none';

export interface GameEvent {
  /** De-prefixed `GameEventType` (`ACTOR_DEAD`), or `UNKNOWN` for a state the schema does not name. */
  type: string;
  /** Frame time in UTC ms, or the client clock when the frame carries none. */
  at: number;
}

export interface Snapshot {
  /** `header.sequence`, or `null` when the frame has no header. */
  seq: number | null;
  /** `header.game_time_unix_ms`: the server-synced game clock, so OBS and the server cannot drift. */
  gameTimeUnixMs: number | null;
  /** `game.debug.universe_time_unix_ms` when debug info is on, else this machine's clock. */
  universeTimeMs: number;
  /** When this machine received the frame, for the console's "stream frozen" check. */
  receivedAt: number;
  mode: SnapshotMode;
  /** Whether the frame carries an `actor` sub-frame — the DB skips rows that do not. */
  actorPresent: boolean;
  /** True while the pause menu is open, which is "game in menus", not a lost connection. */
  menuOpen: boolean | null;
  /** Field id -> value. Every catalogue field is always present as a key. */
  values: Record<string, RawValue>;
  /** Discrete events since the last frame, already de-prefixed. */
  events: GameEvent[];
  /** True for a smoothed sub-frame the mock emits between capture frames for 30 fps display; the
      database records only the capture frames themselves. */
  interpolated?: boolean;
}

export interface SnapshotReader {
  read: (frame: unknown, receivedAt: number) => Snapshot;
}

/**
 * Build a reader for one catalogue.
 *
 * The reader is stateful on one point only: contract stickiness (§4.1), which belongs to the bridge
 * and not to the renderer, because the game sends contract details only when their revision changes.
 */
export function createSnapshotReader(model: SchemaModel, catalogue: Catalogue): SnapshotReader {
  const sticky = new ContractSticky();
  const paths: Record<string, PathPlan> = {};
  for (const field of catalogue.fields) {
    paths[field.id] = planFor(field, model);
  }
  return {
    read: (frame, receivedAt) => readSnapshot(frame, receivedAt, model, paths, sticky),
  };
}

/** Where a field's value lives and what shape the schema says it has. */
interface PathPlan {
  kind: 'path' | 'extract';
  /** camelCase segments for `path` plans, or the extractor spec for `extract` plans. */
  at: string;
  /** The schema type the value resolves to, so `null` and `0` stay distinguishable. */
  type: string;
}

function planFor(field: FieldDef, model: SchemaModel): PathPlan {
  if (field.extract !== undefined) return { kind: 'extract', at: field.extract, type: '' };
  const chain = resolveChain(model, ROOT, field.path ?? '');
  if (chain === undefined) throw new Error(`snapshot: ${field.id} has a path the schema does not have`);
  return { kind: 'path', at: field.path ?? '', type: chain.at(-1)!.type };
}

const ROOT = 'sc.game.telemetry.v1.TelemetryStreamResponse';
const EVENTS_ENUM = 'sc.game.telemetry.v1.GameEvent.GameEventType';
const LOCOMOTION_ENUM = 'sc.game.telemetry.v1.ActorLocomotionState';
/** The 64-bit scalar types, whose decoder may hand back a protobufjs `Long` instead of a number. */
const LONG_TYPES = new Set(['int64', 'uint64', 'sint64']);

export function readSnapshot(frame: unknown, receivedAt: number, model: SchemaModel, paths: Record<string, PathPlan>, sticky: ContractSticky): Snapshot {
  const withContract = sticky.apply(frame);
  const values: Record<string, RawValue> = {};
  for (const [id, plan] of Object.entries(paths)) {
    values[id] = plan.kind === 'extract'
      ? extractValue(model, withContract, plan.at)
      : normalizeValue(model, readPath(withContract, plan.at), plan.type);
  }
  const gameTime = readPath(withContract, 'header.game_time_unix_ms');
  const universe = readPath(withContract, 'game.debug.universe_time_unix_ms');
  const locomotion = enumWord(model, LOCOMOTION_ENUM, readPath(withContract, 'actor.state.locomotion'));
  return {
    seq: asNumber(readPath(withContract, 'header.sequence')),
    gameTimeUnixMs: asNumber(gameTime),
    universeTimeMs: asNumber(universe) ?? receivedAt,
    receivedAt,
    mode: modeOf(withContract, locomotion),
    actorPresent: readPath(withContract, 'actor') !== undefined,
    menuOpen: (() => {
      const open = readPath(withContract, 'game.menu_open');
      return typeof open === 'boolean' ? open : null;
    })(),
    values,
    events: readEvents(withContract, asNumber(gameTime) ?? receivedAt, model),
  };
}

/**
 * Ship, foot, or neither.
 *
 * The `vehicle` sub-frame is authoritative for "in a ship": `locomotion` says `SEATED` for any seat,
 * including a manned turret, which has no ship to draw. With no vehicle, on-foot and EVA are the
 * same thing to the wall. Anything else (menus, an unknown state) is neither.
 */
function modeOf(frame: unknown, locomotion: string | undefined): SnapshotMode {
  if (readPath(frame, 'vehicle') !== undefined) return 'ship';
  return locomotion === 'ON_FOOT' || locomotion === 'EVA' ? 'foot' : 'none';
}

function readEvents(frame: unknown, at: number, model: SchemaModel): GameEvent[] {
  const events = readPath(frame, 'events.events');
  if (!Array.isArray(events)) return [];
  const out: GameEvent[] = [];
  for (const event of events) {
    if (typeof event !== 'object') continue;
    const state = enumWord(model, EVENTS_ENUM, (event as Record<string, unknown>).type);
    out.push({ type: state ?? 'UNKNOWN', at });
  }
  return out;
}

/**
 * Turn a decoded wire value into a `RawValue`, keeping "absent" as `null`.
 *
 * A value this module cannot interpret becomes `null` rather than a guess: an object where a scalar
 * was expected, or a scalar where the schema says MESSAGE, would otherwise render as a plausible
 * wrong reading.
 */
function normalizeValue(model: SchemaModel, value: unknown, typeName: string): RawValue {
  if (value === undefined || value === null) return null;
  if (Array.isArray(value)) return value.map((element) => normalizeValue(model, element, typeName));
  const message = model.messages[typeName];
  if (message === undefined) {
    if (LONG_TYPES.has(typeName)) {
      const long = asLong(value);
      if (long !== undefined) return long;
    }
    if (typeof value === 'number' || typeof value === 'string' || typeof value === 'boolean') return value;
    return null;
  }
  if (typeof value !== 'object') return null;
  const out: MessageValue = {};
  for (const [name, field] of Object.entries(message.fields)) {
    out[name] = normalizeValue(model, (value as Record<string, unknown>)[name], field.type);
  }
  return out;
}

function asNumber(value: unknown): number | null {
  if (typeof value === 'number') return value;
  const long = asLong(value);
  return long ?? null;
}

/** A protobufjs `Long` that survived decoding, normalized to a plain number. */
function asLong(value: unknown): number | undefined {
  if (typeof value !== 'object') return undefined;
  const { low, high } = value as Record<string, unknown>;
  if (typeof low !== 'number' || typeof high !== 'number') return undefined;
  return high * 2 ** 32 + (low & 0xffffffff);
}

/**
 * The game sends `ActorContract.details` only in the first frame of a revision; "otherwise unset:
 * keep the last details received". The Rust client does this in a `contract` receiver, and this is
 * where we replicate it — in the bridge, before the snapshot, so the renderer never has to remember
 * anything across frames.
 */
export class ContractSticky {
  revision: number | undefined = undefined;
  details: unknown = undefined;

  apply(frame: unknown): unknown {
    const contract = readPath(frame, CONTRACT);
    if (typeof contract !== 'object') {
      // No tracked contract at all: forget, so a later contract's details are not carried over.
      this.revision = undefined;
      this.details = undefined;
      return frame;
    }
    const record = contract as Record<string, unknown>;
    const details = record.details;
    if (details !== undefined) {
      this.revision = asNumber(record.revision) ?? this.revision;
      this.details = details;
      return frame;
    }
    if (this.details === undefined) return frame;
    this.revision = asNumber(record.revision) ?? this.revision;
    return withPath(frame, `${CONTRACT}.details`, this.details);
  }
}

const CONTRACT = 'actor.state.tracked_contract';

/** Shallow-copy the messages along a path and set a value at the end, leaving the frame untouched. */
function withPath(frame: unknown, path: string, value: unknown): unknown {
  const segments = path.split('.');
  const key = camelCase(segments.at(-1) ?? '');
  const copy: Record<string, unknown> = { ...(frame as Record<string, unknown>) };
  let node = copy;
  for (const segment of segments.slice(0, -1)) {
    const name = camelCase(segment);
    const next = node[name];
    if (typeof next !== 'object') return frame;
    const child: Record<string, unknown> = { ...(next as Record<string, unknown>) };
    node[name] = child;
    node = child;
  }
  node[key] = value;
  return copy;
}

function camelCase(segment: string): string {
  return segment.replace(/_([a-z0-9])/g, (_, letter) => letter.toUpperCase());
}
