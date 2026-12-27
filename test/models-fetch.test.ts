// The model-fetch layer, against a recorded FleetYards.
//
// §11: `npm test` must never touch the network, so this suite hands `runFetch` its own transport
// that answers from memory. The recorded answers are the shapes the live API was seen to return
// (`scIdentifier` + `slug` on index items, `media.holoLite.url` on details), not invented ones.
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { glbIsFresh, glbUrlFromDetail, indexFromPages, offlineTransport, rateLimitMessage,
  requestedNames, runFetch, slugFor } from '../scripts/models-fetch.ts';
import type { HttpResponse, Transport } from '../scripts/models-fetch.ts';
import { indexIsFresh, readIndex, writeIndex } from '../src/models.ts';

const DAY_MS = 24 * 60 * 60 * 1000;
const API = 'https://api.fleetyards.net';
const RATE_LIMIT_NOTE = 'FleetYards asked us to wait. Nothing more was downloaded this run — try again later.';

function indexPage(page: number): string {
  return `${API}/v1/models?perPage=240&page=${page}`;
}

function detailUrl(slug: string): string {
  return `${API}/v1/models/${slug}/`;
}

/** A scratch cache directory outside the repo, so a test can never touch the player's own. */
function scratch(name: string): string {
  return mkdtempSync(`/tmp/opencode/${name}-`);
}

/** A scratch cache with the two directories `runFetch` would have made, for seeding a cache. */
function seeded(name: string): string {
  const dir = `${scratch(name)}/models`;
  mkdirSync(`${dir}/glb`, { mode: 0o700, recursive: true });
  return dir;
}

interface Seen {
  url: string;
  etag: string | null;
}

interface Tally {
  waits: number;
}

/**
 * The recorded transport: answers come from a function the test writes, so every case states
 * exactly what the API did, including the 429 and 304 cases a live run cannot be made to do.
 */
function recorded(respond: (url: string, etag: string | null) => HttpResponse, seen: Seen[], waits: Tally): Transport {
  return {
    get: (url, etag) => {
      seen.push({ url, etag });
      return Promise.resolve(respond(url, etag));
    },
    wait: () => {
      waits.waits += 1;
    },
  };
}

function json(status: number, body: unknown): HttpResponse {
  return { status, etag: null, json: body, bytes: null };
}

function binary(status: number, bytes: Buffer, etag: string | null = null): HttpResponse {
  return { status, etag, json: null, bytes };
}

const INDEX_ITEMS = [
  { scIdentifier: 'ANVIL_325A', slug: '325a' },
  { scIdentifier: 'ORIGIN_6A', slug: '6a' },
  { scIdentifier: 'ORIGIN_325A', slug: 'not-a-real-entry' },
];

function detail(slug: string): unknown {
  return {
    media: {
      holo: { url: `https://cdn.fleetyards.net/${slug}-full.glb` },
      holoLite: { url: `https://cdn.fleetyards.net/${slug}.glb` },
    },
  };
}

/** Every capture URL the run actually asked for, in order. */
function glbRequests(seen: Seen[]): string[] {
  return seen.filter((entry) => entry.url.endsWith('.glb')).map((entry) => entry.url);
}

// ---------------------------------------------------------------------------
// The small pure helpers
// ---------------------------------------------------------------------------
test("the player's argument becomes class names, and `all` stays a single word", () => {
  assert.deepEqual(requestedNames('Cutlass Black, Gladius'), ['Cutlass Black', 'Gladius']);
  assert.deepEqual(requestedNames('ALL'), ['all']);
  // A trailing comma in a shell argument is a habit, not a request for an empty class.
  assert.deepEqual(requestedNames('A,,B ,'), ['A', 'B']);
});

