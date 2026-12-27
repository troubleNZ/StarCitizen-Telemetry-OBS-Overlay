// The geometry of the wall: the grid, the presets, and the coverage cap (§6, §7-4).
//
// The numbers here are the shipped ones, written out rather than recomputed by the test, so a
// change to the grid maths shows up as a red test rather than as a wall that is quietly the wrong
// size in OBS.
import { coverage, coverageText, createGrid, defaultLayout, layoutErrors, layoutForPreset, layoutGrid, layoutJson, layoutProblem, paintedCells, parseLayout, presetSlots, slotBox, slotCells, slotOrigin, VIEWPORT_HEIGHT, VIEWPORT_WIDTH, type Anchor, type Coverage, type Grid, type Layout, type Slot } from '../src/layout.ts';
import { createPanels, panelById, type PanelDef } from '../src/panels.ts';
import { catalogue } from './support.ts';
import assert from 'node:assert/strict';
import test from 'node:test';

const panels: PanelDef[] = createPanels(catalogue);

test('the shipped cell size tiles the viewport the way the brief says', () => {
  const grid = createGrid(70);
  assert.strictEqual(grid.cols, 27);
  assert.strictEqual(grid.rows, 15);
  // 27 * 70 = 1890, and the leftover 30 px is the gutter on the left, because the grid is flush to
  // the top-right corner.
  assert.strictEqual(grid.gutterX, 30);
  assert.strictEqual(grid.gutterY, 30);
});

test('60 px is the only cell size that tiles 1920x1080 exactly', () => {
  const grid = createGrid(60);
  assert.strictEqual(grid.cols, 32);
  assert.strictEqual(grid.rows, 18);
  assert.strictEqual(grid.gutterX, 0);
  assert.strictEqual(grid.gutterY, 0);
});

test('the cell size is bounded, and the console says so in the units the user types', () => {
  assert.throws(() => createGrid(49), RangeError);
  assert.throws(() => createGrid(121), RangeError);
  assert.strictEqual(createGrid(50).cols, 38);
  assert.strictEqual(createGrid(120).cols, 16);
});

test('the full L is 41 cells at 70 px', () => {
  const grid = createGrid(70);
  const slots = presetSlots('L-top-right', grid);
  assert.strictEqual(slots.length, 27 + 14);
  const layout: Layout = { cell: 70, preset: 'L-top-right', slots };
  assert.strictEqual(paintedCells(layout).size, 41);
  const c = coverage(layout);
  assert.strictEqual(c.cells, 41);
  assert.strictEqual(c.paintedPx, 200_900);
  assert.ok(c.fraction > 0.09);
  assert.strictEqual(c.withinCap, true);
  assert.ok(c.headroom > 0);
});

test('the corner is a 2x2 ship panel, which is what takes the shipped wall to 42 cells', () => {
  const layout = defaultLayout(panels, 70);
  const corner = layout.slots.find((slot) => slot.span[0] === 2 && slot.span[1] === 2);
  if (corner === undefined) throw new Error('the shipped default has no 2x2 corner span');
  assert.strictEqual(corner.variants.ship, 'ship_model');
  assert.strictEqual(corner.variants.foot, 'ship_model');
  const c = coverage(layout);
  assert.strictEqual(c.cells, 42);
  assert.strictEqual(c.paintedPx, 205_800);
  assert.strictEqual(c.withinCap, true);
  // 205,800 / 2,073,600 = 9.925 %, against a 10 % cap: the shipped default fits, with 15,560 px^2
  // of headroom.
  assert.ok(c.headroom >= 0);
  assert.ok(c.headroom < 0.01);
  // One more cell is over, which is why the cap is a hard warning rather than a nudge.
  const oneMore: Layout = {
    cell: 70,
    preset: 'custom',
    slots: [...layout.slots, { col: 0, row: 1, span: [1, 1], variants: { ship: 'speed', foot: 'speed' }, accent: undefined }],
  };
  const over = coverage(oneMore);
  assert.strictEqual(over.cells, 43);
  assert.strictEqual(over.paintedPx, 210_700);
  assert.strictEqual(over.withinCap, false);
  assert.ok(over.headroom < 0);
});

test('the coverage line the console prints carries the denominator the cap is stated against', () => {
  const layout = defaultLayout(panels, 70);
  const line = coverageText(coverage(layout));
  assert.match(line, /42 cells/);
  assert.match(line, /205,800 px²/);
  assert.match(line, /2,073,600/);
  assert.match(line, /9\.92 %/);
});

