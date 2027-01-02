// Configuration: one `.env`, read once, validated before anything connects.
//
// The validation is not decoration. The bridge runs on a Windows machine, and a Windows editor can
// write the `.env` with CRLF line endings; a trailing `\r` inside the passphrase or the token is
// invisible and silently corrupts the secret, which then fails with a confusing UNAUTHENTICATED or a
// 401 that looks like a wrong token. So boot validates the shape of each secret and names the cause
// ("TRIGGER contains a carriage return") rather than connecting with a mangled value.

import { fileURLToPath } from 'node:url';
import path from 'node:path';
import type { LaunchMode } from './browser.ts';
import type { DbDialect } from './db-schema.ts';
import { COVERAGE_DEFAULT, COVERAGE_MAX, COVERAGE_MIN } from './layout.ts';

export interface AppConfig {
  host: string;
  port: number;
  controlToken: string;
  overlayToken: string;
  bridgeToken: string;
  telemetryHost: string;
  telemetryPort: number;
  telemetryPassphrase: string;
  telemetryIntervalMs: number;
  telemetryDebugInfo: boolean;
  bridgeMode: 'split' | 'local';
  bridgeTargetUrl: string;
  cell: number;
  layout: string;
  glow: number;
  coverageCap: number;
  maxSlots: number;
  shipPanel: boolean;
  /** Legacy 720-segment silhouette kept beside the rich hologram lines. */
  modelBudget: number;
  /** Full-model hologram line budget (three levels of detail; 13000 is HD). */
  modelLinesBudget: number;
  /** Fold angle in degrees for a hologram line (StarScreen's 28). */
  modelLinesFoldDeg: number;
  dbEnabled: boolean;
  /** SQLite is the fresh default; an existing MariaDB `.env` keeps MariaDB. */
  dbDriver: DbDialect;
  /** The SQLite file under the app's data directory (created by `npm run db-init`). */
  dbSqlitePath: string;
  dbHost: string;
  dbPort: number;
  dbName: string;
  dbUser: string;
  dbPassword: string;
  dbSampleMs: number;
  dbPruneDays: number;
  mockTelemetry: boolean;
  /** Real-time milliseconds each mock capture frame stays on screen (the overlay itself still
      pushes at 30 fps and interpolates sub-frames). Kept separate from the tick rate so slowing the
      replay never changes the wall's frame rate. */
  mockFrameMs: number;
  twitchClientId: string;
  twitchClientSecret: string;
  dataDir: string;
  /**
   * Where the game's own `game.log` is read: on this machine (`here`) or on the game PC through
   * the bridge (`bridge`). The default is `here`, which matches the shipped default: Option A puts
   * this app on the machine the game runs on, so the log is already in reach. `bridge` is the
   * split setup, where the only process that can see the file is the agent on the game PC.
   */
  gameLogSource: 'here' | 'bridge';
  /**
   * The live game folder, when the registry cannot find one. On Windows the registry answers and
   * this stays empty; on Linux it is never guessed and the player names it, in the console's
   * field or here.
   */
  gameLogRoot: string;
  /**
   * Which pages the app opens in this machine's browser once the server is listening — `both`,
   * `control`, `overlay` or `none`. A player who has just started the app wants to look at the
   * wall rather than type an address, so the default opens both. It is a boot value only for what
   * the *next* launch does: the Settings card moves the same switch at run time, because a player
   * who has already started the app is choosing what happens when they start it again. A page is
   * opened by the address that carries its own token, so a page with no token in `.env` has no
   * address and is never opened; the console still lists both.
   */
  launchPages: LaunchMode;
  /**
   * The program to run with an address as its single argument, for a player whose browser is not
   * the machine's default. Empty means the machine's own launcher (`src/browser.ts` picks it), and
   * a path here is used exactly as typed on every machine.
   */
  browserOpener: string;
}

function fail(message: string): never {
  throw new Error(`Invalid configuration: ${message}`);
}

function readString(name: string, fallback = ''): string {
  const value = process.env[name];
  return (value ?? fallback).trim();
}

function readInt(name: string, fallback: number, min: number, max: number): number {
  const raw = readString(name);
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || !Number.isInteger(value)) {
    fail(`${name} must be an integer`);
  }
  if (value < min || value > max) {
    fail(`${name} must be between ${min} and ${max}`);
  }
  return value;
}

