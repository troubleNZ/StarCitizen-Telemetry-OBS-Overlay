// The ship hologram's lines: the full-model edge pass adapted from StarScreen's MIT-licensed
// `bridge/src/hololines.rs` and the exposure pass in `bridge/src/holo.rs` (Copyright (c) 2026
// JadeStarwatcher and StarScreen contributors; see LICENSES.md).
//
// A FleetYards GLB is far finer than a 2x2 wall cell: the Drake Clipper's body alone carries more
// than a million triangles. Reducing that to the 720 longest crease edges threw away almost every
// panel seam and interior line, and drawing the surviving edges without a facing test also drew
// the far side through the hull. This module instead:
//
//   - welds the model and measures how exposed every triangle is from 112 directions;
//   - keeps edges where two visible faces fold at least 28 degrees, or where a visible surface ends;
//   - joins edges that carry on from each other and straightens them into clean, long lines;
//   - thins lines that run beside one another into three levels of detail (7000-line budget);
//   - tests every line against the model from 128 directions so the page can hide the far side.
//
// The output is still plain JSON: the committed hull carries the existing 720-segment silhouette for
// old renderers and an optional compact `lines` list of [x1,y1,z1,x2,y2,z2,light,level,mask64...]
// records in the same -127..127 model space (endpoints stored as integers at 1/64 unit precision).
// Nothing here runs at overlay runtime; `scripts/models-import.ts` is the only caller.

export type V3 = [number, number, number];

export const HOLO_DIRS = 128;
export const HOLO_FOLD_DEG = 28;
/** The pilot is a smooth organic body rather than a faceted hull; a lower fold angle keeps the
 *  full surface/ribcage mesh instead of only the sharpest creases. */
export const HOLO_PILOT_FOLD_DEG = 6;
export const HOLO_MIN_LEN = 1.6;
export const HOLO_BUDGET = 7000;
export const HOLO_BUDGET_HD = 13000;
/** Endpoints are stored at 1/64 of a model unit, matching StarScreen's i16 records. */
export const HOLO_SCALE = 64;
/** Numbers per line in `Hull.lines`: six endpoints, light, level, four visibility words. */
export const HOLO_LINE_STRIDE = 12;

const EXPOSURE_AZ = 16;
const EXPOSURE_EL = 3;
const EXPOSURE_RES = 1024;
const LOOK_RES = 1024;
const APART = [3.4, 1.9, 1.0, 0.55];
const PIECE = 9.0;

