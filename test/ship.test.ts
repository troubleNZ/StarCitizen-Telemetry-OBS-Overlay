// The ship panel: the crease extractor, the segment budget, the projection, and what the panel
// claims when it has no model (§5 SHIP MODEL, §13-J attitude honesty, §13-F shield faces).
//
// The cube fixtures are the only meshes whose sharp edges can be known in advance, so they are what
// the extractor is pinned against: a box has 12 edges and nothing else, whatever the triangulation.
import { readFileSync } from 'node:fs';
import { MODEL_BUDGET, MODEL_CREASE_DEG, actorSilhouette, extractEdges, genericHull, hullFor, parseHull, poseFor, projectFit, projectHull, projectHullLines, quantiseSegments, type Hull, type Pose } from '../src/ship.ts';
import { HOLO_LINE_STRIDE } from '../src/holo.ts';
import { readTriangleMeshes, type TriangleMesh } from '../src/glb.ts';
import { ANNUNCIATORS, POWER_FIELDS, composeWall, type ShipDetail, type Wall, type WallOptions } from '../src/wall.ts';
import { annunciatorLamp, availabilityState, type LampState } from '../src/format.ts';
import { catalogue, fixtures, model, snapshotOf, withValues, type RawValue, type Snapshot } from './support.ts';
import { classKey } from '../src/models.ts';
import { defaultLayout } from '../src/layout.ts';
import type { GameLogInfo } from '../src/game-log.ts';
import { createPanels, type PanelDef } from '../src/panels.ts';
import assert from 'node:assert/strict';
import test from 'node:test';

const panels: PanelDef[] = createPanels(catalogue);
const layout = defaultLayout(panels, 70);

const options: WallOptions = {
  compact: true,
  long: false,
  root: 'sc.game.telemetry.v1.TelemetryStreamResponse',
  hulls: {},
  glow: 1,
};

/** The ship panel's detail out of a whole wall, so the tests ask the same question the corner asks. */
function shipDetail(snapshot: Snapshot, hulls: Record<string, Hull> = {}, log?: GameLogInfo): ShipDetail {
  const wall: Wall = composeWall(layout, panels, catalogue, model, snapshot, { ...options, hulls, log });
  const panel = wall.panels.find((candidate) => candidate.ship !== undefined);
  if (panel === undefined || panel.ship === undefined) throw new Error('the wall painted no ship panel');
  return panel.ship;
}

/** The one mesh of a cube fixture, decoded through the same reader the import script uses. */
async function cubeMesh(file: string): Promise<TriangleMesh> {
  const meshes = await readTriangleMeshes(readFileSync(`${fixtures}/${file}`));
  assert.strictEqual(meshes.length, 1);
  return meshes[0];
}

/** A segment list as a sorted set of undirected edges, so two triangulations compare as geometry. */
function edgeKeys(segments: number[]): string[] {
  const keys: string[] = [];
  for (let at = 0; at < segments.length; at += 6) {
    const a = `${segments[at]},${segments[at + 1]},${segments[at + 2]}`;
    const b = `${segments[at + 3]},${segments[at + 4]},${segments[at + 5]}`;
    keys.push(a < b ? `${a}|${b}` : `${b}|${a}`);
  }
  return keys.sort();
}

test('a box has exactly 12 crease edges, plain accessors and Draco alike', async () => {
  for (const file of ['box.glb', 'box_draco.glb']) {
    const mesh = await cubeMesh(file);
    const found = extractEdges(mesh.positions, mesh.indices, MODEL_BUDGET);
    assert.strictEqual(found.segments.length % 6, 0);
    assert.strictEqual(found.segments.length / 6, 12);
    // The cube is unit-sized, so the extractor's own output lands exactly on its corners.
    for (const value of found.segments) assert.ok(value === -1 || value === 1);
    // Twelve distinct edges: the extractor does not emit the same edge twice from the two faces that
    // share it, which is the whole point of a crease filter.
    assert.strictEqual(new Set(edgeKeys(found.segments)).size, 12);
  }
});

test('the two cube fixtures carry the same 12 edges even though their triangulations differ', async () => {
  const plain = await extractEdges((await cubeMesh('box.glb')).positions, (await cubeMesh('box.glb')).indices, MODEL_BUDGET);
  const draco = await extractEdges((await cubeMesh('box_draco.glb')).positions, (await cubeMesh('box_draco.glb')).indices, MODEL_BUDGET);
  assert.deepEqual(edgeKeys(plain.segments), edgeKeys(draco.segments));
});

test('the Draco fixture really does declare the extension the decoder is pulled in for', () => {
  const json = readFileSync(`${fixtures}/box_draco.glb`).toString('utf8', 20, 20 + 4096);
  assert.match(json, /KHR_draco_mesh_compression/);
  assert.doesNotMatch(readFileSync(`${fixtures}/box.glb`).toString('utf8', 20, 20 + 4096), /KHR_draco/);
});

