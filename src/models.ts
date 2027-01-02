// The hull cache: plain JSON edge lists, read at boot.
//
// §5 SHIP MODEL says the committed artifact is the JSON, never the GLB, and §12.2 says nothing CIG
// and nothing re-hosted may ever land here: the only writer is a player-run script that downloads
// FleetYards' own hologram captures at the player's own request. So the runtime layer is a reader —
// it never fetches, never parses a GLB, and never creates a directory the player has not already
// agreed to use.
//
// Reading is deliberately tolerant. A cache is a cache: one unreadable or out-of-range file must
// drop that one ship onto the generic-hull fallback, not stop the wall from starting. Each skip is
// logged with the reason, because "why does my ship have no wireframe" is a question the player
// will ask, and the console's model card can only answer it if the reason was recorded.

import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { parseHull, genericHull } from './ship.ts';
import { HOLO_LINE_STRIDE } from './holo.ts';
import type { Hull } from './ship.ts';
import type { Logger } from './logger.ts';

/** The cache directory under `data/`, gitignored and 0700 like the rest of `data/`. */
export const MODELS_SUBDIR = 'models';

/** The fetch script's index file, kept out of the hull scan. */
export const MODEL_INDEX_NAME = 'index.json';

/** The index file the fetch script writes: FleetYards' `scIdentifier` → slug, plus its age. */
export interface ModelIndex {
  /** When the index was fetched, UTC ms. */
  fetchedAt: number;
  /**
   * FleetYards' own `scIdentifier` → its slug, as the API spelled them.
   *
   * §5 says `scIdentifier` **is** telemetry's `veh_class`, and the live index agrees up to case:
   * it carries `orig_325a` and `rsi_aurora_ln_mk_ii` while telemetry sends `ORIG_325A`. So the
   * lookup goes through `classKey` rather than a raw property read — see `slugFor`.
   */
  ships: Record<string, string>;
}

/**
 * One class name as the cache and the index key it: lower case, runs of anything that is not a
 * letter or a digit collapsed to one `_`.
 *
 * This is the one place the project has to be forgiving about a name. Telemetry's `class_name` is
 * only documented as "falls back to `class_name`" (`types.proto:266`), so its exact spelling is a
 * fact from the live index, not from the SDK: the index is lower case (`orig_325a`) while the game
 * sends upper case (`ORIG_325A`). Normalising both sides is what makes a downloaded hull actually
 * get used instead of quietly falling back.
 */
export function classKey(cls: string): string {
  const key = cls.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  return key === '' ? cls.toLowerCase() : key;
}

/** The manufacturer half of a key (`orig` in `orig_325a`), or `''` when the name carries none. */
export function makerOf(key: string): string {
  const at = key.indexOf('_');
  return at < 0 ? '' : key.slice(0, at);
}

/** The model half of a key (`325a` in `orig_325a`), which is what actually identifies the hull. */
export function modelOf(key: string): string {
  const at = key.indexOf('_');
  return at < 0 ? key : key.slice(at + 1);
}

/** How long an index stays usable before the fetch script asks again (§5, 7 days). */
export const INDEX_FRESH_MS = 7 * 24 * 60 * 60 * 1000;

const MODE_DIR = 0o700;
const MODE_FILE = 0o600;

export function modelsDir(dataDir: string): string {
  return `${dataDir.replace(/\/$/, '')}/${MODELS_SUBDIR}`;
}

/** Where the cache lives for this process, i.e. `data/models/` next to the source. */
export function modelsDirFor(source: string): string {
  return modelsDir(fileURLToPath(new URL('../data/', source)));
}

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

/**
 * Every cached hull, keyed by `classKey(veh_class)`.
 *
 * A directory that does not exist is not an error: it means no ship has been downloaded yet, which
 * is the state a fresh checkout is in and the state the generic hull exists for.
 */
export function readHulls(dir: string, logger?: Logger): Record<string, Hull> {
  const hulls: Record<string, Hull> = {};
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return hulls;
  }
  for (const name of names.sort()) {
    if (!name.endsWith('.json') || name === MODEL_INDEX_NAME) continue;
    let hull: Hull;
    try {
      hull = parseHull(readFileSync(`${dir}/${name}`, 'utf8'));
    } catch (error) {
      logger?.warn(`Ignoring the unreadable hull cache ${name}: ${messageOf(error)}`);
      continue;
    }
    if (hull.segments.length === 0) {
      logger?.warn(`Ignoring the empty hull cache ${name}: it carries no segments`);
      continue;
    }
    hulls[classKey(hull.cls)] = hull;
  }
  return hulls;
}

/**
 * Where each cached edge list came from — the `.glb` named in its own `source` block.
 *
 * `readHulls` throws that block away because the renderer has no use for it, but the console and
 * the ship card do: "why does my ship look like this" is answered by naming the file the lines
 * were taken from, and an empty answer is the honest one when nothing was ever fetched.
 */
