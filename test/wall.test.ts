// The wall: layout slots + a snapshot -> the cells to paint (§6 visual, §6.3 mode swap, §13-B
// helmet, §13-J attitude honesty).
//
// The wall is where the two halves of the project meet, so the cases here are about the meeting:
// which panel a mode picks, what a panel with nothing to show does, and what the corner says about
// a ship the cache cannot describe. The geometry itself is pinned in `test/ship.test.ts`.
import { composeWall, pinnedWallOptions, ANNUNCIATORS, POWER_FIELDS, type PanelRender, type ShipDetail, type Wall, type WallOptions } from '../src/wall.ts';
import { defaultTheme } from '../src/theme.ts';
import { createGrid, defaultLayout, type Layout, type Slot } from '../src/layout.ts';
import { createPanels, isShipOnlyGroup, panelById, panelInputs, panelLabel, type PanelDef } from '../src/panels.ts';
import { NO_DATA, type ReadingState } from '../src/format.ts';
import { catalogue, fixtures, model, snapshotOf, withValues, type RawValue, type Snapshot } from './support.ts';
import assert from 'node:assert/strict';
import test from 'node:test';

const panels: PanelDef[] = createPanels(catalogue);
const options: WallOptions = { compact: true, long: false, root: 'sc.game.telemetry.v1.TelemetryStreamResponse', hulls: {}, glow: 1 };

const ship = snapshotOf(`${fixtures}/ship.capture`, 20);
const foot = snapshotOf(`${fixtures}/foot.capture`, 10);

/** Find one painted cell by id, and fail loudly when the wall did not paint it. */
function paint(wall: Wall, id: string): PanelRender {
  const found = wall.panels.find((panel) => panel.id === id);
  assert.ok(found !== undefined, `the wall did not paint ${id}`);
  return found;
}

// ---------------------------------------------------------------------------
// The shipped wall over CIG's own capture
// ---------------------------------------------------------------------------
const wall = composeWall(defaultLayout(panels, 70), panels, catalogue, model, ship, options);

test('the shipped layout paints the shipped number of cells, and nothing is unplaced', () => {
  assert.strictEqual(wall.mode, 'ship');
  // 32 panels, still 42 cells: `alt` is 2 wide and `location` 3, so the top run of the shipped L
  // (25 cells at this cell size) is exactly full at `ann_thr` and gives up the two lamps that used
  // to sit behind it, `ann_shld` and `ann_hit`. The painted area — the thing the cap counts — did
  // not move.
  assert.strictEqual(wall.panels.length, 32);
  assert.strictEqual(wall.unplaced.length, 0);
  assert.strictEqual(wall.glow, 1);
});

test('every painted cell carries the box its slot was placed at', () => {
  const grid = createGrid(70);
  // The corner is the only 2x2 in the shipped layout, and it is flush to the top-right.
  const corner = wall.panels.find((panel) => panel.span[0] === 2 && panel.span[1] === 2);
  assert.ok(corner !== undefined, 'the shipped layout has no 2x2 panel');
  assert.strictEqual(corner.x + corner.width, 1920);
  assert.strictEqual(corner.y, 0);
  // A 1x1 cell is one grid cell, and the grid is flush right, so the rightmost column ends at 1920.
  const right = wall.panels.filter((panel) => panel.span[0] === 1 && panel.x + panel.width === 1920);
  assert.ok(right.length > 0, 'nothing is painted in the rightmost column');
  assert.strictEqual(grid.cols * 70, 1890);
});

test('a panel with nothing to show still paints, and shows the sentinel', () => {
  // Dropping the cell would move every other cell along the band, which reads as a glitch mid-stream.
  assert.ok(wall.noData.length > 0, 'the ship capture leaves nothing without data at all');
  for (const id of wall.noData) {
    assert.strictEqual(paint(wall, id).text, NO_DATA);
    assert.strictEqual(paint(wall, id).state, 'none');
  }
  // The ship capture carries an actor, so the suit readouts are not all empty.
  assert.strictEqual(paint(wall, 'health').text !== NO_DATA, true);
});