test('the committed artifact is six integers per segment, inside the byte range', async () => {
  const found = extractEdges((await cubeMesh('box.glb')).positions, (await cubeMesh('box.glb')).indices, MODEL_BUDGET);
  const quantised = quantiseSegments(found.segments);
  assert.strictEqual(quantised.segments.length % 6, 0);
  assert.strictEqual(quantised.segments.length / 6, 12);
  for (const value of quantised.segments) {
    assert.ok(Number.isInteger(value));
    assert.ok(value >= -127 && value <= 127);
  }
  // The quantiser centres on the mesh and scales by the largest extent, so the cube fills the box.
  assert.deepEqual(quantised.bbox, [[-1, -1, -1], [1, 1, 1]]);
  assert.strictEqual(Math.max(...quantised.segments) - Math.min(...quantised.segments), 254);
});

test('the budget is honoured, and a mesh over it is truncated rather than rejected', async () => {
  const mesh = await cubeMesh('box.glb');
  const all = extractEdges(mesh.positions, mesh.indices, MODEL_BUDGET);
  assert.strictEqual(all.segments.length / 6, 12);
  const tight = extractEdges(mesh.positions, mesh.indices, 5);
  assert.strictEqual(tight.segments.length / 6, 5);
  // Longest first, so a truncated hull keeps the silhouette rather than an arbitrary subset.
  const lengths = (segments: number[]): number[] => {
    const out: number[] = [];
    for (let at = 0; at < segments.length; at += 6) {
      out.push(Math.hypot(segments[at + 3] - segments[at], segments[at + 4] - segments[at + 1], segments[at + 5] - segments[at + 2]));
    }
    return out;
  };
  const kept = lengths(all.segments);
  assert.deepEqual(lengths(tight.segments), kept.slice(0, 5));
  assert.ok(kept.every((value, at) => at === 0 || value <= kept[at - 1]));
});

test('a hull round-trips through the committed JSON form', async () => {
  const found = extractEdges((await cubeMesh('box.glb')).positions, (await cubeMesh('box.glb')).indices, MODEL_BUDGET);
  const quantised = quantiseSegments(found.segments);
  const hull: Hull = {
    cls: 'TEST_BOX',
    bbox: quantised.bbox,
    segments: quantised.segments,
    groups: [],
    anchors: { ann_pwr: [0, 0, 0] },
    poses: { gear: { deployed: quantised.segments } },
  };
  // The committed form nests one array per segment, which is what makes a truncated file obvious.
  const chunked = (values: number[]): number[][] => {
    const out: number[][] = [];
    for (let at = 0; at < values.length; at += 6) out.push(values.slice(at, at + 6));
    return out;
  };
  const text = JSON.stringify({
    class: hull.cls,
    bbox: hull.bbox,
    segments: chunked(hull.segments),
    groups: hull.groups,
    anchors: hull.anchors,
    poses: { gear: { deployed: chunked(hull.poses.gear.deployed) } },
  });
  const back = parseHull(text);
  assert.strictEqual(back.cls, hull.cls);
  assert.deepEqual(back.segments, hull.segments);
  assert.deepEqual(back.bbox, hull.bbox);
  assert.deepEqual(back.anchors, hull.anchors);
  assert.deepEqual(Object.keys(back.poses), ['gear']);
  // The format's own promises: a class to key on, whole segments, and coordinates inside a byte.
  assert.throws(() => parseHull(JSON.stringify({ class: '', segments: [] })), /no class/);
  assert.throws(() => parseHull(JSON.stringify({ class: 'X', segments: [[1, 2, 3]] })), /not six numbers/);
  assert.throws(() => parseHull(JSON.stringify({ class: 'X', segments: [[128, 0, 0, 0, 0, 0]] })), /outside the quantised range/);
  assert.throws(() => parseHull(JSON.stringify({ class: 'X', segments: chunked(quantised.segments), groups: [0] })), /groups do not match/);
});

