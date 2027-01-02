// The ship panel's geometry: a hull's edges, and those edges turned by the pose the telemetry gives.
//
// Everything here is line art. A hull arrives as segments — the creases and open borders of a
// downloaded mesh, already reduced to a number list — and leaves as SVG path data plus the anchors the
// wall paints lamps onto. Nothing in this file downloads anything, and nothing in it draws:
// `src/wall.ts` paints, `scripts/models-import.ts` feeds. This file is the arithmetic between them,
// and the arithmetic is where the honesty lives: a cube has 12 borders and no creases, a ship with no
// health source is not a ship at 0 %, and a pose the file does not carry is a `?` mark, never a
// guessed angle (§5 SHIP MODEL, §13-I).
//
// A hull may also carry `lines`: the full-model line set built by `src/holo.ts`, with a brightness
// and a 128-direction visibility mask per line. The wall projects those when present (hiding the
// far side and choosing detail by size); `segments` stays the simple 720-edge fallback and poses.

import { HOLO_DIRS, HOLO_LINE_STRIDE, HOLO_SCALE } from './holo.ts';

// The two fixtures in `test/fixtures` are the extractor's whole test surface: the same unit cube as
// plain accessors and through the official Draco encoder. A cube triangulates into 12 triangles whose
// six diagonal edges are coplanar, so a correct extractor returns exactly its 12 border edges and
// drops all six diagonals. If that test ever stops passing, the extractor is wrong, not the fixture.

/** How many segments a committed hull may carry. The import keeps the longest ones (§5). */
export const MODEL_BUDGET = 720;

/** The dihedral angle a shared edge must exceed to count as a crease (§5, the import rule). */
export const MODEL_CREASE_DEG = 38;

/** The nine power groups, in proto order. A segment's group index is one of these, or -1 untagged. */
export const POWER_GROUPS = [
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

/** A list of `count` copies of `value`. `Array.fill` the static allocation function does not exist. */
function repeat<T>(value: T, count: number): T[] {
  const out: T[] = [];
  for (let at = 0; at < count; at += 1) out.push(value);
  return out;
}

/** A triangle soup: three floats per point and three point indices per triangle. */
interface Soup {
  positions: Float32Array;
  indices: Uint32Array;
}

/** A hull as it is committed to `data/models/<class>.json` and read back at boot. */
export interface Hull {
  /** The `veh_class` this hull stands in for. */
  cls: string;
  /** Bounding box in metres, as the file claims. */
  bbox: [[number, number, number], [number, number, number]];
  /** Six integers per segment, quantised to -127..127. */
  segments: number[];
  /**
   * The rich hologram line set, absent on old hull files and the generic test shape: flat records
   * of `HOLO_LINE_STRIDE` numbers (endpoints at 1/64 unit, light, level, four visibility words).
   */
  lines?: number[];
  /** One power-group index per segment, or -1 for untagged. */
  groups: number[];
  /** Named points the wall paints on: light and door anchors, and one per annunciator system. */
  anchors: Record<string, number[]>;
  /** Discrete poses per state name, each a list of segments, or absent for "the file does not know". */
  poses: Record<string, Record<string, number[]>>;
}

/** A pose the wall can draw: segments plus whether the state was actually known. */
export interface Pose {
  segments: number[];
  groups: number[];
  known: boolean;
}

/**
 * Weld points that sit on top of each other, then return the soup on welded indices.
 *
 * A mesh from a CAD or scan pipeline never shares vertices across faces, so every edge of every face
 * looks like an open border until the points are welded. The grid is a fraction of the model's own
 * extent, which is what makes it scale-free: a hull downloaded in metres and a hull downloaded in
 * millimetres weld the same way. Draco's quantisation leaves seam duplicates at identical values, so
 * exact welding would work too, but a tolerance is what survives a hull that was re-quantised.
 */
export function weldSoup(positions: Float32Array, indices: Uint32Array): Soup {
  const points = Math.floor(positions.length / 3);
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let at = 0; at < points; at += 1) {
    const x = positions[at * 3];
    const y = positions[at * 3 + 1];
    const z = positions[at * 3 + 2];
    if (!(x >= 0 || x <= 0) || !(y >= 0 || y <= 0) || !(z >= 0 || z <= 0)) {
      throw new Error('the mesh has a point that is not a number');
    }
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  }
  if (!(maxX > minX) || !(maxY > minY) || !(maxZ > minZ)) {
    throw new Error('the mesh is flat, which has no edges to draw');
  }
  const extent = Math.max(maxX - minX, maxY - minY, maxZ - minZ);
  const cell = extent * 1e-4;
  const key = (x: number, y: number, z: number) =>
    `${Math.floor((x - minX) / cell)},${Math.floor((y - minY) / cell)},${Math.floor((z - minZ) / cell)}`;

  const welded: number[] = [];
  const seen = new Map<string, number>();
  const remap = new Uint32Array(indices.length);
  for (let at = 0; at < indices.length; at += 1) {
    const source = indices[at];
    if (source * 3 + 2 >= positions.length) throw new Error('the mesh indexes a point it does not have');
    const x = positions[source * 3];
    const y = positions[source * 3 + 1];
    const z = positions[source * 3 + 2];
    let found = -1;
    for (let dx = -1; dx <= 1 && found < 0; dx += 1) {
      for (let dy = -1; dy <= 1 && found < 0; dy += 1) {
        for (let dz = -1; dz <= 1 && found < 0; dz += 1) {
          const hit = seen.get(key(x - dx * cell, y - dy * cell, z - dz * cell));
          if (hit === undefined) continue;
          const hx = welded[hit * 3];
          const hy = welded[hit * 3 + 1];
          const hz = welded[hit * 3 + 2];
          const gap = extent * 1e-4;
          if ((hx - x) * (hx - x) + (hy - y) * (hy - y) + (hz - z) * (hz - z) <= gap * gap) found = hit;
        }
      }
    }
    if (found < 0) {
      found = welded.length / 3;
      welded.push(x, y, z);
    }
    seen.set(key(x, y, z), found);
    remap[at] = found;
  }
  return { positions: Float32Array.from(welded), indices: remap };
}

