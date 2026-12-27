// Opt-in: connect to the real MariaDB and print what it finds.
//
//   npm run db-probe
//
// This is the only thing in the project that logs into the real database, and the player runs it by
// hand (§14.5): `npm test` never touches it, and `DB_ENABLED=false` in dev does not stop this script
// from working, because probing is exactly what a player wants when the app says the tables drifted.
//
// It reads. It never creates, changes, or deletes anything — the one exception is the `meta` pin,
// which `DbWriter.open()` inserts when the table is empty, and which is the same write the app makes
// on its first boot. Nothing here prints the password: the logger has it registered as a secret.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createLogger, registerSecret } from '../src/logger.ts';
import { readConfig, type AppConfig } from '../src/config.ts';
import { readCatalogue, type Catalogue } from '../src/catalogue.ts';
import { readSchema, type SchemaModel } from '../src/schema.ts';
import { DbWriter, dbColumns, dbSqlBlock, DB_PROTO_TAG, DB_SCHEMA_TAG, type DbOptions, type DbDrift, type SessionRow } from '../src/db.ts';

const log = createLogger('probe');

/** The same three reads the app boots with, so the probe reports what the app would have seen. */
function load(): { catalogue: Catalogue; model: SchemaModel } {
  const root = path.resolve(import.meta.dirname, '..');
  const catalogue = readCatalogue(readFileSync(`${root}/vendor/field-catalog/fields.toml`, 'utf8'));
  const model: SchemaModel = readSchema(`${root}/vendor/protos/sc/game/telemetry/v1`);
  return { catalogue, model };
}

function options(config: AppConfig): DbOptions {
  return {
    host: config.dbHost,
    port: config.dbPort,
    name: config.dbName,
    user: config.dbUser,
    password: config.dbPassword,
    sampleMs: config.dbSampleMs,
    pruneDays: config.dbPruneDays,
  };
}

/** One number out of a `SELECT COUNT(*) …` row. */
function countOf(rows: Record<string, unknown>[]): number {
  if (rows.length === 0) return -1;
  const first = rows[0];
  for (const value of Object.values(first)) {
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

  if (config.dbPassword === '') {
    log.error('DB_PASSWORD is not set. Run `npm run db-init` once, then paste what it printed into .env.');
    process.exitCode = 1;
    return;
  }

  const loaded = load();
  const expected = dbColumns(loaded.catalogue);
  log.info(`Expecting ${expected.length} snapshot columns at proto_tag ${DB_PROTO_TAG} (${DB_SCHEMA_TAG})`);

  const writer = new DbWriter(expected, options(config), log.child('db'), loaded.model);
  let drift: DbDrift;
  try {
    drift = await writer.open();
  } catch (error) {
    log.error(`Cannot log in as ${config.dbUser} into ${config.dbName}: ${messageOf(error)}`);
    log.info('Nothing here creates anything: `npm run db-init` is the setup, run as the MariaDB root account.');
    process.exitCode = 1;
    return;
  }

  log.info(`Drift: ${drift.ok ? 'the live tables match the generated list' : 'MISMATCH'}`);
  if (drift.missing.length > 0) log.warn(`Missing columns: ${drift.missing.join(' ')}`);
  if (drift.wrongType.length > 0) log.warn(`Wrong type: ${drift.wrongType.join(' ')}`);
  if (drift.extra.length > 0) log.warn(`Extra columns: ${drift.extra.join(' ')}`);
  if (drift.note !== '' && drift.note !== 'not opened') log.info(`Note: ${drift.note}`);
  log.info(`Writes would be ${writer.canWrite ? 'ON' : 'OFF'} at ${config.dbSampleMs} ms per sample.`);

  for (const table of ['snapshot', 'session', 'event', 'meta']) {
    try {
      const rows = await writer.queryRows(`SELECT COUNT(*) FROM ${table}`, []);
      log.info(`${table}: ${countOf(rows)} rows`);
    } catch (error) {
      log.warn(`${table}: unreadable (${messageOf(error)})`);
    }
  }

  const recent = await writer.sessions(5);
  if (recent.length === 0) {
    log.info('No sessions yet — the first connected run opens one.');
  }
  for (const row of recent) {
    log.info(`Session ${row.id}: ${row.startedAt} for ${Math.round((row.durationS ?? 0))} s, ${row.shipName ?? 'unnamed'}`);
  }

  // The generated block is what the committed SQL came from; printing it lets a player diff a live
  // table against it without re-reading the whole file.
  const block = dbSqlBlock(loaded.catalogue);
  log.info(`Generated snapshot block: ${block.split('\n').length} lines, ${expected.length} columns (deploy/db-init.sql must match — see npm run db-columns)`);

  await writer.close();
  process.exitCode = drift.ok ? 0 : 2;
}

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

main().catch((error) => {
  log.error(messageOf(error));
  process.exitCode = 1;
});
