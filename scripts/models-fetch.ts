// Player-run: FleetYards' model index and hologram captures → data/models cache.
//
//   npm run models:fetch "Cutlass Black,Gladius"
//   npm run models:fetch all
//   npm run models:fetch -- --offline <recorded-dir> all     # replays a recorded API, no network
//
// This is the only piece that touches the public internet, and it is a deliberate, on-demand,
// player-run step (§10): it runs on this machine, once, never while playing, never on the Windows
// game PC, and it needs no consent record because nothing here is a LAN hop out of the game.
//
// What it writes is only ever FleetYards' own data: the `scIdentifier` → slug index (7-day cache)
// and the GLB captures themselves (30-day cache, capped at 64 MB, requests spaced 250 ms apart, a
// 429 surfaced as a message rather than a retry storm). The GLBs stay in `data/`, which is gitignored:
// the committed artifact is the JSON edge list `scripts/models-import.ts` produces from them (§5).
import { createLogger } from '../src/logger.ts';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { INDEX_FRESH_MS, MODEL_INDEX_NAME, indexIsFresh, modelsDir, readIndex, writeIndex, classKey, makerOf, modelOf } from '../src/models.ts';
import type { ModelIndex } from '../src/models.ts';
import { readConfig } from '../src/config.ts';

const API = 'https://api.fleetyards.net';
const PER_PAGE = 240;
const PAGES = 5;
const GLB_MAX_BYTES = 64 * 1024 * 1024;
const GLB_FRESH_MS = 30 * 24 * 60 * 60 * 1000;
const SHIP_DELAY_MS = 250;

/** One HTTP answer as the transport saw it, live or recorded. */
export interface HttpResponse {
  status: number;
  etag: string | null;
  json: unknown;
  bytes: Buffer | null;
}

/** How a request is made. The live transport is `fetch`; a test hands back a recorded response. */
export interface Transport {
  get(url: string, etag: string | null): Promise<HttpResponse>;
  wait(ms: number): void;
}

/** The classes the player asked for, as FleetYards spells them (`all` means the whole index). */
export function requestedNames(argument: string): string[] {
  if (argument.trim().toLowerCase() === 'all') return ['all'];
  return argument.split(',').map((name) => name.trim()).filter((name) => name !== '');
}

/**
 * The slug for one in-game class, or `null` for "fall back to the generic hull".
 *
 * §5 says `scIdentifier` **is** telemetry's `veh_class`, and the live index agrees up to case: it
 * spells `orig_325a` and `rsi_aurora_ln_mk_ii` while telemetry sends `ORIG_325A`. So the lookup is
 * by `classKey` first. Only when that misses does it fall back to the model half (`325a`), which is
 * what covers a game that spells the maker out (`ORIGIN_325A`); that fallback is gated on the maker
 * letters fitting, and an ambiguity that survives is a skip rather than a guess at another maker's
 * hull.
 */
export function slugFor(cls: string, index: ModelIndex): string | null {
  const key = classKey(cls);
  const direct = index.ships[key];
  if (typeof direct === 'string') return direct;
  const maker = makerOf(key);
  const model = modelOf(key);
  if (model === '') return null;
  const matches: string[] = [];
  for (const entry of Object.keys(index.ships)) {
    if (modelOf(classKey(entry)) !== model) continue;
    if (!makerFits(makerOf(classKey(entry)), maker)) continue;
    matches.push(entry);
  }
  if (matches.length === 1) return index.ships[matches[0]];
  return null;
}

/** FleetYards' short maker code (`orig`, `anvl`) against whatever the game spelled (`origin`). */
function makerFits(one: string, other: string): boolean {
  if (one === '' || other === '' || one === other) return true;
  return subsequence(one, other) || subsequence(other, one);
}

/** Are `needle`'s letters present in `haystack`, in order? `anvl` fits `anvil`, `orig` fits `origin`. */
function subsequence(needle: string, haystack: string): boolean {
  let at = 0;
  for (const letter of haystack) {
    if (at < needle.length && needle[at] === letter) at += 1;
  }
  return at === needle.length;
}

/** The index page's items, kept only as `scIdentifier` → slug. */
export function indexFromPages(pages: HttpResponse[]): Record<string, string> {
  const ships: Record<string, string> = {};
  for (const page of pages) {
    if (page.status !== 200) continue;
    const body = page.json;
    if (typeof body !== 'object' || body === null) continue;
    const items = (body as Record<string, unknown>).items;
    if (!Array.isArray(items)) continue;
    for (const item of items as unknown[]) {
      if (typeof item !== 'object' || item === null) continue;
      const record = item as Record<string, unknown>;
      if (typeof record.scIdentifier !== 'string' || typeof record.slug !== 'string') continue;
      ships[record.scIdentifier] = record.slug;
    }
  }
  return ships;
}

