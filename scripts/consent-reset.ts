// Re-run the first-run cross-device opt-in (§12.1).
//
//   npm run consent-reset          # clears the record and asks again, on this terminal
//   npm run consent-reset -- --clear  # clears it and leaves the next boot to ask
//   (the `--` is what forwards the flag through npm; without it npm keeps the flag for itself)
//
// Changing the bridge target address does NOT re-prompt (§12.1): a silent re-prompt on every address
// change is worse UX than an explicit reset, so this script is the deliberate way back. It writes
// the only consent record there is — the app reads it and never writes one — the question, the
// target it was agreed against, and the date — kept at 0600 on POSIX, and under the user data
// directory on Windows, so the console's status line can keep echoing what is leaving and where.
import { CONSENT_QUESTION, consentPrivacyWarning, consentRecordedText, declined, readConsent, writeConsent } from '../src/consent.ts';
import type { ConsentRecord } from '../src/status.ts';
import { readConfig } from '../src/config.ts';
import { createLogger } from '../src/logger.ts';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';

const log = createLogger('consent');

async function ask(): Promise<boolean> {
  const rl = createInterface({ input: stdin, output: stdout });
  try {
    const answer = await rl.question(`${CONSENT_QUESTION} [y/N] `);
    return answer.trim().toLowerCase() === 'y' || answer.trim().toLowerCase() === 'yes';
  } finally {
    rl.close();
  }
}

async function main(): Promise<void> {
  const config = readConfig();
  const file = `${config.dataDir}/consent.json`;
  const clearing = process.argv.slice(2).includes('--clear');

  const existing = readConsent(file);
  if (existing.agreed) {
    const since = existing.at === null ? 'an unknown date' : new Date(existing.at).toISOString();
    log.info(`Currently enabled: sending to ${config.bridgeTargetUrl} since ${since}`);
  } else {
    log.info('Nothing is currently leaving the game PC.');
  }

  if (clearing) {
    const record: ConsentRecord = declined();
    writeConsent(file, record);
    log.info(`Cleared ${file}. The next boot shows the setup step again — the bridge will not push until it is answered.`);
    return;
  }

  log.info('');
  log.info(CONSENT_QUESTION);
  log.info('');
  const agreed = await ask();
  const record: ConsentRecord = agreed
    ? { agreed: true, target: config.bridgeTargetUrl, at: Date.now() }
    : declined();
  writeConsent(file, record);

  if (agreed) {
    log.info(`Enabled: telemetry leaves the game PC and is received at ${config.bridgeTargetUrl}.`);
  } else {
    log.info('Not enabled: the overlay blanks and DB writes stop. Re-run this script to change it.');
  }
  const warning = consentPrivacyWarning(file);
  if (warning !== null) log.warn(warning);
  else log.info(consentRecordedText(file));
}

main().catch((error) => {
  log.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