/**
 * The crease-and-border edges of a triangle soup, as segment endpoints in the mesh's own space.
 *
 * A shared edge is kept when its two faces meet at more than `MODEL_CREASE_DEG`; an edge with one face
 * is an open border and is kept. Coplanar triangulation diagonals are the trap this exists to avoid:
 * a cube's six diagonals meet at 0° and must be dropped, which is why the cube fixture is expected to
 * yield exactly 12 edges. An edge with more than two faces is non-manifold; it is kept when any pair
 * of its faces meets at a crease, because hiding it would hide a real silhouette.
 *
 * A face with no plane is skipped, not a refusal: the downloaded hologram captures carry thousands of
 * zero-area triangles (collapsed shells, duplicated corners), and a face that covers nothing cannot
 * disagree with anything. The count is returned so the import can name what it skipped rather than
 * pretend the mesh was clean.
 */
export function extractEdges(positions: Float32Array, indices: Uint32Array, budget = MODEL_BUDGET, creaseDeg = MODEL_CREASE_DEG): {
  segments: number[];
  degenerate: number;
} {
  const welded = weldSoup(positions, indices);
  // Everything below runs on welded indices: `weldSoup` returns the soup renumbered onto its own
  // points, and reading a welded point with an original index is what invents edges the mesh does not
  // have.
  const faces = Math.floor(welded.indices.length / 3);
  if (faces === 0) throw new Error('the mesh has no faces');

  const normal = new Float32Array(faces * 3);
  const planar = new Uint8Array(faces);
  let degenerate = 0;
  for (let face = 0; face < faces; face += 1) {
    const a = welded.indices[face * 3] * 3;
    const b = welded.indices[face * 3 + 1] * 3;
    const c = welded.indices[face * 3 + 2] * 3;
    const ux = welded.positions[b] - welded.positions[a];
    const uy = welded.positions[b + 1] - welded.positions[a + 1];
    const uz = welded.positions[b + 2] - welded.positions[a + 2];
    const vx = welded.positions[c] - welded.positions[a];
    const vy = welded.positions[c + 1] - welded.positions[a + 1];
    const vz = welded.positions[c + 2] - welded.positions[a + 2];
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const length = Math.sqrt(nx * nx + ny * ny + nz * nz);
    if (!(length > 0)) {
      degenerate += 1;
      continue;
    }
    planar[face] = 1;
    normal[face * 3] = nx / length;
    normal[face * 3 + 1] = ny / length;
    normal[face * 3 + 2] = nz / length;
  }

  const edges = new Map<string, { a: number; b: number; faces: number[] }>();
  for (let face = 0; face < faces; face += 1) {
    if (planar[face] === 0) continue;
    for (let at = 0; at < 3; at += 1) {
      const a = welded.indices[face * 3 + at];
      const b = welded.indices[face * 3 + ((at + 1) % 3)];
      const lo = Math.min(a, b);
      const hi = Math.max(a, b);
      const key = `${lo},${hi}`;
      const edge = edges.get(key);
      if (edge === undefined) edges.set(key, { a: lo, b: hi, faces: [face] });
      else edge.faces.push(face);
    }
  }

  const limit = Math.cos((creaseDeg * Math.PI) / 180);
  const kept: { a: number; b: number; length: number }[] = [];
  for (const edge of edges.values()) {
    let keep = edge.faces.length < 2;
    for (let i = 0; i < edge.faces.length && !keep; i += 1) {
      for (let j = i + 1; j < edge.faces.length && !keep; j += 1) {
        const p = edge.faces[i] * 3;
        const q = edge.faces[j] * 3;
        const dot = normal[p] * normal[q] + normal[p + 1] * normal[q + 1] + normal[p + 2] * normal[q + 2];
        // Absolute value: the angle between two *planes*, not between two normals. A mesh whose face
        // windings disagree across an edge would otherwise read as a 180° crease, and a downloaded
        // hull is not guaranteed to be wound consistently.
        if (Math.abs(dot) < limit) keep = true;
      }
    }
    if (!keep) continue;
    const ax = welded.positions[edge.a * 3];
    const ay = welded.positions[edge.a * 3 + 1];
    const az = welded.positions[edge.a * 3 + 2];
    const bx = welded.positions[edge.b * 3];
    const by = welded.positions[edge.b * 3 + 1];
    const bz = welded.positions[edge.b * 3 + 2];
    kept.push({ a: edge.a, b: edge.b, length: Math.hypot(bx - ax, by - ay, bz - az) });
  }
  kept.sort((left, right) => right.length - left.length);
  const out: number[] = [];
  for (let at = 0; at < kept.length && at < budget; at += 1) {
    const edge = kept[at];
    out.push(
      welded.positions[edge.a * 3],
      welded.positions[edge.a * 3 + 1],
      welded.positions[edge.a * 3 + 2],
      welded.positions[edge.b * 3],
      welded.positions[edge.b * 3 + 1],
      welded.positions[edge.b * 3 + 2],
    );
  }
  return { segments: out, degenerate };
}