function sub(a: V3, b: V3): V3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}
function dot(a: V3, b: V3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}
function cross(a: V3, b: V3): V3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}
function length(a: V3): number {
  return Math.sqrt(dot(a, a));
}
function unit(a: V3): V3 {
  const l = Math.max(length(a), 1e-9);
  return [a[0] / l, a[1] / l, a[2] / l];
}
function mix(a: V3, b: V3, t: number): V3 {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

export interface HoloMesh {
  positions: Float32Array;
  indices: Uint32Array;
}

/** A welded, centred, uniformly scaled copy of the captured meshes in StarScreen's -127..127 cube. */
export function normaliseMeshes(meshes: HoloMesh[]): {
  pos: Float32Array;
  tri: Uint32Array;
  bbox: [[number, number, number], [number, number, number]];
} {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (const mesh of meshes) {
    for (let at = 0; at < mesh.positions.length; at += 3) {
      const x = mesh.positions[at];
      const y = mesh.positions[at + 1];
      const z = mesh.positions[at + 2];
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (z < minZ) minZ = z;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
      if (z > maxZ) maxZ = z;
    }
  }
  if (!(maxX > minX) || !(maxY > minY) || !(maxZ > minZ)) {
    throw new Error('the mesh is flat, which has no edges to draw');
  }
  const size = Math.max(maxX - minX, maxY - minY, maxZ - minZ);
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const cz = (minZ + maxZ) / 2;

  // StarScreen welds on a 0.05-unit grid in the 254-unit cube; that merges split glTF seams while
  // keeping the model's real creases. A Map keyed by the three integer cells does the same job.
  const weld = new Map<string, number>();
  const welded: number[] = [];
  const remap: number[] = [];
  const addPoint = (x: number, y: number, z: number): number => {
    const qx = ((x - cx) / size) * 254;
    const qy = ((y - cy) / size) * 254;
    const qz = ((z - cz) / size) * 254;
    const key = `${Math.round(qx / 0.05)},${Math.round(qy / 0.05)},${Math.round(qz / 0.05)}`;
    let id = weld.get(key);
    if (id === undefined) {
      id = welded.length / 3;
      weld.set(key, id);
      welded.push(qx, qy, qz);
    }
    return id;
  };
  const tris: number[] = [];
  for (const mesh of meshes) {
    const base = remap.length;
    const points = mesh.positions.length / 3;
    for (let at = 0; at < points; at += 1) {
      remap.push(addPoint(mesh.positions[at * 3], mesh.positions[at * 3 + 1], mesh.positions[at * 3 + 2]));
    }
    for (let at = 0; at < mesh.indices.length; at += 3) {
      const a = remap[base + mesh.indices[at]];
      const b = remap[base + mesh.indices[at + 1]];
      const c = remap[base + mesh.indices[at + 2]];
      if (a !== b && b !== c && a !== c) tris.push(a, b, c);
    }
  }
  return {
    pos: Float32Array.from(welded),
    tri: Uint32Array.from(tris),
    bbox: [[minX, minY, minZ], [maxX, maxY, maxZ]],
  };
}

/** How many of the 112 outside directions see each triangle. */
export function exposure(pos: Float32Array, tri: Uint32Array): { seen: Uint16Array; dirs: number } {
  const n = tri.length / 3;
  const seen = new Uint16Array(n);
  const stamp = new Uint32Array(n);
  stamp.fill(0xffff_ffff);
  const size = EXPOSURE_RES;
  const zb = new Float32Array(size * size);
  const id = new Uint32Array(size * size);
  const half = size / 2;
  const scale = size / 280;
  let dirs = 0;
  for (let az = 0; az < EXPOSURE_AZ; az += 1) {
    for (let el = -EXPOSURE_EL; el <= EXPOSURE_EL; el += 1) {
      const azr = (az * Math.PI * 2) / EXPOSURE_AZ;
      const elr = (el * Math.PI) / 7;
      const d: V3 = [Math.cos(elr) * Math.cos(azr), Math.sin(elr), Math.cos(elr) * Math.sin(azr)];
      const up: V3 = Math.abs(d[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0];
      const rr = unit(cross(up, d));
      const vv = cross(d, rr);
      zb.fill(-Infinity);
      id.fill(0xffff_ffff);
      for (let ti = 0; ti < n; ti += 1) {
        const ia = tri[ti * 3] * 3;
        const ib = tri[ti * 3 + 1] * 3;
        const ic = tri[ti * 3 + 2] * 3;
        const ax = pos[ia];
        const ay = pos[ia + 1];
        const azc = pos[ia + 2];
        const bx = pos[ib];
        const by = pos[ib + 1];
        const bz = pos[ib + 2];
        const cxp = pos[ic];
        const cyp = pos[ic + 1];
        const czp = pos[ic + 2];
        const sx0 = (ax * rr[0] + ay * rr[1] + azc * rr[2]) * scale + half;
        const sy0 = (ax * vv[0] + ay * vv[1] + azc * vv[2]) * scale + half;
        const sd0 = ax * d[0] + ay * d[1] + azc * d[2];
        const sx1 = (bx * rr[0] + by * rr[1] + bz * rr[2]) * scale + half;
        const sy1 = (bx * vv[0] + by * vv[1] + bz * vv[2]) * scale + half;
        const sd1 = bx * d[0] + by * d[1] + bz * d[2];
        const sx2 = (cxp * rr[0] + cyp * rr[1] + czp * rr[2]) * scale + half;
        const sy2 = (cxp * vv[0] + cyp * vv[1] + czp * vv[2]) * scale + half;
        const sd2 = cxp * d[0] + cyp * d[1] + czp * d[2];
        const area = (sx1 - sx0) * (sy2 - sy0) - (sx2 - sx0) * (sy1 - sy0);
        const x0 = Math.max(0, Math.floor(Math.min(sx0, sx1, sx2)));
        const x1 = Math.min(size - 1, Math.ceil(Math.max(sx0, sx1, sx2)));
        const y0 = Math.max(0, Math.floor(Math.min(sy0, sy1, sy2)));
        const y1 = Math.min(size - 1, Math.ceil(Math.max(sy0, sy1, sy2)));
        let any = false;
        if (Math.abs(area) > 1e-9 && x1 >= x0 && y1 >= y0) {
          for (let y = y0; y <= y1; y += 1) {
            const py = y + 0.5;
            for (let x = x0; x <= x1; x += 1) {
              const px = x + 0.5;
              const w0 = ((sx1 - px) * (sy2 - py) - (sx2 - px) * (sy1 - py)) / area;
              const w1 = ((sx2 - px) * (sy0 - py) - (sx0 - px) * (sy2 - py)) / area;
              const w2 = 1 - w0 - w1;
              if (w0 < 0 || w1 < 0 || w2 < 0) continue;
              any = true;
              const z = w0 * sd0 + w1 * sd1 + w2 * sd2;
              const k = y * size + x;
              if (z > zb[k]) {
                zb[k] = z;
                id[k] = ti;
              }
            }
          }
        }
        if (!any) {
          const cxs = (sx0 + sx1 + sx2) / 3;
          const cys = (sy0 + sy1 + sy2) / 3;
          if (cxs >= 0 && cys >= 0 && cxs < size && cys < size) {
            const k = Math.floor(cys) * size + Math.floor(cxs);
            const z = (sd0 + sd1 + sd2) / 3;
            if (z > zb[k]) {
              zb[k] = z;
              id[k] = ti;
            }
          }
        }
      }
      const dirIndex = dirs;
      for (let at = 0; at < id.length; at += 1) {
        const ti = id[at];
        if (ti !== 0xffff_ffff && stamp[ti] !== dirIndex) {
          stamp[ti] = dirIndex;
          seen[ti] += 1;
        }
      }
      dirs += 1;
    }
  }
  return { seen, dirs };
}

interface Edge {
  a: number;
  b: number;
  sharp: number;
  expo: number;
}

interface Chain {
  pts: number[];
  sharp: number;
  expo: number;
  length: number;
}

function edgesOf(pos: Float32Array, tri: Uint32Array, expo: Float32Array, foldDeg: number): Edge[] {
  const n = pos.length / 3;
  const faces = tri.length / 3;
  // Face normals; degenerate triangles were already removed by normaliseMeshes.
  const normals = new Float32Array(faces * 3);
  for (let face = 0; face < faces; face += 1) {
    const ia = tri[face * 3] * 3;
    const ib = tri[face * 3 + 1] * 3;
    const ic = tri[face * 3 + 2] * 3;
    const ux = pos[ib] - pos[ia];
    const uy = pos[ib + 1] - pos[ia + 1];
    const uz = pos[ib + 2] - pos[ia + 2];
    const vx = pos[ic] - pos[ia];
    const vy = pos[ic + 1] - pos[ia + 1];
    const vz = pos[ic + 2] - pos[ia + 2];
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const l = Math.sqrt(nx * nx + ny * ny + nz * nz);
    if (!(l > 0)) continue;
    nx /= l;
    ny /= l;
    nz /= l;
    normals[face * 3] = nx;
    normals[face * 3 + 1] = ny;
    normals[face * 3 + 2] = nz;
  }
  const maxEdges = Math.min(faces * 3, 4_000_000);
  const firstFace = new Int32Array(maxEdges);
  const count = new Uint8Array(maxEdges);
  const maxExpo = new Float32Array(maxEdges);
  const fold = new Float32Array(maxEdges);
  const edgeA = new Uint32Array(maxEdges);
  const edgeB = new Uint32Array(maxEdges);
  const map = new Map<number, number>();
  let used = 0;
  for (let face = 0; face < faces; face += 1) {
    const n0 = normals[face * 3];
    const n1 = normals[face * 3 + 1];
    const n2 = normals[face * 3 + 2];
    const e = expo[face];
    const base = face * 3;
    for (let at = 0; at < 3; at += 1) {
      const a = tri[base + at];
      const b = tri[base + ((at + 1) % 3)];
      const lo = a < b ? a : b;
      const hi = a < b ? b : a;
      const key = lo * n + hi;
      let idx = map.get(key);
      if (idx === undefined) {
        if (used >= maxEdges) continue;
        idx = used;
        used += 1;
        map.set(key, idx);
        firstFace[idx] = face;
        count[idx] = 1;
        maxExpo[idx] = e;
        edgeA[idx] = lo;
        edgeB[idx] = hi;
      } else {
        count[idx] = Math.min(255, count[idx] + 1);
        if (e > maxExpo[idx]) maxExpo[idx] = e;
        const f0 = firstFace[idx] * 3;
        const d = Math.abs(normals[f0] * n0 + normals[f0 + 1] * n1 + normals[f0 + 2] * n2);
        const angle = Math.acos(Math.min(1, Math.max(0, d)));
        if (angle > fold[idx]) fold[idx] = angle;
      }
    }
  }
  const flat = (foldDeg * Math.PI) / 180;
  const out: Edge[] = [];
  for (let i = 0; i < used; i += 1) {
    const e = maxExpo[i];
    if (e <= 0.02) continue;
    if (count[i] === 1) {
      out.push({ a: edgeA[i], b: edgeB[i], sharp: 0.55, expo: e });
    } else if (fold[i] >= flat) {
      out.push({
        a: edgeA[i],
        b: edgeB[i],
        sharp: 0.45 + 0.55 * Math.min((fold[i] - flat) / 1, 1),
        expo: e,
      });
    }
  }
  return out;
}

function straighten(pos: Float32Array, pts: number[], tol: number): number[] {
  if (pts.length < 3) return pts;
  const a = [pos[pts[0] * 3], pos[pts[0] * 3 + 1], pos[pts[0] * 3 + 2]] as V3;
  const b = [pos[pts[pts.length - 1] * 3], pos[pts[pts.length - 1] * 3 + 1], pos[pts[pts.length - 1] * 3 + 2]] as V3;
  const ab = sub(b, a);
  const l2 = dot(ab, ab);
  let bestIndex = 0;
  let bestDist = 0;
  for (let i = 1; i < pts.length - 1; i += 1) {
    const q = [pos[pts[i] * 3], pos[pts[i] * 3 + 1], pos[pts[i] * 3 + 2]] as V3;
    const t = l2 < 1e-9 ? 0 : Math.min(1, Math.max(0, dot(sub(q, a), ab) / l2));
    const d = length(sub(q, mix(a, b, t)));
    if (d > bestDist) {
      bestDist = d;
      bestIndex = i;
    }
  }
  if (bestDist <= tol) return [pts[0], pts[pts.length - 1]];
  const left = straighten(pos, pts.slice(0, bestIndex + 1), tol);
  left.pop();
  const right = straighten(pos, pts.slice(bestIndex), tol);
  return left.concat(right);
}

function chainsOf(pos: Float32Array, edges: Edge[]): Chain[] {
  const n = pos.length / 3;
  const ecount = edges.length;
  const head = new Int32Array(n);
  head.fill(-1);
  const next = new Int32Array(ecount * 2);
  const linkEdge = new Int32Array(ecount * 2);
  const linkPoint = new Int32Array(ecount * 2);
  let links = 0;
  const link = (point: number, edgeIndex: number, other: number): void => {
    next[links] = head[point];
    linkEdge[links] = edgeIndex;
    linkPoint[links] = other;
    head[point] = links;
    links += 1;
  };
  for (let i = 0; i < ecount; i += 1) {
    link(edges[i].a, i, edges[i].b);
    link(edges[i].b, i, edges[i].a);
  }
  const elen = new Float32Array(ecount);
  for (let i = 0; i < ecount; i += 1) {
    const a = edges[i].a * 3;
    const b = edges[i].b * 3;
    elen[i] = Math.hypot(pos[b] - pos[a], pos[b + 1] - pos[a + 1], pos[b + 2] - pos[a + 2]);
  }
  const order = Array.from({ length: ecount }, (_, i) => i);
  order.sort((x, y) => elen[y] - elen[x] || x - y);
  const used = new Uint8Array(ecount);
  const out: Chain[] = [];
  for (const start of order) {
    if (used[start]) continue;
    used[start] = 1;
    const ids: number[] = [edges[start].a, edges[start].b];
    let sharp = edges[start].sharp * elen[start];
    let expoSum = edges[start].expo * elen[start];
    let total = elen[start];
    for (let front = 0; front < 2; front += 1) {
      for (;;) {
        const end = front === 0 ? ids[0] : ids[ids.length - 1];
        const prev = front === 0 ? ids[1] : ids[ids.length - 2];
        if (end === undefined || prev === undefined) break;
        const pe = end * 3;
        const pp = prev * 3;
        const dir = unit([
          pos[pe] - pos[pp],
          pos[pe + 1] - pos[pp + 1],
          pos[pe + 2] - pos[pp + 2],
        ]);
        let best = -1;
        let bestOther = -1;
        let bestDot = 0.76;
        for (let l = head[end]; l !== -1; l = next[l]) {
          const ei = linkEdge[l];
          if (used[ei]) continue;
          const other = linkPoint[l];
          const oe = other * 3;
          const od = unit([
            pos[oe] - pos[pe],
            pos[oe + 1] - pos[pe + 1],
            pos[oe + 2] - pos[pe + 2],
          ]);
          const d = dot(dir, od);
          if (d > bestDot) {
            bestDot = d;
            best = ei;
            bestOther = other;
          }
        }
        if (best < 0) break;
        used[best] = 1;
        sharp += edges[best].sharp * elen[best];
        expoSum += edges[best].expo * elen[best];
        total += elen[best];
        if (front === 0) ids.unshift(bestOther);
        else ids.push(bestOther);
      }
    }
    const l = Math.max(total, 1e-6);
    out.push({
      pts: straighten(pos, ids, 0.22),
      sharp: sharp / l,
      expo: expoSum / l,
      length: total,
    });
  }
  return out;
}

interface Piece {
  chain: number;
  a: V3;
  b: V3;
  light: number;
}

class Taken {
  private apart: number;
  private cells = new Map<number, number[]>();
  constructor(apart: number) {
    this.apart = apart;
  }
  private cellKey(cx: number, cy: number, cz: number): number {
    return ((cx + 512) * 1024 + (cy + 512)) * 1024 + (cz + 512);
  }
  private cell(p: V3): [number, number, number] {
    return [
      Math.floor(p[0] / this.apart),
      Math.floor(p[1] / this.apart),
      Math.floor(p[2] / this.apart),
    ];
  }
  has(p: V3, d: V3): boolean {
    const c = this.cell(p);
    for (let dx = -1; dx <= 1; dx += 1) {
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dz = -1; dz <= 1; dz += 1) {
          const k = this.cellKey(c[0] + dx, c[1] + dy, c[2] + dz);
          const list = this.cells.get(k);
          if (list === undefined) continue;
          let near = true;
          for (let axis = 0; axis < 3; axis += 1) {
            const mid = (c[axis] + (axis === 0 ? dx : axis === 1 ? dy : dz) + 0.5) * this.apart;
            if (Math.abs(p[axis] - mid) > this.apart) {
              near = false;
              break;
            }
          }
          if (!near) continue;
          for (let i = 0; i < list.length; i += 3) {
            if (Math.abs(list[i] * d[0] + list[i + 1] * d[1] + list[i + 2] * d[2]) > 0.88) return true;
          }
        }
      }
    }
    return false;
  }
  run(a: V3, b: V3): void {
    const ab = sub(b, a);
    const l = length(ab);
    const d = unit(ab);
    const m = Math.max(1, Math.ceil(l / 0.5));
    for (let j = 0; j <= m; j += 1) this.add(mix(a, b, j / m), d);
  }
  private add(p: V3, d: V3): void {
    const c = this.cell(p);
    const k = this.cellKey(c[0], c[1], c[2]);
    let list = this.cells.get(k);
    if (list === undefined) {
      list = [];
      this.cells.set(k, list);
    }
    for (let i = 0; i < list.length; i += 3) {
      if (Math.abs(list[i] * d[0] + list[i + 1] * d[1] + list[i + 2] * d[2]) > 0.97) return;
    }
    list.push(d[0], d[1], d[2]);
  }
}