test('the wall reads the same value the formatter does, so the console cannot disagree', () => {
  const speed = paint(wall, 'speed');
  assert.strictEqual(speed.text, '720.0');
  assert.strictEqual(speed.unit, 'km/h');
  assert.strictEqual(speed.state, 'normal');
  const hull = paint(wall, 'hull');
  assert.strictEqual(hull.text, '100');
  assert.strictEqual(hull.unit, '%');
  assert.strictEqual(hull.ratio, 1);
});

// ---------------------------------------------------------------------------
// Mode swap
// ---------------------------------------------------------------------------
test('a slot holding both modes paints the panel the current mode names', () => {
  const swap: Layout = {
    cell: 70,
    preset: 'custom',
    slots: [
      { col: 26, row: 0, span: [1, 1], variants: { ship: 'speed', foot: 'health' }, accent: undefined },
      { col: 25, row: 0, span: [1, 1], variants: { ship: 'hull', foot: 'oxygen' }, accent: undefined },
    ],
  };
  const inShip = composeWall(swap, panels, catalogue, model, ship, options);
  const inFoot = composeWall(swap, panels, catalogue, model, foot, options);
  assert.strictEqual(inShip.panels.length, 2);
  assert.strictEqual(inShip.panels[0].id, 'speed');
  assert.strictEqual(inShip.panels[1].id, 'hull');
  assert.strictEqual(inFoot.panels[0].id, 'health');
  assert.strictEqual(inFoot.panels[1].id, 'oxygen');
  assert.strictEqual(inFoot.mode, 'foot');
});

test('the on-foot switch hides every panel in the ship-only groups and keeps the rest', () => {
  const layout = defaultLayout(panels, 70);
  const all = composeWall(layout, panels, catalogue, model, foot, options);
  const hidden = composeWall(layout, panels, catalogue, model, foot, { ...options, hideShipOnFoot: true });
  // Off by default: without the switch, foot mode paints ship-only readings too.
  assert.ok(all.panels.some((panel) => panel.id === 'speed'));
  assert.ok(all.panels.some((panel) => panel.id === 'ship_model'));
  // With the switch on: panels from the six ship-only groups are left off the wall.
  for (const id of ['speed', 'hull', 'shields', 'qt_state', 'ann_pwr', 'ship_model']) {
    assert.ok(!hidden.panels.some((panel) => panel.id === id), `the foot wall kept ship-only ${id}`);
  }
  assert.ok(hidden.panels.length < all.panels.length);
  // Location, suit vitals, environment and the helmet are outside those categories and stay.
  for (const id of ['health', 'oxygen', 'helmet', 'location', 'ext_temp', 'breathable']) {
    assert.ok(hidden.panels.some((panel) => panel.id === id), `the foot wall lost ${id}`);
  }
  // Hidden panels are absent, not reported as no-data panels waiting to be fixed.
  assert.ok(!hidden.noData.includes('speed'));
  assert.ok(hidden.noData.every((id) => hidden.panels.some((panel) => panel.id === id)));
  // Every panel in the catalogue agrees with its category: the full wall paints all of them
  // without the switch, and with the switch on exactly the ship-only groups disappear. This is
  // what catches extracted/derived panels (pwr_all, wpn_decoys, shield faces) and actor-frame
  // fields grouped as ship, not just the plain `vehicle.*` paths.
  const complete: Layout = {
    cell: 70,
    preset: 'custom',
    slots: panels.map((panel, index) => ({
      col: index % 20,
      row: Math.floor(index / 20),
      span: [1, 1],
      variants: { ship: panel.id, foot: panel.id },
      accent: undefined,
    })),
  };
  const fullAll = composeWall(complete, panels, catalogue, model, foot, options);
  const fullHidden = composeWall(complete, panels, catalogue, model, foot, { ...options, hideShipOnFoot: true });
  const allIds = new Set(fullAll.panels.map((panel) => panel.id));
  const hiddenIds = new Set(fullHidden.panels.map((panel) => panel.id));
  for (const panel of panels) {
    assert.ok(allIds.has(panel.id), `the off wall lost ${panel.id}`);
    assert.strictEqual(
      hiddenIds.has(panel.id),
      !isShipOnlyGroup(panel.group),
      `${panel.id} (${panel.group}) should ${isShipOnlyGroup(panel.group) ? 'be hidden' : 'stay'} on foot`,
    );
  }
  // Spot-check the panels the old path-only check missed: extras and actor/force-feedback fields
  // in the ship-only groups are hidden, while the on-foot figure shares the ship group and hides.
  for (const id of ['pwr_all', 'wpn_decoys', 'shield_front', 'operator_mode', 'ff_ang_x_res', 'ship_model']) {
    assert.ok(!hiddenIds.has(id), `${id} is in a ship-only group and should be hidden`);
  }
  // A slot whose foot variant is a suit panel is kept even if its ship variant was ship-only.
  const swap: Layout = {
    cell: 70,
    preset: 'custom',
    slots: [{ col: 26, row: 0, span: [1, 1], variants: { ship: 'speed', foot: 'health' }, accent: undefined }],
  };
  const swapped = composeWall(swap, panels, catalogue, model, foot, { ...options, hideShipOnFoot: true });
  assert.deepStrictEqual(swapped.panels.map((panel) => panel.id), ['health']);
  // In ship mode the switch changes nothing.
  const inShip = composeWall(layout, panels, catalogue, model, ship, { ...options, hideShipOnFoot: true });
  assert.deepStrictEqual(inShip.panels.map((panel) => panel.id), wall.panels.map((panel) => panel.id));
});