/**
 * Centre a mesh's own space on its bounding box and scale it uniformly into -127..127.
 *
 * The scale is the largest extent, so the hull always fills the box the renderer hands it, and the
 * quantisation is what the committed JSON promises: six integers per segment.
 */
export function quantiseSegments(segments: number[]): { segments: number[]; bbox: [[number, number, number], [number, number, number]] } {
  if (segments.length === 0 || segments.length % 6 !== 0) throw new Error('the segments are not six numbers each');
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let at = 0; at < segments.length; at += 6) {
    for (let end = 0; end < 2; end += 1) {
      const x = segments[at + end * 3];
      const y = segments[at + end * 3 + 1];
      const z = segments[at + end * 3 + 2];
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (z < minZ) minZ = z;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
      if (z > maxZ) maxZ = z;
    }
  }
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const cz = (minZ + maxZ) / 2;
  const half = Math.max(maxX - minX, maxY - minY, maxZ - minZ) / 2;
  if (!(half > 0)) throw new Error('the segments collapse to a point');
  const scale = 127 / half;
  const out: number[] = [];
  for (let at = 0; at < segments.length; at += 1) {
    const axis = at % 3;
    const centre = axis === 0 ? cx : axis === 1 ? cy : cz;
    out.push(Math.round((segments[at] - centre) * scale));
  }
  return { segments: out, bbox: [[minX, minY, minZ], [maxX, maxY, maxZ]] };
}

/**
 * The generic slab-built hull — a shape, not a promise. The running app never draws it:
 * `hullFor` answers `null` for a class the cache has never heard of, and the panel stays
 * blank with a reason (`source: 'none'`), because a slab silhouette under someone else's
 * class name was a lie. It stays exported and tested as the shape the extractor itself is
 * checked against, not because any card paints it.
 *
 * It goes through the same extractor as a downloaded hull rather than being a hand-drawn segment list,
 * so there is exactly one place that decides what an edge is. The shape is a spaceframe of boxes: the
 * faces two slabs share are coplanar, so the extractor drops them and keeps the silhouette, which is
 * why this reads as a ship and not as seven overlapping cubes.
 */