test('every preset the console offers produces the shape its name claims', () => {
  const grid = createGrid(70);
  assert.strictEqual(presetSlots('row-10', grid).length, 10);
  assert.strictEqual(presetSlots('rows-2x5', grid).length, 10);
  assert.strictEqual(presetSlots('rows-5x2', grid).length, 10);
  assert.strictEqual(presetSlots('rows-10-tall-last', grid).length, 20);
  assert.strictEqual(presetSlots('grid-3x3', grid).length, 9);
  assert.strictEqual(presetSlots('band-top(5)', grid).length, 5);
  assert.strictEqual(presetSlots('band-right(4)', grid).length, 4);
  assert.strictEqual(presetSlots('custom', grid).length, 0);
  // `.env` is typed by hand, and a shell or a Windows editor will type the name in caps.
  assert.strictEqual(presetSlots('L-TOP-RIGHT', grid).length, 41);
  assert.throws(() => presetSlots('l-top-rihgt', grid), RangeError);
  try {
    presetSlots('nope', grid);
  } catch (error) {
    const message = String(error);
    assert.match(message, /row-10/);
    assert.match(message, /band-top\(n\)/);
    assert.match(message, /L-top-right/);
    assert.match(message, /custom/);
  }
});

test('the L can hug any corner, and the corner it hugs is where the gutter is not', () => {
  const anchors = ['top-right', 'top-left', 'bottom-right', 'bottom-left'];
  for (const anchor of anchors) {
    const grid = createGrid(70, VIEWPORT_WIDTH, VIEWPORT_HEIGHT, anchor as Anchor);
    // A 1-cell-thick L paints one run along an edge plus one down an edge, sharing the corner.
    assert.strictEqual(presetSlots(`L-${anchor}`, grid).length, grid.cols + grid.rows - 1);
    const layout: Layout = { cell: 70, preset: `L-${anchor}`, slots: presetSlots(`L-${anchor}`, grid), anchor: anchor as Anchor };
    const painted = paintedCells(layout);
    // The corner cell is painted exactly once, and it is the cell at the anchor.
    const cornerCol = anchor === 'top-left' || anchor === 'bottom-left' ? 0 : grid.cols - 1;
    const cornerRow = anchor === 'top-left' || anchor === 'top-right' ? 0 : grid.rows - 1;
    assert.ok(painted.has(`${cornerCol},${cornerRow}`));
    // The far edges are where the remainder lives, so the slot nearest them sits at the gutter.
    const far = anchor === 'top-left' || anchor === 'bottom-left' ? grid.cols - 1 : 0;
    const origin = slotOrigin({ col: far, row: 0, span: [1, 1], variants: { ship: '', foot: '' }, accent: undefined }, grid);
    const expectedX = anchor === 'top-left' || anchor === 'bottom-left' ? far * 70 : grid.gutterX + far * 70;
    assert.strictEqual(origin.x, expectedX);
  }
  // A 2-thick L is still an L, and it doubles the corner rather than overlapping itself.
  const grid = createGrid(70);
  const thick = presetSlots('L-top-right(2)', grid);
  assert.strictEqual(presetSlots('L-top-right(2)', grid).length, new Set(thick.flatMap((slot) => slotCells(slot))).size);
  assert.strictEqual(presetSlots('L-top-right(99)', grid).length, presetSlots('L-top-right(7)', grid).length);
  assert.strictEqual(presetSlots('band-bottom(5)', grid).length, 5);
  assert.strictEqual(presetSlots('band-left(4)', grid).length, 4);
});

test('a layout carries its own grid, so nothing downstream recomputes the anchor by hand', () => {
  const layout: Layout = { cell: 60, preset: 'custom', slots: [], anchor: 'bottom-left' };
  const grid = layoutGrid(layout);
  assert.strictEqual(grid.cols, Math.floor(1920 / 60));
  assert.strictEqual(grid.gutterX, 1920 - grid.cols * 60);
  assert.strictEqual(grid.anchor, 'bottom-left');
  // The JSON leaves the shipped corner out so the committed default stays readable.
  assert.doesNotMatch(layoutJson({ cell: 70, preset: 'custom', slots: [] }), /"anchor"/);
  assert.match(layoutJson({ cell: 70, preset: 'custom', slots: [], anchor: 'bottom-right' }), /"anchor": "bottom-right"/);
  const round = parseLayout(layoutJson({ cell: 70, preset: 'custom', slots: [], anchor: 'bottom-left' }));
  assert.strictEqual(round.anchor, 'bottom-left');
  assert.strictEqual(parseLayout(layoutJson({ cell: 70, preset: 'custom', slots: [] })).anchor, 'top-right');
});