function readBool(name: string, fallback: boolean): boolean {
  const raw = readString(name).toLowerCase();
  if (!raw) return fallback;
  if (['1', 'true', 'yes', 'on'].includes(raw)) return true;
  if (['0', 'false', 'no', 'off'].includes(raw)) return false;
  fail(`${name} must be true or false`);
}

/** The game-log source is a choice between this machine and the bridge's. */
function readLogSource(name: string): 'here' | 'bridge' {
  const raw = readString(name).toLowerCase();
  if (raw === '' || raw === 'here') return 'here';
  if (raw === 'bridge') return 'bridge';
  fail(`${name} must be here or bridge, the game log is read on one machine or the other`);
}

/**
 * Which pages the app opens at launch. `control` and `console` and `overlay` and `wall` are the
 * same pair of pages in the two vocabularies a player meets — the card says the wall, `.env` names
 * the page — so both spellings are accepted rather than guessed at later. An empty value is the
 * default. A player who only ever had the old `OPEN_BROWSER` switch keeps its meaning: an older
 * `OPEN_BROWSER=false` with no `OPEN_PAGES` line is `none`, so the launch they already had is not
 * switched on around them by this file's absence.
 */
function readLaunchPages(): LaunchMode {
  const raw = readString('OPEN_PAGES').toLowerCase();
  if (raw === 'none' || raw === 'off' || raw === 'nothing') return 'none';
  if (raw === 'control' || raw === 'console') return 'control';
  if (raw === 'overlay' || raw === 'wall') return 'overlay';
  if (raw === 'both' || raw === 'on') return 'both';
  if (raw !== '') fail('OPEN_PAGES must be both, control, overlay or none — which pages the app opens at launch');
  if (!readBool('OPEN_BROWSER', true)) return 'none';
  return 'both';
}


/**
 * Which database the writer talks to. An explicit `DB_DRIVER` wins; with it unset, an existing
 * MariaDB `.env` (any of the legacy connection keys present) keeps MariaDB, while a fresh
 * configuration picks SQLite — no service, account or password needed.
 */
function readDbDriver(): DbDialect {
  const raw = readString('DB_DRIVER').toLowerCase();
  if (raw === 'sqlite') return 'sqlite';
  if (raw === 'mariadb' || raw === 'mysql') return 'mariadb';
  if (raw !== '') fail('DB_DRIVER must be sqlite or mariadb');
  const legacyKeys = ['DB_HOST', 'DB_PORT', 'DB_NAME', 'DB_USER', 'DB_PASSWORD'];
  for (const key of legacyKeys) {
    if (readString(key) !== '') return 'mariadb';
  }
  return 'sqlite';
}

function readFloat(name: string, fallback: number, min: number, max: number): number {
  const raw = readString(name);
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < min || value > max) {
    fail(`${name} must be between ${min} and ${max}`);
  }
  return value;
}

/** COVERAGE_CAP is a whole percent of the frame, 10..50, default 10; out of range refuses boot. */
function readCoverageCap(): number {
  const raw = readString('COVERAGE_CAP');
  if (!raw) return COVERAGE_DEFAULT;
  const value = Number(raw);
  if (!Number.isFinite(value) || !Number.isInteger(value) || value < COVERAGE_MIN || value > COVERAGE_MAX) {
    fail(`COVERAGE_CAP must be a whole percentage between ${COVERAGE_MIN} and ${COVERAGE_MAX}`);
  }
  return value;
}

/** A secret the player typed. Shape-checked so a mangled one fails here, not on the wire. */
function readSecret(name: string, min: number, allowBlank: boolean): string {
  const raw = process.env[name];
  if (raw === undefined) return '';
  const value = raw.trim();
  if (!value) {
    if (allowBlank) return '';
    fail(`${name} must not be blank`);
  }
  if (raw !== value && raw.trim() === '') fail(`${name} is only whitespace`);
  if (raw.includes('\r') || raw.includes('\n')) {
    fail(`${name} contains a line break: the file was saved with CRLF endings`);
  }
  if (value.length < min) fail(`${name} must be at least ${min} characters`);
  return value;
}

