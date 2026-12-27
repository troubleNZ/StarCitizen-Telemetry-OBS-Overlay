// The catalogue's `extract =` entries, as code.

// `fields.toml` says why these exist: "`path` is a plain `a.b.c` accessor rooted at
// `TelemetryStreamResponse`; `extract` names a hand-written extractor for anything a plain
// accessor cannot reach". Fourteen of the 138 fields need one, and they fall into four shapes:
//
//   * a repeated field addressed by position or by type (`ShieldFace`, `CountermeasureAmount`)
//   * an aggregate over a repeated field (`ReadyWeaponCount`, `TotalWeaponCount`)
//   * a value that lives in a list or is the deepest of a list (`LocationLocal`, `LocationSystem`)
//   * a value that could be in either of two frames (`FirstPresent`) or is a cross-frame AND
//     (`AllPowerOn`)
//
// The catalogue's own rule for the first two: "a face the ship does not have reads as no data".
// An extractor never invents a zero for something the ship does not have — `null` here is what
// makes the panel dim instead of reading `0 %`.
//
// Names and argument spellings are the catalogue's, matched exactly; an unknown name throws rather
// than returning a plausible wrong value.

import { readPath } from './ingest.ts';
import { enumWord } from './schema.ts';
import type { SchemaModel } from './schema.ts';
import type { RawValue } from './snapshot.ts';

/** `ShieldFace(FRONT)` -> `{ name: "ShieldFace", arg: "FRONT" }`. */
export function parseExtract(spec: string): { name: string; arg: string[] } | undefined {
  const match = /^([A-Za-z]+)(?:\(([^()]*)\))?$/.exec(spec.trim());
  if (match === null) return undefined;
  const args = match[2] === undefined || match[2] === '' ? [] : match[2].split(',').map((part) => part.trim());
  return { name: match[1], arg: args };
}

/**
 * Evaluate one catalogue `extract` against a decoded frame.
 *
 * `null` means "this frame has no value for that field", which is not the same as a zero: the
 * `Availability`/`Gauge` distinction and every "a face the ship lacks" rule downstream depend on
 * keeping the two apart.
 */
export function extractValue(model: SchemaModel, frame: unknown, spec: string): RawValue {
  const parsed = parseExtract(spec);
  if (parsed === undefined) throw new Error(`extract: cannot read "${spec}"`);
  switch (parsed.name) {
    case 'ShieldFace':
      return shieldFace(frame, parsed.arg[0]);
    case 'CountermeasureAmount':
      return countermeasureAmount(model, frame, parsed.arg[0]);
    case 'ReadyWeaponCount':
      return readyWeaponCount(frame);
    case 'TotalWeaponCount':
      return totalWeaponCount(frame);
    case 'ActivePresetName':
      return presetName(frame);
    case 'LocationLocal':
      return locationLocal(frame);
    case 'LocationSystem':
      return locationSystem(frame);
    case 'LocationJurisdiction':
      return locationJurisdiction(frame);
    case 'AllPowerOn':
      return allPowerOn(frame);
    case 'FirstPresent':
      return firstPresent(frame, parsed.arg);
    default:
      throw new Error(`extract: "${parsed.name}" is not an extractor`);
  }
}

/**
 * `shields.faces[]` is repeated, "in Front, Back, Left, Right order, with 1, 2 or 4 entries by
 * shield layout". So the index is fixed and the length decides which faces exist: a 2-face ship has
 * no left or right face, and those read as no data, never as 0 %.
 */
function shieldFace(frame: unknown, side: string): RawValue {
  const index = { FRONT: 0, BACK: 1, LEFT: 2, RIGHT: 3 }[side];
  if (index === undefined) throw new Error(`extract: ShieldFace(${side}) is not a face`);
  const faces = readPath(frame, 'vehicle.state.shields.faces');
  if (!Array.isArray(faces)) return null;
  const value = faces[index];
  return typeof value === 'number' ? value : null;
}