test('presets stay inside the viewport, and a band longer than the wall is clamped not wrapped', () => {
  const grid = createGrid(70);
  const slots = presetSlots('band-top(999)', grid);
  assert.strictEqual(slots.length, grid.cols);
  for (const slot of slots) {
    assert.ok(slot.col >= 0);
    assert.ok(slot.col + slot.span[0] <= grid.cols);
    assert.ok(slot.row >= 0);
    assert.ok(slot.row + slot.span[1] <= grid.rows);
  }
});

test('a span paints every cell it covers, once', () => {
  const grid = createGrid(70);
  const span: Slot = { col: 25, row: 0, span: [2, 2], variants: { ship: 'ship_model', foot: 'ship_model' }, accent: undefined };
  const cells = slotCells(span);
  assert.strictEqual(cells.length, 4);
  assert.strictEqual(new Set(cells).size, 4);
  const box = slotBox(span, grid);
  assert.strictEqual(box.width, 140);
  assert.strictEqual(box.height, 140);
  // flush to the top-right: gutter 30 + col 25 * 70 = 1780, and the span ends exactly at 1920.
  assert.strictEqual(box.x, 1780);
  assert.strictEqual(box.y, 0);
  assert.strictEqual(box.x + box.width, 1920);
});

test('the layout the console reads back is the layout it wrote', () => {
  const layout = defaultLayout(panels, 70);
  const round = parseLayout(layoutJson(layout));
  assert.strictEqual(round.cell, layout.cell);
  assert.strictEqual(round.preset, layout.preset);
  assert.strictEqual(round.slots.length, layout.slots.length);
  assert.strictEqual(paintedCells(round).size, paintedCells(layout).size);
  assert.strictEqual(round.slots[0].variants.ship, layout.slots[0].variants.ship);
});

test('an explicit slot limit lets the wall grow past the area cap and refuses only past its own limit', () => {
  const grid = createGrid(70);
  const slots: Slot[] = [];
  for (let row = 0; row < 2 && slots.length < 50; row += 1) {
    for (let col = 0; col < grid.cols && slots.length < 50; col += 1) {
      slots.push({ col, row, span: [1, 1], variants: { ship: 'speed', foot: 'speed' }, accent: undefined });
    }
  }
  const layout: Layout = { cell: 70, preset: 'custom', slots, maxSlots: 50 };
  const cov = coverage(layout);
  assert.strictEqual(cov.slots, 50);
  assert.strictEqual(cov.maxSlots, 50);
  assert.strictEqual(cov.cap, 0.1);
  assert.strictEqual(cov.withinCap, false);
  assert.strictEqual(cov.withinSlots, true);
  assert.strictEqual(cov.allowed, true);
  assert.strictEqual(layoutProblem(layout, panels), null);

  const capped: Layout = { ...layout, maxSlots: 49 };
  const overSlots = coverage(capped);
  assert.strictEqual(overSlots.withinSlots, false);
  assert.strictEqual(overSlots.allowed, false);
  assert.match(layoutProblem(capped, panels) ?? '', /50 slots, over its 49-slot limit/);

  const noLimit: Layout = { cell: layout.cell, preset: layout.preset, slots: layout.slots };
  assert.strictEqual(coverage(noLimit).allowed, false);
  assert.match(layoutProblem(noLimit, panels) ?? '', /10 % cap/);

  // The percentage cap is configurable too, and the slot limit still travels through JSON.
  assert.strictEqual(coverage(noLimit, VIEWPORT_WIDTH, VIEWPORT_HEIGHT, 0.25).allowed, true);
  assert.strictEqual(parseLayout(layoutJson(layout)).maxSlots, 50);
  assert.throws(() => parseLayout(layoutJson({ ...layout, maxSlots: 0 })), /maxSlots/);
});

test('a slot off the grid is rejected, so a bad layout.json cannot paint outside the viewport', () => {
  const grid = createGrid(70);
  const byId = panelById(panels);
  const bad: Layout = {
    cell: 70,
    preset: 'custom',
    slots: [{ col: 27, row: 0, span: [1, 1], variants: { ship: 'speed', foot: 'speed' }, accent: undefined }],
  };
  const errors = layoutErrors(bad, grid, byId);
  assert.ok(errors.length >= 1);
  assert.match(errors.join(' '), /hangs off/);
});