test('the always-show-holo checkbox keeps the 2x2 ship/pilot hologram on the foot wall', () => {
  const layout = defaultLayout(panels, 70);
  const plain = composeWall(layout, panels, catalogue, model, foot, options);
  const hidden = composeWall(layout, panels, catalogue, model, foot, { ...options, hideShipOnFoot: true });
  const kept = composeWall(layout, panels, catalogue, model, foot, { ...options, hideShipOnFoot: true, alwaysShowHolo: true });
  assert.ok(plain.panels.some((panel) => panel.id === 'ship_model'));
  assert.ok(!hidden.panels.some((panel) => panel.id === 'ship_model'));
  const hologram = kept.panels.find((panel) => panel.id === 'ship_model');
  assert.ok(hologram !== undefined, 'the hologram stays on the on-foot wall when its checkbox is on');
  assert.strictEqual(hologram.derived, false);
  // Every other ship-only panel still obeys the hide-ship switch, and the non-ship panels stay.
  for (const id of ['speed', 'hull', 'shields', 'qt_state', 'ann_pwr']) {
    assert.ok(!kept.panels.some((panel) => panel.id === id), `${id} should still hide on foot`);
  }
  for (const id of ['health', 'oxygen', 'helmet', 'location', 'ext_temp', 'breathable']) {
    assert.ok(kept.panels.some((panel) => panel.id === id), `${id} should stay on foot`);
  }
  assert.ok(!kept.noData.includes('speed'));
  // The checkbox does not override the hide-ship switch when the switch is off: it only exempts the holo.
  const allShown = composeWall(layout, panels, catalogue, model, foot, { ...options, hideShipOnFoot: false, alwaysShowHolo: true });
  assert.strictEqual(allShown.panels.length, plain.panels.length);
  // In ship mode both switches change nothing.
  const inShip = composeWall(layout, panels, catalogue, model, ship, { ...options, hideShipOnFoot: true, alwaysShowHolo: true });
  assert.deepStrictEqual(inShip.panels.map((panel) => panel.id), wall.panels.map((panel) => panel.id));
});

test('the wall says whether it is mock-fed so the page can decide about the corner chip', () => {
  assert.strictEqual(wall.mock, false);
  const mockWall = composeWall(defaultLayout(panels, 70), panels, catalogue, model, ship, { ...options, mock: true });
  assert.strictEqual(mockWall.mock, true);
});