/** `weapons.countermeasures[]` carries a `type` per pod, so the lookup is by type, not position. */
function countermeasureAmount(model: SchemaModel, frame: unknown, type: string): RawValue {
  const pods = readPath(frame, 'weapons.countermeasures');
  if (!Array.isArray(pods)) return null;
  for (const pod of pods) {
    if (typeof pod !== 'object') continue;
    const state = enumWord(model, 'sc.game.telemetry.v1.Countermeasures.CountermeasureType', (pod as Record<string, unknown>).type);
    if (state === type) {
      const amount = (pod as Record<string, unknown>).amount;
      return typeof amount === 'number' ? amount : null;
    }
  }
  return null;
}

/**
 * Weapons are a repeated message, so "how many are ready" is a count over the list.
 *
 * An absent `weapons` frame means weapon controls are not available, which is no data. A present
 * one with nothing ready is a real zero.
 */
function readyWeaponCount(frame: unknown): RawValue {
  const weapons = readPath(frame, 'weapons.weapons');
  if (!Array.isArray(weapons)) return null;
  let ready = 0;
  for (const weapon of weapons) {
    if (typeof weapon === 'object' && (weapon as Record<string, unknown>).readyToFire === true) ready += 1;
  }
  return ready;
}

function totalWeaponCount(frame: unknown): RawValue {
  const weapons = readPath(frame, 'weapons.weapons');
  return Array.isArray(weapons) ? weapons.length : null;
}

/** `weapons.preset_name` is a proto string: empty means the game has not sent one. */
function presetName(frame: unknown): RawValue {
  const name = readPath(frame, 'weapons.preset_name');
  return typeof name === 'string' && name !== '' ? name : null;
}

/**
 * `location.hierarchy[]` runs outermost to innermost and stops at the first hidden location, so the
 * deepest entry that exists is the most specific one the star map shows.
 */
function locationLocal(frame: unknown): RawValue {
  const name = readPath(frame, 'actor.state.location.hierarchy');
  if (!Array.isArray(name) || name.length === 0) return null;
  return displayName(name.at(-1));
}

function locationSystem(frame: unknown): RawValue {
  const name = readPath(frame, 'actor.state.location.hierarchy');
  if (!Array.isArray(name) || name.length === 0) return null;
  return displayName(name[0]);
}

/** "Not set outside any jurisdiction", so a missing `jurisdiction` is genuinely no data. */
function locationJurisdiction(frame: unknown): RawValue {
  return displayName(readPath(frame, 'actor.state.location.jurisdiction'));
}

function displayName(entry: unknown): RawValue {
  if (typeof entry !== 'object') return null;
  const value = (entry as Record<string, unknown>).displayName;
  return typeof value === 'string' && value !== '' ? value : null;
}

/**
 * `VehiclePowerState` has no aggregate field, so `pwr_all` is the AND of the nine booleans.
 *
 * An absent `power` message is no data; a present one is nine real booleans, and all-false is a
 * genuine "nothing powered", not missing.
 */
function allPowerOn(frame: unknown): RawValue {
  const groups = [
    'powerplants',
    'engines',
    'weapons',
    'coolers',
    'life_support',
    'gravity_generators',
    'sensors',
    'shield_generators',
    'shield_emitters',
  ];
  let present = false;
  for (const group of groups) {
    const value = readPath(frame, `vehicle.state.power.${group}`);
    if (typeof value !== 'boolean') continue;
    present = true;
    if (!value) return false;
  }
  return present ? true : null;
}

/**
 * One action (`seat_general`) but two frames expose the state depending on which seat is occupied,
 * so this resolves the first candidate the frame actually carries.
 *
 * "Present" means the containing message is on the wire — a `false` leaf still counts, because the
 * game sent it.
 */
function firstPresent(frame: unknown, candidates: string[]): RawValue {
  for (const candidate of candidates) {
    const value = readPath(frame, candidate);
    if (value !== undefined) return value as RawValue;
  }
  return null;
}