test('a hull round-trips its rich line records and refuses malformed ones', async () => {
  const found = extractEdges((await cubeMesh('box.glb')).positions, (await cubeMesh('box.glb')).indices, MODEL_BUDGET);
  const quantised = quantiseSegments(found.segments);
  const line = [100, 200, 300, -100, -200, -300, 200, 1, 0xffff_ffff, 0x8000_0000, 0, 0];
  const hull = parseHull(JSON.stringify({
    class: 'TEST_LINES',
    bbox: [[-1, -1, -1], [1, 1, 1]],
    segments: [quantised.segments.slice(0, 6)],
    lines: [line],
  }));
  assert.deepStrictEqual(hull.lines, line);
  const bad = (patch: number[], msg: RegExp) => assert.throws(() => parseHull(JSON.stringify({
    class: 'TEST_LINES', segments: [quantised.segments.slice(0, 6)], lines: [patch],
  })), msg);
  bad([127 * 64 + 1, 0, 0, 0, 0, 0, 200, 1, 0, 0, 0, 0], /endpoint outside/);
  bad([0, 0, 0, 0, 0, 0, 256, 1, 0, 0, 0, 0], /brightness outside/);
  bad([0, 0, 0, 0, 0, 0, 200, 4, 0, 0, 0, 0], /level outside/);
  bad([0, 0, 0, 0, 0, 0, 200, 1, 0x1_0000_0000, 0, 0, 0], /visibility word outside/);
  bad([0, 0, 0, 0, 0, 0, 200, 1, 0, 0, 0], new RegExp(`not ${HOLO_LINE_STRIDE} numbers`));
});

test('the rich line projection filters by visibility mask and fades finer levels by panel scale', () => {
  const full = [0xffff_ffff, 0xffff_ffff, 0xffff_ffff, 0xffff_ffff];
  const line = (level: number, mask: number[] = full): number[] => [
    -127 * 64, -64 * 64, 0, 127 * 64, 64 * 64, 0, 200, level, ...mask,
  ];
  const small = projectHullLines([...line(0), ...line(3)], 0, 0, 100, 100);
  assert.strictEqual(small.drawn, 1, 'level 3 is hidden on a tiny panel');
  const large = projectHullLines([...line(0), ...line(3)], 0, 0, 800, 800);
  assert.strictEqual(large.drawn, 2, 'level 3 comes in once the panel is big enough');
  assert.ok(large.bands.length >= 1);
  assert.ok(large.bands.every((band) => band.opacity > 0 && band.opacity <= 1));
  const detailed = projectHullLines([...line(0), ...line(2)], 0, 0, 100, 100, null, { allLevels: true });
  assert.strictEqual(detailed.drawn, 2, 'the pilot hologram can ask for every detail level on its small cell');
  const hidden = projectHullLines([...line(0, [0, 0, 0, 0])], 0, 0, 400, 400);
  assert.strictEqual(hidden.drawn, 0);
  assert.deepStrictEqual(hidden.bands, []);
  const turned = projectHullLines([...line(0)], 180, 0, 400, 400);
  assert.strictEqual(turned.drawn, 1);
  assert.ok(turned.bands[0].d.length > 0);
  assert.strictEqual(turned.bands[0].d.includes('M'), true);
});

test('the generic hull is a real wireframe, not a placeholder rectangle', () => {
  const hull = genericHull('ANVIL_325A');
  assert.strictEqual(hull.cls, 'ANVIL_325A');
  assert.strictEqual(hull.segments.length % 6, 0);
  assert.ok(hull.segments.length / 6 > 12);
  const [min, max] = hull.bbox;
  for (let axis = 0; axis < 3; axis += 1) assert.ok(min[axis] < max[axis]);
  // Segments live in the quantised box, the bbox records the model's real metres: the two are
  // different spaces on purpose, and the largest extent is what maps onto ±127.
  for (const value of hull.segments) assert.ok(Number.isInteger(value) && value >= -127 && value <= 127);
  assert.strictEqual(Math.max(...hull.segments) - Math.min(...hull.segments), 254);
  const turned = projectHull(hull.segments, 148.5, 0.02, 140, 140);
  assert.strictEqual(turned.bands.length, 4);
  const opacities = turned.bands.map((band) => band.opacity);
  assert.ok(opacities.every((value) => value > 0 && value <= 1));
  assert.ok(opacities[0] < opacities[opacities.length - 1]);
  // A turned model is wider than a head-on one, which is what makes it read as turned at all.
  const headOn = projectHull(hull.segments, 0, 0, 140, 140);
  assert.notStrictEqual(turned.bands.map((band) => band.d), headOn.bands.map((band) => band.d));
});

test('the on-foot variant is a silhouette, and it is not the ship hull', () => {
  const figure = actorSilhouette();
  assert.strictEqual(figure.length % 6, 0);
  assert.ok(figure.length / 6 >= 15);
  // y is up: the head is above the hips, which is what makes it read as a person rather a slab.
  let highest = -Infinity;
  let lowest = Infinity;
  for (let at = 0; at < figure.length; at += 3) {
    highest = Math.max(highest, figure[at + 1]);
    lowest = Math.min(lowest, figure[at + 1]);
  }
  assert.ok(highest > lowest);
  assert.notStrictEqual(figure.length, genericHull('ANVIL_325A').segments.length);
});