interface Line {
  a: V3;
  b: V3;
  light: number;
  level: number;
}

function chooseLines(pos: Float32Array, chains: Chain[], budget: number): Line[] {
  const kept = chains.filter((c) => c.length >= HOLO_MIN_LEN);
  const score = (c: Chain): number =>
    Math.min(c.length, 60) * c.sharp * (0.35 + c.expo);
  kept.sort((x, y) => score(y) - score(x));
  const pieces: Piece[] = [];
  for (let ci = 0; ci < kept.length; ci += 1) {
    const c = kept[ci];
    const light = (0.35 + 0.4 * c.sharp + 0.25 * Math.min(c.length / 20, 1))
      * (0.55 + 0.45 * Math.min(c.expo * 2.2, 1));
    let previous: V3 | null = null;
    for (const id of c.pts) {
      if (previous !== null) {
        const l = length(sub(previous, [
          pos[id * 3],
          pos[id * 3 + 1],
          pos[id * 3 + 2],
        ]));
        const current: V3 = [pos[id * 3], pos[id * 3 + 1], pos[id * 3 + 2]];
        if (l >= 1e-4) {
          const n = Math.max(1, Math.ceil(l / PIECE));
          for (let i = 0; i < n; i += 1) {
            pieces.push({
              chain: ci,
              a: mix(previous, current, i / n),
              b: mix(previous, current, (i + 1) / n),
              light,
            });
          }
        }
      }
      previous = [pos[id * 3], pos[id * 3 + 1], pos[id * 3 + 2]];
    }
  }
  const out: Line[] = [];
  const used = new Uint8Array(pieces.length);
  const levels = budget > HOLO_BUDGET ? 4 : 3;
  for (let level = 0; level < levels; level += 1) {
    const apart = APART[level];
    const taken = new Taken(apart);
    for (const line of out) taken.run(line.a, line.b);
    let i = 0;
    while (i < pieces.length) {
      const chain = pieces[i].chain;
      let end = i;
      while (end < pieces.length && pieces[end].chain === chain) end += 1;
      const mine: number[] = [];
      for (let j = i; j < end; j += 1) {
        if (used[j]) continue;
        const piece = pieces[j];
        const ab = sub(piece.b, piece.a);
        const l = length(ab);
        const d = unit(ab);
        const m = Math.max(1, Math.ceil(l / 0.6));
        let hits = 0;
        for (let q = 0; q < m; q += 1) {
          if (taken.has(mix(piece.a, piece.b, (q + 0.5) / m), d)) hits += 1;
        }
        if (hits * 2 <= m) mine.push(j);
      }
      for (const j of mine) {
        const piece = pieces[j];
        used[j] = 1;
        taken.run(piece.a, piece.b);
        const b = piece.b;
        out.push({
          a: piece.a,
          b,
          light: piece.light,
          level,
        });
        if (out.length >= budget) return out;
      }
      i = end;
    }
  }
  return out;
}

