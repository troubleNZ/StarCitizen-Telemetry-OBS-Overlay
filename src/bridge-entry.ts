// The bridge on the game PC (`BRIDGE_MODE=split`, the two-PC branch — not the shipped default,
// which is one machine and no bridge process here at all).
//
// This is the whole point of split mode: the game's telemetry port stays on the game PC's own
// loopback, and the only thing that crosses the LAN is a POST of JSON snapshots to the machine
// running OBS.
// Nothing else runs here — no web server, no overlay, no MariaDB client (§14: one writer, one
// machine, and the DB password never goes to the Windows box).
//
// It is also the entry point the player double-clicks on Windows (`deploy/windows/bridge.cmd`), so
// everything it says is Windows-flavoured and everything it refuses is explained in the player's
// words, not in gRPC's.
//
// The push is gated by the consent record next to this file (`data/consent.json`): until the
// player has agreed that telemetry leaves the game PC, nothing is sent at all. On POSIX the
// record is kept at 0600; Windows uses the user data directory's inherited protection.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createLogger, registerSecret } from './logger.ts';
import { readConfig } from './config.ts';
import { readCatalogue } from './catalogue.ts';
import { readSchema, type SchemaModel } from './schema.ts';
import { loadTelemetrySchema, type TelemetrySchema } from './ingest.ts';
import { createSnapshotReader } from './snapshot.ts';
import { Bridge, type BridgeOptions } from './bridge.ts';
import { readConsent, CONSENT_QUESTION, consentPrivacyWarning } from './consent.ts';
import { type ConnectionDetail, type ConsentRecord } from './status.ts';

const log = createLogger('bridge-entry');

/** The consent record the bridge will not push past, printed verbatim when it is missing. */
function consentRecord(dataDir: string): ConsentRecord {
  const file = `${dataDir}/consent.json`;
  const record = readConsent(file);
  if (record.agreed) {
    const warning = consentPrivacyWarning(file);
    if (warning !== null) log.warn(warning);
    return record;
  }
  log.warn(`Not enabled — nothing is leaving the game PC. ${CONSENT_QUESTION}`);
  log.warn(`Record the choice next to this bridge: npm run consent-reset, then answer y`);
  return record;
}

function main(): void {
  const config = readConfig();

  // Registered before anything can log, so a log line written during boot is already scrubbed.
  registerSecret(config.telemetryPassphrase);
  registerSecret(config.bridgeToken);
  registerSecret(config.dbPassword);

  // Entry points live in src/, so the project root is one level up.
  const root = resolve(import.meta.dirname, '..');
  const protoDir = `${root}/vendor/protos`;
  const catalogue = readCatalogue(readFileSync(`${root}/vendor/field-catalog/fields.toml`, 'utf8'));
  const model: SchemaModel = readSchema(`${protoDir}/sc/game/telemetry/v1`);
  const schema: TelemetrySchema = loadTelemetrySchema(protoDir);
  const reader = createSnapshotReader(model, catalogue);

  if (config.mockTelemetry) {
    log.warn('MOCK_TELEMETRY is this machine\'s setting: the bridge on the game PC always reads the game, never a fixture.');
  }
  if (config.bridgeMode !== 'split') {
    log.warn(`BRIDGE_MODE=local means one process on the machine running OBS; this entry point is the game PC's. Nothing to do here.`);
    return;
  }
  if (config.bridgeTargetUrl === '') {
    log.warn('BRIDGE_TARGET_URL is not set: the bridge has nowhere to push to. Set it to the machine running OBS, e.g. http://192.168.1.68:3000');
    return;
  }
  if (config.bridgeToken === '') {
    log.warn('BRIDGE_TOKEN is not set: the push would be refused. Generate one at least 16 characters long and put the same value in both .env files.');
    return;
  }
  if (config.telemetryPassphrase === '') {
    log.warn('TELEMETRY_PASSPHRASE is not set: the game shows it in its Comms settings once telemetry is enabled. Nothing will connect until it is copied here.');
  }

  const consent = consentRecord(config.dataDir);
  const agreed = consent.agreed;
  if (!agreed) return;
  if (consent.target !== null && consent.target !== config.bridgeTargetUrl) {
    log.warn(`The consent was made against ${consent.target}, but the target is now ${config.bridgeTargetUrl}. The push still needs the consent record to be re-made: npm run consent-reset, then answer y`);
  }

  const bridge = new Bridge({
    host: config.telemetryHost,
    port: config.telemetryPort,
    passphrase: config.telemetryPassphrase,
    protoDir,
    targetUrl: config.bridgeTargetUrl,
    bridgeToken: config.bridgeToken,
    logger: log.child('bridge'),
    onState: (detail: ConnectionDetail) => {
      log.info(`Telemetry: ${detail.state} — ${detail.advice}`);
    },
  } as BridgeOptions, reader);

  bridge.connect();
  log.info(`Bridge: reading ${config.telemetryHost}:${config.telemetryPort} and pushing to ${config.bridgeTargetUrl} at ${config.telemetryIntervalMs} ms.`);
  log.info('The telemetry connection is not encrypted: anything that can reach the game\'s telemetry port can read the passphrase and the telemetry. Keep trigger actions off.');

  const shutdown = (signal: string): void => {
    log.info(`Stopping the bridge (${signal})...`);
    bridge.stop();
    process.exit(0);
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

process.on('unhandledRejection', (reason) => {
  log.error('Unhandled rejection:', reason);
});
process.on('uncaughtException', (error) => {
  log.error('Uncaught exception:', error);
});

main();
