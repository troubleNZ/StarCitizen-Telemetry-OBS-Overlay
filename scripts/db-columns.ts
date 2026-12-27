// Generates the committed deploy/db-init.sql from the vendored fields.toml.
//
// The promoted column list is generated, never hand-written (§14.7): one list feeds both the
// DB and the panel catalogue, and the boot drift check (§14.7) compares live `SHOW COLUMNS`
// against the same generator. Generation is pinned to the sc-5.0.4 tag and never re-run at
// runtime, so an upstream tag change is a numbered deploy/db-migrate-<n>.sql, not a rewrite
// of this file (§14.7).
//
//   node scripts/db-columns.ts            # print the generated SQL
//   node scripts/db-columns.ts --write    # write deploy/db-init.sql
//   node scripts/db-columns.ts --check    # exit 1 when the committed file has drifted
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DB_PROTO_TAG, DB_SCHEMA_TAG, dbColumns, dbSqlBlock } from '../src/db.ts';
import { readCatalogue } from '../src/catalogue.ts';

const ROOT = resolve('.');

/** The names the shipped SQL and `.env` must agree on (§14.3): the app never renames them. */
const DB_NAME = 'sc_telemetry';
const DB_USER = 'sc_telem';

/** Everything around the generated block: the account, the tables whose shape is fixed by §14.3. */
const PROLOGUE: string[] = [
  '-- deploy/db-init.sql — MariaDB 13.1.2. Run ONCE as the MariaDB root account; re-running is safe.',
  '--   npm run db-init            # from the project root; asks for the MariaDB root password',
  '-- No secret in this file: __DB_PASSWORD__ is substituted by scripts/db-init.sh, into a pipe.',
  '--',
  "-- MariaDB has NO database-owner concept (unlike PostgreSQL): 'admin of it' = ALL PRIVILEGES",
  '-- plus GRANT OPTION on this database only. The grantor recorded in mysql.db is root; the',
  "-- account gets nothing else — no SHOW DATABASES, no other database, no CREATE USER. The",
  '-- anonymous local account has only USAGE globally, which is why this must run as root.',
  '',
  '-- 1. The database. IF NOT EXISTS turns "already exists" into a Note (1007), not an error.',
  `CREATE DATABASE IF NOT EXISTS ${DB_NAME}`,
  '  CHARACTER SET utf8mb4',
  `  COMMENT '${DB_SCHEMA_TAG}: the player''s own telemetry, local only';`,
  '',
  '-- 2. The dedicated account. NO_AUTO_CREATE_USER is set on this box, so IDENTIFIED BY is mandatory.',
  '--    Two host patterns only: the machine itself, over socket and over TCP. LAN peers get no account,',
  '--    so a LAN peer cannot log in even though this box listens on 0.0.0.0:3306.',
  `CREATE USER IF NOT EXISTS '${DB_USER}'@'localhost' IDENTIFIED BY '__DB_PASSWORD__';`,
  `CREATE USER IF NOT EXISTS '${DB_USER}'@'127.0.0.1' IDENTIFIED BY '__DB_PASSWORD__';`,
  '',
  '-- 3. Admin of this database, and able to re-grant it to itself.',
  `GRANT ALL PRIVILEGES ON ${DB_NAME}.* TO '${DB_USER}'@'localhost' WITH GRANT OPTION;`,
  `GRANT ALL PRIVILEGES ON ${DB_NAME}.* TO '${DB_USER}'@'127.0.0.1' WITH GRANT OPTION;`,
  '',
  `USE ${DB_NAME};`,
  '',
  '-- 4. Schema pin — one row. Lets the app refuse to read a table set built against another',
  '--    telemetry release (the proto package is versioned: sc.game.telemetry.v1, tag sc-5.0.4).',
  'CREATE TABLE IF NOT EXISTS meta (',
  '  schema_tag  VARCHAR(32) NOT NULL,',
  '  proto_tag   VARCHAR(32) NOT NULL,',
  '  created_at  BIGINT  NOT NULL',
  ');',
  '',
  '-- 5. snapshot: 1 row / second. Promoted columns are the trendable set; `raw` is detail only.',
  '--    MariaDB\'s JSON type is a LONGTEXT alias validated on insert (3.6+); use LONGTEXT if a',
  '--    build rejects the spelling.',
  '-- >>> GENERATED BLOCK — do not hand-edit. Emitted by scripts/db-columns.ts from the vendored',
  `--     fields.toml at tag ${DB_PROTO_TAG}; the committed output is reviewed by eye. Column order`,
  '--     is deterministic (sorted by field id); each column\'s comment carries its source id,',
  '--     unit and thresholds. Growing this block is a numbered deploy/db-migrate-<n>.sql, never',
  '--     a regeneration.',
];