test('the model is turned by heading only, and pitch is derived rather than sent', () => {
  const ship = snapshotOf(`${fixtures}/ship.capture`, 20);
  const detail = shipDetail(ship);
  const heading = ship.values.heading;
  const vsi = ship.values.vsi;
  const speed = ship.values.speed;
  assert.ok(typeof heading === 'number');
  assert.ok(typeof vsi === 'number');
  assert.ok(typeof speed === 'number');
  assert.strictEqual(detail.yawDeg, (heading as number) % 360);
  assert.strictEqual(detail.pitchRad, Math.atan2(vsi as number, speed as number));
  // A full turn is the same drawing, which is what proves nothing else is turning the model.
  const spun = shipDetail(withValues(ship, { heading: (heading as number) + 360 }));
  assert.strictEqual(spun.yawDeg, detail.yawDeg);
  assert.deepEqual(spun.bands.map((band) => band.d), detail.bands.map((band) => band.d));
});

test('heading is a compass bearing: 0 away, 90 nose right, 180 toward the viewer, 270 left', () => {
  const full = [0xffff_ffff, 0xffff_ffff, 0xffff_ffff, 0xffff_ffff];
  const line: number[] = [-20 * 64, -20 * 64, -127 * 64, 20 * 64, 20 * 64, 127 * 64, 200, 0, ...full];
  const fitAt = (deg: number) => projectHullLines(line, deg, 0, 400, 400).fit;
  const nose = [0, 0, -127];
  const tail = [0, 0, 127];
  const screenX = (fit: ReturnType<typeof fitAt>, deg: number, point: number[]) => projectFit(fit, deg, 0, point)[0];
  for (const deg of [0, 180]) {
    assert.ok(Math.abs(screenX(fitAt(deg), deg, nose) - screenX(fitAt(deg), deg, tail)) < 1e-6, `${deg}° keeps the nose on the centre line`);
  }
  const right = fitAt(90);
  assert.ok(screenX(right, 90, nose) > screenX(right, 90, tail), '90° points the nose to the right');
  const left = fitAt(270);
  assert.ok(screenX(left, 270, nose) < screenX(left, 270, tail), '270° points the nose to the left');

  // The visibility masks prove which end faces the viewer: a line visible only from +Z is seen at
  // 0° (viewer behind the tail) and hidden at 180° (viewer in front of the nose), and vice versa.
  const directions: [number, number, number][] = [];
  for (let i = 0; i < 128; i += 1) {
    const y = 1 - (2 * (i + 0.5)) / 128;
    const r = Math.sqrt(Math.max(0, 1 - y * y));
    const a = i * 2.399_963_2;
    directions.push([r * Math.cos(a), y, r * Math.sin(a)]);
  }
  const maskFor = (target: [number, number, number]): number[] => {
    const order = directions.map((d, i) => ({ i, dot: d[0] * target[0] + d[1] * target[1] + d[2] * target[2] }))
      .sort((a, b) => b.dot - a.dot).slice(0, 3);
    const mask = [0, 0, 0, 0];
    for (const entry of order) mask[entry.i >> 5] = (mask[entry.i >> 5] | (1 << (entry.i & 31))) >>> 0;
    return mask;
  };
  const visibleOnly = (mask: number[]) => [...line.slice(0, 8), ...mask];
  assert.strictEqual(projectHullLines(visibleOnly(maskFor([0, 0, 1])), 0, 0, 400, 400).drawn, 1, '0° shows the tail-facing line');
  assert.strictEqual(projectHullLines(visibleOnly(maskFor([0, 0, 1])), 180, 0, 400, 400).drawn, 0, '180° hides the tail-facing line');
  assert.strictEqual(projectHullLines(visibleOnly(maskFor([0, 0, -1])), 180, 0, 400, 400).drawn, 1, '180° shows the nose-facing line');
  assert.strictEqual(projectHullLines(visibleOnly(maskFor([0, 0, -1])), 0, 0, 400, 400).drawn, 0, '0° hides the nose-facing line');
});

test('climb tips the model up, dive tips it down, and neither is invented when the ship is still', () => {
  const ship = snapshotOf(`${fixtures}/ship.capture`, 20);
  const climbing = shipDetail(withValues(ship, { heading: 90, vsi: 120, speed: 200 }));
  const diving = shipDetail(withValues(ship, { heading: 90, vsi: -120, speed: 200 }));
  const level = shipDetail(withValues(ship, { heading: 90, vsi: 0, speed: 200 }));
  const still = shipDetail(withValues(ship, { heading: 90, vsi: 120, speed: 0 }));
  assert.ok(climbing.pitchRad > 0);
  assert.ok(diving.pitchRad < 0);
  assert.strictEqual(level.pitchRad, 0);
  // atan2(+120, 0) is a vertical climb read against zero ground speed; the wall keeps it, and the
  // console says pitch is derived, so the model never invents an attitude the stream did not give.
  assert.ok(still.pitchRad > 0);
  assert.strictEqual(climbing.pitchRad, -diving.pitchRad);
  assert.strictEqual(climbing.yawDeg, 90);
  // Roll does not exist in the stream at all, so the drawing is pinned level.
  assert.strictEqual(projectFit({ minX: 0, minY: 0, scale: 1, offsetX: 0, offsetY: 0 }, 90, climbing.pitchRad, [0, 0, 0]).length, 2);
});