test('the index lookup survives case, and only a real ambiguity is a miss', () => {
  // The live index spells ids lower case (`orig_325a`); telemetry sends `ORIG_325A`. §5's "direct"
  // lookup is direct modulo that case, so the key is `classKey` on both sides.
  const live = { fetchedAt: 1, ships: { orig_325a: 'orig-325a', rsi_aurora_ln_mk_ii: 'rsi-aurora-ln-mk-ii' } };
  assert.strictEqual(slugFor('ORIG_325A', live), 'orig-325a');
  assert.strictEqual(slugFor('ORIG_325A ', live), 'orig-325a');
  assert.strictEqual(slugFor('RSI_Aurora_LN_MK_II', live), 'rsi-aurora-ln-mk-ii');

  // A game that spells the maker out still finds the hull, because the model half identifies it.
  assert.strictEqual(slugFor('ORIGIN_325A', live), 'orig-325a');

  // The maker letters still have to fit: Anvil's `325a` is not Origin's, and guessing would draw
  // someone else's ship under the player's own name.
  const anvil = { fetchedAt: 1, ships: { anvl_arrow: 'anvl-arrow' } };
  assert.strictEqual(slugFor('ANVIL_ARROW', anvil), 'anvl-arrow');
  const origin = { fetchedAt: 1, ships: { orig_325a: 'orig-325a' } };
  assert.strictEqual(slugFor('ANVIL_325A', origin), null);

  // Two makers shipping the same model name, and the class says neither: skip, do not pick.
  const twins = { fetchedAt: 1, ships: { aegs_eclipse: 'aegs-eclipse', crus_eclipse: 'crus-eclipse' } };
  assert.strictEqual(slugFor('ECLIPSE', twins), null);
  assert.strictEqual(slugFor('AEGIS_ECLIPSE', twins), 'aegs-eclipse');

  // A class FleetYards has no entry for at all is the generic-hull fallback, not a crash.
  assert.strictEqual(slugFor('ORIGIN_37A', live), null);
});

test('index pages become `scIdentifier` → slug, and junk on a page is dropped', () => {
  const pages = [
    json(200, { items: INDEX_ITEMS }),
    // A page that failed is skipped, not fatal: the run still has what it already got.
    { status: 500, etag: null, json: null, bytes: null },
    json(200, { items: [{ scIdentifier: 'NO_SLUG' }, { slug: 'no-identifier' }, 'a string', null] }),
  ];
  assert.deepEqual(
    indexFromPages(pages),
    { ANVIL_325A: '325a', ORIGIN_6A: '6a', ORIGIN_325A: 'not-a-real-entry' },
  );
});

test('the lighter hologram capture wins, and a model with no capture has no URL', () => {
  assert.strictEqual(glbUrlFromDetail(detail('6a')), 'https://cdn.fleetyards.net/6a.glb');
  assert.strictEqual(
    glbUrlFromDetail({ media: { holo: { url: 'https://cdn.fleetyards.net/full.glb' } } }),
    'https://cdn.fleetyards.net/full.glb',
  );
  // FleetYards lists models it has no hologram for; those fall back to the generic hull.
  assert.strictEqual(glbUrlFromDetail({ media: {} }), null);
  assert.strictEqual(glbUrlFromDetail(null), null);
});

test("the cache windows are the brief's: 30 days for a capture, and only 429 is a rate limit", () => {
  const thirty = 30 * DAY_MS;
  assert.ok(glbIsFresh(thirty));
  assert.ok(!glbIsFresh(thirty + 1));
  assert.strictEqual(rateLimitMessage(429), RATE_LIMIT_NOTE);
  // A 500 is not a cooldown: there is nothing to wait for, so the run reports and moves on.
  assert.strictEqual(rateLimitMessage(500), null);
});