/** The tables that are not generated from the catalogue: their shape is fixed by §14.3. */
const FIXED_TABLES: string[] = [
  '-- 6. session: 1 row per connected run, aggregated at close, never per row.',
  'CREATE TABLE IF NOT EXISTS session (',
  '  id                 BIGINT NOT NULL AUTO_INCREMENT,',
  '  started_at         BIGINT NOT NULL,',
  '  ended_at           BIGINT NULL,',
  '  duration_s         DOUBLE NULL,',
  "  distance_travelled_m DOUBLE NULL COMMENT 'metres travelled, summed from position deltas',",
  '  qt_jumps           INT NULL,',
  '  qt_seconds         DOUBLE NULL,',
  '  credits_delta      BIGINT NULL,',
  '  deaths             INT NULL,',
  '  revives            INT NULL,',
  '  max_g              DOUBLE NULL,',
  '  max_speed_kmh      DOUBLE NULL,',
  '  min_hull           DOUBLE NULL,',
  '  end_hull           DOUBLE NULL,',
  "  ship_name          VARCHAR(64) NULL COMMENT 'the ship flown, for a chart label',",
  "  systems_visited    VARCHAR(255) NULL COMMENT 'comma-joined system display names',",
  '  PRIMARY KEY (id),',
  '  KEY idx_started (started_at)',
  ") COMMENT 'one row per connected run; aggregated at close, never per row';",
  '',
  '-- 7. event: 1 row per lifecycle event, so a chart can be annotated and deaths located.',
  "--    `actor` is the player''s own name/id only — never another player''s identity (§14.6).",
  'CREATE TABLE IF NOT EXISTS event (',
  '  ts_ms       BIGINT NOT NULL,',
  '  session_id  BIGINT NULL,',
  "  kind        VARCHAR(16) NULL COMMENT 'spawn, death, revive, seated, left_seat, downed',",
  "  actor       VARCHAR(64) NULL COMMENT 'the player''s own name only, never another player''s identity',",
  '  KEY idx_ts (ts_ms),',
  '  KEY idx_session (session_id)',
  ") COMMENT 'one row per telemetry event, so a chart can locate a death';",
  '',
  '-- 8. Verify. If these print empty, the grants did not land and the app must not write.',
  `SHOW GRANTS FOR '${DB_USER}'@'localhost';`,
  'SHOW COLUMNS OF snapshot;',
];

function main(): void {
  const catalogue = readCatalogue(readFileSync(join(ROOT, 'vendor', 'field-catalog', 'fields.toml'), 'utf8'));
  const sql = [
    ...PROLOGUE,
    dbSqlBlock(catalogue),
    '',
    ...FIXED_TABLES,
  ].join('\n') + '\n';

  const argv = process.argv;
  if (argv.includes('--write')) {
    writeFileSync(join(ROOT, 'deploy', 'db-init.sql'), sql);
    console.log(`wrote deploy/db-init.sql (${dbColumns(catalogue).length} snapshot columns)`);
    return;
  }
  if (argv.includes('--check')) {
    const committed = readFileSync(join(ROOT, 'deploy', 'db-init.sql'), 'utf8');
    if (committed !== sql) {
      console.error('deploy/db-init.sql has drifted from what the generator produces');
      process.exitCode = 1;
      return;
    }
    console.log('deploy/db-init.sql matches the generator');
    return;
  }
  process.stdout.write(sql);
}

main();
