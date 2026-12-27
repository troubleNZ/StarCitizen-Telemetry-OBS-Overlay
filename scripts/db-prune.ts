// Explicit retention pass — delete rows older than DB_PRUNE_DAYS (§14.9).
//
//   npm run db-prune            # default DB_PRUNE_DAYS=90
//   npm run db-prune -- --dry-run  # say what would go, delete nothing
//   npm run db-prune 30         # a different window, for this run only
//
// Retention is a pass the player runs, never something done silently on every write: a delete that
// happened inside the write path would be invisible and irreversible. The pass is therefore reported
// as counts before and after, and `--dry-run` exists so the player can see the number first.
//
// Two connections on purpose: the first opens with pruning switched off so the counts can be read
// BEFORE anything is deleted, and the second is the one that actually prunes. One login could not
// answer "how much did that delete" without deleting it first.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createLogger, registerSecret } from '../src/logger.ts';
import { readConfig, type AppConfig } from '../src/config.ts';
import { readCatalogue, type Catalogue } from '../src/catalogue.ts';
import { readSchema, type SchemaModel } from '../src/schema.ts';
import { DbWriter, dbColumns, type DbOptions } from '../src/db.ts';

const log = createLogger('prune');

function options(config: AppConfig, pruneDays: number): DbOptions {
  return {
    host: config.dbHost,
    port: config.dbPort,
    name: config.dbName,
    user: config.dbUser,
    password: config.dbPassword,
    sampleMs: config.dbSampleMs,
    pruneDays,
  };
}

function load(): { catalogue: Catalogue; model: SchemaModel } {
  const root = path.resolve(import.meta.dirname, '..');
  const catalogue = readCatalogue(readFileSync(`${root}/vendor/field-catalog/fields.toml`, 'utf8'));
  const model: SchemaModel = readSchema(`${root}/vendor/protos/sc/game/telemetry/v1`);
  return { catalogue, model };
}

/** One number out of a `SELECT COUNT(*) …` row. */
function countOf(rows: Record<string, unknown>[]): number {
  if (rows.length === 0) return -1;
  for (const value of Object.values(rows[0])) {
    if (typeof value === 'number') return value;
  }
  return -1;
}

async function main(): Promise<void> {
  const config = readConfig();
  registerSecret(config.telemetryPassphrase);
  registerSecret(config.controlToken);
  registerSecret(config.overlayToken);
  registerSecret(config.bridgeToken);
  registerSecret(config.dbPassword);
  registerSecret(config.twitchClientSecret);

  const argv = process.argv.slice(2);
  const dryRun = argv.includes('--dry-run');
  const positional = argv.filter((value) => !value.startsWith('--'));
  const days = positional.length > 0 ? Number(positional[0]) : config.dbPruneDays;
  if (!Number.isInteger(days) || days < 0) {
    log.error(`DB_PRUNE_DAYS / the argument must be a whole number of days, got ${days}`);
    process.exitCode = 1;
    return;
  }
  if (days === 0) {
    log.info('Retention is off (0 days keeps everything). Nothing to do.');
    return;
  }
  if (config.dbPassword === '') {
    log.error('DB_PASSWORD is not set. Run `npm run db-init` once, then paste what it printed into .env.');
    process.exitCode = 1;
    return;
  }

  const loaded = load();
  const columns = dbColumns(loaded.catalogue);
  const cutoff = Date.now() - days * 86_400_000;
  log.info(`Retention window: ${days} days, i.e. everything older than ${new Date(cutoff).toISOString()}`);

  // Pass one: read the counts with pruning switched off.
  const before = new DbWriter(columns, options(config, 0), log.child('before'), loaded.model);
  try {
    await before.open();
  } catch (error) {
    log.error(`Cannot log in as ${config.dbUser} into ${config.dbName}: ${messageOf(error)}`);
    process.exitCode = 1;
    return;
  }
  const counts: Record<string, number> = {};
  for (const table of ['snapshot', 'event']) {
    try {
      const rows = await before.queryRows(`SELECT COUNT(*) FROM ${table} WHERE ts_ms < ?`, [cutoff]);
      counts[table] = countOf(rows);
      log.info(`${table}: ${counts[table]} rows older than the window`);
    } catch (error) {
      log.warn(`${table}: unreadable (${messageOf(error)})`);
      counts[table] = -1;
    }
  }
  await before.close();

  const total = counts.snapshot + counts.event;
  if (total === 0) {
    log.info('Nothing is outside the window — the archive is already inside retention.');
    return;
  }
  if (dryRun) {
    log.info(`Dry run: ${counts.snapshot} snapshot rows and ${counts.event} event rows would be deleted. Re-run without --dry-run to do it.`);
    return;
  }

  // Pass two: the writer that prunes. `open()` runs the same DELETE the app runs on boot.
  const after = new DbWriter(columns, options(config, days), log.child('after'), loaded.model);
  try {
    await after.open();
  } catch (error) {
    log.error(`Prune failed: ${messageOf(error)}`);
    process.exitCode = 1;
    return;
  }
  for (const table of ['snapshot', 'event']) {
    try {
      const rows = await after.queryRows(`SELECT COUNT(*) FROM ${table} WHERE ts_ms < ?`, [cutoff]);
      const left = countOf(rows);
      log.info(`${table}: ${left} rows still older than the window (${counts[table] - left} deleted)`);
    } catch (error) {
      log.warn(`${table}: unreadable after the pass (${messageOf(error)})`);
    }
  }
  await after.close();
}

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

main().catch((error) => {
  log.error(messageOf(error));
  process.exitCode = 1;
});