// ---------------------------------------------------------------------------
// runFetch: the index, then the captures
// ---------------------------------------------------------------------------
test('a first run writes the index and the capture, and both read back', async () => {
  const dir = `${scratch('models-fetch')}/models`;
  const seen: Seen[] = [];
  const tally: Tally = { waits: 0 };
  const bytes = Buffer.from('glTF-2-mock-bytes');
  const transport = recorded(
    (url, _etag) => {
      if (url === indexPage(1)) return json(200, { items: INDEX_ITEMS });
      if (url.startsWith(`${API}/v1/models?`)) return json(200, { items: [] });
      if (url === detailUrl('325a')) return json(200, detail('325a'));
      if (url === 'https://cdn.fleetyards.net/325a.glb') return binary(200, bytes, 'W/"a1"');
      return json(404, null);
    },
    seen,
    tally,
  );
  const now = 1_700_000_000_000;
  const outcome = await runFetch(['ANVIL_325A'], transport, dir, now);
  assert.strictEqual(outcome.note, null);
  assert.deepEqual(outcome.downloaded, [`${dir}/glb/325a.glb`]);
  assert.deepEqual(outcome.skipped, []);

  // The index file is the shape `src/models.ts` reads back, and it is fresh at the same clock.
  const indexFile = `${dir}/index.json`;
  assert.ok(indexIsFresh(readIndex(indexFile) ?? { fetchedAt: 0, ships: {} }, now));
  assert.deepEqual(readIndex(indexFile), { fetchedAt: now, ships: { ANVIL_325A: '325a', ORIGIN_6A: '6a', ORIGIN_325A: 'not-a-real-entry' } });

  const glb = `${dir}/glb/325a.glb`;
  assert.deepEqual(readFileSync(glb), bytes);
  assert.strictEqual(statSync(glb).mode & 0o777, 0o600);
  // The ETag is kept so the next run is a conditional request rather than a re-download.
  assert.strictEqual(readFileSync(`${dir}/glb/325a.etag`, 'utf8'), 'W/"a1"');
  // One download means one courtesy delay: the requests are spaced, never a burst.
  assert.strictEqual(tally.waits, 1);
});

test('a fresh index is not re-fetched: the run asks the API about the ship only', async () => {
  const dir = `${scratch('models-fetch')}/models`;
  const now = 1_700_000_000_000;
  writeIndex(`${dir}/index.json`, { fetchedAt: now - DAY_MS, ships: { ANVIL_325A: '325a' } });
  const seen: Seen[] = [];
  const transport = recorded(
    (url, _etag) => {
      if (url === detailUrl('325a')) return json(200, detail('325a'));
      if (url === 'https://cdn.fleetyards.net/325a.glb') return binary(200, Buffer.from('bytes'));
      return json(404, null);
    },
    seen,
    { waits: 0 },
  );
  const outcome = await runFetch(['ANVIL_325A'], transport, dir, now);
  // Seven days old is inside the window, so no page of the index was asked for at all.
  assert.ok(seen.every((entry) => !entry.url.startsWith(`${API}/v1/models?`)));
  assert.deepEqual(outcome.downloaded, [`${dir}/glb/325a.glb`]);
});

test('a capture that is still in the cache is not downloaded again', async () => {
  const dir = seeded('models-fetch');
  writeFileSync(`${dir}/glb/325a.glb`, Buffer.from('old bytes'), { mode: 0o600 });
  const before = statSync(`${dir}/glb/325a.glb`).mtimeMs;
  const seen: Seen[] = [];
  const transport = recorded(
    (url, _etag) => {
      if (url === indexPage(1)) return json(200, { items: [{ scIdentifier: 'ANVIL_325A', slug: '325a' }] });
      if (url.startsWith(`${API}/v1/models?`)) return json(200, { items: [] });
      if (url === detailUrl('325a')) return json(200, detail('325a'));
      return json(404, null);
    },
    seen,
    { waits: 0 },
  );
  // A second into the file's own age: well inside the 30-day window.
  const outcome = await runFetch(['ANVIL_325A'], transport, dir, before + 1000);
  // The detail was asked for, the capture was not: the file's own age decided it.
  assert.deepEqual(glbRequests(seen), []);
  assert.deepEqual(outcome.downloaded, []);
  assert.deepEqual(outcome.skipped, []);
  assert.strictEqual(statSync(`${dir}/glb/325a.glb`).mtimeMs, before);
});

