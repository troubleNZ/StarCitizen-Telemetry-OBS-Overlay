// Opt-in: connect to the configured database (SQLite or MariaDB) and print what it finds.
//
//   npm run db-probe
//
// This is the only thing in the project that logs into a real database, and the player runs it by
// hand (§14.5): `npm test` never touches MariaDB, and the SQLite tests use temporary files. The
// player runs this by hand even with `DB_ENABLED=false` in dev, because probing is exactly what a
// player wants when the app says the tables drifted.
//
// It reads. It never creates, changes, or deletes anything — the one exception is the `meta` pin,
// which `DbWriter.open()` inserts when the table is empty, and which is the same write the app makes
// on its first boot. Nothing here prints the password: the logger has it registered as a secret.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createLogger, registerSecret } from '../src/logger.ts';
import { readConfig } from '../src/config.ts';
import { readCatalogue, type Catalogue } from '../src/catalogue.ts';
import { readSchema, type SchemaModel } from '../src/schema.ts';
import {
  DbWriter,
  dbColumns,
  dbOptions as optionsFor,
  dbSqlBlock,
  DB_PROTO_TAG,
  DB_SCHEMA_TAG,
  DB_SCHEMA_VERSION,
  requiredTables,
  type DbOptions,
  type DbDrift,
} from '../src/db.ts';

const log = createLogger('probe');

/** The same three reads the app boots with, so the probe reports what the app would have seen. */
function load(): { catalogue: Catalogue; model: SchemaModel } {
  const root = path.resolve(import.meta.dirname, '..');
  const catalogue = readCatalogue(readFileSync(`${root}/vendor/field-catalog/fields.toml`, 'utf8'));
  const model: SchemaModel = readSchema(`${root}/vendor/protos/sc/game/telemetry/v1`);
  return { catalogue, model };
}

function options(config: ReturnType<typeof readConfig>): DbOptions {
  return optionsFor(config);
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

  if (config.dbDriver === 'mariadb' && config.dbUser === '') {
    log.error('DB_USER is not set. Run `npm run db-init` once, then paste what it printed into .env.');
    process.exitCode = 1;
    return;
  }

  const loaded = load();
  const expected = dbColumns(loaded.catalogue);
  log.info(`Driver: ${config.dbDriver}${config.dbDriver === 'sqlite' ? ` (${config.dbSqlitePath})` : ` (${config.dbUser}@${config.dbHost}:${config.dbPort}/${config.dbName})`}`);
  log.info(`Expecting ${expected.length} snapshot columns and schema version ${DB_SCHEMA_VERSION} at proto_tag ${DB_PROTO_TAG} (${DB_SCHEMA_TAG})`);

  const writer = new DbWriter(loaded.catalogue, options(config), log.child('db'), loaded.model);
  let drift: DbDrift;
  try {
    drift = await writer.open();
  } catch (error) {
    log.error(`Cannot open the ${config.dbDriver} database: ${messageOf(error)}`);
    log.info('Nothing here creates anything: `npm run db-init` is the setup for both drivers.');
    process.exitCode = 1;
    return;
  }

  log.info(`Drift: ${drift.ok ? 'the live tables match the generated list' : 'MISMATCH'}`);
  if (drift.missing.length > 0) log.warn(`Missing tables/columns: ${drift.missing.join(' ')}`);
  if (drift.wrongType.length > 0) log.warn(`Wrong type: ${drift.wrongType.join(' ')}`);
  if (drift.extra.length > 0) log.warn(`Extra columns: ${drift.extra.join(' ')}`);
  if (drift.note !== '' && drift.note !== 'not opened') log.info(`Note: ${drift.note}`);
  if (writer.detail.migrate !== null) log.info(`Fix: ${writer.detail.migrate}`);
  log.info(`Live schema version: ${writer.detail.schemaVersion ?? 'unreadable'}; writes would be ${writer.canWrite ? 'ON' : 'OFF'} at ${config.dbSampleMs} ms per sample.`);

  for (const table of requiredTables()) {
    try {
      const rows = await writer.queryRows(`SELECT COUNT(*) AS n FROM ${table}`, []);
      log.info(`${table}: ${countOf(rows)} rows`);
    } catch (error) {
      log.warn(`${table}: unreadable (${messageOf(error)})`);
    }
  }

  try {
    const recent = await writer.sessions(5);
    if (recent.length === 0) {
      log.info('No sessions yet — the first connected run opens one.');
    }
    for (const row of recent) {
      log.info(`Session ${row.id}: ${row.startedAt} for ${Math.round((row.durationS ?? 0))} s, ${row.shipName ?? 'unnamed'}`);
    }
  } catch (error) {
    log.warn(`Sessions unreadable (${messageOf(error)})`);
  }

  // The generated block is what the committed SQL came from; printing it lets a player diff a live
  // table against it without re-reading the whole file.
  const block = dbSqlBlock(loaded.catalogue);
  log.info(`Generated snapshot block: ${block.split('\n').length} lines, ${expected.length} columns (deploy/db-init.sql must match — see npm run db-columns)`);

  try {
    await writer.close();
  } catch (error) {
    log.warn(`Close failed: ${messageOf(error)}`);
  }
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
