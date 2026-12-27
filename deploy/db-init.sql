-- deploy/db-init.sql — MariaDB 13.1.2. Run ONCE as the MariaDB root account; re-running is safe.
--   npm run db-init            # from the project root; asks for the MariaDB root password
-- No secret in this file: __DB_PASSWORD__ is substituted by scripts/db-init.sh, into a pipe.
--
-- MariaDB has NO database-owner concept (unlike PostgreSQL): 'admin of it' = ALL PRIVILEGES
-- plus GRANT OPTION on this database only. The grantor recorded in mysql.db is root; the
-- account gets nothing else — no SHOW DATABASES, no other database, no CREATE USER. The
-- anonymous local account has only USAGE globally, which is why this must run as root.

-- 1. The database. IF NOT EXISTS turns "already exists" into a Note (1007), not an error.
CREATE DATABASE IF NOT EXISTS sc_telemetry
  CHARACTER SET utf8mb4
  COMMENT 'telemetry-overlay: the player''s own telemetry, local only';

-- 2. The dedicated account. NO_AUTO_CREATE_USER is set on this box, so IDENTIFIED BY is mandatory.
--    Two host patterns only: the machine itself, over socket and over TCP. LAN peers get no account,
--    so a LAN peer cannot log in even though this box listens on 0.0.0.0:3306.
CREATE USER IF NOT EXISTS 'sc_telem'@'localhost' IDENTIFIED BY '__DB_PASSWORD__';
CREATE USER IF NOT EXISTS 'sc_telem'@'127.0.0.1' IDENTIFIED BY '__DB_PASSWORD__';

-- 3. Admin of this database, and able to re-grant it to itself.
GRANT ALL PRIVILEGES ON sc_telemetry.* TO 'sc_telem'@'localhost' WITH GRANT OPTION;
GRANT ALL PRIVILEGES ON sc_telemetry.* TO 'sc_telem'@'127.0.0.1' WITH GRANT OPTION;

USE sc_telemetry;

-- 4. Schema pin — one row. Lets the app refuse to read a table set built against another
--    telemetry release (the proto package is versioned: sc.game.telemetry.v1, tag sc-5.0.4).
CREATE TABLE IF NOT EXISTS meta (
  schema_tag  VARCHAR(32) NOT NULL,
  proto_tag   VARCHAR(32) NOT NULL,
  created_at  BIGINT  NOT NULL
);