test('a slot with no panel assigned is an allocated cell, not an unplaced one', () => {
  const empty: Layout = {
    cell: 70,
    preset: 'custom',
    slots: [{ col: 26, row: 0, span: [1, 1], variants: { ship: '', foot: '' }, accent: undefined }],
  };
  const painted = composeWall(empty, panels, catalogue, model, ship, options);
  assert.strictEqual(painted.panels.length, 0);
  assert.strictEqual(painted.unplaced.length, 0);
  assert.strictEqual(painted.noData.length, 0);
});

test('a slot naming something that is not a panel is reported, not invented', () => {
  const bad: Layout = {
    cell: 70,
    preset: 'custom',
    slots: [{ col: 26, row: 0, span: [1, 1], variants: { ship: 'not_a_panel', foot: 'not_a_panel' }, accent: undefined }],
  };
  const painted = composeWall(bad, panels, catalogue, model, ship, options);
  assert.strictEqual(painted.panels.length, 0);
  assert.deepStrictEqual(painted.unplaced, ['not_a_panel']);
});

test('a frame with no actor and no ship is painted as nothing, not as zeros', () => {
  const menu = snapshotOf(`${fixtures}/menu.capture`, 0);
  const painted = composeWall(defaultLayout(panels, 70), panels, catalogue, model, menu, options);
  assert.strictEqual(painted.mode, 'none');
  // `none` is not `foot`, so the wall keeps the ship's arrangement rather than swapping.
  assert.strictEqual(painted.panels.length, 32);
  assert.ok(painted.noData.length > 30, 'a menu frame should leave most of the wall without data');
});

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------
test("a frame's events drive the full-wall flash and the corner chip", () => {
  const quiet: Snapshot = { ...ship, events: [] };
  const hit: Snapshot = { ...ship, events: [{ type: 'ACTOR_DEAD', at: 1_700_000_000_000 }, { type: 'PLAYER_KILL', at: 1_700_000_000_001 }] };
  const still = composeWall(defaultLayout(panels, 70), panels, catalogue, model, quiet, options);
  const dead = composeWall(defaultLayout(panels, 70), panels, catalogue, model, hit, options);
  assert.strictEqual(still.flash, false);
  assert.strictEqual(still.event, null);
  assert.strictEqual(dead.flash, true);
  // The last event of the frame is what the chip shows.
  assert.strictEqual(dead.event, 'PLAYER_KILL');
});

// ---------------------------------------------------------------------------
// The helmet card (§13-B)
// ---------------------------------------------------------------------------
const helmetSlot: Layout = {
  cell: 70,
  preset: 'custom',
  slots: [{ col: 26, row: 0, span: [1, 1], variants: { ship: 'helmet', foot: 'helmet' }, accent: undefined }],
};

function helmet(snapshot: Snapshot): PanelRender {
  const painted = composeWall(helmetSlot, panels, catalogue, model, snapshot, options);
  assert.strictEqual(painted.panels.length, 1);
  return painted.panels[0];
}

test('the helmet card says SAFE where the atmosphere can be breathed', () => {
  const seated: Snapshot = { ...ship, values: { ...ship.values, breathable: true, locomotion: 'ACTOR_LOCOMOTION_STATE_SEATED' as RawValue } };
  const card = helmet(seated);
  assert.strictEqual(card.text, 'SAFE');
  assert.strictEqual(card.unit, 'SEAT');
  assert.strictEqual(card.state, 'normal');
  assert.strictEqual(card.derived, true);
});

test('the helmet card says HELMET where it cannot, and O2 LOW when the suit is running out', () => {
  const onFoot: Snapshot = { ...ship, values: { ...ship.values, breathable: false, locomotion: 'ACTOR_LOCOMOTION_STATE_ON_FOOT' as RawValue, oxygen: 0.6 } };
  const card = helmet(onFoot);
  assert.strictEqual(card.text, 'HELMET');
  assert.strictEqual(card.unit, 'SUIT');
  assert.strictEqual(card.state, 'warning');
  const low: Snapshot = { ...onFoot, values: { ...onFoot.values, oxygen: 0.1 } };
  assert.strictEqual(helmet(low).text, 'O2 LOW');
  assert.strictEqual(helmet(low).state, 'danger');
});

