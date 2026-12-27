// The first-run cross-device opt-in (§12.1): the record, its permissions, and its refusal.
//
// The consent file is the one thing in this project that gates a behaviour, so the test says what
// the gate is worth: a record that cannot be read counts as a refusal, and a record that is written
// is written where only the player can read it.
import assert from 'node:assert/strict';
import test from 'node:test';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { CONSENT_QUESTION, consentIsPrivate, declined, readConsent, writeConsent } from '../src/consent.ts';
import type { ConsentRecord } from '../src/status.ts';

const DAY_MS = 24 * 60 * 60 * 1000;

/** A scratch `data/` directory outside the repo, so a test can never touch the player's record. */
function scratch(name: string): string {
  const root = mkdtempSync(`/tmp/opencode/${name}-`);
  return root;
}

// ---------------------------------------------------------------------------
// Reading: anything unreadable is a refusal, never a guess
// ---------------------------------------------------------------------------
test('no consent file at all is a refusal, with nothing recorded', () => {
  const record = readConsent(`${scratch('consent')}/consent.json`);
  assert.deepEqual(record, declined());
});

test('a file that is not JSON is a refusal, and the run does not crash on one', () => {
  const dir = scratch('consent');
  writeFileSync(`${dir}/consent.json`, 'yes', { mode: 0o600 });
  assert.deepEqual(readConsent(`${dir}/consent.json`), declined());
});

test('a JSON value that is not an object is a refusal too', () => {
  const dir = scratch('consent');
  writeFileSync(`${dir}/consent.json`, 'true', { mode: 0o600 });
  assert.deepEqual(readConsent(`${dir}/consent.json`), declined());
});

test('a record only counts as agreed when `agreed` is literally true', () => {
  const dir = scratch('consent');
  writeFileSync(`${dir}/consent.json`, `${JSON.stringify({ agreed: 'true', target: 'x', at: 1 })}\n`, { mode: 0o600 });
  assert.strictEqual(readConsent(`${dir}/consent.json`).agreed, false);
});

test('a record keeps who it was given to and when, so the console can say so', () => {
  const dir = scratch('consent');
  const file = `${dir}/consent.json`;
  const at = 1_700_000_000_000;
  writeConsent(file, { agreed: true, target: 'http://192.168.1.68:3000/api/bridge/state', at });
  const record = readConsent(file);
  assert.strictEqual(record.agreed, true);
  assert.strictEqual(record.target, 'http://192.168.1.68:3000/api/bridge/state');
  assert.strictEqual(record.at, at);
});

test('a record with junk in the optional fields still reads, with the junk dropped', () => {
  const dir = scratch('consent');
  const file = `${dir}/consent.json`;
  writeFileSync(file, `${JSON.stringify({ agreed: true, target: 7, at: 'yesterday' })}\n`, { mode: 0o600 });
  const record = readConsent(file);
  assert.strictEqual(record.agreed, true);
  assert.strictEqual(record.target, null);
  assert.strictEqual(record.at, null);
});

// ---------------------------------------------------------------------------
// Writing: the file is the player's to read, and nobody else's
// ---------------------------------------------------------------------------
test("the question the console shows is the brief's, and names both machines", () => {
  // The wording is what the player is asked in the console and what the record stores; it has to
  // say which machine the telemetry leaves and which receives it, and that nothing leaves the LAN.
  assert.strictEqual(
    CONSENT_QUESTION,
    'Telemetry would leave the game PC and be received by this machine (the one running OBS). Nothing is sent out to the internet. Allow it?',
  );
});

test('a consent record is written into a directory that does not exist yet', () => {
  const dir = `${scratch('consent')}/nested/deeper`;
  const file = `${dir}/consent.json`;
  writeConsent(file, declined());
  assert.strictEqual(readFileSync(file, 'utf8'), `${JSON.stringify(declined(), null, 2)}\n`);
  assert.strictEqual(statSync(dir).mode & 0o777, 0o700);
});

test('the record is written private, and stays private when it is replaced', () => {
  const dir = scratch('consent');
  const file = `${dir}/consent.json`;
  writeConsent(file, { agreed: true, target: null, at: 1_700_000_000_000 });
  assert.strictEqual(statSync(file).mode & 0o777, 0o600);
  assert.ok(consentIsPrivate(file));
  // A record the player edited with a world-readable mode is made private again on the next write.
  chmodSync(file, 0o644);
  assert.ok(!consentIsPrivate(file));
  writeConsent(file, declined());
  assert.strictEqual(statSync(file).mode & 0o777, 0o600);
});

test('a missing record counts as private, so a fresh checkout is not exposed', () => {
  const dir = scratch('consent');
  assert.ok(consentIsPrivate(`${dir}/consent.json`));
});

test('a record that is world-readable is reported as not private', () => {
  const dir = scratch('consent');
  const file = `${dir}/consent.json`;
  writeConsent(file, declined());
  chmodSync(file, 0o666);
  assert.ok(!consentIsPrivate(file));
});

test('the record round-trips through the file byte for byte', () => {
  const dir = scratch('consent');
  const file = `${dir}/consent.json`;
  const record: ConsentRecord = { agreed: true, target: 'http://192.168.1.69:39200', at: 1_700_000_000_000 };
  writeConsent(file, record);
  assert.deepEqual(readConsent(file), record);
});

test('a declined record is what `--clear` writes, and it is a refusal', () => {
  const dir = scratch('consent');
  const file = `${dir}/consent.json`;
  writeConsent(file, declined());
  const record = readConsent(file);
  assert.strictEqual(record.agreed, false);
  assert.strictEqual(record.target, null);
  assert.strictEqual(record.at, null);
});
