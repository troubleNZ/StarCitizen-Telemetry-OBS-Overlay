// Regenerates everything in test/fixtures/. Nothing here is hand-written fixture data:
// the captures come out of CIG's own sc-telemetry-mock (the same crate the real client
// replays), and the GLB pair comes out of Cesium's own gltf-pipeline.
//
//   node scripts/fixtures-generate.ts [--sdk <starcitizen-sdk clone>] [--out <dir>]
//
// Requires the SDK clone at the sc-5.0.4 tag (see test/fixtures/README.md) and Rust on
// PATH for the capture half. The GLB half needs only the devDependency gltf-pipeline.
import { createRequire } from 'node:module';
import { copyFile } from 'node:fs/promises';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';

const require = createRequire(import.meta.url);
// gltf-pipeline ships no types; these two entry points are all this script uses.
interface GltfPipeline {
  gltfToGlb(gltf: unknown, options?: unknown): Promise<{ glb: Buffer }>;
  processGltf(gltf: unknown, options?: unknown): Promise<{ gltf: unknown }>;
}
const gltfPipeline = require('gltf-pipeline') as GltfPipeline;

const ROOT = resolve('.');

function argFlag(name: string, fallback: string): string {
  const argv = process.argv;
  const at = argv.indexOf(name);
  return at >= 0 && at + 1 < argv.length ? argv[at + 1] : fallback;
}

const sdkDir = resolve(argFlag('--sdk', '/tmp/opencode/starcitizen-sdk'));
const outDir = resolve(argFlag('--out', join(ROOT, 'test', 'fixtures')));

function run(program: string, args: string[], cwd: string): void {
  const result = spawnSync(program, args, { cwd, stdio: 'inherit' });
  if (result.status !== 0) throw new Error(`${program} ${args.join(' ')} failed with ${result.status}`);
}

// ---------------------------------------------------------------------------
// 1. Captures — CIG's own mock writes the capture files itself.
// ---------------------------------------------------------------------------
// gen-fixtures.rs lives in the repo (it is ours, and it is reviewed) and is dropped into
// the SDK clone only for the duration of the cargo run, then removed, so the clone stays
// byte-clean.
async function generateCaptures(): Promise<void> {
  const examplesDir = join(sdkDir, 'crates', 'sc-telemetry-mock', 'examples');
  const example = join(examplesDir, 'gen-fixtures.rs');
  const source = join(ROOT, 'test', 'fixtures', 'capture-gen', 'gen-fixtures.rs');
  // Upstream has no examples/ in this crate, so the directory is ours too and must go.
  const dirExisted = existsSync(examplesDir);
  mkdirSync(examplesDir, { recursive: true });
  await copyFile(source, example);
  try {
    run('cargo', ['run', '-p', 'sc-telemetry-mock', '--example', 'gen-fixtures', '--', outDir], sdkDir);
  } finally {
    unlinkSync(example);
    if (!dirExisted) rmSync(examplesDir, { recursive: true });
  }
}

// ---------------------------------------------------------------------------
// 2. The crease-edge test pair — a unit cube, once plain and once Draco-compressed.
// ---------------------------------------------------------------------------
// Every square face is split along one diagonal, so the extractor has 6 coplanar
// diagonals to drop and exactly 12 sharp edges to keep (§11).
const CUBE_POSITIONS: number[] = [
  -1, -1, -1,
  1, -1, -1,
  1, 1, -1,
  -1, 1, -1,
  -1, -1, 1,
  1, -1, 1,
  1, 1, 1,
  -1, 1, 1,
];
const CUBE_INDICES: number[] = [
  1, 2, 6, 1, 6, 5,
  0, 4, 7, 0, 7, 3,
  3, 7, 6, 3, 6, 2,
  0, 1, 5, 0, 5, 4,
  4, 5, 6, 4, 6, 7,
  0, 2, 1, 0, 3, 2,
];

function buildCubeGltf(dir: string): void {
  const positionBytes = Buffer.from(Float32Array.from(CUBE_POSITIONS).buffer);
  const indexBytes = Buffer.from(Uint16Array.from(CUBE_INDICES).buffer);
  const buffer = Buffer.concat([positionBytes, indexBytes]);
  writeFileSync(join(dir, 'box.bin'), buffer);
  const gltf = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0], name: 'Box' }],
    nodes: [{ mesh: 0, name: 'Box' }],
    meshes: [{ name: 'Box', primitives: [{ attributes: { POSITION: 0 }, indices: 1, mode: 4 }] }],
    buffers: [{ byteLength: buffer.length, byteOffset: 0, uri: 'box.bin' }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: positionBytes.length },
      { buffer: 0, byteOffset: positionBytes.length, byteLength: indexBytes.length },
    ],
    accessors: [
      {
        bufferView: 0,
        byteOffset: 0,
        byteStride: 0,
        componentCount: 3,
        componentNormalized: false,
        componentType: 5126,
        count: CUBE_POSITIONS.length / 3,
        max: [1, 1, 1],
        min: [-1, -1, -1],
        type: 'VEC3',
      },
      {
        bufferView: 1,
        byteOffset: 0,
        byteStride: 0,
        componentCount: 1,
        componentNormalized: false,
        componentType: 5123,
        count: CUBE_INDICES.length,
        type: 'SCALAR',
      },
    ],
  };
  writeFileSync(join(dir, 'box.gltf'), JSON.stringify(gltf, null, 2));
}

async function generateCubeFixtures(): Promise<void> {
  const stage = mkdtempSync(join(tmpdir(), 'box-fixture-'));
  try {
    buildCubeGltf(stage);
    const source = readFileSync(join(stage, 'box.gltf'), 'utf8');
    // Each pipeline call mutates the object it is handed, so every stage gets a fresh parse.
    const plain = await gltfPipeline.gltfToGlb(JSON.parse(source), { resourceDirectory: stage });
    writeFileSync(join(outDir, 'box.glb'), plain.glb);
    const draco = await gltfPipeline.processGltf(JSON.parse(source), { resourceDirectory: stage, dracoOptions: { compressionLevel: 7 } });
    const packed = await gltfPipeline.gltfToGlb(draco.gltf, { resourceDirectory: stage });
    writeFileSync(join(outDir, 'box_draco.glb'), packed.glb);
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

mkdirSync(outDir, { recursive: true });
await generateCaptures();
await generateCubeFixtures();
console.log(`fixtures written to ${relative(ROOT, outDir) || '.'}`);
