// Configuration: one `.env`, read once, validated before anything connects.
//
// The validation is not decoration. The bridge runs on a Windows machine, and a Windows editor can
// write the `.env` with CRLF line endings; a trailing `\r` inside the passphrase or the token is
// invisible and silently corrupts the secret, which then fails with a confusing UNAUTHENTICATED or a
// 401 that looks like a wrong token. So boot validates the shape of each secret and names the cause
// ("TRIGGER contains a carriage return") rather than connecting with a mangled value.

import { fileURLToPath } from 'node:url';
import path from 'node:path';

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
  modelBudget: number;
  modelCreaseDeg: number;
  dbEnabled: boolean;
  dbHost: string;
  dbPort: number;
  dbName: string;
  dbUser: string;
  dbPassword: string;
  dbSampleMs: number;
  dbPruneDays: number;
  mockTelemetry: boolean;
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

function readFloat(name: string, fallback: number, min: number, max: number): number {
  const raw = readString(name);
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < min || value > max) {
    fail(`${name} must be between ${min} and ${max}`);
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
  const dbEnabled = readBool('DB_ENABLED', false);
  const dbUser = readString('DB_USER');
  const dbPassword = readSecret('DB_PASSWORD', 1, true);
  if (dbEnabled && !dbUser) fail('DB_USER must be set when DB_ENABLED is true');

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
    coverageCap: readFloat('COVERAGE_CAP', 10, 1, 100),
    maxSlots: readInt('MAX_SLOTS', 0, 0, 1000),
    shipPanel: readBool('SHIP_PANEL', true),
    modelBudget: readInt('MODEL_BUDGET', 720, 60, 4000),
    modelCreaseDeg: readInt('MODEL_CREASE_DEG', 38, 5, 90),
    dbEnabled,
    dbHost: readString('DB_HOST', '127.0.0.1'),
    dbPort: readInt('DB_PORT', 3306, 1, 65_535),
    dbName: readString('DB_NAME', 'sc_telemetry'),
    dbUser,
    dbPassword,
    dbSampleMs: readInt('DB_SAMPLE_MS', 1000, 250, 60_000),
    dbPruneDays: readInt('DB_PRUNE_DAYS', 90, 1, 3650),
    mockTelemetry: readBool('MOCK_TELEMETRY', false),
    twitchClientId: readString('TWITCH_CLIENT_ID'),
    twitchClientSecret: readSecret('TWITCH_CLIENT_SECRET', 1, true),
    dataDir: fileURLToPath(new URL('../data', import.meta.url)),
    gameLogSource: readLogSource('GAME_LOG_SOURCE'),
    gameLogRoot: readString('GAME_LOG_ROOT'),
  };
}