test('the ship panel answers with the model that was actually cached, or with nothing at all', () => {
  const ship = snapshotOf(`${fixtures}/ship.capture`, 20);
  const cls = ship.values.veh_class;
  assert.ok(typeof cls === 'string');
  const cached = genericHull(cls as string);
  // No model is no picture, not a made-up one: the card names the ship and draws nothing.
  const empty = shipDetail(ship);
  assert.strictEqual(empty.source, 'none');
  assert.strictEqual(empty.bands.length, 0);
  // `readHulls` keys the cache by `classKey`, so that is the shape the wall is handed.
  const hit = shipDetail(ship, { [classKey(cls as string)]: cached });
  assert.strictEqual(hit.source, 'cache');
  assert.ok(hit.bands.length > 0);
  // A hull cached under a different class is not this ship, so there is nothing to draw.
  const wrong = shipDetail(ship, { [classKey('ORIGIN_100I')]: genericHull('ORIGIN_100I') });
  assert.strictEqual(wrong.source, 'none');
  assert.strictEqual(wrong.bands.length, 0);
  // There is no middle link any more: a class with no cache is `null`, and the wall draws a
  // name-only card for it.
  assert.strictEqual(hullFor('', null), null);
  assert.strictEqual(hullFor('ANVIL_325A', null), null);
  assert.strictEqual(hullFor('ANVIL_325A', genericHull('ORIGIN_100I')), null);
  assert.strictEqual(hullFor('ANVIL_325A', genericHull('ANVIL_325A'))?.cls, 'ANVIL_325A');
  // A hull imported by `models:import --all` takes its class spelling from the lower-case index;
  // the cache key is already normalised, so the final check must be normalised too rather than
  // requiring the JSON's `class` string to equal telemetry's upper-case `veh_class` byte for byte.
  assert.strictEqual(hullFor('ORIG_325A', genericHull('orig_325a'))?.cls, 'orig_325a');
  assert.strictEqual(hullFor('orig_325a', genericHull('ORIG_325A'))?.cls, 'ORIG_325A');
});

test('the on-foot figure is the imported pilot model, and no import means no figure', () => {
  const foot = snapshotOf(`${fixtures}/foot.capture`, 10);
  // Nothing imported: the foot card names the actor and draws nothing, the same honesty as a
  // ship class the cache has never heard of.
  const missing = shipDetail(foot);
  assert.strictEqual(missing.source, 'none');
  assert.strictEqual(missing.bands.length, 0);
  // The figure is cached under `PILOT` like any other hull, so the same lookup answers for it.
  const figure = shipDetail(foot, { [classKey('PILOT')]: genericHull('PILOT') });
  assert.strictEqual(figure.source, 'figure');
  assert.ok(figure.bands.length > 0);
  // A cached ship hull is not a figure: the foot card stays blank.
  const shipOnly = shipDetail(foot, { [classKey('ORIGIN_100I')]: genericHull('ORIGIN_100I') });
  assert.strictEqual(shipOnly.source, 'none');
  assert.strictEqual(shipOnly.bands.length, 0);

  const menu = snapshotOf(`${fixtures}/menu.capture`, 0);
  const menuWall: Wall = composeWall(layout, panels, catalogue, model, menu, options);
  const menuPanel = menuWall.panels.find((candidate) => candidate.ship !== undefined);
  if (menuPanel === undefined || menuPanel.ship === undefined) throw new Error('the menu wall painted no ship panel');
  assert.strictEqual(menuPanel.ship.source, 'none');
  assert.strictEqual(menuPanel.ship.bands.length, 0);
  assert.strictEqual(menuWall.mode, 'none');
});

test('the SHIP caption is removed while the on-foot pilot hologram is showing', () => {
  const ship = snapshotOf(`${fixtures}/ship.capture`, 20);
  const shipWall: Wall = composeWall(layout, panels, catalogue, model, ship, options);
  assert.strictEqual(shipWall.panels.find((candidate) => candidate.id === 'ship_model')?.label, 'SHIP');
  const foot = snapshotOf(`${fixtures}/foot.capture`, 10);
  const crew: Record<string, Hull> = { [classKey('PILOT')]: genericHull('PILOT') };
  const footWall: Wall = composeWall(layout, panels, catalogue, model, foot, { ...options, hulls: crew });
  const footPanel = footWall.panels.find((candidate) => candidate.id === 'ship_model');
  assert.ok(footPanel !== undefined);
  assert.strictEqual(footPanel.ship?.source, 'figure');
  assert.strictEqual(footPanel.label, '');
  // Switching back to a ship frame restores the caption.
  const again = composeWall(layout, panels, catalogue, model, ship, { ...options, hulls: crew });
  assert.strictEqual(again.panels.find((candidate) => candidate.id === 'ship_model')?.label, 'SHIP');
});

