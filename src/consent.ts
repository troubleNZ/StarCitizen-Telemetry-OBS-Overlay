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

export function writeConsent(file: string, record: ConsentRecord, platform: string = process.platform): ConsentRecord {
  const directory = file.slice(0, file.lastIndexOf('/'));
  mkdirSync(directory, { mode: MODE_DIR, recursive: true });
  const text = `${JSON.stringify(record, null, 2)}\n`;
  writeFileSync(file, text, { mode: MODE_FILE });
  if (platform === 'win32') {
    /* On Windows the data directory inherits the user profile's protection; the mode is still
       requested at creation, but `chmod` is best-effort because Windows does not enforce POSIX
       permission bits the way POSIX does. */
    try {
      chmodSync(file, MODE_FILE);
    } catch {
      /* unenforced on this platform */
    }
  } else {
    chmodSync(file, MODE_FILE);
  }
  return record;
}

/** Whether the file is where the player can find it, i.e. not world-readable on POSIX. */
export function consentIsPrivate(file: string, platform: string = process.platform): boolean {
  /* Windows does not enforce POSIX permission bits; the record lives under the user's own data
     directory, so checking/stating `0600` there would test a rule the platform does not use. */
  if (platform === 'win32') return true;
  try {
    accessSync(file);
    return (statSync(file).mode & 0o077) === 0;
  } catch {
    return true;
  }
}

/** The warning for a consent record readable by others, or null when this platform has no such rule. */
export function consentPrivacyWarning(file: string, platform: string = process.platform): string | null {
  if (platform === 'win32') return null;
  if (consentIsPrivate(file, platform)) return null;
  return `The consent record ${file} is readable by others; it must be 0600`;
}

/** Where the consent record lives; POSIX names the mode it needs, Windows names the folder. */
export function consentFileNote(file: string, platform: string = process.platform): string {
  return platform === 'win32' ? `${file} (under your user data folder)` : `${file} at 0600`;
}

/** The console/terminal note after writing the record, with mode wording only where it applies. */
export function consentRecordedText(file: string, platform: string = process.platform): string {
  return platform === 'win32' ? `Recorded in ${file}.` : `Recorded in ${file} at 0600.`;
}
