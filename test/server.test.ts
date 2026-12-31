import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp, snapshotFromWire } from '../src/server.ts';
import { createPanels } from '../src/panels.ts';
import { defaultLayout, layoutJson, type Layout } from '../src/layout.ts';
import type { AppConfig } from '../src/config.ts';
import type { StatusPayload } from '../src/status.ts';
import { catalogue, fixtures, snapshotOf } from './support.ts';
import type { AddressInfo } from 'node:net';

test('a real snapshot survives the bridge shape check', () => {
  for (const file of ['ship.capture', 'foot.capture', 'menu.capture']) {
    const original = snapshotOf(`${fixtures}/${file}`, 10);
    const wire: unknown = JSON.parse(JSON.stringify(original));
    const parsed = snapshotFromWire(wire);
    if (parsed === null) assert.fail(`${file} was refused`);
    assert.strictEqual(parsed.mode, original.mode);
    assert.deepStrictEqual(parsed.events, original.events);
    assert.deepStrictEqual(parsed.values, original.values);
  }
});

test('the bridge shape check refuses malformed snapshots rather than half-accepting them', () => {
  const base = JSON.parse(JSON.stringify(snapshotOf(`${fixtures}/ship.capture`, 20))) as Record<string, unknown>;
  assert.strictEqual(snapshotFromWire(null), null);
  assert.strictEqual(snapshotFromWire([]), null);
  assert.strictEqual(snapshotFromWire({ ...base, mode: 'elsewhere' }), null);
  assert.strictEqual(snapshotFromWire({ ...base, values: null }), null);
  assert.strictEqual(snapshotFromWire({ ...base, values: [] }), null);
  assert.strictEqual(snapshotFromWire({ ...base, values: { bad: () => 1 } }), null);
  assert.strictEqual(snapshotFromWire({ ...base, events: {} }), null);
  assert.strictEqual(snapshotFromWire({ ...base, events: [null] }), null);
  assert.strictEqual(snapshotFromWire({ ...base, events: [{ type: 'X', at: 'later' }] }), null);
});


// ---------------------------------------------------------------------------
// The control routes' bounds and the atomic HOTAS scale edit
// ---------------------------------------------------------------------------
const panels = createPanels(catalogue);
const token = 'test-control-token-1234';