export function hullSources(dir: string): Record<string, { capture: string; bytes: string; at: string }> {
  const out: Record<string, { capture: string; bytes: string; at: string }> = {};
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return out;
  }
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(`${dir}/${name}`, 'utf8'));
    } catch {
      continue;
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) continue;
    const record = parsed as Record<string, unknown>;
    const cls = record.class;
    if (typeof cls !== 'string') continue;
    const source = record.source;
    if (typeof source !== 'object' || source === null || Array.isArray(source)) continue;
    const entry = source as Record<string, unknown>;
    const capture = typeof entry.capture === 'string' ? entry.capture : '';
    if (capture === '') continue;
    out[classKey(cls)] = {
      capture,
      bytes: typeof entry.bytes === 'string' ? entry.bytes : '',
      at: typeof entry.at === 'string' ? entry.at : '',
    };
  }
  return out;
}

/** The cache's age in ms, or `null` when there is no cache at all. */
export function cacheAgeMs(dir: string, now = Date.now()): number | null {
  try {
    const oldest = readdirSync(dir)
      .filter((name) => name.endsWith('.json') && name !== MODEL_INDEX_NAME)
      .reduce((oldest: number | null, name) => {
        const at = statSync(`${dir}/${name}`).mtimeMs;
        return oldest === null ? at : Math.min(oldest, at);
      }, null);
    if (oldest === null) return null;
    return Math.max(0, now - oldest);
  } catch {
    return null;
  }
}

export function readIndex(file: string): ModelIndex | null {
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    if (typeof parsed !== 'object' || parsed === null) return null;
    const record = parsed as Record<string, unknown>;
    const fetchedAt = typeof record.fetchedAt === 'number' ? record.fetchedAt : 0;
    const ships: Record<string, string> = {};
    if (Array.isArray(record.ships)) {
      for (const entry of record.ships as unknown[]) {
        if (typeof entry !== 'object' || entry === null) continue;
        const item = entry as Record<string, unknown>;
        if (typeof item.scIdentifier !== 'string' || typeof item.slug !== 'string') continue;
        ships[item.scIdentifier] = item.slug;
      }
    } else if (typeof record.ships === 'object' && record.ships !== null) {
      for (const [cls, slug] of Object.entries(record.ships as Record<string, unknown>)) {
        if (typeof slug === 'string') ships[cls] = slug;
      }
    }
    return { fetchedAt, ships };
  } catch {
    return null;
  }
}

export function indexIsFresh(index: ModelIndex | null, now = Date.now()): boolean {
  if (index === null) return false;
  return now - index.fetchedAt <= INDEX_FRESH_MS;
}

/** The fetch script's index write. Kept as an object so a hand-edited file still reads back. */
export function writeIndex(file: string, index: ModelIndex): void {
  const directory = file.slice(0, file.lastIndexOf('/'));
  mkdirSync(directory, { mode: MODE_DIR, recursive: true });
  const ships: Array<{ scIdentifier: string; slug: string }> = [];
  for (const [cls, slug] of Object.entries(index.ships)) ships.push({ scIdentifier: cls, slug });
  ships.sort((a, b) => a.scIdentifier < b.scIdentifier ? -1 : 1);
  writeFileSync(file, `${JSON.stringify({ fetchedAt: index.fetchedAt, ships }, null, 2)}\n`, { mode: MODE_FILE });
}

/** One hull written to the cache, returning the file it landed in. The import script's only job. */
export function writeHullFile(hull: Hull, dir: string, source?: Record<string, string>): string {
  mkdirSync(dir, { mode: MODE_DIR, recursive: true });
  const body: Record<string, unknown> = {
    class: hull.cls,
    bbox: hull.bbox,
    segments: chunkSegments(hull.segments),
  };
  if (hull.lines !== undefined && hull.lines.length > 0) body.lines = chunkLines(hull.lines);
  if (hull.groups.length > 0) body.groups = hull.groups;
  if (Object.keys(hull.anchors).length > 0) body.anchors = hull.anchors;
  if (Object.keys(hull.poses).length > 0) body.poses = hull.poses;
  if (source !== undefined && source !== null) body.source = source;
  const file = `${dir}/${hull.cls}.json`;
  writeFileSync(file, `${JSON.stringify(body, null, 0)}\n`, { mode: MODE_FILE });
  return file;
}

function chunkSegments(flat: number[]): number[][] {
  const out: number[][] = [];
  for (let i = 0; i + 5 < flat.length; i += 6) out.push([flat[i], flat[i + 1], flat[i + 2], flat[i + 3], flat[i + 4], flat[i + 5]]);
  return out;
}

function chunkLines(flat: number[]): number[][] {
  const out: number[][] = [];
  for (let i = 0; i + HOLO_LINE_STRIDE - 1 < flat.length; i += HOLO_LINE_STRIDE) {
    out.push(flat.slice(i, i + HOLO_LINE_STRIDE));
  }
  return out;
}

/**
 * Named entry point for the slab-built shape. No runtime path calls it today — an unknown
 * class draws nothing rather than this hull — but the wrapper stays so the shape has one
 * home beside the file-backed hulls, and the honest answer to "what does the panel draw
 * before anything is downloaded" is: nothing, with the reason on the card.
 */
export function fallbackHull(cls: string): Hull {
  return genericHull(cls);
}
