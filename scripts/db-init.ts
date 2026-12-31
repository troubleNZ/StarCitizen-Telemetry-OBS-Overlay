// One-time database setup dispatcher for both drivers.
//
//   npm run db-init
//
// SQLite (the fresh default): creates data/telemetry.db privately, applies the generated schema and
// sets WAL/foreign_keys — no admin rights, service, password or shell needed.
// MariaDB (existing configs): keeps the privileged scripts/db-init.sh path on POSIX. On Windows
// there is no sh, so this prints the exact manual instruction instead of pretending it ran.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createLogger, registerSecret } from '../src/logger.ts';
import { readConfig } from '../src/config.ts';
import { readCatalogue } from '../src/catalogue.ts';
import { dbSqliteInitSql, DB_SCHEMA_VERSION } from '../src/db-schema.ts';
import { initSqliteDatabase } from '../src/db-store.ts';

const log = createLogger('db-init');
const ROOT = path.resolve(import.meta.dirname, '..');

function main(): void {
  const config = readConfig();
  registerSecret(config.dbPassword);
  registerSecret(config.telemetryPassphrase);
  registerSecret(config.controlToken);
  registerSecret(config.overlayToken);
  registerSecret(config.bridgeToken);
  registerSecret(config.twitchClientSecret);

  if (config.dbDriver === 'sqlite') {
    const catalogue = readCatalogue(readFileSync(path.join(ROOT, 'vendor', 'field-catalog', 'fields.toml'), 'utf8'));
    initSqliteDatabase(config.dbSqlitePath, dbSqliteInitSql(catalogue));
    log.info(`SQLite database ready at ${config.dbSqlitePath} (schema version ${DB_SCHEMA_VERSION}).`);
    log.info('Set DB_ENABLED=true in .env to write snapshots and the game-log archive. No DB_USER or DB_PASSWORD is needed for SQLite.');
    return;
  }

  if (process.platform === 'win32') {
    log.error('MariaDB init on Windows cannot run scripts/db-init.sh (there is no sh).');
    log.error('Run deploy/db-init.sql once as the MariaDB root account with the mariadb client, substituting __DB_PASSWORD__ with a password through a pipe (never argv), then paste DB_USER=sc_telem and DB_PASSWORD=<that password> into .env.');
    log.error('Alternatively set DB_DRIVER=sqlite (and remove the legacy DB_* keys) and run npm run db-init again — SQLite needs no service or account.');
    process.exitCode = 1;
    return;
  }

  const result = spawnSync('sh', [path.join(ROOT, 'scripts', 'db-init.sh')], {
    cwd: ROOT,
    stdio: 'inherit',
  });
  if (result.error !== undefined) {
    log.error(`MariaDB init could not start scripts/db-init.sh: ${result.error.message}`);
    process.exitCode = 1;
    return;
  }
  if (result.status !== 0) {
    process.exitCode = result.status ?? 1;
    return;
  }
  log.info(`MariaDB schema version ${DB_SCHEMA_VERSION} initialized by scripts/db-init.sh.`);
}

try {
  main();
} catch (error) {
  log.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
