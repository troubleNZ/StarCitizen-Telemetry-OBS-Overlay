// The version layer: which build of this app is running, and whether a newer one is published.
//
// Why this is not a `.env` key: `.env` is the player's own file, and it is the one thing they
// *keep* when they update — the same tokens, the same port, the same layout. A version number
// left in it would keep the old number on the new build and the check would lie. So both numbers
// live with the code, which is what replaces them:
//
//   * this build's version is `package.json`'s own `version` field — npm's place for a package's
//     version, and the only copy that cannot disagree with the code it ships beside;
//   * the newest published release is `version.txt` at the repo root, beside the code, written by
//     whoever publishes a version. It names the label and the address of the release zip, so the
//     check needs no network: nothing here fetches the address, the card only hands it over.
//
// A missing or unreadable `version.txt` is not an error: the app has nothing to compare against,
// so the feature is off and the card says so. No remote request is made here or anywhere else.

import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';

export interface UpdateDetail {
  /** This build's version, e.g. `0.1.0`, from `package.json`. */
  current: string;
  /** The newest published release, or `null` when this build has nothing to compare against. */
  latest: string | null;
  /** Where to get that release, or `null` when there is no address for it. */
  url: string | null;
  /** Whether the published release is newer than the build running. */
  needed: boolean;
  note: string;
}

/** `version.txt`: `#` comments, blank lines, and `key = value`. The keys are `version` and `url`. */
export function parseVersionText(text: string): { version: string; url: string } {
  const found: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed === '' || trimmed.startsWith('#')) continue;
    const at = trimmed.indexOf('=');
    if (at < 0) continue;
    const key = trimmed.slice(0, at).trim().toLowerCase();
    const value = trimmed.slice(at + 1).trim();
    if (key === 'version' || key === 'url') found[key] = value;
  }
  return { version: found.version ?? '', url: found.url ?? '' };
}

/** Versions compare by their dotted parts, numerically where they are numbers. */
export function versionOrder(a: string, b: string): number {
  const left = a.split(/[.\-]/);
  const right = b.split(/[.\-]/);
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const x = left[i] ?? '0';
    const y = right[i] ?? '0';
    if (/^\d+$/.test(x) && /^\d+$/.test(y)) {
      if (Number(x) !== Number(y)) return Number(x) < Number(y) ? -1 : 1;
      continue;
    }
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

/** This build's version, from the `version` field of the `package.json` beside this module. */
export function packageVersionText(json: string): string {
  const parsed = JSON.parse(json);
  const value = typeof parsed === 'object' && typeof (parsed as Record<string, unknown>)['version'] === 'string'
    ? (parsed as Record<string, string>)['version']
    : '';
  return value;
}

export function updateFor(current: string, latest: string, url: string): UpdateDetail {
  if (current === '') return { current: '', latest: null, url: null, needed: false, note: 'no version to check' };
  if (latest === '') return { current, latest: null, url: null, needed: false, note: 'no published release named beside the code' };
  const needed = versionOrder(latest, current) > 0;
  return {
    current,
    latest,
    url: url === '' ? null : url,
    needed,
    note: needed
      ? `a newer version (${latest}) is published than the one running (${current})`
      : `the running build (${current}) is the published one (${latest})`,
  };
}

/** Where the two files live, resolved from this module so a run from anywhere reads the repo's own. */
export function versionPaths(): { package: string; latest: string } {
  return {
    package: fileURLToPath(new URL('../package.json', import.meta.url)),
    latest: fileURLToPath(new URL('../version.txt', import.meta.url)),
  };
}

/** Over the two files, so a test can hand them without touching a real repo. */
export interface VersionFs {
  read: (path: string) => string | null;
}

const DEFAULT_VERSION_FS: VersionFs = {
  read: (path: string) => {
    try {
      return readFileSync(path, 'utf8');
    } catch {
      return null;
    }
  },
};

/**
 * The answer the console reads: this build against the published one. The files are the whole
 * truth — a missing `version.txt` turns the feature off with the reason, never a guess — and
 * nothing here reaches the network.
 */
export function readUpdate(fs: VersionFs = DEFAULT_VERSION_FS): UpdateDetail {
  const paths = versionPaths();
  const current = packageVersionText(fs.read(paths.package) ?? '');
  const published = parseVersionText(fs.read(paths.latest) ?? '');
  return updateFor(current, published.version, published.url);
}