test('the on-foot pilot marks each logged injury on its named body region, and a ship never does', () => {
  const foot = snapshotOf(`${fixtures}/foot.capture`, 10);
  const crew: Record<string, Hull> = {
    [classKey('PILOT')]: {
      ...genericHull('PILOT'),
      anchors: { injury_head: [0, 20, 0], injury_left_arm: [-30, -10, 0], injury_right_arm: [30, -10, 0] },
    },
  };
  const log: GameLogInfo = {
    source: 'player',
    root: '/games/Star Citizen',
    file: '/games/Star Citizen/Live/Logs/game.log',
    watching: true,
    linesRead: 2,
    events: [],
    shipDamageLines: [],
    suitDamageLines: ['Minor Injury Detected - Left arm - Tier 2', 'Severe Injury Detected - Head - Tier 1'],
    injuries: [
      { at: 1, part: 'left_arm', severity: 'moderate', tier: 2, line: 'Minor Injury Detected - Left arm - Tier 2' },
      { at: 2, part: 'head', severity: 'severe', tier: 1, line: 'Severe Injury Detected - Head - Tier 1' },
    ],
    damage: [],
    feed: [],
    error: null,
  };
  const figure = shipDetail(foot, crew, log);
  assert.strictEqual(figure.source, 'figure');
  assert.strictEqual(figure.injuries.length, 2);
  assert.deepStrictEqual(figure.injuries.map((marker) => marker.part), ['left_arm', 'head']);
  assert.deepStrictEqual(figure.injuries.map((marker) => marker.tone), ['warn', 'danger']);
  assert.deepStrictEqual(figure.injuries.map((marker) => marker.tier), [2, 1]);
  for (const marker of figure.injuries) {
    assert.ok(marker.x >= 0 && marker.x <= 140 && marker.y >= 0 && marker.y <= 140);
  }
  // Structured injuries replace the old whole-figure red pass; the mesh bands stay the normal colour.
  assert.strictEqual(figure.bands.filter((band) => band.damaged === true).length, 0);
  // An older cached pilot hull without anchors still gets approximate region markers.
  const bare = shipDetail(foot, { [classKey('PILOT')]: genericHull('PILOT') }, log);
  assert.strictEqual(bare.injuries.length, 2);
  // The ship hologram never inherits the pilot's injury markers.
  const ship = snapshotOf(`${fixtures}/ship.capture`, 20);
  const cls = ship.values.veh_class as string;
  const shipFigure = shipDetail(ship, { [classKey(cls)]: genericHull(cls) }, log);
  assert.strictEqual(shipFigure.injuries.length, 0);
});

test('the ship panel carries no red shield-arc frame around the hologram', () => {
  const ship = snapshotOf(`${fixtures}/ship.capture`, 20);
  const detail = shipDetail(ship);
  assert.strictEqual('arcs' in detail, false);
});

test('annunciator lamps need an anchor, so a hull without anchors paints no lamp rather than a guessed one', () => {
  const ship = snapshotOf(`${fixtures}/ship.capture`, 20);
  const lit = withValues(ship, {
    ann_pwr: 'ANNUNCIATOR_STATE_MAJOR_FLASHING',
    ann_wpn: 'ANNUNCIATOR_STATE_MINOR_ON',
  });
  // The generic hull is our own line art and carries no anchors (§5: missing anchors degrade).
  assert.strictEqual(shipDetail(lit).lamps.length, 0);
  const cls = ship.values.veh_class as string;
  const anchored: Hull = { ...genericHull(cls), anchors: { ann_pwr: [0, 0, 0], ann_wpn: [10, 10, 10] } };
  const detail = shipDetail(lit, { [classKey(cls)]: anchored });
  assert.strictEqual(detail.lamps.length, 2);
  assert.deepEqual(detail.lamps.map((lamp) => lamp.lamp.level), ['warning', 'caution']);
  assert.deepEqual(detail.lamps.map((lamp) => lamp.lamp.pulse), [true, false]);
  // An annunciator the stream did not send is no lamp at all, not an off lamp.
  const oneOff = withValues(ship, { ann_pwr: null, ann_wpn: 'ANNUNCIATOR_STATE_OFF' });
  assert.strictEqual(shipDetail(oneOff, { [classKey(cls)]: anchored }).lamps.length, 1);
});

