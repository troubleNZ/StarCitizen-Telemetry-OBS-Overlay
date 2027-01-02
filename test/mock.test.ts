// The mock replay, at the seams the runtime switch uses (§12.4).
//
// `MOCK_TELEMETRY` in `.env` is only the boot default: the console can turn the replay on and off
// mid-session, so the thing worth locking here is the *switch*, not the frames — that a mock that
// was already built can be started, stopped, and started again from where it left off, and that an
// app whose captures cannot be read still boots and says so rather than freezing the wall.
//
// The frames themselves are the same objects the bridge produces: the test builds the mock over the
// committed captures and the real `SnapshotReader`, so "the replay is the game's own data" is shown
// here rather than argued.
import assert from 'node:assert/strict';
import test from 'node:test';
import { blendSnapshots, mockFixtures, MockTelemetry, type MockOptions } from '../src/mock.ts';
import { createSnapshotReader } from '../src/snapshot.ts';
import { catalogue, fixtures, model, reader, schema, snapshotOf, type Snapshot } from './support.ts';

async function sleep(ms: number): Promise<void> {
  await new Promise((timed) => setTimeout(timed, ms));
}

test('the mock replays the committed captures through the real reader, in the scripted order', async () => {
  const published: Snapshot[] = [];
  const mock = new MockTelemetry({
    fixtures: mockFixtures(fixtures),
    reader,
    schema,
    publish: (snapshot: Snapshot) => {
      published.push(snapshot);
    },
    intervalMs: 5,
  } as MockOptions);

  mock.start();
  await sleep(60);
  mock.stop();
  await sleep(30);
  const afterStop = published.length;

  assert.ok(afterStop >= 4, 'a running replay publishes frames');
  const first = snapshotOf(`${fixtures}/ship.capture`, 0);
  assert.equal(published[0].seq, first.seq, 'the scripted flight opens on the ship capture');
  assert.equal(published[0].mode, first.mode, 'the first frame normalizes the same way a bridge frame does');
  assert.equal(mock.getFixture(), 'ship.capture', 'the card names the capture that is playing');

  /* The switch off really stops it: the count does not move while the replay is off. */
  await sleep(40);
  assert.equal(published.length, afterStop, 'switching the mock off stops the replay rather than freezing a running one');

  /* And on again continues the same flight — the frame after the pause is the one the replay was
     about to show, which is why the wall does not jump back to take-off under the player's hand. */
  const beforeResume = published.length;
  const playedBefore = mock.getFixture();
  mock.start();
  await sleep(30);
  mock.stop();
  assert.equal(mock.getFixture(), playedBefore, 'the resumed replay is still on the same capture');
  assert.ok(published.length >= beforeResume + 1, 'switching it on again starts feeding again');
  const lastPublished = published[published.length - 1];
  const pausedAt = published[beforeResume - 1];
  assert.ok((lastPublished.seq ?? -1) >= (pausedAt.seq ?? -1), 'the replay continues past the frame it was on instead of restarting at seq 0');
});

test('starting the mock twice runs one replay, and one stop ends it', async () => {
  const published: Snapshot[] = [];
  const mock = new MockTelemetry({
    fixtures: mockFixtures(fixtures),
    reader,
    schema,
    publish: (snapshot: Snapshot) => {
      published.push(snapshot);
    },
    intervalMs: 5,
  } as MockOptions);

  mock.start();
  mock.start();
  mock.start();
  await sleep(40);
  const running = published.length;
  mock.stop();
  await sleep(40);
  assert.ok(running >= 3, 'the replay ran');
  assert.equal(published.length, running, 'a second switch-on did not build a second replay that keeps feeding the wall');
});

test('a capture the mock cannot read is skipped, and the rest of the flight still runs', async () => {
  const published: Snapshot[] = [];
  const mock = new MockTelemetry({
    fixtures: ['data/this-capture-is-not-here.capture', `${fixtures}/foot.capture`],
    reader,
    schema,
    publish: (snapshot: Snapshot) => {
      published.push(snapshot);
    },
    intervalMs: 5,
  } as MockOptions);

  mock.start();
  await sleep(40);
  mock.stop();
  assert.equal(mock.getFixture(), 'foot.capture', 'the unreadable capture is dropped, the readable one still plays');
  assert.ok(published.length >= 2, 'the flight that can be read is still replayed');
});