export function genericHull(cls: string): Hull {
  const positions: number[] = [];
  const indices: number[] = [];
  const slab = (cx: number, cy: number, cz: number, sx: number, sy: number, sz: number) => {
    const hx = sx / 2;
    const hy = sy / 2;
    const hz = sz / 2;
    const corner = (x: number, y: number, z: number) => {
      positions.push(cx + x * hx, cy + y * hy, cz + z * hz);
      return positions.length / 3 - 1;
    };
    const c: number[] = [];
    for (const sign of [[-1, -1, -1], [1, -1, -1], [1, 1, -1], [-1, 1, -1], [-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1]]) {
      c.push(corner(sign[0], sign[1], sign[2]));
    }
    const face = [
      [0, 3, 2, 1],
      [4, 5, 6, 7],
      [0, 1, 5, 4],
      [3, 7, 6, 2],
      [1, 2, 6, 5],
      [0, 4, 7, 3],
    ];
    for (const quad of face) {
      indices.push(c[quad[0]], c[quad[1]], c[quad[2]]);
      indices.push(c[quad[0]], c[quad[2]], c[quad[3]]);
    }
  };
  slab(0, 0, -10, 62, 52, 190);
  slab(0, 8, 110, 40, 40, 62);
  slab(0, 2, 172, 16, 16, 44);
  slab(0, -12, -24, 244, 12, 72);
  slab(-72, 0, -112, 34, 34, 62);
  slab(72, 0, -112, 34, 34, 62);
  slab(0, 46, -92, 10, 62, 62);
  const soup = { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
  const edges = extractEdges(soup.positions, soup.indices);
  const scaled = quantiseSegments(edges.segments);
  return {
    cls,
    bbox: scaled.bbox,
    segments: scaled.segments,
    groups: repeat(-1, scaled.segments.length / 6),
    anchors: {},
    poses: {},
  };
}

/**
 * The actor silhouette, on-foot (§6.3, the mode swap): a standing figure in the same -127..127 space.
 *
 * This is our own line art by construction, not a body scan, and it carries no groups and no anchors:
 * the on-foot corner shows health and oxygen as tint, and nothing else.
 */
export function actorSilhouette(): number[] {
  const figure = [
    // head, shoulders, torso, hips, arms, legs. y is up, z is forward.
    [-18, 104, 0, 18, 104, 0],
    [-18, 104, 0, -18, 128, 0],
    [18, 104, 0, 18, 128, 0],
    [-18, 128, 0, 18, 128, 0],
    [-30, 78, 0, 30, 78, 0],
    [-18, 104, 0, -30, 78, 0],
    [18, 104, 0, 30, 78, 0],
    [-30, 78, 0, 30, 78, 0],
    [30, 78, 0, 30, 34, 0],
    [-30, 78, 0, -30, 34, 0],
    [-30, 34, 0, 30, 34, 0],
    [-14, 34, 0, -14, -26, 0],
    [14, 34, 0, 14, -26, 0],
    [-14, -26, 0, -26, -26, 14],
    [14, -26, 0, 26, -26, 14],
  ];
  return figure.flat();
}

/**
 * Read one committed hull back, shape-checked.
 *
 * The file is a cache: it is hand-edited, regenerated, and half-written more often than the code is,
 * so a hull that does not match this shape is rejected rather than drawn as garbage. Optional keys are
 * left absent on purpose — §5 says missing groups, anchors and poses degrade honestly.
 */
export function parseHull(text: string): Hull {
  const raw = JSON.parse(text);
  if (typeof raw !== 'object' || raw === null) throw new Error('the hull is not an object');
  const record = raw as Record<string, unknown>;
  const cls = record.class;
  if (typeof cls !== 'string' || cls === '') throw new Error('the hull names no class');
  const segments = record.segments;
  if (!Array.isArray(segments)) throw new Error('the hull has no segments');
  const flat: number[] = [];
  for (const segment of segments as unknown[]) {
    if (!Array.isArray(segment) || segment.length !== 6) throw new Error('the hull has a segment that is not six numbers');
    for (const value of segment as unknown[]) {
      if (typeof value !== 'number' || !Number.isInteger(value) || value < -127 || value > 127) {
        throw new Error('the hull has a segment outside the quantised range');
      }
      flat.push(value);
    }
  }
  const lines: number[] = [];
  if (record.lines !== undefined) {
    if (!Array.isArray(record.lines)) throw new Error('the hull lines are not a list');
    for (const line of record.lines as unknown[]) {
      if (!Array.isArray(line) || line.length !== HOLO_LINE_STRIDE) {
        throw new Error(`the hull has a line that is not ${HOLO_LINE_STRIDE} numbers`);
      }
      for (let at = 0; at < 6; at += 1) {
        const value = line[at];
        if (typeof value !== 'number' || !Number.isInteger(value) || value < -127 * HOLO_SCALE || value > 127 * HOLO_SCALE) {
          throw new Error('the hull has a line endpoint outside the quantised range');
        }
        lines.push(value);
      }
      const light = line[6];
      const level = line[7];
      if (typeof light !== 'number' || !Number.isInteger(light) || light < 0 || light > 255) {
        throw new Error('the hull has a line brightness outside 0..255');
      }
      if (typeof level !== 'number' || !Number.isInteger(level) || level < 0 || level > 3) {
        throw new Error('the hull has a line level outside 0..3');
      }
      lines.push(light, level);
      for (let at = 8; at < HOLO_LINE_STRIDE; at += 1) {
        const value = line[at];
        if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 0xffff_ffff) {
          throw new Error('the hull has a line visibility word outside 32 bits');
        }
        lines.push(value);
      }
    }
  }
  const groups: number[] = [];
  if (Array.isArray(record.groups)) {
    for (const value of record.groups as unknown[]) {
      if (typeof value !== 'number' || value < -1 || value >= POWER_GROUPS.length) {
        throw new Error('the hull has a group index it does not name');
      }
      groups.push(value);
    }
    // An empty list is a file that tags nothing, which is the same as no `groups` key at all: the
    // wall then draws every edge at full brightness rather than guessing a power group.
    if (groups.length > 0 && groups.length !== flat.length / 6) throw new Error('the hull groups do not match its segments');
  }
  const anchors: Record<string, number[]> = {};
  if (record.anchors !== undefined) {
    const rawAnchors = record.anchors;
    if (typeof rawAnchors !== 'object' || rawAnchors === null) throw new Error('the hull anchors are not an object');
    for (const [name, value] of Object.entries(rawAnchors as Record<string, unknown>)) {
      // A value is either a list of points (`"light": [[x,y,z], …]`) or a map of named single points
      // (`"annunciator": {"ann_shld": [x,y,z], …}`). Both flatten to the same shape: the map's keys
      // become anchor names, which is what lets the wall look an annunciator system up by its field id.
      const entries: Record<string, unknown> = {};
      if (Array.isArray(value)) entries[name] = value;
      else if (typeof value === 'object' && value !== null) for (const [inner, point] of Object.entries(value as Record<string, unknown>)) entries[inner] = point;
      else throw new Error(`the hull anchor ${name} is neither a list of points nor a map`);
      for (const [anchor, points] of Object.entries(entries)) {
        if (!Array.isArray(points)) throw new Error(`the hull anchor ${anchor} is not a list`);
        const list: number[] = [];
        const asPoints = Array.isArray(points) && points.length > 0 && Array.isArray(points[0]);
        const triples = asPoints ? points as unknown[] : [points];
        for (const point of triples) {
          if (!Array.isArray(point) || point.length !== 3) throw new Error(`the hull anchor ${anchor} has a point that is not three numbers`);
          for (const number of point as unknown[]) {
            if (typeof number !== 'number' || !Number.isInteger(number) || number < -127 || number > 127) {
              throw new Error(`the hull anchor ${anchor} is outside the quantised range`);
            }
            list.push(number);
          }
        }
        anchors[anchor] = list;
      }
    }
  }
  const poses: Record<string, Record<string, number[]>> = {};
  if (record.poses !== undefined) {
    const rawPoses = record.poses;
    if (typeof rawPoses !== 'object' || rawPoses === null) throw new Error('the hull poses are not an object');
    for (const [state, variants] of Object.entries(rawPoses as Record<string, unknown>)) {
      if (typeof variants !== 'object' || variants === null) throw new Error(`the hull pose ${state} is not an object`);
      const inner: Record<string, number[]> = {};
      for (const [variant, segments2] of Object.entries(variants as Record<string, unknown>)) {
        if (!Array.isArray(segments2)) throw new Error(`the hull pose ${state}.${variant} is not a list`);
        const list: number[] = [];
        for (const segment of segments2 as unknown[]) {
          if (!Array.isArray(segment) || segment.length !== 6) throw new Error(`the hull pose ${state}.${variant} has a segment that is not six numbers`);
          for (const value of segment as unknown[]) {
            if (typeof value !== 'number' || !Number.isInteger(value) || value < -127 || value > 127) {
              throw new Error(`the hull pose ${state}.${variant} is outside the quantised range`);
            }
            list.push(value);
          }
        }
        inner[variant] = list;
      }
      poses[state] = inner;
    }
  }
  const rawBbox = record.bbox;
  let bbox: [[number, number, number], [number, number, number]] = [[-127, -127, -127], [127, 127, 127]];
  if (Array.isArray(rawBbox) && rawBbox.length === 2) {
    const corners: number[] = [];
    for (const corner of rawBbox as unknown[]) {
      if (!Array.isArray(corner) || corner.length !== 3) throw new Error('the hull bbox has a corner that is not three numbers');
      for (const value of corner as unknown[]) {
        if (typeof value !== 'number') throw new Error('the hull bbox has a corner that is not numeric');
        corners.push(value);
      }
    }
    bbox = [[corners[0], corners[1], corners[2]], [corners[3], corners[4], corners[5]]];
  }
  return {
    cls,
    bbox,
    segments: flat,
    ...(lines.length > 0 ? { lines } : {}),
    groups: groups.length > 0 ? groups : repeat(-1, flat.length / 6),
    anchors,
    poses,
  };
}