/** The GLB to download for one model detail: FleetYards' lighter hologram capture wins. */
export function glbUrlFromDetail(detail: unknown): string | null {
  if (typeof detail !== 'object' || detail === null) return null;
  const media = (detail as Record<string, unknown>).media;
  if (typeof media !== 'object' || media === null) return null;
  for (const key of ['holoLite', 'holo']) {
    const entry = (media as Record<string, unknown>)[key];
    if (typeof entry !== 'object' || entry === null) continue;
    const url = (entry as Record<string, unknown>).url;
    if (typeof url === 'string' && url !== '') return url;
  }
  return null;
}

/** A cached GLB is usable while it is younger than 30 days (§5). */
export function glbIsFresh(ageMs: number, maxMs = GLB_FRESH_MS): boolean {
  return ageMs <= maxMs;
}

/** A 429 is a fact to tell the player, not something to hammer. */
export function rateLimitMessage(status: number): string | null {
  if (status !== 429) return null;
  return 'FleetYards asked us to wait. Nothing more was downloaded this run — try again later.';
}

/** Where a slug's GLB lives in the cache. */
export function glbPathFor(dir: string, slug: string): string {
  return `${dir}/glb/${slug}.glb`;
}

/** ETags live beside the cache so a re-run is a conditional request, not a re-download. */
export function etagFor(dir: string, slug: string): string | null {
  try {
    const text = readFileSync(`${dir}/glb/${slug}.etag`, 'utf8');
    return text === '' ? null : text;
  } catch {
    return null;
  }
}

export function writeEtag(dir: string, slug: string, etag: string): void {
  try {
    writeFileSync(`${dir}/glb/${slug}.etag`, etag, { mode: 0o600 });
  } catch {
    // an ETag is an optimisation; losing it only means the next run re-downloads
  }
}

/**
 * Fetch the index (unless it is still fresh) and then the GLBs the player asked for.
 *
 * Every request carries the cached file's `ETag` back as `If-None-Match`, so a re-run costs a 304
 * rather than a re-download, and the whole run stops at the first 429 rather than retrying.
 */
export async function runFetch(
  names: string[],
  transport: Transport,
  dir: string,
  now = Date.now(),
  delayMs = SHIP_DELAY_MS,
): Promise<{ index: ModelIndex; downloaded: string[]; skipped: string[]; note: string | null }> {
  const log = createLogger('fetch');
  const indexFile = `${dir}/${MODEL_INDEX_NAME}`;
  const existing = readIndex(indexFile);
  let index: ModelIndex;
  if (existing !== null && indexIsFresh(existing, now)) {
    index = existing;
    log.info(`Using the cached model index (${Math.round((now - existing.fetchedAt) / 86_400_000)} days old)`);
  } else {
    const pages: HttpResponse[] = [];
    for (let page = 1; page <= PAGES; page += 1) {
      const answer = await transport.get(`${API}/v1/models?perPage=${PER_PAGE}&page=${page}`, null);
      const blocked = rateLimitMessage(answer.status);
      if (blocked !== null) {
        return { index: { fetchedAt: 0, ships: {} }, downloaded: [], skipped: [], note: blocked };
      }
      pages.push(answer);
    }
    const ships = indexFromPages(pages);
    if (Object.keys(ships).length === 0) throw new Error('FleetYards returned no model items');
    index = { fetchedAt: now, ships };
    writeIndex(indexFile, index);
    log.info(`Cached the model index: ${Object.keys(index.ships).length} ships`);
  }

  const wanted = names.includes('all') ? Object.keys(index.ships) : names;
  const downloaded: string[] = [];
  const skipped: string[] = [];
  let note: string | null = null;
  for (const cls of wanted) {
    const slug = slugFor(cls, index);
    if (slug === null) {
      skipped.push(cls);
      log.warn(`No FleetYards entry for ${cls} — the panel falls back to the generic hull`);
      continue;
    }
    const detail = await transport.get(`${API}/v1/models/${slug}/`, null);
    const blocked = rateLimitMessage(detail.status);
    if (blocked !== null) {
      note = blocked;
      break;
    }
    const url = glbUrlFromDetail(detail.json);
    if (url === null) {
      skipped.push(cls);
      log.warn(`${cls} carries no hologram capture — nothing to import`);
      continue;
    }
    const file = glbPathFor(dir, slug);
    let age: number | null = null;
    try {
      age = now - statSync(file).mtimeMs;
    } catch {
      age = null;
    }
    if (age !== null && glbIsFresh(age)) {
      log.info(`The ${slug} capture is still fresh in the cache`);
      continue;
    }
    const cachedEtag = etagFor(dir, slug);
    const answer = await transport.get(url, cachedEtag);
    const again = rateLimitMessage(answer.status);
    if (again !== null) {
      note = again;
      break;
    }
    if (answer.status === 304) {
      log.info(`FleetYards says the ${slug} capture has not changed`);
      continue;
    }
    if (answer.status !== 200 || answer.bytes === null) {
      skipped.push(cls);
      log.warn(`${cls} capture did not download: HTTP ${answer.status}`);
      continue;
    }
    if (answer.bytes.byteLength > GLB_MAX_BYTES) {
      skipped.push(cls);
      log.warn(`${cls} capture is bigger than the 64 MB cap (${answer.bytes.byteLength} bytes)`);
      continue;
    }
    mkdirSync(`${dir}/glb`, { mode: 0o700, recursive: true });
    writeFileSync(file, answer.bytes, { mode: 0o600 });
    if (answer.etag !== null) writeEtag(dir, slug, answer.etag);
    downloaded.push(file);
    log.info(`Cached ${file} (${answer.bytes.byteLength} bytes) — import it with scripts/models-import.ts`);
    transport.wait(delayMs);
  }
  return { index, downloaded, skipped, note };
}