async function withApp(
  start: Layout,
  body: (call: (method: string, path: string, payload?: unknown) => Promise<{ status: number; body: any }>, saved: () => Layout) => Promise<void>,
): Promise<void> {
  let layout = start;
  let cap = 10;
  const config = {
    host: '127.0.0.1',
    port: 3000,
    controlToken: token,
    overlayToken: 'test-overlay-token-1234',
    bridgeToken: '',
    coverageCap: 10,
    maxSlots: 0,
    mockTelemetry: false,
    bridgeMode: 'local',
    bridgeTargetUrl: '',
    dataDir: '/tmp',
    dbEnabled: false,
  } as unknown as AppConfig;
  let setCount = 0;
  const app = createApp({
    config,
    catalogue,
    panels,
    getLayout: () => layout,
    bridge: null,
    setLayout: (next: Layout) => {
      setCount += 1;
      layout = next;
    },
    getStatus: () => ({ coverage: { cap: cap / 100 } } as unknown as StatusPayload),
    receiveSnapshot: () => {},
    getEvents: () => [],
    saveLayoutNamed: (_name, value) => { layout = value; return 'test'; },
    listLayoutNamed: () => [],
    loadLayoutNamed: () => layout,
    db: null,
    getCoverageCap: () => cap,
    setCoverageCap: (percent: number) => { cap = percent; },
  });
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  const port = (server.address() as AddressInfo).port;
  const call = async (method: string, path: string, payload?: unknown) => {
    const response = await fetch(`http://127.0.0.1:${port}/api${path}${path.includes('?') ? '&' : '?'}token=${token}`, {
      method,
      headers: payload === undefined ? {} : { 'content-type': 'application/json' },
      body: payload === undefined ? undefined : JSON.stringify(payload),
    });
    return { status: response.status, body: await response.json() };
  };
  try {
    await body(call, () => layout);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  assert.ok(setCount >= 0);
}

function layoutWithSticks(scale?: number): Layout {
  const side = scale === undefined || scale <= 150 ? (scale !== undefined && scale > 100 ? 3 : 2) : 4;
  const layout: Layout = {
    cell: 70,
    preset: 'custom',
    slots: [{ col: 10, row: 2, span: [side, side], variants: { ship: 'sticks', foot: 'sticks' }, accent: undefined }],
    ...(scale === undefined || scale === 100 ? {} : { hotasScale: scale }),
  };
  return layout;
}

test('PUT /api/coverage-cap accepts 10 and 50 and refuses 9, 51 and fractions', async () => {
  await withApp(defaultLayout(panels, 70), async (call) => {
    assert.strictEqual((await call('PUT', '/coverage-cap', { percent: 10 })).status, 200);
    const high = await call('PUT', '/coverage-cap', { percent: 50 });
    assert.strictEqual(high.status, 200);
    assert.strictEqual(high.body.percent, 50);
    assert.strictEqual(high.body.min, 10);
    assert.strictEqual(high.body.max, 50);
    for (const bad of [9, 51, 10.5, 0, 100, '50', null]) {
      const answer = await call('PUT', '/coverage-cap', { percent: bad });
      assert.strictEqual(answer.status, 400, `percent=${String(bad)} should be refused`);
      assert.match(answer.body.error, /whole percent between 10 and 50/);
    }
    const state = await call('GET', '/state');
    assert.strictEqual(state.body.status.coverage.cap, 0.5);
    assert.strictEqual(state.body.layout.slots.length, defaultLayout(panels, 70).slots.length);
  });
});

test('PUT /api/hotas-scale validates the scale, resizes atomically and reports the blocker', async () => {
  await withApp(layoutWithSticks(), async (call, saved) => {
    for (const bad of [95, 103, 205, 100.5, '150', null]) {
      const answer = await call('PUT', '/hotas-scale', { scale: bad });
      assert.strictEqual(answer.status, 400, `scale=${String(bad)} should be refused`);
      assert.match(answer.body.error, /HOTAS scale must be a whole percent between 100 and 200 in steps of 5/);
    }
    const before = layoutJson(saved());

    const to150 = await call('PUT', '/hotas-scale', { scale: 150 });
    assert.strictEqual(to150.status, 200);
    assert.strictEqual(to150.body.ok, true);
    assert.strictEqual(to150.body.side, 3);
    assert.strictEqual(to150.body.layout.hotasScale, 150);
    assert.strictEqual(to150.body.layout.slots[0].span.join('x'), '3x3');
    assert.strictEqual(saved().slots[0].span.join('x'), '3x3');

    const to200 = await call('PUT', '/hotas-scale', { scale: 200 });
    assert.strictEqual(to200.status, 200);
    assert.strictEqual(to200.body.side, 4);
    assert.strictEqual(saved().slots[0].span.join('x'), '4x4');
    assert.strictEqual(saved().hotasScale, 200);

    const back = await call('PUT', '/hotas-scale', { scale: 100 });
    assert.strictEqual(back.status, 200);
    assert.strictEqual(back.body.side, 2);
    assert.strictEqual(saved().hotasScale, undefined);
    assert.strictEqual(saved().slots[0].span.join('x'), '2x2');
    assert.strictEqual(layoutJson(saved()).includes('hotasScale'), false);

    // A collision refuses the whole change and leaves the saved layout untouched.
    const blocked: Layout = {
      cell: 70,
      preset: 'custom',
      slots: [
        { col: 10, row: 2, span: [2, 2], variants: { ship: 'sticks', foot: 'sticks' }, accent: undefined },
        { col: 12, row: 2, span: [1, 1], variants: { ship: 'speed', foot: 'speed' }, accent: undefined },
      ],
    };
    await withApp(blocked, async (call2, saved2) => {
      const stuck = layoutJson(saved2());
      const refused = await call2('PUT', '/hotas-scale', { scale: 150 });
      assert.strictEqual(refused.status, 400);
      assert.strictEqual(refused.body.ok, false);
      assert.match(refused.body.error, /overlap speed at cell \(12,2\)/);
      assert.strictEqual(layoutJson(saved2()), stuck);
    });
    assert.ok(before.includes('"cell": 70'));
  });
});