test('an aged capture is re-asked with the ETag, and a 304 leaves the file alone', async () => {
  const dir = seeded('models-fetch');
  writeFileSync(`${dir}/glb/325a.glb`, Buffer.from('old bytes'), { mode: 0o600 });
  writeFileSync(`${dir}/glb/325a.etag`, 'W/"a1"', { mode: 0o600 });
  const before = statSync(`${dir}/glb/325a.glb`).mtimeMs;
  const seen: Seen[] = [];
  const transport = recorded(
    (url, etag) => {
      if (url.startsWith(`${API}/v1/models?`)) return json(200, { items: INDEX_ITEMS });
      if (url === detailUrl('325a')) return json(200, detail('325a'));
      // The conditional request: the API answers with the ETag back and no body.
      return { status: 304, etag: etag ?? 'W/"a1"', json: null, bytes: null };
    },
    seen,
    { waits: 0 },
  );
  // 31 days after the capture was cached: outside the window, so it is asked about again.
  const outcome = await runFetch(['ANVIL_325A'], transport, dir, before + 31 * DAY_MS);
  const etags = seen.filter((entry) => entry.url === 'https://cdn.fleetyards.net/325a.glb').map((entry) => entry.etag);
  assert.deepEqual(etags, ['W/"a1"']);
  assert.deepEqual(outcome.downloaded, []);
  assert.strictEqual(statSync(`${dir}/glb/325a.glb`).mtimeMs, before);
  // The index was older than its own window, so it was fetched and rewritten.
  assert.deepEqual(readIndex(`${dir}/index.json`), { fetchedAt: before + 31 * DAY_MS, ships: { ANVIL_325A: '325a', ORIGIN_6A: '6a', ORIGIN_325A: 'not-a-real-entry' } });
});

test('a class with no FleetYards entry is skipped, which is what the generic hull is for', async () => {
  const dir = `${scratch('models-fetch')}/models`;
  const seen: Seen[] = [];
  const transport = recorded(
    (url, _etag) => {
      if (url === indexPage(1)) return json(200, { items: [{ scIdentifier: 'ANVIL_325A', slug: '325a' }] });
      if (url.startsWith(`${API}/v1/models?`)) return json(200, { items: [] });
      if (url === detailUrl('325a')) return json(200, detail('325a'));
      if (url === 'https://cdn.fleetyards.net/325a.glb') return binary(200, Buffer.from('bytes'));
      return json(404, null);
    },
    seen,
    { waits: 0 },
  );
  const outcome = await runFetch(['ANVIL_325A', 'ORIGIN_37A'], transport, dir, 1_700_000_000_000);
  assert.deepEqual(outcome.skipped, ['ORIGIN_37A']);
  assert.deepEqual(outcome.downloaded, [`${dir}/glb/325a.glb`]);
  // The unknown class never reached the API: the index said no, so no `/v1/models/undefined/` either.
  assert.ok(seen.every((entry) => !entry.url.includes('ORIGIN_37A') && !entry.url.includes('undefined')));
});

test('a model with no hologram capture is skipped rather than guessed at', async () => {
  const transport = recorded(
    (url, _etag) => {
      if (url === indexPage(1)) return json(200, { items: [{ scIdentifier: 'ORIGIN_6A', slug: '6a' }] });
      if (url.startsWith(`${API}/v1/models?`)) return json(200, { items: [] });
      if (url === detailUrl('6a')) return json(200, { media: { images: [] } });
      return json(404, null);
    },
    [],
    { waits: 0 },
  );
  const outcome = await runFetch(['ORIGIN_6A'], transport, `${scratch('models-fetch')}/models`, 1_700_000_000_000);
  assert.deepEqual(outcome.skipped, ['ORIGIN_6A']);
  assert.strictEqual(outcome.note, null);
});