function directionOf(i: number): V3 {
  const y = 1 - (2 * (i + 0.5)) / HOLO_DIRS;
  const r = Math.sqrt(Math.max(0, 1 - y * y));
  const a = i * 2.399_963_2;
  return [r * Math.cos(a), y, r * Math.sin(a)];
}

function fillZ(p: [V3, V3, V3], zb: Float32Array, size: number): void {
  const area = (p[1][0] - p[0][0]) * (p[2][1] - p[0][1])
    - (p[2][0] - p[0][0]) * (p[1][1] - p[0][1]);
  if (Math.abs(area) < 1e-6) return;
  const x0 = Math.max(0, Math.floor(Math.min(p[0][0], p[1][0], p[2][0])));
  const x1 = Math.min(size - 1, Math.ceil(Math.max(p[0][0], p[1][0], p[2][0])));
  const y0 = Math.max(0, Math.floor(Math.min(p[0][1], p[1][1], p[2][1])));
  const y1 = Math.min(size - 1, Math.ceil(Math.max(p[0][1], p[1][1], p[2][1])));
  for (let y = y0; y <= y1; y += 1) {
    const py = y + 0.5;
    for (let x = x0; x <= x1; x += 1) {
      const px = x + 0.5;
      const w0 = ((p[1][0] - px) * (p[2][1] - py) - (p[2][0] - px) * (p[1][1] - py)) / area;
      const w1 = ((p[2][0] - px) * (p[0][1] - py) - (p[0][0] - px) * (p[2][1] - py)) / area;
      const w2 = 1 - w0 - w1;
      if (w0 < 0 || w1 < 0 || w2 < 0) continue;
      const z = w0 * p[0][2] + w1 * p[1][2] + w2 * p[2][2];
      const k = y * size + x;
      if (z > zb[k]) zb[k] = z;
    }
  }
}