/** The fit one projection chose: where the model's own space landed in the panel's px. */
export interface Fit {
  minX: number;
  minY: number;
  scale: number;
  offsetX: number;
  offsetY: number;
}

/**
 * Turn a hull by yaw then pitch and project it orthographically, depth-cued.
 *
 * Yaw is the only real attitude (`heading`, a compass bearing); pitch is derived from vertical speed
 * over ground speed and roll does not exist, so it is pinned level (§5, §13-J). Heading is displayed
 * like a compass seen from behind the ship: 0° points the nose forward away from the viewer, 90° to
 * the right, 180° toward the viewer and 270° to the left. The GLB's nose is along -Z, so the yaw
 * rotation used here is the negative of the heading angle. The projection drops
 * depth, which is why the segments are split into bands by midpoint depth: one `d` string cannot
 * carry a per-segment opacity, and a model that reads as turned rather than flat is the whole point
 * of the panel.
 *
 * `damaged` is one flag per segment and is only ever filled from what the game reports — a power
 * group off, a body outside the suit's own threshold bands. Marked edges are drawn a second time
 * on top as their own flagged band, so the silhouette stays the real model's and the marks say
 * where it is hurt rather than inventing a hurt-looking one. Nothing reported means no extra band.
 */
export function projectHull(segments: number[], yawDeg: number, pitchRad: number, width: number, height: number, damaged: boolean[] | null = null): {
  bands: { d: string; opacity: number; damaged?: boolean }[];
  fit: Fit;
} {
  if (segments.length === 0 || segments.length % 6 !== 0) throw new Error('the segments are not six numbers each');
  // Negative heading turns the GLB's -Z nose toward +X at 90° and toward +Z at 180°.
  const yaw = (-yawDeg * Math.PI) / 180;
  const pitch = pitchRad;
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);

  const projected: number[] = [];
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let at = 0; at < segments.length; at += 6) {
    for (let end = 0; end < 2; end += 1) {
      const x = segments[at + end * 3];
      const y = segments[at + end * 3 + 1];
      const z = segments[at + end * 3 + 2];
      const py = y * cp - z * sp;
      const pz = y * sp + z * cp;
      const px = x;
      const sx = px * cy + pz * sy;
      const sz = -px * sy + pz * cy;
      projected.push(sx, -py, sz);
      if (sx < minX) minX = sx;
      if (sx > maxX) maxX = sx;
      if (-py < minY) minY = -py;
      if (-py > maxY) maxY = -py;
      if (sz < minZ) minZ = sz;
      if (sz > maxZ) maxZ = sz;
    }
  }
  const spanX = maxX - minX;
  const spanY = maxY - minY;
  if (!(spanX > 0) || !(spanY > 0)) return { bands: [], fit: { minX: 0, minY: 0, scale: 1, offsetX: 0, offsetY: 0 } };
  const scale = Math.min(width / spanX, height / spanY);
  const offsetX = (width - spanX * scale) / 2;
  const offsetY = (height - spanY * scale) / 2;
  const depth = maxZ - minZ;
  const bands = 4;
  const paths: string[] = repeat('', bands);
  for (let at = 0; at < projected.length; at += 6) {
    const ax = (projected[at] - minX) * scale + offsetX;
    const ay = (projected[at + 1] - minY) * scale + offsetY;
    const bx = (projected[at + 3] - minX) * scale + offsetX;
    const by = (projected[at + 4] - minY) * scale + offsetY;
    const mid = (projected[at + 2] + projected[at + 5]) / 2;
    const cue = depth > 0 ? (mid - minZ) / depth : 1;
    const band = Math.min(bands - 1, Math.floor(cue * bands));
    paths[band] += `M${ax.toFixed(2)} ${ay.toFixed(2)}L${bx.toFixed(2)} ${by.toFixed(2)}`;
  }
  const out: { d: string; opacity: number; damaged?: boolean }[] = [];
  for (let band = 0; band < bands; band += 1) {
    if (paths[band] === '') continue;
    out.push({ d: paths[band], opacity: 0.35 + (0.65 * (band + 0.5)) / bands });
  }
  if (damaged !== null && damaged.length === projected.length / 6) {
    let marked = '';
    for (let at = 0; at < projected.length; at += 6) {
      if (!damaged[at / 6]) continue;
      const ax = (projected[at] - minX) * scale + offsetX;
      const ay = (projected[at + 1] - minY) * scale + offsetY;
      const bx = (projected[at + 3] - minX) * scale + offsetX;
      const by = (projected[at + 4] - minY) * scale + offsetY;
      marked += `M${ax.toFixed(2)} ${ay.toFixed(2)}L${bx.toFixed(2)} ${by.toFixed(2)}`;
    }
    if (marked !== '') out.push({ d: marked, opacity: 1, damaged: true });
  }
  return { bands: out, fit: { minX, minY, scale, offsetX, offsetY } };
}