/** The passphrase shown in the game's Comms settings: printable ASCII, no edge spaces. */
function readPassphrase(name: string): string {
  const raw = process.env[name];
  if (raw === undefined) return '';
  const value = raw.trim();
  if (!value) return '';
  if (raw.includes('\r') || raw.includes('\n')) {
    fail(`${name} contains a line break: the file was saved with CRLF endings`);
  }
  if (value.length > 128) fail(`${name} must be at most 128 characters`);
  for (const character of value) {
    const code = character.charCodeAt(0);
    if (code < 0x21 || code > 0x7e) fail(`${name} must be printable ASCII without spaces`);
  }
  return value;
}

export function readConfig(): AppConfig {
  const host = readString('HOST', '127.0.0.1');
  if (!host) fail('HOST must be set');
  // The shipped default is one machine (Option A): the app reads the game's own loopback port and
  // nothing crosses a network, so a new player sees the wall with the repo as it came. `split` is
  // the two-PC shape, where the reader moves to the game PC and only a push crosses.
  const bridgeMode = readString('BRIDGE_MODE', 'local');
  if (bridgeMode !== 'split' && bridgeMode !== 'local') {
    fail(`BRIDGE_MODE must be split or local, got ${bridgeMode}`);
  }
  const layout = readString('LAYOUT', 'l-top-right').toLowerCase();
  const cell = readInt('CELL', 70, 50, 120);
  const dataDir = fileURLToPath(new URL('../data', import.meta.url));
  const dbEnabled = readBool('DB_ENABLED', false);
  const dbDriver = readDbDriver();
  const dbUser = readString('DB_USER');
  const dbPassword = readSecret('DB_PASSWORD', 1, true);
  // SQLite needs no account or password; MariaDB keeps its dedicated DB_USER rule.
  if (dbEnabled && dbDriver === 'mariadb' && !dbUser) fail('DB_USER must be set when DB_ENABLED is true and DB_DRIVER is mariadb');

  return {
    host,
    port: readInt('PORT', 3000, 1, 65_535),
    controlToken: readSecret('CONTROL_TOKEN', 16, true),
    overlayToken: readSecret('OVERLAY_TOKEN', 16, true),
    bridgeToken: readSecret('BRIDGE_TOKEN', 16, true),
    telemetryHost: readString('TELEMETRY_HOST', '127.0.0.1'),
    telemetryPort: readInt('TELEMETRY_PORT', 2942, 1, 65_535),
    telemetryPassphrase: readPassphrase('TELEMETRY_PASSPHRASE'),
    telemetryIntervalMs: readInt('TELEMETRY_INTERVAL_MS', 50, 20, 1000),
    telemetryDebugInfo: readBool('TELEMETRY_DEBUG_INFO', false),
    bridgeMode: bridgeMode as 'split' | 'local',
    bridgeTargetUrl: readString('BRIDGE_TARGET_URL'),
    cell,
    layout,
    glow: readFloat('GLOW', 1, 0, 1.5),
    coverageCap: readCoverageCap(),
    maxSlots: readInt('MAX_SLOTS', 0, 0, 1000),
    shipPanel: readBool('SHIP_PANEL', true),
    modelBudget: readInt('MODEL_BUDGET', 720, 60, 4000),
    modelLinesBudget: readInt('MODEL_LINES_BUDGET', 7000, 500, 13000),
    modelLinesFoldDeg: readInt('MODEL_LINES_FOLD_DEG', 28, 5, 90),
    dbEnabled,
    dbDriver,
    dbSqlitePath: path.join(dataDir, 'telemetry.db'),
    dbHost: readString('DB_HOST', '127.0.0.1'),
    dbPort: readInt('DB_PORT', 3306, 1, 65_535),
    dbName: readString('DB_NAME', 'sc_telemetry'),
    dbUser,
    dbPassword,
    dbSampleMs: readInt('DB_SAMPLE_MS', 1000, 250, 60_000),
    dbPruneDays: readInt('DB_PRUNE_DAYS', 90, 1, 3650),
    mockTelemetry: readBool('MOCK_TELEMETRY', false),
    mockFrameMs: readInt('MOCK_FRAME_MS', 500, 100, 10_000),
    twitchClientId: readString('TWITCH_CLIENT_ID'),
    twitchClientSecret: readSecret('TWITCH_CLIENT_SECRET', 1, true),
    dataDir,
    gameLogSource: readLogSource('GAME_LOG_SOURCE'),
    gameLogRoot: readString('GAME_LOG_ROOT'),
    launchPages: readLaunchPages(),
    browserOpener: readString('BROWSER_OPENER'),
  };
}