function visibility(pos: Float32Array, tri: Uint32Array, lines: Line[]): Uint32Array[] {
  const n = pos.length / 3;
  const faces = tri.length / 3;
  const rad = (() => {
    let max = 1;
    for (let i = 0; i < n; i += 1) {
      const d = Math.hypot(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]);
      if (d > max) max = d;
    }
    return max;
  })();
  const size = LOOK_RES;
  const half = size / 2;
  const scale = (half - 3) / rad;
  const zb = new Float32Array(size * size);
  const out: Uint32Array[] = lines.map(() => new Uint32Array(HOLO_DIRS / 32));
  for (let dir = 0; dir < HOLO_DIRS; dir += 1) {
    const d = directionOf(dir);
    const up: V3 = Math.abs(d[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0];
    const r = unit(cross(up, d));
    const v = cross(d, r);
    zb.fill(-Infinity);
    const to = (x: number, y: number, z: number): [number, number, number] => [
      (x * r[0] + y * r[1] + z * r[2]) * scale + half,
      (x * v[0] + y * v[1] + z * v[2]) * scale + half,
      x * d[0] + y * d[1] + z * d[2],
    ];
    for (let ti = 0; ti < faces; ti += 1) {
      const ia = tri[ti * 3] * 3;
      const ib = tri[ti * 3 + 1] * 3;
      const ic = tri[ti * 3 + 2] * 3;
      fillZ([
        to(pos[ia], pos[ia + 1], pos[ia + 2]),
        to(pos[ib], pos[ib + 1], pos[ib + 2]),
        to(pos[ic], pos[ic + 1], pos[ic + 2]),
      ], zb, size);
    }
    for (let li = 0; li < lines.length; li += 1) {
      const line = lines[li];
      let hits = 0;
      for (const t of [0.2, 0.5, 0.8]) {
        const q = mix(line.a, line.b, t);
        const [qx, qy, qz] = to(q[0], q[1], q[2]);
        const x = Math.floor(qx);
        const y = Math.floor(qy);
        let back = Infinity;
        for (let yy = Math.max(1, y - 1); yy <= Math.min(size - 1, y + 1); yy += 1) {
          for (let xx = Math.max(1, x - 1); xx <= Math.min(size - 1, x + 1); xx += 1) {
            const b = zb[yy * size + xx];
            if (b < back) back = b;
          }
        }
        if (qz + 0.45 >= back) hits += 1;
      }
      if (hits >= 2) out[li][dir >> 5] |= 1 << (dir & 31);
    }
  }
  return out;
}