const HOLO_DIRECTION: [number, number, number][] = (() => {
  const out: [number, number, number][] = [];
  for (let i = 0; i < HOLO_DIRS; i += 1) {
    const y = 1 - (2 * (i + 0.5)) / HOLO_DIRS;
    const r = Math.sqrt(Math.max(0, 1 - y * y));
    const a = i * 2.399_963_2;
    out.push([r * Math.cos(a), y, r * Math.sin(a)]);
  }
  return out;
})();

/**
 * Project the rich line set (`Hull.lines`) with visibility and level-of-detail, and return the same
 * `bands`/`fit` shape as `projectHull`. Each line's 128-direction mask hides the far side of the
 * model for the current yaw/pitch; its level fades in only once the panel is big enough to resolve
 * finer seams; brightness comes from exposure, fold sharpness and depth. Lines are grouped into a
 * handful of opacity bands so the page paints one path per band, not one element per line.
 */
export function projectHullLines(lines: number[], yawDeg: number, pitchRad: number, width: number, height: number, damaged: boolean | boolean[] | null = null, options: { allLevels?: boolean } = {}): {
  bands: { d: string; opacity: number; damaged?: boolean }[];
  fit: Fit;
  drawn: number;
} {
  if (lines.length % HOLO_LINE_STRIDE !== 0) throw new Error('the hull lines are not whole records');
  const count = lines.length / HOLO_LINE_STRIDE;
  if (count === 0) return { bands: [], fit: { minX: 0, minY: 0, scale: 1, offsetX: 0, offsetY: 0 }, drawn: 0 };
  // Same compass bearing convention as projectHull: negative yaw turns -Z nose right at 90°.
  const yaw = (-yawDeg * Math.PI) / 180;
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const cp = Math.cos(pitchRad);
  const sp = Math.sin(pitchRad);
  // Viewer direction in model space, matching the depth axis of projectHull (larger sz = nearer).
  const viewX = -sy;
  const viewY = sp * cy;
  const viewZ = cp * cy;
  const nearest: number[] = [-1, -1, -1, -1];
  const closest: number[] = [-2, -2, -2, -2];
  for (let i = 0; i < HOLO_DIRS; i += 1) {
    const d = HOLO_DIRECTION[i];
    const dot = d[0] * viewX + d[1] * viewY + d[2] * viewZ;
    for (let k = 0; k < 4; k += 1) {
      if (dot <= closest[k]) continue;
      for (let j = 3; j > k; j -= 1) {
        closest[j] = closest[j - 1];
        nearest[j] = nearest[j - 1];
      }
      closest[k] = dot;
      nearest[k] = i;
      break;
    }
  }
  let sum = 0;
  const weights = [0, 0, 0];
  for (let k = 0; k < 3; k += 1) {
    weights[k] = closest[k] - closest[3] + 0.002;
    sum += weights[k];
  }
  for (let k = 0; k < 3; k += 1) weights[k] /= sum;

  const projected = new Float32Array(count * 6);
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  let rad = 1;
  for (let at = 0; at < count; at += 1) {
    const base = at * HOLO_LINE_STRIDE;
    for (let end = 0; end < 2; end += 1) {
      const x = lines[base + end * 3] / HOLO_SCALE;
      const y = lines[base + end * 3 + 1] / HOLO_SCALE;
      const z = lines[base + end * 3 + 2] / HOLO_SCALE;
      const radius = Math.hypot(x, y, z);
      if (radius > rad) rad = radius;
      const py = y * cp - z * sp;
      const pz = y * sp + z * cp;
      const sx = x * cy + pz * sy;
      const sz = -x * sy + pz * cy;
      const out = (at * 2 + end) * 3;
      projected[out] = sx;
      projected[out + 1] = -py;
      projected[out + 2] = sz;
      if (sx < minX) minX = sx;
      if (sx > maxX) maxX = sx;
      if (-py < minY) minY = -py;
      if (-py > maxY) maxY = -py;
      if (sz < minZ) minZ = sz;
      if (sz > maxZ) maxZ = sz;
    }
  }
  const spanX = maxX - minX;
  const spanY = maxY - minY;
  if (!(spanX > 0) || !(spanY > 0)) {
    return { bands: [], fit: { minX: 0, minY: 0, scale: 1, offsetX: 0, offsetY: 0 }, drawn: 0 };
  }
  const scale = Math.min(width / spanX, height / spanY);
  const offsetX = (width - spanX * scale) / 2;
  const offsetY = (height - spanY * scale) / 2;
  const fit: Fit = { minX, minY, scale, offsetX, offsetY };
  const clamp01 = (v: number): number => v < 0 ? 0 : v > 1 ? 1 : v;
  /* Ships fade their finer seams in as the panel grows; the pilot figure is a 2x2 cell whose
     organic body mesh needs every level immediately, so the wall asks for `allLevels`. */
  const levelAmount = options.allLevels === true
    ? [1, 1, 1, 1]
    : [
        1,
        clamp01((scale - 0.75) / 0.5),
        clamp01((scale - 1.5) / 0.8),
        clamp01((scale - 2.6) / 1.0),
      ];
  const allDamaged = damaged === true || (Array.isArray(damaged) && damaged.length > 0);
  const buckets = new Map<number, { opacity: number; d: string }>();
  let drawn = 0;
  let damage = '';
  for (let at = 0; at < count; at += 1) {
    const base = at * HOLO_LINE_STRIDE;
    const level = lines[base + 7];
    const fine = options.allLevels === true ? (level === 0 ? 1 : 0.8) : levelAmount[level] * (level === 0 ? 1 : 0.8);
    if (fine <= 0) continue;
    let see = 0;
    for (let k = 0; k < 3; k += 1) {
      const dir = nearest[k];
      const word = lines[base + 8 + (dir >> 5)] >>> 0;
      if ((word >>> (dir & 31)) & 1) see += weights[k];
    }
    if (see < 0.3) continue;
    const fade = see > 0.75 ? 1 : (see - 0.3) / 0.45;
    const light = lines[base + 6] / 255;
    const out = at * 6;
    const ax = (projected[out] - minX) * scale + offsetX;
    const ay = (projected[out + 1] - minY) * scale + offsetY;
    const bx = (projected[out + 3] - minX) * scale + offsetX;
    const by = (projected[out + 4] - minY) * scale + offsetY;
    const depth = 0.62 + 0.38 * clamp01(((projected[out + 2] + projected[out + 5]) / 2 / rad + 1) / 2);
    const opacity = clamp01(light * see * depth * fine * fade + 0.08);
    const segment = `M${ax.toFixed(2)} ${ay.toFixed(2)}L${bx.toFixed(2)} ${by.toFixed(2)}`;
    drawn += 1;
    if (allDamaged) {
      damage += segment;
      continue;
    }
    const bucket = Math.max(1, Math.min(8, Math.round(opacity * 8)));
    const existing = buckets.get(bucket);
    if (existing === undefined) buckets.set(bucket, { opacity: bucket / 8, d: segment });
    else existing.d += segment;
  }
  const bands: { d: string; opacity: number; damaged?: boolean }[] = [];
  for (const key of [...buckets.keys()].sort((a, b) => a - b)) {
    const bucket = buckets.get(key);
    if (bucket !== undefined && bucket.d !== '') bands.push({ d: bucket.d, opacity: bucket.opacity });
  }
  if (damage !== '') bands.push({ d: damage, opacity: 1, damaged: true });
  return { bands, fit, drawn };
}

