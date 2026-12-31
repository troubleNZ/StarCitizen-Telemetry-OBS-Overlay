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
import path from 'node:path';
import { createLogger, registerSecret } from '../src/logger.ts';
import { readConfig } from '../src/config.ts';
import { readCatalogue, type Catalogue } from '../src/catalogue.ts';
import { readSchema, type SchemaModel } from '../src/schema.ts';
import { DbWriter, dbOptions as optionsFor, type DbOptions } from '../src/db.ts';

const log = createLogger('prune');

function options(config: ReturnType<typeof readConfig>, pruneDays: number): DbOptions {
  return { ...optionsFor(config), pruneDays };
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

interface PruneTarget {
  table: string;
  where: string;
}

/* Foreign-key-safe deletion order: log children before log_session, then telemetry rows. */
const TARGETS: PruneTarget[] = [
  { table: 'log_damage', where: 'at < ?' },
  { table: 'log_record', where: 'at < ?' },
  { table: 'log_session', where: 'ended_at IS NOT NULL AND ended_at < ?' },
  { table: 'snapshot', where: 'ts_ms < ?' },
  { table: 'event', where: 'ts_ms < ?' },
];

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
  if (config.dbDriver === 'mariadb' && config.dbUser === '') {
    log.error('DB_USER is not set. Run `npm run db-init` once, then paste what it printed into .env.');
    process.exitCode = 1;
    return;
  }

  const loaded = load();
  const cutoff = Date.now() - days * 86_400_000;
  log.info(`Driver: ${config.dbDriver}; retention window: ${days} days, i.e. everything older than ${new Date(cutoff).toISOString()}`);

  // Pass one: read the counts with pruning switched off.
  const before = new DbWriter(loaded.catalogue, options(config, 0), log.child('before'), loaded.model);
  try {
    await before.open();
  } catch (error) {
    log.error(`Cannot open the ${config.dbDriver} database: ${messageOf(error)}`);
    process.exitCode = 1;
    return;
  }
  if (!before.canWrite) {
    log.error(`Database schema does not match; nothing pruned. ${before.detail.note}`);
    if (before.detail.migrate !== null) log.info(`Fix: ${before.detail.migrate}`);
    await before.close();
    process.exitCode = 2;
    return;
  }
  const counts: Record<string, number> = {};
  for (const target of TARGETS) {
    try {
      const rows = await before.queryRows(`SELECT COUNT(*) AS n FROM ${target.table} WHERE ${target.where}`, [cutoff]);
      counts[target.table] = countOf(rows);
      log.info(`${target.table}: ${counts[target.table]} rows older than the window`);
    } catch (error) {
      log.warn(`${target.table}: unreadable (${messageOf(error)})`);
      counts[target.table] = -1;
    }
  }
  await before.close();

  const total = TARGETS.reduce((sum, target) => sum + Math.max(0, counts[target.table] ?? 0), 0);
  if (total === 0) {
    log.info('Nothing is outside the window — the archive is already inside retention.');
    return;
  }
  if (dryRun) {
    log.info(`Dry run: ${TARGETS.map((target) => `${counts[target.table]} ${target.table}`).join(', ')} would be deleted. Re-run without --dry-run to do it.`);
    return;
  }

  // Pass two: the writer that prunes. `open()` runs the same DELETE the app runs on boot.
  const after = new DbWriter(loaded.catalogue, options(config, days), log.child('after'), loaded.model);
  try {
    await after.open();
  } catch (error) {
    log.error(`Prune failed: ${messageOf(error)}`);
    process.exitCode = 1;
    return;
  }
  for (const target of TARGETS) {
    try {
      const rows = await after.queryRows(`SELECT COUNT(*) AS n FROM ${target.table} WHERE ${target.where}`, [cutoff]);
      const left = countOf(rows);
      log.info(`${target.table}: ${left} rows still older than the window (${Math.max(0, (counts[target.table] ?? 0) - left)} deleted)`);
    } catch (error) {
      log.warn(`${target.table}: unreadable after the pass (${messageOf(error)})`);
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
