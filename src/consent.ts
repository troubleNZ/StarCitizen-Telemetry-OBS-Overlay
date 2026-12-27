// The first-run cross-device opt-in (§12.1).
//
// Only the two-PC branch needs it: `BRIDGE_MODE=split` puts the bridge on the game PC and pushes
// frames here, so telemetry leaves the machine the game is on. That is the one thing the player has
// to say yes to before that bridge will push at all, and the record is a file the player can read:
// `data/consent.json`, next to the layout, not in a config the player would not find. Under the
// shipped default (`BRIDGE_MODE=local`, one machine) nothing crosses and nothing is asked.
//
// The wording is the brief's, verbatim: it names the two machines and what crosses.

import { accessSync, mkdirSync, readFileSync, writeFileSync, chmodSync, statSync } from 'node:fs';
import type { ConsentRecord } from './status.ts';

const MODE_DIR = 0o700;
const MODE_FILE = 0o600;

/** The question the console shows, and the record stores, in the player's words. */
export const CONSENT_QUESTION = 'Telemetry would leave the game PC and be received by this machine (the one running OBS). Nothing is sent out to the internet. Allow it?';

export function readConsent(file: string): ConsentRecord {
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    if (typeof parsed !== 'object') return declined();
    const agreed = parsed.agreed === true;
    const target = typeof parsed.target === 'string' ? parsed.target : null;
    const at = typeof parsed.at === 'number' ? parsed.at : null;
    return { agreed, target, at };
  } catch {
    return declined();
  }
}

export function declined(): ConsentRecord {
  return { agreed: false, target: null, at: null };
}

export function writeConsent(file: string, record: ConsentRecord): ConsentRecord {
  const directory = file.slice(0, file.lastIndexOf('/'));
  mkdirSync(directory, { mode: MODE_DIR, recursive: true });
  const text = `${JSON.stringify(record, null, 2)}\n`;
  writeFileSync(file, text, { mode: MODE_FILE });
  chmodSync(file, MODE_FILE);
  return record;
}

/** Whether the file is where the player can find it, i.e. not world-readable. */
export function consentIsPrivate(file: string): boolean {
  try {
    accessSync(file);
    return (statSync(file).mode & 0o077) === 0;
  } catch {
    return true;
  }
}