test('the helmet card says nothing when the atmosphere is unknown', () => {
  const blind: Snapshot = { ...ship, values: { ...ship.values, breathable: null } };
  const card = helmet(blind);
  assert.strictEqual(card.text, NO_DATA);
  assert.strictEqual(card.state, 'none');
  // The body the reading belongs to is still named, so the card cannot be read as the wrong one.
  assert.strictEqual(card.unit, 'SEAT');
});

// ---------------------------------------------------------------------------
// Annunciator lamps and power groups
// ---------------------------------------------------------------------------
test('an annunciator reads as a lamp, and a flashing one pulses', () => {
  /* `ann_pwr`, not `ann_shld`: the wider `alt` and `location` boxes took two cells out of the
     shipped L's top run, which pushed `ann_shld` and `ann_hit` off the wall at this cell size.
     The lamp behaviour is the same on every annunciator, and `ann_pwr` is still on the wall. */
  const flashing: Snapshot = { ...ship, values: { ...ship.values, ann_pwr: 'ANNUNCIATOR_STATE_MAJOR_FLASHING' as RawValue } };
  const painted = composeWall(defaultLayout(panels, 70), panels, catalogue, model, flashing, options);
  const lamp = paint(painted, 'ann_pwr');
  assert.ok(lamp.lamp !== undefined);
  assert.strictEqual(lamp.lamp.level, 'warning');
  assert.strictEqual(lamp.pulse, true);
  assert.strictEqual(lamp.state, 'danger');
  assert.strictEqual(lamp.text, 'MAJOR_FLASHING');
  // A non-annunciator panel never carries a lamp.
  assert.strictEqual(paint(painted, 'hull').lamp, undefined);
  assert.deepStrictEqual(ANNUNCIATORS.length, 10);
  assert.deepStrictEqual(POWER_FIELDS.length, 9);
});

// ---------------------------------------------------------------------------
// The ship panel's honesty, as the wall sees it
// ---------------------------------------------------------------------------
test('an empty cache draws no model at all and says none', () => {
  const painted = composeWall(defaultLayout(panels, 70), panels, catalogue, model, ship, options);
  const shipPanel = paint(painted, 'ship_model');
  assert.ok(shipPanel.ship !== undefined);
  const detail: ShipDetail = shipPanel.ship;
  // The card names the ship and shows nothing for the rest; it is not a derived panel, because
  // nothing about it is invented.
  assert.strictEqual(shipPanel.derived, false);
  assert.strictEqual(detail.source, 'none');
  assert.strictEqual(detail.bands.length, 0);
  assert.strictEqual(shipPanel.label, 'SHIP');
});

test('a ship with no hull value has no tint rather than a red one', () => {
  const blind: Snapshot = { ...ship, values: { ...ship.values, hull: null } };
  const painted = composeWall(defaultLayout(panels, 70), panels, catalogue, model, blind, options);
  const detail = paint(painted, 'ship_model').ship;
  assert.ok(detail !== undefined);
  assert.strictEqual(detail.tint, null);
  assert.strictEqual('arcs' in detail, false);
});

test('the ship panel names the attitude it is drawn at, and roll is not among them', () => {
  const painted = composeWall(defaultLayout(panels, 70), panels, catalogue, model, ship, options);
  const detail = paint(painted, 'ship_model').ship;
  assert.ok(detail !== undefined);
  assert.strictEqual(detail.yawDeg, 72);
  // Telemetry sends `heading` only (§7-13): pitch is derived from climb over ground speed, and this
  // frame is climbing at 120 m/s over 200 m/s of ground speed, so the model is drawn nose-up.
  assert.ok(detail.pitchRad > 0);
  // Roll is not a thing the SDK sends, so the panel has no field for it to lie about.
  assert.deepStrictEqual(Object.keys(detail).includes('roll'), false);
});


