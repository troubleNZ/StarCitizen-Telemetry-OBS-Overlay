// The full-model hologram line pass (adapted from StarScreen's hololines.rs): welding, exposure,
// crease/fold chaining, line thinning, per-direction visibility masks, and scene-node transforms.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import {
  HOLO_BUDGET,
  HOLO_DIRS,
  HOLO_LINE_STRIDE,
  HOLO_SCALE,
  buildHoloLines,
  normaliseMeshes,
} from '../src/holo.ts';
import { readTriangleMeshes } from '../src/glb.ts';
import { fixtures } from './support.ts';

async function cubeMesh() {
  const meshes = await readTriangleMeshes(readFileSync(`${fixtures}/box.glb`));
  assert.strictEqual(meshes.length, 1);
  return meshes[0];
}

/** A one-triangle GLB whose node translates by (10, 0, 0) and scales by 2 on every axis. */
function translatedTriangleGlb(): Buffer {
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const json = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [
      { name: 'body_armL', children: [1] },
      { name: 'CryEngine_Z_up', children: [2] },
      { mesh: 0, translation: [10, 0, 0], scale: [2, 2, 2] },
    ],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: positions.byteLength }],
    buffers: [{ byteLength: positions.byteLength }],
  };
  let jsonBytes = Buffer.from(JSON.stringify(json), 'utf8');
  const jsonPad = (4 - (jsonBytes.length % 4)) % 4;
  if (jsonPad > 0) jsonBytes = Buffer.concat([jsonBytes, Buffer.alloc(jsonPad, 0x20)]);
  const bin = Buffer.from(positions.buffer, positions.byteOffset, positions.byteLength);
  const binPad = (4 - (bin.length % 4)) % 4;
  const body = binPad > 0 ? Buffer.concat([bin, Buffer.alloc(binPad)]) : bin;
  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x4654_6c67, 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + 8 + jsonBytes.length + 8 + body.length, 8);
  const jsonHeader = Buffer.alloc(8);
  jsonHeader.writeUInt32LE(jsonBytes.length, 0);
  jsonHeader.write('JSON', 4, 'latin1');
  const binHeader = Buffer.alloc(8);
  binHeader.writeUInt32LE(body.length, 0);
  binHeader.write('BIN\0', 4, 'latin1');
  return Buffer.concat([header, jsonHeader, jsonBytes, binHeader, body]);
}

test('a cube becomes twelve welded edges, chained and thinned into visible lines', async () => {
  const mesh = await cubeMesh();
  const normal = normaliseMeshes([mesh]);
  assert.strictEqual(normal.pos.length / 3, 8);
  assert.strictEqual(normal.tri.length / 3, 12);
  assert.deepStrictEqual(normal.bbox, [[-1, -1, -1], [1, 1, 1]]);

  const built = buildHoloLines([mesh]);
  assert.strictEqual(built.stats.triangles, 12);
  assert.strictEqual(built.stats.edges, 12);
  assert.strictEqual(built.stats.chains, 12);
  // Each 254-unit cube edge is cut into 29 pieces of at most 9 units.
  assert.strictEqual(built.stats.lines, 12 * 29);
  assert.deepStrictEqual(built.stats.byLevel, [348, 0, 0, 0]);
  assert.strictEqual(built.lines.length, built.stats.lines * HOLO_LINE_STRIDE);
  assert.ok(built.lines.length / HOLO_LINE_STRIDE > 0);
  assert.ok(built.lines.length / HOLO_LINE_STRIDE <= HOLO_BUDGET);
  assert.strictEqual(built.segments.length, built.stats.lines * 6);
  assert.strictEqual(HOLO_DIRS, 128);

  for (let at = 0; at < built.stats.lines; at += 1) {
    const base = at * HOLO_LINE_STRIDE;
    for (let k = 0; k < 6; k += 1) {
      assert.ok(Math.abs(built.lines[base + k]) <= 127 * HOLO_SCALE);
    }
    const light = built.lines[base + 6];
    const level = built.lines[base + 7];
    assert.ok(light >= 0 && light <= 255);
    assert.strictEqual(level, 0);
    const mask = built.lines.slice(base + 8, base + 12);
    assert.ok(mask.some((word) => word >>> 0 !== 0), 'every kept line is visible from some direction');
    assert.ok(!mask.every((word) => word >>> 0 === 0xffff_ffff), 'no line is visible from every direction');
  }
});

test('readTriangleMeshes applies scene node transforms and scale, keeping the named ancestor', async () => {
  const meshes = await readTriangleMeshes(translatedTriangleGlb());
  assert.strictEqual(meshes.length, 1);
  assert.strictEqual(meshes[0].name, 'body_armL');
  assert.strictEqual(meshes[0].indices.length, 3);
  assert.deepStrictEqual(Array.from(meshes[0].positions), [10, 0, 0, 12, 0, 0, 10, 2, 0]);
});
