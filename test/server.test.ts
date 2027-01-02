import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp, snapshotFromWire } from '../src/server.ts';
import { createPanels } from '../src/panels.ts';
import { defaultLayout, layoutJson, type Layout } from '../src/layout.ts';
import type { AppConfig } from '../src/config.ts';
import type { StatusPayload } from '../src/status.ts';
import { catalogue, fixtures, snapshotOf } from './support.ts';
import { defaultTheme, mergeTheme, themePin, type Theme } from '../src/theme.ts';
import { lookEditFrom, lookPin, mergeLookEdit, type Look } from '../src/look.ts';
import type { SavedWall } from '../src/saved-layout.ts';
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
  extra: { theme?: Theme; look?: Look; mock?: boolean; onFoot?: { hideShip: boolean; alwaysShowHolo: boolean } } = {},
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
  let theme = extra.theme === undefined ? undefined : { ...extra.theme } as Theme;
  let look = extra.look === undefined ? undefined : { ...extra.look } as Look;
  let hideShipOnFoot = extra.onFoot?.hideShip === true;
  let alwaysShowHolo = extra.onFoot?.alwaysShowHolo === true;
  let savedWall: SavedWall = { layout };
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
    getStatus: () => ({ coverage: { cap: cap / 100 }, mock: { enabled: extra.mock === true, fixture: null, note: '' }, onFoot: { hideShip: hideShipOnFoot, alwaysShowHolo } } as unknown as StatusPayload),
    receiveSnapshot: () => {},
    getEvents: () => [],
    saveLayoutNamed: (_name, value, appearance) => {
      layout = value;
      savedWall = appearance === undefined ? { layout: value } : { layout: value, ...appearance };
      return 'test';
    },
    listLayoutNamed: () => ['test'],
    loadLayoutNamed: () => savedWall,
    db: null,
    getCoverageCap: () => cap,
    setCoverageCap: (percent: number) => { cap = percent; },
    setHideShipOnFoot: extra.onFoot === undefined ? undefined : (on: boolean) => { hideShipOnFoot = on; return null; },
    setAlwaysShowHolo: extra.onFoot === undefined ? undefined : (on: boolean) => { alwaysShowHolo = on; return null; },
    getTheme: theme === undefined ? undefined : () => theme as Theme,
    setTheme: theme === undefined ? undefined : (document) => {
      const merged = mergeTheme(theme as Theme, document);
      if (merged.problem !== null) return merged.problem;
      theme = merged.theme;
      return null;
    },
    getLook: look === undefined ? undefined : () => look as Look,
    setLook: look === undefined ? undefined : (document) => {
      const read = lookEditFrom(document);
      if (read.problem !== null) return read.problem;
      look = mergeLookEdit(look as Look, read.edit);
      return null;
    },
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

test('GET /api/state links carry the moved colours and look as pins', async () => {
  const theme = defaultTheme();
  theme['fill'] = { r: 8, g: 33, b: 33, a: 0.82 };
  theme['ink'] = { r: 48, g: 207, b: 207, a: 1 };
  const look = { cornerRadius: 6, edgeSize: 3, accentStrength: 175 };
  await withApp(defaultLayout(panels, 70), async (call) => {
    const state = await call('GET', '/state');
    assert.strictEqual(state.status, 200);
    const url = new URL(String(state.body.links.overlay));
    assert.strictEqual(url.pathname, '/overlay');
    assert.strictEqual(url.searchParams.get('token'), 'test-overlay-token-1234');
    assert.strictEqual(url.searchParams.get('wallrgb'), 'fill:8-33-33-0.82;ink:48-207-207-1');
    assert.strictEqual(url.searchParams.get('wallrgb'), themePin(theme));
    assert.strictEqual(url.searchParams.get('look'), lookPin(look));
  }, { theme, look });
});

test('GET /api/state hands the hotas link its demo controller only while the mock replay is on', async () => {
  await withApp(defaultLayout(panels, 70), async (call) => {
    const off = await call('GET', '/state');
    assert.strictEqual(off.status, 200);
    assert.strictEqual(new URL(String(off.body.links.hotas)).search, '');
  }, { mock: false });
  await withApp(defaultLayout(panels, 70), async (call) => {
    const on = await call('GET', '/state');
    assert.strictEqual(on.status, 200);
    const url = new URL(String(on.body.links.hotas));
    assert.strictEqual(url.pathname, '/hotas');
    assert.strictEqual(url.searchParams.get('demo'), '1');
  }, { mock: true });
});