// ---------------------------------------------------------------------------
// The sticks widget's display rectangle at 100/120/150/200 %
// ---------------------------------------------------------------------------
test('the wall reserves the slot the scale needs but draws sticks at 2 * cell * scale, centred', () => {
  const cases = [
    { scale: 100, side: 2, display: 140 },
    { scale: 120, side: 3, display: 168 },
    { scale: 150, side: 3, display: 210 },
    { scale: 200, side: 4, display: 280 },
  ];
  for (const item of cases) {
    const layout: Layout = {
      cell: 70,
      preset: 'custom',
      ...(item.scale === 100 ? {} : { hotasScale: item.scale }),
      slots: [{ col: 10, row: 0, span: [item.side, item.side], variants: { ship: 'sticks', foot: 'sticks' }, accent: undefined }],
    };
    const composed = composeWall(layout, panels, catalogue, model, ship, options);
    const sticks = paint(composed, 'sticks');
    assert.strictEqual(sticks.width, item.side * 70);
    assert.strictEqual(sticks.height, item.side * 70);
    assert.ok(sticks.display !== undefined, `no display rect at ${item.scale}%`);
    assert.strictEqual(sticks.display.width, item.display);
    assert.strictEqual(sticks.display.height, item.display);
    assert.strictEqual(sticks.display.x, sticks.x + (sticks.width - sticks.display.width) / 2);
    assert.strictEqual(sticks.display.y, sticks.y + (sticks.height - sticks.display.height) / 2);
  }
  // A panel that is not the sticks widget carries no display rectangle.
  const normal = composeWall(defaultLayout(panels, 70), panels, catalogue, model, ship, options);
  assert.strictEqual(paint(normal, 'speed').display, undefined);
});

// ---------------------------------------------------------------------------
// A URL's pinned colours and look win over the app's current ones, half by half
// ---------------------------------------------------------------------------
test('a pinned colour or look overrides the current wall options, and an unpinned half stays current', () => {
  const currentTheme = defaultTheme();
  currentTheme['fill'] = { r: 10, g: 20, b: 30, a: 0.9 };
  currentTheme['ink'] = { r: 1, g: 2, b: 3, a: 1 };
  const currentLook = { cornerRadius: 2, edgeSize: 1, accentStrength: 100 };
  const base: WallOptions = { ...options, theme: currentTheme, look: currentLook };

  const pinnedTheme = defaultTheme();
  pinnedTheme['fill'] = { r: 8, g: 33, b: 33, a: 0.82 };
  pinnedTheme['ink'] = { r: 48, g: 207, b: 207, a: 1 };
  const pinnedLook = { cornerRadius: 6, edgeSize: 3, accentStrength: 50 };

  const both = composeWall(
    defaultLayout(panels, 70),
    panels,
    catalogue,
    model,
    ship,
    pinnedWallOptions(base, pinnedTheme, pinnedLook),
  );
  assert.deepStrictEqual(both.theme['fill'], { r: 8, g: 33, b: 33, a: 0.82 });
  assert.deepStrictEqual(both.theme['ink'], { r: 48, g: 207, b: 207, a: 1 });
  assert.deepStrictEqual(both.look, pinnedLook);
  // The accent edge is derived from the pinned accent colour at the pinned strength.
  assert.deepStrictEqual(both.theme['nav_edge'], { r: 86, g: 215, b: 255, a: 0.5 });

  // A colours-only pin keeps the app's current look, and a look-only pin keeps its current colours.
  const themeOnly = composeWall(defaultLayout(panels, 70), panels, catalogue, model, ship, pinnedWallOptions(base, pinnedTheme, null));
  assert.deepStrictEqual(themeOnly.theme['fill'], pinnedTheme['fill']);
  assert.deepStrictEqual(themeOnly.look, currentLook);
  const lookOnly = composeWall(defaultLayout(panels, 70), panels, catalogue, model, ship, pinnedWallOptions(base, null, pinnedLook));
  assert.deepStrictEqual(lookOnly.theme['fill'], currentTheme['fill']);
  assert.deepStrictEqual(lookOnly.look, pinnedLook);
});