/**
 * One point of the model's own space, in the panel's px, using the fit a projection already made.
 *
 * Anchors are not segments, so they need the same transform as the segments that were drawn around
 * them rather than a fit of their own — otherwise a lamp would sit off the hull it belongs to.
 */
export function projectFit(fit: Fit, yawDeg: number, pitchRad: number, point: number[]): number[] {
  const yaw = (-yawDeg * Math.PI) / 180;
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const cp = Math.cos(pitchRad);
  const sp = Math.sin(pitchRad);
  const out: number[] = [];
  for (let at = 0; at + 2 < point.length; at += 3) {
    const x = point[at];
    const y = point[at + 1];
    const z = point[at + 2];
    const py = y * cp - z * sp;
    const pz = y * sp + z * cp;
    const sx = x * cy + pz * sy;
    out.push((sx - fit.minX) * fit.scale + fit.offsetX, (-py - fit.minY) * fit.scale + fit.offsetY);
  }
  return out;
}

/**
 * The pose the panel draws for a state enum, or the neutral pose plus a mark (§13-I).
 *
 * Four discrete poses per state, never an angle: a `gear` of `DEPLOYED` moves the model, it does not
 * rotate it. `UNSPECIFIED` and an unknown variant both come back `known: false`, which is what tells
 * the wall to add the `?` mark instead of pretending the state is retracted.
 */