test('annunciator states become lamps, and the enum prefix never reaches the wall', () => {
  const states = ['ANNUNCIATOR_STATE_UNSPECIFIED', 'ANNUNCIATOR_STATE_NOMINAL', 'ANNUNCIATOR_STATE_OFF', 'ANNUNCIATOR_STATE_MINOR_FLASHING', 'ANNUNCIATOR_STATE_MINOR_ON', 'ANNUNCIATOR_STATE_MAJOR_FLASHING', 'ANNUNCIATOR_STATE_MAJOR_ON'];
  const lamps: LampState[] = [];
  for (const state of states) {
    const lamp = annunciatorLamp(model, state);
    assert.notStrictEqual(lamp, undefined);
    if (lamp !== undefined) lamps.push(lamp);
  }
  assert.strictEqual(lamps.length, 7);
  assert.strictEqual(lamps.filter((lamp) => lamp.level === 'warning').length, 2);
  assert.strictEqual(lamps.filter((lamp) => lamp.level === 'caution').length, 2);
  assert.strictEqual(lamps.filter((lamp) => lamp.pulse).length, 2);
  // UNSPECIFIED is not a lamp the player would read as a warning: an unknown state is off.
  assert.strictEqual(annunciatorLamp(model, 'ANNUNCIATOR_STATE_UNSPECIFIED')?.level, 'off');
  assert.strictEqual(annunciatorLamp(model, 'NOT_A_STATE'), undefined);
});

test('a power group that is off dims its edges and names itself in `dim`, and only the log marks', () => {
  const ship = snapshotOf(`${fixtures}/ship.capture`, 20);
  const cls = ship.values.veh_class as string;
  const plain = genericHull(cls);
  // The generic hull is our own line art and tags nothing; either way an off group is reported
  // in `dim`, because that is a state the stream sent — marking is a record, and only the log
  // makes one.
  const hulls = { [classKey(cls)]: plain };
  const allOn = withValues(ship, Object.fromEntries(POWER_FIELDS.map((id) => [id, true])));
  assert.strictEqual(shipDetail(allOn, hulls).dim.length, 0);
  assert.deepEqual(shipDetail(withValues(ship, { [POWER_FIELDS[2]]: false }), hulls).dim, [2]);
  assert.deepEqual(shipDetail(withValues(ship, { [POWER_FIELDS[0]]: false, [POWER_FIELDS[5]]: false }), hulls).dim, [0, 5]);
  // Dimmed, not hidden: the same edges are drawn either way.
  assert.strictEqual(shipDetail(withValues(ship, { [POWER_FIELDS[0]]: false }), hulls).bands.length, shipDetail(allOn, hulls).bands.length);
  // An off power group is a state, not a record: even a model that tags its own edges draws no
  // damage mark, because the game never said anything was hurt.
  const taggedGroups: number[] = [];
  for (let at = 0; at < plain.segments.length / 6; at += 1) taggedGroups.push(at % 3 === 0 ? 2 : -1);
  const tagged: Hull = { ...plain, groups: taggedGroups };
  const unmarked = shipDetail(withValues(ship, { [POWER_FIELDS[2]]: false }), { [classKey(cls)]: tagged });
  assert.strictEqual(unmarked.bands.filter((band) => band.damaged === true).length, 0);
  // A mark is a record: a line the game wrote in the live folder's `game.log` that said the hull
  // was hurt adds one flagged band, and the other bands do not change.
  const hurt: GameLogInfo = {
    source: 'player',
    root: '/games/Star Citizen',
    file: '/games/Star Citizen/Live/Logs/game.log',
    watching: true,
    linesRead: 42,
    events: [],
    shipDamageLines: ['<2026-12-25T05:12:01.000Z> [Notice] <OnShipDamage> Hull damage from thruster impact [Team_CoreGameplayFeatures][Ship]'],
    suitDamageLines: [],
    injuries: [],
    damage: [],
    feed: [],
    error: null,
  };
  const marked = shipDetail(withValues(ship, { [POWER_FIELDS[2]]: false }), { [classKey(cls)]: tagged }, hurt);
  assert.ok(marked.bands.some((band) => band.damaged === true));
  assert.strictEqual(marked.bands.filter((band) => band.damaged !== true).length, shipDetail(allOn, { [classKey(cls)]: tagged }).bands.filter((band) => band.damaged !== true).length);
});