/** The live transport: one `fetch` per request, ETag in, ETag out. */
export const liveTransport: Transport = {
  get: async (url, etag) => {
    const headers = new Headers({ 'user-agent': 'telemetry-overlay-model-import' });
    if (etag !== null) headers.set('If-None-Match', etag);
    const response = await fetch(url, { headers });
    const tag = response.headers.get('etag');
    if (response.status === 304) return { status: 304, etag: tag ?? etag, json: null, bytes: null };
    if (!response.ok) return { status: response.status, etag: tag, json: null, bytes: null };
    const type = response.headers.get('content-type') ?? '';
    if (type.includes('json')) return { status: response.status, etag: tag, json: await response.json(), bytes: null };
    return { status: response.status, etag: tag, json: null, bytes: Buffer.from(await response.bytes()) };
  },
  wait: (ms) => {
    const start = Date.now();
    while (Date.now() - start < ms) {
      // a busy wait: the only alternative is a promise chain, and this script is a straight line
    }
  },
};

/** The recorded transport: a directory stands in for the API, so a test never touches the network. */
export async function offlineTransport(dir: string): Promise<Transport> {
  return {
    get: async (url, etag) => {
      const name = url.replace(/[^A-Za-z0-9]+/g, '_');
      try {
        return { status: 200, etag: null, json: JSON.parse(readFileSync(`${dir}/${name}.json`, 'utf8')), bytes: null };
      } catch {
        return { status: 429, etag, json: null, bytes: null };
      }
    },
    wait: () => {
      return;
    },
  };
}

async function main(): Promise<void> {
  const log = createLogger('fetch');
  const argv = process.argv;
  const offlineAt = argv.indexOf('--offline');
  const asked: string[] = [];
  for (let at = 2; at < argv.length; at += 1) {
    const value = argv[at];
    // `--offline` takes a directory, and that directory is not a ship name: skipping the value as
    // well as the flag is what keeps `--offline /tmp/opencode/fleet orig_325a` about one ship.
    if (value === '--offline') {
      at += 1;
      continue;
    }
    if (value === '' || value.startsWith('--')) continue;
    asked.push(value);
  }
  if (asked.length === 0) {
    console.error('usage: npm run models:fetch "Cutlass Black,Gladius" | all');
    process.exitCode = 1;
    return;
  }
  const names = requestedNames(asked[0]);
  const config = readConfig();
  const dir = modelsDir(config.dataDir);
  let transport: Transport = liveTransport;
  if (offlineAt >= 0) {
    const recorded = argv[offlineAt + 1];
    if (recorded === undefined) {
      console.error('--offline needs a directory of recorded responses');
      process.exitCode = 1;
      return;
    }
    transport = await offlineTransport(recorded);
  }
  const outcome = await runFetch(names, transport, dir);
  if (outcome.note !== null) {
    log.error(outcome.note);
    process.exitCode = 1;
    return;
  }
  if (outcome.downloaded.length === 0 && outcome.skipped.length === 0) {
    log.info('Everything asked for is already cached — nothing to do.');
  }
  for (const cls of outcome.skipped) log.warn(`Skipped ${cls}`);
}

// Imported by test/models-fetch.test.ts, which supplies its own recorded transport; main only runs
// when this file is the one node was asked to run.
if (process.argv[1].endsWith('models-fetch.ts')) main().catch(() => process.exit(1));
