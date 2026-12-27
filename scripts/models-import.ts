// Player-run: a .glb hologram capture -> the committed JSON edge list in data/models.
//
//   npm run models:import data/models/glb/anvil-325a.glb ANVIL_325A
//   npm run models:import -- --all          # every cached capture, named by the model index
//
// §5 SHIP MODEL says the committed artifact is the JSON edge list, never the GLB: the GLB stays in
// `data/`, which is gitignored, and only the quantised segments are committed. So this script is the
// whole import step — read the capture, find the crease edges, quantise, write. Nothing here talks to
// the network: `scripts/models-fetch.ts` is the only thing that downloads, and it is a separate,
// deliberate decision.
//
// The budget and the crease angle are the shipped knobs (`MODEL_BUDGET`, `MODEL_CREASE_DEG`), read
// from `.env` so an import and a render agree on what "the same hull" means.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createLogger } from '../src/logger.ts';
import { readConfig } from '../src/config.ts';
import { MODEL_INDEX_NAME, modelsDir, readIndex, writeHullFile } from '../src/models.ts';
import type { ModelIndex } from '../src/models.ts';
import { extractEdges, quantiseSegments } from '../src/ship.ts';
import type { Hull } from '../src/ship.ts';
import { readTriangleMeshes } from '../src/glb.ts';

const log = createLogger('import');

/** Every crease edge of every mesh in a capture, as float segments in the capture's own metres. */
async function edgesOf(bytes: Buffer, budget: number, creaseDeg: number): Promise<number[]> {
  const meshes = await readTriangleMeshes(bytes);
  if (meshes.length === 0) throw new Error('the capture has no triangle meshes');
  const flat: number[] = [];
  let used = 0;
  let skipped = 0;
  for (const mesh of meshes) {
    if (used >= budget) break;
    const found = extractEdges(mesh.positions, mesh.indices, budget - used, creaseDeg);
    for (const value of found.segments) flat.push(value);
    used += Math.floor(found.segments.length / 6);
    skipped += found.degenerate;
  }
  if (skipped > 0) log.info(`skipped ${skipped} zero-area faces while reading the capture`);
  if (flat.length === 0) {
    throw new Error(`no edge clears the ${creaseDeg}° crease angle — the capture is a smooth shell`);
  }
  return flat;
}

/** A hull from a capture, named by the `veh_class` it stands in for. */
async function hullFor(file: string, cls: string, budget: number, creaseDeg: number): Promise<Hull> {
  const bytes = readFileSync(file);
  const segments = await edgesOf(bytes, budget, creaseDeg);
  const quantised = quantiseSegments(segments);
  return {
    cls,
    bbox: quantised.bbox,
    segments: quantised.segments,
    groups: [],
    anchors: {},
    poses: {},
  };
}

/** The captures sitting in the cache, and the class each one is: the index maps slug -> scIdentifier. */
async function cachedCaptures(dir: string): Promise<Array<{ file: string; cls: string }>> {
  const glbDir = `${dir}/glb`;
  let names: string[];
  try {
    names = readdirSync(glbDir);
  } catch {
    return [];
  }
  const index: ModelIndex = readIndex(`${dir}/${MODEL_INDEX_NAME}`) ?? { fetchedAt: 0, ships: {} };
  const bySlug: Record<string, string> = {};
  for (const [cls, slug] of Object.entries(index.ships)) bySlug[slug] = cls;
  const out: Array<{ file: string; cls: string }> = [];
  for (const name of names) {
    if (!name.endsWith('.glb')) continue;
    const slug = name.slice(0, name.length - 4);
    const cls = bySlug[slug] ?? slug.toUpperCase();
    out.push({ file: `${glbDir}/${name}`, cls });
  }
  return out;
}

async function main(): Promise<void> {
  const config = readConfig();
  const dir = modelsDir(config.dataDir);
  const budget = config.modelBudget;
  const creaseDeg = config.modelCreaseDeg;

  const argv = process.argv.slice(2);
  if (argv.length === 0) {
    console.error(`usage: npm run models:import <capture.glb> <VEH_CLASS> | --all`);
    process.exitCode = 1;
    return;
  }

  const targets: Array<{ file: string; cls: string }> = [];
  if (argv[0] === '--all') {
    for (const found of await cachedCaptures(dir)) targets.push(found);
    if (targets.length === 0) {
      log.info(`Nothing cached under ${dir}/glb — run \`npm run models:fetch\` first.`);
      return;
    }
  } else {
    const file = argv[0];
    const cls = argv[1] ?? path.basename(file).replace(/\.glb$/, '').toUpperCase();
    targets.push({ file, cls });
  }

  for (const target of targets) {
    try {
      const hull = await hullFor(target.file, target.cls, budget, creaseDeg);
      const written = writeHullFile(hull, dir, {
        capture: target.file,
        bytes: String(statSync(target.file).size),
        at: String(Date.now()),
      });
      const segments = Math.floor(hull.segments.length / 6);
      log.info(`${target.cls}: ${segments} of ${budget} segments -> ${written}`);
    } catch (error) {
      log.warn(`${target.file} did not import: ${messageOf(error)}`);
      process.exitCode = 1;
    }
  }
}

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

main().catch((error) => {
  log.error(messageOf(error));
  process.exitCode = 1;
});