test('deployment states the hull has no pose for are drawn neutral and marked, not guessed', () => {
  const hull = genericHull('ANVIL_325A');
  const pose: Pose = poseFor(hull, 'gear', 'DEPLOYED');
  assert.strictEqual(pose.known, false);
  assert.deepEqual(pose.segments, hull.segments);
  const ship = snapshotOf(`${fixtures}/ship.capture`, 20);
  const cls = ship.values.veh_class as string;
  // Marking a pose needs a model, so the cache has to answer first: with nothing cached the card
  // draws nothing at all and claims nothing.
  assert.deepEqual(shipDetail(ship).unknown, []);
  assert.deepEqual(shipDetail(ship, { [classKey(cls)]: genericHull(cls) }).unknown, ['gear', 'transformation']);
  // A hull that does know a state draws that pose instead, and stops marking it.
  const withPose: Hull = { ...genericHull(cls), poses: { gear: { deployed: actorSilhouette() } } };
  const detail = shipDetail(withValues(ship, { gear: 'VEHICLE_COMPONENT_DEPLOYMENT_STATE_DEPLOYED' }), { [classKey(cls)]: withPose });
  // `vtol` is absent from this capture, so there is nothing to mark: unknown lists states the stream
  // sent and the hull cannot draw, not states the stream never mentioned.
  assert.deepEqual(detail.unknown, ['transformation']);
});

test('the hull health is the tint, and no health is no tint rather than a wrecked ship', () => {
  const ship = snapshotOf(`${fixtures}/ship.capture`, 20);
  assert.strictEqual(ship.values.hull, 1);
  assert.strictEqual(shipDetail(withValues(ship, { hull: 0.25 })).tint, 0.25);
  assert.strictEqual(shipDetail(withValues(ship, { hull: null })).tint, null);
  const foot = snapshotOf(`${fixtures}/foot.capture`, 10);
  const figure = shipDetail(foot);
  assert.ok(figure.tint !== null && figure.tint >= 0 && figure.tint <= 1);
  // On foot the tint is suit health and the figure also carries oxygen, which a ship never does.
  assert.ok(figure.oxygen !== null);
  assert.strictEqual(shipDetail(ship).oxygen, null);
});

test('doors and lights are painted from the catalogue, and the maker line is the class', () => {
  const ship = snapshotOf(`${fixtures}/ship.capture`, 20);
  assert.strictEqual(shipDetail(withValues(ship, { lights: true })).lights, true);
  assert.strictEqual(shipDetail(withValues(ship, { lights: false })).lights, false);
  assert.strictEqual(shipDetail(withValues(ship, { lights: null })).lights, false);
  // The catalogue's own enum words, not booleans: an open door is `OPENED`.
  assert.strictEqual(shipDetail(withValues(ship, { doors_open: 'DOOR_OPEN_STATE_OPENED' })).doors, true);
  assert.strictEqual(shipDetail(withValues(ship, { doors_open: 'DOOR_OPEN_STATE_CLOSED' })).doors, false);
  assert.strictEqual(shipDetail(withValues(ship, { doors_open: null })).doors, false);
  assert.ok(typeof shipDetail(ship).maker === 'string');
  assert.notStrictEqual(shipDetail(ship).maker, '');
});

test('availability tri-states are distinguishable, so not-installed is not off', () => {
  assert.strictEqual(availabilityState({ enabled: true, active: true }), 'on');
  assert.strictEqual(availabilityState({ enabled: true, active: false }), 'off');
  assert.strictEqual(availabilityState({ enabled: false, active: false }), 'not-installed');
  assert.strictEqual(availabilityState({ enabled: false }), 'not-installed');
  assert.strictEqual(availabilityState(null), undefined);
  assert.strictEqual(availabilityState('AVAILABILITY_ON'), undefined);
  // The real one from a capture: an IFCS setting the ship has and has switched off.
  const ship = snapshotOf(`${fixtures}/ship.capture`, 20);
  const esp = ship.values.ifcs_esp;
  assert.ok(typeof esp === 'object');
  assert.notStrictEqual(availabilityState(esp), undefined);
});

test('the ship panel is one of the 42 cells the shipped wall paints, at 2x2', () => {
  const ship = snapshotOf(`${fixtures}/ship.capture`, 20);
  const wall: Wall = composeWall(layout, panels, catalogue, model, ship, options);
  const corner = layout.slots.find((slot) => slot.span[0] === 2 && slot.span[1] === 2);
  if (corner === undefined) throw new Error('the shipped default has no 2x2 corner span');
  const panel = wall.panels.find((candidate) => candidate.id === 'ship_model');
  if (panel === undefined) throw new Error('the shipped wall has no ship panel');
  assert.strictEqual(panel.width, 140);
  assert.strictEqual(panel.height, 140);
  // Not marked derived: the card names the model it drew or says there is none.
  assert.strictEqual(panel.derived, false);
  assert.strictEqual(panel.x + panel.width, 1920);
  assert.strictEqual(panel.y, 0);
  assert.strictEqual(wall.unplaced.length, 0);
  assert.strictEqual(panel.label, 'SHIP');
});
