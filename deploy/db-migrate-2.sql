-- deploy/db-migrate-2.sql
-- Migrates an existing schema version 1 database to version 2: adds meta.schema_version
-- and the game-log archive tables (log_session, log_record, log_damage). The app never runs
-- this automatically; the player applies it once. Fresh installs use the init file instead.

ALTER TABLE meta ADD COLUMN IF NOT EXISTS schema_version INT NOT NULL DEFAULT 2;
UPDATE meta SET schema_version = 2;

CREATE TABLE IF NOT EXISTS log_session (
  id VARCHAR(96) NOT NULL,
  started_at BIGINT NOT NULL,
  ended_at BIGINT NULL,
  origin VARCHAR(32) NULL,
  branch VARCHAR(64) NULL,
  record_count INT NOT NULL DEFAULT 0,
  damage_count INT NOT NULL DEFAULT 0,
  total_records INT NOT NULL DEFAULT 0,
  PRIMARY KEY (id),
  KEY idx_log_session_started (started_at)
) COMMENT 'one row per archived game-log session; no local full paths are stored';

CREATE TABLE IF NOT EXISTS log_record (
  id BIGINT NOT NULL AUTO_INCREMENT,
  session_id VARCHAR(96) NOT NULL,
  sequence INT NOT NULL,
  at BIGINT NOT NULL,
  kind VARCHAR(32) NOT NULL,
  label VARCHAR(255) NULL,
  text TEXT NULL,
  source VARCHAR(32) NULL,
  mission VARCHAR(64) NULL,
  contract VARCHAR(64) NULL,
  objective VARCHAR(80) NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_log_record_session_seq (session_id, sequence),
  KEY idx_log_record_at (at),
  KEY idx_log_record_kind (kind),
  KEY idx_log_record_mission (mission),
  KEY idx_log_record_contract (contract),
  KEY idx_log_record_objective (objective),
  CONSTRAINT fk_log_record_session FOREIGN KEY (session_id) REFERENCES log_session (id) ON DELETE CASCADE
) COMMENT 'archived parsed mission/feed records; kind is free text so future FEED_KINDS need no schema change';

CREATE TABLE IF NOT EXISTS log_damage (
  id BIGINT NOT NULL AUTO_INCREMENT,
  session_id VARCHAR(96) NOT NULL,
  sequence INT NOT NULL,
  at BIGINT NOT NULL,
  who VARCHAR(8) NOT NULL,
  line TEXT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_log_damage_session_seq (session_id, sequence),
  KEY idx_log_damage_at (at),
  KEY idx_log_damage_who (who),
  CONSTRAINT fk_log_damage_session FOREIGN KEY (session_id) REFERENCES log_session (id) ON DELETE CASCADE
) COMMENT 'archived structured ship/suit damage marks, with the game line verbatim';
