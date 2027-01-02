// Player-run: an existing capture, re-labelled as another ship.
//
//   npm run fixtures:recast test/fixtures/ship.capture DRAK_CLIPPER "Drake Clipper" --manufacturer "Drake Interplanetary"
//   npm run fixtures:recast data/live.capture ANVIL_VANDUUL -- --out test/fixtures/
//
// Why this exists: a model is only ever drawn when the game's own stream names the class it stands
// for, and a capture is the record of a flight the player actually flew. Recasting one changes the
// name the frames carry and nothing else — the geometry the model came from is a separate artifact
// (`scripts/models-fetch.ts` then `scripts/models-import.ts`), and the two are joined by the name,
// exactly as the wall joins them. It is a debugging tool, not a lie: the output is a new file, the
// fixtures the tests read are never touched, and the class must exist in `data/models/index.json`
// or the script says so instead of inventing one.
//
// Run it against a live capture from the game PC, which is the only machine that has those.
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { readCapture, writeCapture, frameCodec, loadTelemetrySchema } from '../src/ingest.ts';
import type { FrameCodec, TelemetrySchema } from '../src/ingest.ts';
import { classKey, modelsDir, readIndex } from '../src/models.ts';
import type { ModelIndex } from '../src/models.ts';
import { readConfig } from '../src/config.ts';
import { createLogger } from '../src/logger.ts';

const log = createLogger('recast');

const ROOT = resolve('.');

function argFlag(name: string, fallback: string): string {
  const argv = process.argv;
  const at = argv.indexOf(name);
  return at >= 0 && at + 1 < argv.length ? argv[at + 1] : fallback;
}

const positional: string[] = [];
for (let at = 2; at < process.argv.length; at += 1) {
  const arg = process.argv[at];
  if (arg.startsWith('--')) {
    at += 1;
    continue;
  }
  positional.push(arg);
}

async function main(): Promise<void> {
  const source = positional[0];
  const cls = positional[1];
  if (source === undefined || cls === undefined) {
    console.error('usage: npm run fixtures:recast <in.capture> <VEH_CLASS> ["<veh name>"] [--manufacturer <name>] [--out <file or dir>]');
    process.exitCode = 1;
    return;
  }

  const config = readConfig();
  const index: ModelIndex = readIndex(`${modelsDir(config.dataDir)}/index.json`) ?? { fetchedAt: 0, ships: {} };
  const wanted = classKey(cls);
  const listed = Object.keys(index.ships).find((key) => classKey(key) === wanted);
  if (Object.keys(index.ships).length > 0 && listed === undefined) {
    log.warn(`${cls} is not in the model index, so nothing is cached for it: the recaptured frames will name a ship the wall has no model for. That is a valid experiment, and the card will draw nothing for it.`);
  } else if (listed !== undefined) {
    log.info(`the index calls this class: ${listed} (${index.ships[listed]})`);
  }

  const outArg = argFlag('--out', '');
  const out = outArg === ''
    ? `${source.replace(/\.capture$/, '')}.recast.capture`
    : outArg.endsWith('.capture') || outArg.includes('/') && !outArg.endsWith('/')
      ? resolve(outArg)
      : join(resolve(outArg), source.replace(/.*[\\/]/, '').replace(/\.capture$/, '.recast.capture'));

  const manufacturer = argFlag('--manufacturer', '');

  const schema: TelemetrySchema = loadTelemetrySchema(`${ROOT}/vendor/protos`);
  const codec: FrameCodec = frameCodec(schema);

  const records = readCapture(resolve(source));
  const rewritten: Buffer[] = [];
  let named = 0;
  for (const record of records) {
    const frame = codec.decode(record) as Record<string, unknown>;
    const vehicle = frame.vehicle;
    const state = typeof vehicle === 'object' && vehicle !== null
      ? (vehicle as Record<string, unknown>).state
      : undefined;
    if (typeof state === 'object' && state !== null) {
      const recordState = state as Record<string, unknown>;
      /* proto-loader gives the decoded frame camelCase names; the nested vehicle.state is where
         the ship identity actually lives (there is no top-level veh_class field on the frame). */
      recordState.className = cls;
      if (positional[2] !== undefined) recordState.name = positional[2];
      if (manufacturer !== '') recordState.manufacturer = manufacturer;
      named += 1;
    }
    rewritten.push(codec.encode(frame));
  }
  if (named === 0) {
    log.warn(`no frame carried vehicle.state.className, so the recast is the input unchanged`);
  }
  writeFileSync(out, writeCapture(rewritten));
  log.info(`${records.length} frames of ${source} now name ${cls} (${named} of them) -> ${out}`);
}

main().catch((error) => {
  log.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
