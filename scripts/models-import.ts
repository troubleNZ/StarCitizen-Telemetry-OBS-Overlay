// Player-run: a .glb hologram capture -> the committed JSON hull in data/models.
//
//   npm run models:import data/models/glb/anvil-325a.glb ANVIL_325A
//   npm run models:import -- --all          # every cached capture, named by the model index
//
// §5 SHIP MODEL says the committed artifact is the JSON, never the GLB: the GLB stays in `data/`,
// which is gitignored, and only the quantised line lists are committed. The full-model line pass in
// `src/holo.ts` (adapted from StarScreen's MIT-licensed hololines.rs) reads every mesh, applies
// scene node transforms, culls hidden surfaces, chains and thins the lines to the 7000-line budget,
// and records each line's brightness, level of detail and 128-direction visibility mask. The old
// 720-segment silhouette is written beside it for renderers without `lines`. Nothing here talks to
// the network: `scripts/models-fetch.ts` is the only thing that downloads.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { createLogger } from '../src/logger.ts';
import { readConfig } from '../src/config.ts';
import { MODEL_INDEX_NAME, modelsDir, readIndex, writeHullFile } from '../src/models.ts';
import type { ModelIndex } from '../src/models.ts';
import { HOLO_LINE_STRIDE, HOLO_PILOT_FOLD_DEG, buildHoloLines } from '../src/holo.ts';
import type { Hull } from '../src/ship.ts';
import { INJURY_PARTS, type InjuryPart } from '../src/game-log.ts';
import { readTriangleMeshes } from '../src/glb.ts';

const log = createLogger('import');

function pilotPartOf(name: string): InjuryPart | null {
  const lower = name.toLowerCase();
  if (/arml|left[^a-z]*arm|arm[^a-z]*left/.test(lower)) return 'left_arm';
  if (/armr|right[^a-z]*arm|arm[^a-z]*right/.test(lower)) return 'right_arm';
  if (/legl|left[^a-z]*leg|leg[^a-z]*left/.test(lower)) return 'left_leg';
  if (/legr|right[^a-z]*leg|leg[^a-z]*right/.test(lower)) return 'right_leg';
  if (/head/.test(lower)) return 'head';
  if (/torso/.test(lower)) return 'torso';
  return null;
}

/**
 * The pilot model's named body meshes give exact 3D region anchors for the injury markers. The
 * node names (`body_armL`, `bones_head`, …) survive the scene walk, so each region's anchor is the
 * centre of its meshes mapped into the same -127..127 cube the line set uses.
 */
function pilotAnchors(meshes: Awaited<ReturnType<typeof readTriangleMeshes>>, bbox: [[number, number, number], [number, number, number]]): Record<string, number[]> {
  const bounds = new Map<InjuryPart, { min: number[]; max: number[] }>();
  for (const mesh of meshes) {
    const part = pilotPartOf(mesh.name);
    if (part === null) continue;
    let box = bounds.get(part);
    if (box === undefined) {
      box = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
      bounds.set(part, box);
    }
    for (let at = 0; at < mesh.positions.length; at += 3) {
      for (let axis = 0; axis < 3; axis += 1) {
        const value = mesh.positions[at + axis];
        if (value < box.min[axis]) box.min[axis] = value;
        if (value > box.max[axis]) box.max[axis] = value;
      }
    }
  }
  const [[minX, minY, minZ], [maxX, maxY, maxZ]] = bbox;
  const size = Math.max(maxX - minX, maxY - minY, maxZ - minZ);
  const center = [(minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2];
  const anchors: Record<string, number[]> = {};
  for (const part of INJURY_PARTS) {
    const box = bounds.get(part);
    if (box === undefined) continue;
    const point = [0, 1, 2].map((axis) => {
      const middle = (box.min[axis] + box.max[axis]) / 2;
      const quantised = Math.round(((middle - center[axis]) / size) * 254);
      return Math.max(-127, Math.min(127, quantised));
    });
    anchors[`injury_${part}`] = point;
  }
  return anchors;
}

/** A hull from a capture, named by the `veh_class` it stands in for. */
async function hullFor(file: string, cls: string, options: { budget: number; foldDeg: number; segmentBudget: number }): Promise<{ hull: Hull; stats: ReturnType<typeof buildHoloLines>['stats'] }> {
  const bytes = readFileSync(file);
  const meshes = await readTriangleMeshes(bytes);
  if (meshes.length === 0) throw new Error('the capture has no triangle meshes');
  const isPilot = cls.toUpperCase() === 'PILOT';
  const built = buildHoloLines(meshes, {
    ...options,
    // The pilot's smooth body surface has few 28° folds; the lower angle keeps its full mesh.
    foldDeg: isPilot ? Math.min(options.foldDeg, HOLO_PILOT_FOLD_DEG) : options.foldDeg,
  });
  if (built.lines.length === 0) {
    throw new Error('no hologram line survived the exposure and fold pass — the capture is a smooth shell');
  }
  return {
    hull: {
      cls,
      bbox: built.bbox,
      segments: built.segments,
      lines: built.lines,
      groups: [],
      anchors: isPilot ? pilotAnchors(meshes, built.bbox) : {},
      poses: {},
    },
    stats: built.stats,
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
      const started = Date.now();
      const { hull, stats } = await hullFor(target.file, target.cls, {
        budget: config.modelLinesBudget,
        foldDeg: config.modelLinesFoldDeg,
        segmentBudget: config.modelBudget,
      });
      const written = writeHullFile(hull, dir, {
        capture: target.file,
        bytes: String(statSync(target.file).size),
        at: String(Date.now()),
      });
      const segments = Math.floor(hull.segments.length / 6);
      const lines = Math.floor((hull.lines?.length ?? 0) / HOLO_LINE_STRIDE);
      log.info(
        `${target.cls}: ${lines} lines (${stats.byLevel.join('/')} by level, ${stats.triangles} triangles) and ${segments} fallback segments -> ${written} in ${((Date.now() - started) / 1000).toFixed(1)} s`,
      );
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
