// Player-run: a live telemetry capture -> what the ship card would actually do with it.
//
//   npm run models:check data/live.capture
//   npm run models:check                     # the committed fixtures instead
//
// The ship card draws a model only when two facts line up, and only a capture from the game PC can
// check the first one: the `veh_class` the game sent for this ship, and the edge list sitting in
// `data/models/` under that name. This script reads a real capture through the same codec, snapshot
// reader and name normalisation the wall uses, then says which of the two facts failed. It changes
// nothing and downloads nothing — fetching a hologram is `scripts/models-fetch.ts`, turning one into
// an edge list is `scripts/models-import.ts`, and the two run in that order before this one can say
// yes.
//
// The on-foot figure is checked the same way: the game's own stream has to say this is a pilot, and
// the figure has to have been imported under `PILOT`. A mock capture can never stand in for either
// claim, which is why this script reads a file rather than the fixtures by default.
import { readFileSync, readdirSync } from 'node:fs';
import { resolve, basename } from 'node:path';
import { createLogger } from '../src/logger.ts';
import { readConfig } from '../src/config.ts';
import { classKey, modelsDir, readIndex, type ModelIndex, MODEL_INDEX_NAME } from '../src/models.ts';
import { parseHull } from '../src/ship.ts';
import { HOLO_LINE_STRIDE } from '../src/holo.ts';
import type { Hull } from '../src/ship.ts';
import { readCapture, frameCodec, loadTelemetrySchema } from '../src/ingest.ts';
import type { FrameCodec, TelemetrySchema } from '../src/ingest.ts';
import { createSnapshotReader } from '../src/snapshot.ts';
import type { Snapshot } from '../src/snapshot.ts';
import { readCatalogue, type Catalogue } from '../src/catalogue.ts';
import { readSchema, type SchemaModel } from '../src/schema.ts';

const log = createLogger('check');

/** A snapshot read from a capture exactly as the bridge reads a live frame. */
async function firstSnapshot(file: string): Promise<Snapshot> {
  const root = resolve('.');
  const model: SchemaModel = readSchema(`${root}/vendor/protos/sc/game/telemetry/v1`);
  const catalogue: Catalogue = readCatalogue(readFileSync(`${root}/vendor/field-catalog/fields.toml`, 'utf8'));
  const reader = createSnapshotReader(model, catalogue);
  const schema: TelemetrySchema = loadTelemetrySchema(`${root}/vendor/protos`);
  const codec: FrameCodec = frameCodec(schema);
  for (const record of readCapture(file)) {
    const frame: unknown = codec.decode(record);
    return reader.read(frame, Date.now());
  }
  throw new Error(`${file} has no frames`);
}

/** Every cached edge list, keyed as the wall keys it, with the capture each one came from. */
async function cachedHulls(dir: string): Promise<Record<string, { segments: number; lines: number; capture: string }>> {
  const out: Record<string, { segments: number; lines: number; capture: string }> = {};
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return out;
  }
  for (const name of names) {
    if (!name.endsWith('.json') || name === MODEL_INDEX_NAME) continue;
    const text = readFileSync(`${dir}/${name}`, 'utf8');
    const hull: Hull = parseHull(text);
    let capture = 'no capture recorded';
    try {
      const parsed = JSON.parse(text) as Record<string, unknown>;
      const source = parsed.source as Record<string, unknown> | undefined;
      if (source !== undefined && typeof source.capture === 'string') capture = source.capture;
    } catch {
      // The `source` block is optional; the edge list is still usable without it.
    }
    out[classKey(hull.cls)] = {
      segments: Math.floor(hull.segments.length / 6),
      lines: Math.floor((hull.lines?.length ?? 0) / HOLO_LINE_STRIDE),
      capture,
    };
  }
  return out;
}

async function report(file: string, dir: string): Promise<void> {
  const snapshot = await firstSnapshot(file);
  const cls = snapshot.values.veh_class;
  const name = snapshot.values.veh_name;
  const maker = snapshot.values.manufacturer;
  log.info(`${basename(file)} says: veh_class=${cls ?? 'nothing'} veh_name=${name ?? 'nothing'} maker=${maker ?? 'nothing'}`);
  const hulls = await cachedHulls(dir);
  const keys = Object.keys(hulls).sort();
  log.info(`the cache holds ${keys.length} hull: ${keys.map((key) => `${key} (${hulls[key].lines} lines, ${hulls[key].segments} segments from ${hulls[key].capture})`).join(', ') || 'none'}`);
  if (typeof cls !== 'string') {
    log.warn(`the frame named no class, so the card draws nothing for this ship — that is honest, not broken`);
  } else {
    const found = hulls[classKey(cls)];
    if (found === undefined) {
      const index: ModelIndex = readIndex(`${dir}/${MODEL_INDEX_NAME}`) ?? { fetchedAt: 0, ships: {} };
      const listed = Object.keys(index.ships).find((key) => classKey(key) === classKey(cls));
      const called = listed === undefined ? classKey(cls) : `${listed} (${index.ships[listed]})`;
      log.warn(`nothing cached for ${classKey(cls)}: \`npm run models-fetch ${called}\` then \`npm run models:import data/models/glb/<that .glb> ${cls}\` would put a hologram here`);
    } else {
      log.info(`${cls} has a model: ${found.lines} lines (${found.segments} fallback segments) from ${found.capture} — the card names that file and draws it`);
    }
  }
  const figure = hulls[classKey('PILOT')];
  if (figure === undefined) {
    log.warn(`no pilot figure imported: an on-foot card names the actor and draws nothing. \`npm run models:import data/models/glb/pilot.glb PILOT\` would import one.`);
  } else {
    log.info(`the on-foot figure: ${figure.lines} lines from ${figure.capture}`);
  }
}

async function main(): Promise<void> {
  const config = readConfig();
  const dir = modelsDir(config.dataDir);
  const args = process.argv.slice(2);
  if (args.length === 0) {
    const root = resolve('.');
    for (const name of ['ship', 'foot', 'menu']) await report(`${root}/test/fixtures/${name}.capture`, dir);
    return;
  }
  for (const arg of args) {
    try {
      await report(arg, dir);
    } catch (error) {
      log.warn(`${arg}: ${error instanceof Error ? error.message : String(error)}`);
      process.exitCode = 1;
    }
  }
}

main().catch((error) => {
  log.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