export function poseFor(hull: Hull, state: string, variant: string): Pose {
  const variants = hull.poses[state];
  const segments = variants === undefined ? undefined : variants[variant];
  if (segments === undefined) {
    return { segments: hull.segments, groups: hull.groups, known: false };
  }
  return { segments, groups: repeat(-1, segments.length / 6), known: true };
}

/**
 * Which hull to draw: the cached model the class names, or nothing.
 *
 * There is no invented middle link any more (§5, "the panel never invents a hull"): before a
 * model has been downloaded the card is a name-only card, and the console says the same. The
 * chain is exact class match, then no model — so the picture on the wall is always a picture of
 * the ship the game actually named.
 */
export function hullFor(cls: string, cached: Hull | null | undefined): Hull | null {
  if (cached !== null && cached !== undefined && normalisedClass(cached.cls) === normalisedClass(cls)) return cached;
  return null;
}

/**
 * The same forgiving class key `src/models.ts` uses when it indexes the cache: lower case and runs
 * of non-alphanumerics collapsed to one underscore. It is repeated here rather than imported because
 * `models.ts` already imports this module; keeping the comparison in the same normalised space is
 * what lets a hull imported with `--all` (whose class comes from the lower-case index) answer a
 * telemetry class sent in upper case.
 */
function normalisedClass(value: string): string {
  const key = value.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  return key === '' ? value.toLowerCase() : key;
}