test('saved walls can store and restore colours and style, optionally', async () => {
  const theme = defaultTheme();
  theme['fill'] = { r: 8, g: 33, b: 33, a: 0.82 };
  theme['ink'] = { r: 48, g: 207, b: 207, a: 1 };
  const look = { cornerRadius: 6, edgeSize: 3, accentStrength: 150 };
  const layoutA = defaultLayout(panels, 70);
  const layoutB = layoutWithSticks(150);
  await withApp(layoutA, async (call) => {
    const savedStyled = await call('PUT', '/layout/save?name=styled&appearance=1', layoutA);
    assert.strictEqual(savedStyled.status, 200);
    assert.strictEqual(savedStyled.body.style, true);

    // Reset the app style and change the layout, so loading proves both halves came from the file.
    await call('PUT', '/theme', { reset: true });
    await call('PUT', '/look', { reset: true });
    const setB = await call('PUT', '/layout', layoutB);
    assert.strictEqual(setB.status, 200);
    const stockTheme = await call('GET', '/theme');
    assert.deepStrictEqual(stockTheme.body.colors['fill'], defaultTheme()['fill']);
    const stockLook = await call('GET', '/look');
    assert.strictEqual(stockLook.body.current.cornerRadius, 2);

    // Without the checkmark the layout comes back and the current style is untouched.
    const layoutOnly = await call('POST', '/layout/load?name=styled');
    assert.strictEqual(layoutOnly.status, 200);
    assert.deepStrictEqual(layoutOnly.body.appearance, { requested: false, hasStyle: true, applied: false });
    const stillStockTheme = await call('GET', '/theme');
    assert.deepStrictEqual(stillStockTheme.body.colors['fill'], defaultTheme()['fill']);
    assert.strictEqual(layoutOnly.body.layout.slots[0].variants.ship, layoutA.slots[0].variants.ship);

    // With the checkmark the saved colours and Look numbers come back too.
    const styled = await call('POST', '/layout/load?name=styled&appearance=1');
    assert.strictEqual(styled.status, 200);
    assert.deepStrictEqual(styled.body.appearance, { requested: true, hasStyle: true, applied: true });
    const restoredTheme = await call('GET', '/theme');
    assert.deepStrictEqual(restoredTheme.body.colors['fill'], { r: 8, g: 33, b: 33, a: 0.82 });
    assert.deepStrictEqual(restoredTheme.body.colors['ink'], { r: 48, g: 207, b: 207, a: 1 });
    const restoredLook = await call('GET', '/look');
    assert.deepStrictEqual(restoredLook.body.current, look);

    // A layout-only file saves without the keys and loads cleanly even when the box is ticked;
    // the previously loaded style is not changed by a file that has none.
    const savedPlain = await call('PUT', '/layout/save?name=plain', layoutB);
    assert.strictEqual(savedPlain.status, 200);
    assert.strictEqual(savedPlain.body.style, false);
    const plainLoad = await call('POST', '/layout/load?name=plain&appearance=1');
    assert.strictEqual(plainLoad.status, 200);
    assert.deepStrictEqual(plainLoad.body.appearance, { requested: true, hasStyle: false, applied: false });
    const unchangedTheme = await call('GET', '/theme');
    assert.deepStrictEqual(unchangedTheme.body.colors['fill'], { r: 8, g: 33, b: 33, a: 0.82 });
    const unchangedLook = await call('GET', '/look');
    assert.deepStrictEqual(unchangedLook.body.current, look);
  }, { theme, look });
});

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

test('PUT /api/on-foot moves the hide-ship and always-show-holo switches independently', async () => {
  await withApp(defaultLayout(panels, 70), async (call) => {
    const hide = await call('PUT', '/on-foot', { hideShip: true });
    assert.strictEqual(hide.status, 200);
    assert.strictEqual(hide.body.hideShip, true);
    assert.strictEqual(hide.body.alwaysShowHolo, false);
    assert.match(hide.body.note, /ship-only panels are hidden/);

    const holo = await call('PUT', '/on-foot', { alwaysShowHolo: true });
    assert.strictEqual(holo.status, 200);
    assert.strictEqual(holo.body.hideShip, true, 'moving the hologram switch keeps the hide-ship choice');
    assert.strictEqual(holo.body.alwaysShowHolo, true);
    assert.match(holo.body.note, /2x2 ship\/pilot hologram stays/);

    const both = await call('PUT', '/on-foot', { hideShip: false, alwaysShowHolo: false });
    assert.strictEqual(both.status, 200);
    assert.strictEqual(both.body.hideShip, false);
    assert.strictEqual(both.body.alwaysShowHolo, false);
    const state = await call('GET', '/state');
    assert.deepStrictEqual(state.body.status.onFoot, { hideShip: false, alwaysShowHolo: false });

    for (const bad of [{}, [], { hideShip: 'yes' }, { alwaysShowHolo: 1 }]) {
      const refused = await call('PUT', '/on-foot', bad);
      assert.strictEqual(refused.status, 400, `${JSON.stringify(bad)} should be refused`);
      assert.strictEqual(refused.body.ok, false);
    }
  }, { onFoot: { hideShip: false, alwaysShowHolo: false } });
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