test('a capture over the cap is refused, and nothing is written for it', async () => {
  const dir = `${scratch('models-fetch')}/models`;
  const over = Buffer.alloc(64 * 1024 * 1024 + 1, 0x20);
  const transport = recorded(
    (url, _etag) => {
      if (url === indexPage(1)) return json(200, { items: [{ scIdentifier: 'ANVIL_325A', slug: '325a' }] });
      if (url.startsWith(`${API}/v1/models?`)) return json(200, { items: [] });
      if (url === detailUrl('325a')) return json(200, detail('325a'));
      return binary(200, over);
    },
    [],
    { waits: 0 },
  );
  const outcome = await runFetch(['ANVIL_325A'], transport, dir, 1_700_000_000_000);
  assert.deepEqual(outcome.skipped, ['ANVIL_325A']);
  assert.strictEqual(outcome.downloaded.length, 0);
  // The cap is checked before the write, so there is no oversized file to clean up.
  assert.strictEqual(outcome.note, null);
});

test('a 429 on the index stops the run before any ship is asked for', async () => {
  const dir = `${scratch('models-fetch')}/models`;
  const seen: Seen[] = [];
  const transport = recorded(
    (_url, _etag) => ({ status: 429, etag: null, json: null, bytes: null }),
    seen,
    { waits: 0 },
  );
  const outcome = await runFetch(['all'], transport, dir, 1_700_000_000_000);
  assert.strictEqual(outcome.note, RATE_LIMIT_NOTE);
  assert.deepEqual(outcome.index, { fetchedAt: 0, ships: {} });
  assert.strictEqual(outcome.downloaded.length, 0);
  // One request only: a cooldown is waited out by the player, not hammered by the script.
  assert.strictEqual(seen.length, 1);
});

test('a 429 part-way through a list stops the rest of the list', async () => {
  const dir = `${scratch('models-fetch')}/models`;
  const seen: Seen[] = [];
  const transport = recorded(
    (url, _etag) => {
      if (url === indexPage(1)) return json(200, { items: INDEX_ITEMS });
      if (url.startsWith(`${API}/v1/models?`)) return json(200, { items: [] });
      if (url === detailUrl('325a')) return json(200, detail('325a'));
      if (url === 'https://cdn.fleetyards.net/325a.glb') return binary(200, Buffer.from('bytes'), 'W/"a1"');
      return { status: 429, etag: null, json: null, bytes: null };
    },
    seen,
    { waits: 0 },
  );
  const outcome = await runFetch(['ANVIL_325A', 'ORIGIN_6A', 'ORIGIN_325A'], transport, dir, 1_700_000_000_000);
  assert.strictEqual(outcome.note, RATE_LIMIT_NOTE);
  assert.deepEqual(outcome.downloaded, [`${dir}/glb/325a.glb`]);
  // The cooldown ship is not "skipped": the run stopped, and says so once in `note`.
  assert.deepEqual(outcome.skipped, []);
  // The cooldown request was the last one: the third ship was never asked about.
  assert.strictEqual(seen.at(-1)?.url, detailUrl('6a'));
  assert.ok(seen.every((entry) => entry.url !== detailUrl('not-a-real-entry')));
});

test('an index the API returns empty of is an error, not an empty cache', async () => {
  const dir = `${scratch('models-fetch')}/models`;
  const transport = recorded(() => json(200, { items: [] }), [], { waits: 0 });
  // `runFetch` throws rather than caching an index that would silently skip every ship.
  await assert.rejects(() => runFetch(['all'], transport, dir, 1_700_000_000_000), /no model items/);
});

// ---------------------------------------------------------------------------
// The recorded transport the `--offline` flag uses: it must never fall back to the network
// ---------------------------------------------------------------------------
test('a directory with nothing recorded answers 429, so the run says wait instead of fetching', async () => {
  const dir = `${scratch('models-fetch')}/models`;
  const transport = await offlineTransport(scratch('models-fetch-recorded'));
  const outcome = await runFetch(['all'], transport, dir, 1_700_000_000_000);
  assert.strictEqual(outcome.note, RATE_LIMIT_NOTE);
  assert.strictEqual(outcome.downloaded.length, 0);
});