export interface HoloBuild {
  /** Flat line records: 12 numbers each (see HOLO_LINE_STRIDE). */
  lines: number[];
  /** 720-segment legacy silhouette in the same -127..127 space. */
  segments: number[];
  bbox: [[number, number, number], [number, number, number]];
  stats: {
    points: number;
    triangles: number;
    edges: number;
    chains: number;
    lines: number;
    byLevel: number[];
  };
}

export interface HoloOptions {
  /** Line budget across the three levels of detail. */
  budget?: number;
  /** Fold angle in degrees; a shared edge folds at least this much to be kept. */
  foldDeg?: number;
  /** How many fallback segments the legacy silhouette keeps beside the line set. */
  segmentBudget?: number;
}

export function buildHoloLines(meshes: HoloMesh[], options: HoloOptions = {}): HoloBuild {
  const budget = options.budget ?? HOLO_BUDGET;
  const foldDeg = options.foldDeg ?? HOLO_FOLD_DEG;
  const segmentBudget = options.segmentBudget ?? 720;
  const normal = normaliseMeshes(meshes);
  const pos = normal.pos;
  const tri = normal.tri;
  const expoCount = exposure(pos, tri);
  const expo = new Float32Array(tri.length / 3);
  for (let i = 0; i < expo.length; i += 1) expo[i] = expoCount.seen[i] / Math.max(1, expoCount.dirs);
  const edges = edgesOf(pos, tri, expo, foldDeg);
  const chains = chainsOf(pos, edges);
  const chosen = chooseLines(pos, chains, budget);
  const masks = visibility(pos, tri, chosen);
  const lines: number[] = [];
  const byLevel: number[] = [0, 0, 0, 0];
  for (let i = 0; i < chosen.length; i += 1) {
    const line = chosen[i];
    const mask = masks[i];
    if (mask[0] === 0 && mask[1] === 0 && mask[2] === 0 && mask[3] === 0) continue;
    const pack = (v: number): number => Math.round(v * HOLO_SCALE);
    lines.push(
      pack(line.a[0]), pack(line.a[1]), pack(line.a[2]),
      pack(line.b[0]), pack(line.b[1]), pack(line.b[2]),
      Math.round(Math.min(1, Math.max(0, line.light)) * 255),
      line.level,
      mask[0] >>> 0, mask[1] >>> 0, mask[2] >>> 0, mask[3] >>> 0,
    );
    byLevel[Math.min(3, line.level)] += 1;
  }
  const segments: number[] = [];
  for (let i = 0; i < chosen.length && segments.length < segmentBudget * 6; i += 1) {
    const line = chosen[i];
    const q = (v: number): number => Math.max(-127, Math.min(127, Math.round(v)));
    segments.push(
      q(line.a[0]), q(line.a[1]), q(line.a[2]),
      q(line.b[0]), q(line.b[1]), q(line.b[2]),
    );
  }
  return {
    lines,
    segments,
    bbox: normal.bbox,
    stats: {
      points: pos.length / 3,
      triangles: tri.length / 3,
      edges: edges.length,
      chains: chains.length,
      lines: lines.length / HOLO_LINE_STRIDE,
      byLevel,
    },
  };
}