test('a mock with no readable capture says so and stays silent', async () => {
  const published: Snapshot[] = [];
  const mock = new MockTelemetry({
    fixtures: ['data/this-capture-is-not-here.capture'],
    reader,
    schema,
    publish: (snapshot: Snapshot) => {
      published.push(snapshot);
    },
    intervalMs: 5,
  } as MockOptions);

  mock.start();
  await sleep(40);
  assert.equal(published.length, 0, 'a mock with nothing to read publishes nothing, so the wall keeps its last frame');
  assert.equal(mock.getFixture(), null, 'the card says no capture is playing rather than naming one that is not');
  mock.stop();
  mock.stop();
});


test('blendSnapshots smooths numbers and nested gauges while holding discrete values', () => {
  const a = snapshotOf(`${fixtures}/ship.capture`, 20);
  const b = snapshotOf(`${fixtures}/ship.capture`, 21);
  const first: Snapshot = {
    ...a,
    values: { ...a.values, gauge: { current: 10, max: 100 }, flag: true, word: 'A' },
  };
  const second: Snapshot = {
    ...b,
    values: { ...b.values, gauge: { current: 30, max: 200 }, flag: false, word: 'B' },
  };
  const mid = blendSnapshots(first, second, 0.5, 12345);
  assert.strictEqual(mid.receivedAt, 12345);
  assert.strictEqual(typeof first.values.heading, 'number');
  assert.strictEqual(typeof second.values.heading, 'number');
  assert.strictEqual(mid.values.heading, ((first.values.heading as number) + (second.values.heading as number)) / 2);
  assert.deepStrictEqual(mid.values.gauge, { current: 20, max: 150 });
  assert.strictEqual(mid.values.flag, true);
  assert.strictEqual(mid.values.word, 'A');
  // A mode change is never blended across: the old mode holds until the new frame starts.
  const foot = snapshotOf(`${fixtures}/foot.capture`, 10);
  const held = blendSnapshots(a, foot, 0.5, 12345);
  assert.deepStrictEqual(held.values, a.values);
});

test('the smoothed mock keeps capture-frame time and publishes 30 fps sub-frames', async () => {
  const published: Snapshot[] = [];
  const mock = new MockTelemetry({
    fixtures: [`${fixtures}/ship.capture`],
    reader: createSnapshotReader(model, catalogue),
    schema,
    publish: (snapshot: Snapshot) => {
      published.push(snapshot);
    },
    intervalMs: 5,
    frameMs: 20,
  } as MockOptions);
  mock.start();
  await sleep(95);
  mock.stop();
  const captureSeqs = new Set(published.filter((snapshot) => snapshot.interpolated !== true).map((snapshot) => snapshot.seq));
  assert.ok(captureSeqs.size >= 2 && captureSeqs.size <= 8, `about four capture frames in 95 ms at 20 ms each (${captureSeqs.size})`);
  assert.ok(published.some((snapshot) => snapshot.interpolated === true), 'sub-frames are marked so the database skips them');
  const blended = published.find((snapshot) => snapshot.interpolated === true && typeof snapshot.values.heading === 'number'
    && Math.abs((snapshot.values.heading as number) - Math.round((snapshot.values.heading as number) / 3.6) * 3.6) > 1e-4);
  assert.ok(blended !== undefined, 'a heading sub-frame lies between two capture headings');
});

test('a slower frameMs slows capture-frame advance without lowering the publishing cadence', async () => {
  const published: Snapshot[] = [];
  const mock = new MockTelemetry({
    fixtures: [`${fixtures}/ship.capture`],
    reader: createSnapshotReader(model, catalogue),
    schema,
    publish: (snapshot: Snapshot) => {
      published.push(snapshot);
    },
    intervalMs: 10,
    frameMs: 80,
  } as MockOptions);
  mock.start();
  await sleep(220);
  mock.stop();
  const captureSeqs = new Set(published.filter((snapshot) => snapshot.interpolated !== true).map((snapshot) => snapshot.seq));
  const subFrames = published.filter((snapshot) => snapshot.interpolated === true).length;
  assert.ok(captureSeqs.size >= 2 && captureSeqs.size <= 4, `about three capture frames in 220 ms at 80 ms each (${captureSeqs.size})`);
  assert.ok(published.length >= captureSeqs.size * 3, `the 10 ms ticks keep publishing sub-frames between slower capture frames (${subFrames} sub-frames)`);
});
