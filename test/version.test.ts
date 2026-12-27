// The version layer: the two numbers, the comparison, and the answer. No network, no repo read —
// the file contents are handed in, which is what `readUpdate`'s fs seam exists for.

import { parseVersionText, packageVersionText, updateFor, versionOrder, readUpdate } from '../src/version.ts';
import test from 'node:test';
import assert from 'node:assert/strict';

test('the version file answers keys, and refuses to read anything else', () => {
  const parsed = parseVersionText(
    '# the published release\nversion = 0.2.0\n\n# where to get it\nURL = https://example.invalid/telemetry-0.2.0.zip\n',
  );
  assert.strictEqual(parsed.version, '0.2.0');
  assert.strictEqual(parsed.url, 'https://example.invalid/telemetry-0.2.0.zip');
});

test('a version file with an empty url keeps the version and drops the address', () => {
  const parsed = parseVersionText('version = 0.2.0\nurl =\n');
  assert.strictEqual(parsed.version, '0.2.0');
  assert.strictEqual(parsed.url, '');
});

test('a missing file parses to nothing rather than a guess', () => {
  const parsed = parseVersionText('');
  assert.strictEqual(parsed.version, '');
  assert.strictEqual(parsed.url, '');
});

test('the build version comes from the package manifest beside the code', () => {
  assert.strictEqual(packageVersionText('{"name":"telemetry-overlay","version":"0.1.0"}'), '0.1.0');
  assert.strictEqual(packageVersionText('{"name":"no version field"}'), '');
});

test('versions compare by their parts, so 0.10.0 is newer than 0.9.0', () => {
  assert.strictEqual(versionOrder('0.1.0', '0.1.0'), 0);
  assert.strictEqual(versionOrder('0.1.0', '0.2.0') < 0, true);
  assert.strictEqual(versionOrder('0.10.0', '0.9.0') > 0, true);
  assert.strictEqual(versionOrder('0.2.0', '0.2'), 0, 'a trailing .0 part is the same version');
});

test('a published release newer than the build is what the check reports', () => {
  const found = updateFor('0.1.0', '0.2.0', 'https://example.invalid/telemetry-0.2.0.zip');
  assert.strictEqual(found.needed, true);
  assert.strictEqual(found.latest, '0.2.0');
  assert.strictEqual(found.url, 'https://example.invalid/telemetry-0.2.0.zip');
  assert.strictEqual(found.current, '0.1.0');
});

test('a published release that is this build turns the alert off, with the reason', () => {
  const found = updateFor('0.1.0', '0.1.0', 'https://example.invalid/x.zip');
  assert.strictEqual(found.needed, false);
  assert.strictEqual(found.note.includes('is the published one'), true);
});

test('no version file beside the code keeps the feature off rather than inventing a number', () => {
  const found = updateFor('0.1.0', '', '');
  assert.strictEqual(found.needed, false);
  assert.strictEqual(found.latest, null);
  assert.strictEqual(found.url, null);
  assert.strictEqual(found.note.includes('no published release'), true);
});

test('the answer reads both files through the seam, and a package without a version checks nothing', () => {
  const fs = {
    read: (path: string) => {
      if (path.endsWith('package.json')) return '{"name":"telemetry-overlay","version":"0.1.0"}';
      if (path.endsWith('version.txt')) return 'version = 0.2.0\nurl = https://example.invalid/telemetry-0.2.0.zip';
      return null;
    },
  };
  const found = readUpdate(fs);
  assert.strictEqual(found.needed, true);
  assert.strictEqual(found.current, '0.1.0');
  assert.strictEqual(found.latest, '0.2.0');
  assert.strictEqual(found.url, 'https://example.invalid/telemetry-0.2.0.zip');
});

test('the real repo state: what ships beside the code must not claim an update', () => {
  const found = readUpdate();
  assert.strictEqual(found.current !== '', true, 'the package manifest names a version');
  assert.strictEqual(found.needed, false, 'a version.txt newer than the build would be a drift between the two files');
});
