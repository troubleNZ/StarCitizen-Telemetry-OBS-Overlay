-- deploy/db-init.sqlite.sql — SQLite schema for telemetry-overlay.
-- Applied once by `npm run db-init` (Node creates the file privately, sets WAL and foreign_keys).
-- The app never creates or alters a table: an absent file/schema is reported until this has run.

CREATE TABLE IF NOT EXISTS "snapshot" (
  "session_id" INTEGER NOT NULL,
  "ts_ms" INTEGER NOT NULL,
  "seq" INTEGER NOT NULL,
  "mode" TEXT NULL DEFAULT 'none',
  "ambient_radiation" REAL NULL,
  "alt" REAL NULL,
  "body_temp" REAL NULL,
  "boost_reserves" REAL NULL,
  "crime_stat" INTEGER NULL,
  "ext_temp" REAL NULL,
  "gravity" REAL NULL,
  "h2_fuel" REAL NULL,
  "heart_rate" REAL NULL,
  "heading" REAL NULL,
  "hull" REAL NULL,
  "hunger" REAL NULL,
  "oxygen" REAL NULL,
  "packet_loss" REAL NULL,
  "ping" REAL NULL,
  "pressure" REAL NULL,
  "qt_dist" REAL NULL,
  "qt_eta" REAL NULL,
  "qt_fuel" REAL NULL,
  "qt_state" TEXT NULL,
  "health" REAL NULL,
  "shields" REAL NULL,
  "speed_kmh" REAL NULL,
  "thirst" REAL NULL,
  "uec" INTEGER NULL,
  "vsi" REAL NULL,
  "raw" TEXT NULL,
  PRIMARY KEY ("ts_ms")
);
CREATE INDEX IF NOT EXISTS "snapshot_idx_session" ON "snapshot" ("session_id");

CREATE TABLE IF NOT EXISTS "meta" (
  "schema_tag" TEXT NOT NULL,
  "proto_tag" TEXT NOT NULL,
  "created_at" INTEGER NOT NULL,
  "schema_version" INTEGER NOT NULL DEFAULT 2
);

CREATE TABLE IF NOT EXISTS "session" (
  "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  "started_at" INTEGER NOT NULL,
  "ended_at" INTEGER NULL,
  "duration_s" REAL NULL,
  "distance_travelled_m" REAL NULL,
  "qt_jumps" INTEGER NULL,
  "qt_seconds" REAL NULL,
  "credits_delta" INTEGER NULL,
  "deaths" INTEGER NULL,
  "revives" INTEGER NULL,
  "max_g" REAL NULL,
  "max_speed_kmh" REAL NULL,
  "min_hull" REAL NULL,
  "end_hull" REAL NULL,
  "ship_name" TEXT NULL,
  "systems_visited" TEXT NULL
);
CREATE INDEX IF NOT EXISTS "session_idx_started" ON "session" ("started_at");

CREATE TABLE IF NOT EXISTS "event" (
  "ts_ms" INTEGER NOT NULL,
  "session_id" INTEGER NULL,
  "kind" TEXT NULL,
  "actor" TEXT NULL
);
CREATE INDEX IF NOT EXISTS "event_idx_ts" ON "event" ("ts_ms");
CREATE INDEX IF NOT EXISTS "event_idx_session" ON "event" ("session_id");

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