-- 5. snapshot: 1 row / second. Promoted columns are the trendable set; `raw` is detail only.
--    MariaDB's JSON type is a LONGTEXT alias validated on insert (3.6+); use LONGTEXT if a
--    build rejects the spelling.
-- >>> GENERATED BLOCK — do not hand-edit. Emitted by scripts/db-columns.ts from the vendored
--     fields.toml at tag sc-5.0.4; the committed output is reviewed by eye. Column order
--     is deterministic (sorted by field id); each column's comment carries its source id,
--     unit and thresholds. Growing this block is a numbered deploy/db-migrate-<n>.sql, never
--     a regeneration.
CREATE TABLE IF NOT EXISTS snapshot (
  session_id BIGINT NOT NULL COMMENT 'session row id; one connected run',
  ts_ms BIGINT NOT NULL COMMENT 'game clock UTC ms; the primary key',
  seq INT NOT NULL COMMENT 'header.sequence, 0 when the frame carried no header',
  mode ENUM('ship','foot','none') NULL DEFAULT 'none' COMMENT 'seat state at the sample',
  ambient_radiation DOUBLE NULL COMMENT 'id=ambient_radiation p=3 high=w0.3/d0.7/c1.5',
  alt DOUBLE NULL COMMENT 'id=alt unit=m p=0',
  body_temp DOUBLE NULL COMMENT 'id=body_temp unit=° p=1 low=w35.5/d35/c34 high=w38/d39/c40',
  boost_reserves DOUBLE NULL COMMENT 'id=boost_reserves p=2',
  crime_stat INT NULL COMMENT 'id=crime_stat',
  ext_temp DOUBLE NULL COMMENT 'id=ext_temp unit=°C p=1 low=w-20 high=w40',
  gravity DOUBLE NULL COMMENT 'id=gravity unit=G p=2',
  h2_fuel DOUBLE NULL COMMENT 'id=h2_fuel unit=% p=0 low=w50/d20',
  heart_rate DOUBLE NULL COMMENT 'id=heart_rate unit=BPM p=0',
  heading DOUBLE NULL COMMENT 'id=heading unit=° p=1',
  hull DOUBLE NULL COMMENT 'id=hull unit=% p=0',
  hunger DOUBLE NULL COMMENT 'id=hunger p=1',
  oxygen DOUBLE NULL COMMENT 'id=oxygen unit=% p=0 low=w50/d25/c10',
  packet_loss DOUBLE NULL COMMENT 'id=packet_loss unit=% p=1',
  ping DOUBLE NULL COMMENT 'id=ping unit=ms p=0',
  pressure DOUBLE NULL COMMENT 'id=pressure unit=hPa p=0',
  qt_dist DOUBLE NULL COMMENT 'id=qt_dist unit=m p=0',
  qt_eta DOUBLE NULL COMMENT 'id=qt_eta unit=s p=0',
  qt_fuel DOUBLE NULL COMMENT 'id=qt_fuel unit=% p=0 low=w50/d20',
  qt_state VARCHAR(16) NULL COMMENT 'id=qt_state',
  health DOUBLE NULL COMMENT 'id=health p=1 low=w50/d25/c10',
  shields DOUBLE NULL COMMENT 'id=shields unit=% p=0',
  speed_kmh DOUBLE NULL COMMENT 'id=speed unit=km/h p=1',
  thirst DOUBLE NULL COMMENT 'id=thirst p=1',
  uec BIGINT NULL COMMENT 'id=uec unit=aUEC',
  vsi DOUBLE NULL COMMENT 'id=vsi unit=m/s p=1',
  raw JSON NULL COMMENT 'full snapshot; detail views only, never filtered'
  PRIMARY KEY (ts_ms),
  KEY idx_session (session_id)
) COMMENT 'one row per second of gameplay; never written at stream rate';

-- 6. session: 1 row per connected run, aggregated at close, never per row.
CREATE TABLE IF NOT EXISTS session (
  id                 BIGINT NOT NULL AUTO_INCREMENT,
  started_at         BIGINT NOT NULL,
  ended_at           BIGINT NULL,
  duration_s         DOUBLE NULL,
  distance_travelled_m DOUBLE NULL COMMENT 'metres travelled, summed from position deltas',
  qt_jumps           INT NULL,
  qt_seconds         DOUBLE NULL,
  credits_delta      BIGINT NULL,
  deaths             INT NULL,
  revives            INT NULL,
  max_g              DOUBLE NULL,
  max_speed_kmh      DOUBLE NULL,
  min_hull           DOUBLE NULL,
  end_hull           DOUBLE NULL,
  ship_name          VARCHAR(64) NULL COMMENT 'the ship flown, for a chart label',
  systems_visited    VARCHAR(255) NULL COMMENT 'comma-joined system display names',
  PRIMARY KEY (id),
  KEY idx_started (started_at)
) COMMENT 'one row per connected run; aggregated at close, never per row';

-- 7. event: 1 row per lifecycle event, so a chart can be annotated and deaths located.
--    `actor` is the player''s own name/id only — never another player''s identity (§14.6).
CREATE TABLE IF NOT EXISTS event (
  ts_ms       BIGINT NOT NULL,
  session_id  BIGINT NULL,
  kind        VARCHAR(16) NULL COMMENT 'spawn, death, revive, seated, left_seat, downed',
  actor       VARCHAR(64) NULL COMMENT 'the player''s own name only, never another player''s identity',
  KEY idx_ts (ts_ms),
  KEY idx_session (session_id)
) COMMENT 'one row per telemetry event, so a chart can locate a death';

-- 8. Verify. If these print empty, the grants did not land and the app must not write.
SHOW GRANTS FOR 'sc_telem'@'localhost';
SHOW COLUMNS OF snapshot;
