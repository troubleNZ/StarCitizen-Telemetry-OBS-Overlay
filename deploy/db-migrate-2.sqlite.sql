-- deploy/db-migrate-2.sqlite.sql
-- Migrates an existing schema version 1 database to version 2: adds meta.schema_version
-- and the game-log archive tables (log_session, log_record, log_damage). The app never runs
-- this automatically; the player applies it once. Fresh installs use the init file instead.

ALTER TABLE "meta" ADD COLUMN "schema_version" INTEGER NOT NULL DEFAULT 2;
UPDATE "meta" SET "schema_version" = 2;

CREATE TABLE IF NOT EXISTS "log_session" (
  "id" TEXT NOT NULL,
  "started_at" INTEGER NOT NULL,
  "ended_at" INTEGER NULL,
  "origin" TEXT NULL,
  "branch" TEXT NULL,
  "record_count" INTEGER NOT NULL DEFAULT 0,
  "damage_count" INTEGER NOT NULL DEFAULT 0,
  "total_records" INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "log_session_idx_log_session_started" ON "log_session" ("started_at");

CREATE TABLE IF NOT EXISTS "log_record" (
  "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  "session_id" TEXT NOT NULL,
  "sequence" INTEGER NOT NULL,
  "at" INTEGER NOT NULL,
  "kind" TEXT NOT NULL,
  "label" TEXT NULL,
  "text" TEXT NULL,
  "source" TEXT NULL,
  "mission" TEXT NULL,
  "contract" TEXT NULL,
  "objective" TEXT NULL,
  CONSTRAINT "fk_log_record_session" FOREIGN KEY ("session_id") REFERENCES "log_session" ("id") ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "log_record_uq_log_record_session_seq" ON "log_record" ("session_id", "sequence");
CREATE INDEX IF NOT EXISTS "log_record_idx_log_record_at" ON "log_record" ("at");
CREATE INDEX IF NOT EXISTS "log_record_idx_log_record_kind" ON "log_record" ("kind");
CREATE INDEX IF NOT EXISTS "log_record_idx_log_record_mission" ON "log_record" ("mission");
CREATE INDEX IF NOT EXISTS "log_record_idx_log_record_contract" ON "log_record" ("contract");
CREATE INDEX IF NOT EXISTS "log_record_idx_log_record_objective" ON "log_record" ("objective");

CREATE TABLE IF NOT EXISTS "log_damage" (
  "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  "session_id" TEXT NOT NULL,
  "sequence" INTEGER NOT NULL,
  "at" INTEGER NOT NULL,
  "who" TEXT NOT NULL,
  "line" TEXT NULL,
  CONSTRAINT "fk_log_damage_session" FOREIGN KEY ("session_id") REFERENCES "log_session" ("id") ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "log_damage_uq_log_damage_session_seq" ON "log_damage" ("session_id", "sequence");
CREATE INDEX IF NOT EXISTS "log_damage_idx_log_damage_at" ON "log_damage" ("at");
CREATE INDEX IF NOT EXISTS "log_damage_idx_log_damage_who" ON "log_damage" ("who");
