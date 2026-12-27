import test from 'node:test';
import assert from 'node:assert/strict';
import { snapshotFromWire } from '../src/server.ts';
import { fixtures, snapshotOf } from './support.ts';

test('a real snapshot survives the bridge shape check', () => {
  for (const file of ['ship.capture', 'foot.capture', 'menu.capture']) {
    const original = snapshotOf(`${fixtures}/${file}`, 10);
    const wire: unknown = JSON.parse(JSON.stringify(original));
    const parsed = snapshotFromWire(wire);
    if (parsed === null) assert.fail(`${file} was refused`);
    assert.strictEqual(parsed.mode, original.mode);
    assert.deepStrictEqual(parsed.events, original.events);
    assert.deepStrictEqual(parsed.values, original.values);
  }
});

test('the bridge shape check refuses malformed snapshots rather than half-accepting them', () => {
  const base = JSON.parse(JSON.stringify(snapshotOf(`${fixtures}/ship.capture`, 20))) as Record<string, unknown>;
  assert.strictEqual(snapshotFromWire(null), null);
  assert.strictEqual(snapshotFromWire([]), null);
  assert.strictEqual(snapshotFromWire({ ...base, mode: 'elsewhere' }), null);
  assert.strictEqual(snapshotFromWire({ ...base, values: null }), null);
  assert.strictEqual(snapshotFromWire({ ...base, values: [] }), null);
  assert.strictEqual(snapshotFromWire({ ...base, values: { bad: () => 1 } }), null);
  assert.strictEqual(snapshotFromWire({ ...base, events: {} }), null);
  assert.strictEqual(snapshotFromWire({ ...base, events: [null] }), null);
  assert.strictEqual(snapshotFromWire({ ...base, events: [{ type: 'X', at: 'later' }] }), null);
});
