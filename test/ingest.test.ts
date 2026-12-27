// The wire: bytes -> decoded frames, and the catalogue's `path`s -> the codec's field names.
//
// The capture format is whatever the Rust client crate writes (`capture::write_file`), so the
// framing tests here are about that format rather than about a format we chose: a capture file is a
// sequence of varint-length-delimited `TelemetryStreamResponse` messages, with no header and no
// timestamps. The fixtures are CIG's own captures, so the round-trip test below is against bytes the
// SDK produced, not bytes we wrote.
import { readFileSync } from 'node:fs';
import { camelCase, frameCodec, readCapture, readPath, readRecords, validateCataloguePaths, writeCapture, type FrameCodec, type PathShape } from '../src/ingest.ts';
import { catalogue, codec, fixtures, model, schema } from './support.ts';
import assert from 'node:assert/strict';
import test from 'node:test';

const shipFrames = readCapture(`${fixtures}/ship.capture`);
const footFrames = readCapture(`${fixtures}/foot.capture`);

// ---------------------------------------------------------------------------
// The capture framing
// ---------------------------------------------------------------------------
test('a capture is length-delimited records, and the framing round-trips byte for byte', () => {
  // The committed capture decodes to records, and re-framing those records gives the same file back.
  const records = readCapture(`${fixtures}/menu.capture`);
  assert.deepStrictEqual(readRecords(writeCapture(records)), records);
  const demo = readCapture(`${fixtures}/demo.capture`);
  assert.deepStrictEqual(readRecords(writeCapture(demo)), demo);
  // And the file itself is exactly what re-framing its records produces: the varint framing is the
  // file format, not something we wrap around it.
  assert.deepStrictEqual(writeCapture(demo), readFileSync(`${fixtures}/demo.capture`));
  // A length over 127 needs a second prefix byte, which is where a naive one-byte framing breaks.
  const long = writeCapture([Buffer.alloc(200, 0x20)]);
  assert.strictEqual(long.length, 202);
  assert.strictEqual(readRecords(long)[0].length, 200);
  // An empty capture is zero records, not one empty record.
  assert.strictEqual(readRecords(writeCapture([])).length, 0);
  // A zero-length record is legal and distinct from no record.
  assert.strictEqual(readRecords(writeCapture([Buffer.alloc(0)]))[0].length, 0);
});

test('a truncated capture is an error, never a short frame', () => {
  // A length prefix whose continuation bit is still set when the file ends.
  assert.throws(() => readRecords(Buffer.from([0x80])), /truncated length prefix/);
  // A prefix promising more bytes than the file has.
  assert.throws(() => readRecords(Buffer.from([0x05, 0x01])), /truncated record/);
  // A prefix that never terminates: five continuation bytes is past the 32-bit window.
  assert.throws(() => readRecords(Buffer.from([0x80, 0x80, 0x80, 0x80, 0x80, 0x01])), /length prefix too long/);
  // Half of a real capture, which is what a torn file looks like: the prefix promises the whole
  // frame, and the bytes are not there.
  const torn = writeCapture([shipFrames[0]]).slice(0, 10);
  assert.throws(() => readRecords(torn), /truncated record/);
});

// ---------------------------------------------------------------------------
// The codec, against CIG's own bytes
// ---------------------------------------------------------------------------
test('a frame decodes and re-encodes to the same bytes the SDK wrote', () => {
  const decoded = codec.decode(shipFrames[0]);
  assert.ok(typeof decoded === 'object');
  // `responseSerialize` is the SDK's own encoder, so the round-trip is the SDK agreeing with itself.
  assert.strictEqual(Buffer.compare(codec.encode(decoded as Record<string, unknown>), shipFrames[0]), 0);
  // The mock replays through this same codec, so a fixture frame and a live frame are decoded by one
  // definition rather than two: a second codec built from the same schema reads the same bytes.
  const shared: FrameCodec = frameCodec(schema);
  assert.deepStrictEqual(shared.decode(shipFrames[0]), decoded);
});

test("an enum decodes to the name the schema gives it, and the schema's prefix is kept", () => {
  const frame = codec.decode(shipFrames[3]);
  assert.strictEqual(readPath(frame, 'actor.state.locomotion'), 'ACTOR_LOCOMOTION_STATE_SEATED');
  assert.strictEqual(readPath(frame, 'weapons.preset_name'), 'All Weapons');
  // A repeated scalar arrives as an array, in the face order the catalogue's `extract` assumes.
  assert.deepStrictEqual(readPath(frame, 'vehicle.state.shields.faces'), [1, 1, 1, 1]);
});

test('a ship frame carries the vehicle sub-frame and a foot frame does not', () => {
  // This is the whole of the mode swap: the sub-frame's absence, not a flag.
  const ship = codec.decode(shipFrames[0]);
  const foot = codec.decode(footFrames[0]);
  assert.notStrictEqual(readPath(ship, 'vehicle.state.shields.level'), undefined);
  assert.strictEqual(readPath(foot, 'vehicle.state.shields.level'), undefined);
  assert.notStrictEqual(readPath(foot, 'actor.state.locomotion'), undefined);
  // The on-foot frame still carries the game sub-frame, which is always present.
  assert.notStrictEqual(readPath(foot, 'game'), undefined);
});

// ---------------------------------------------------------------------------
// readPath: absence is not zero
// ---------------------------------------------------------------------------
test('a present leaf keeps its value, including 0, false and the empty string', () => {
  const frame: Record<string, Record<string, unknown>> = {
    sub: { zero: 0, off: false, blank: '', nested: { deep: true } },
  };
  assert.strictEqual(readPath(frame, 'sub.zero'), 0);
  assert.strictEqual(readPath(frame, 'sub.off'), false);
  assert.strictEqual(readPath(frame, 'sub.blank'), '');
  assert.strictEqual(readPath(frame, 'sub.nested.deep'), true);
});

test('an absent path is undefined, and so is a path through a scalar', () => {
  const frame: Record<string, Record<string, unknown>> = { sub: { zero: 0 } };
  assert.strictEqual(readPath(frame, 'sub.missing'), undefined);
  assert.strictEqual(readPath(frame, 'sub.missing.deeper'), undefined);
  // Walking through a leaf that is not a message must not throw.
  assert.strictEqual(readPath(frame, 'sub.zero.deeper'), undefined);
  assert.strictEqual(readPath(null, 'anything'), undefined);
  // A real frame's absent sub-frame reads the same way, which is what makes a panel show no data
  // rather than a zero.
  const foot = codec.decode(footFrames[0]);
  assert.strictEqual(readPath(foot, 'vehicle.state.health'), undefined);
});

// ---------------------------------------------------------------------------
// The catalogue's snake_case paths against the codec's camelCase names
// ---------------------------------------------------------------------------
test('a snake_case path maps segment by segment, and digits count as name characters', () => {
  assert.strictEqual(camelCase('ifcs_g_safe'), 'ifcsGSafe');
  assert.strictEqual(camelCase('veh_name'), 'vehName');
  assert.strictEqual(camelCase('force_feedback'), 'forceFeedback');
  assert.strictEqual(camelCase('boost_2_speed'), 'boost2Speed');
  // A segment with no underscore is already the codec's name.
  assert.strictEqual(camelCase('hull'), 'hull');
});

test('a catalogue path is read through its camelCase name, not its own', () => {
  const frame = codec.decode(shipFrames[0]);
  // `weapons.settings.gimbals_locked` is how the catalogue spells it; the codec names it
  // `gimbalsLocked`.
  assert.strictEqual(readPath(frame, 'weapons.settings.gimbals_locked'), readPath(frame, 'weapons.settings.gimbalsLocked'));
});

test('repeated fields are found from the schema, and a path the schema lacks is absent', () => {
  const paths = [
    'vehicle.state.shields.faces',
    'actor.state.location.hierarchy',
    'events.events',
    'game.debug.fps',
    'actor.state.locomotion',
    'vehicle.state.power.weapons',
    'not.a.real.path',
  ];
  const shapes: Record<string, PathShape> = validateCataloguePaths(model, paths);
  assert.strictEqual(shapes['vehicle.state.shields.faces'].repeated, true);
  assert.strictEqual(shapes['actor.state.location.hierarchy'].repeated, true);
  assert.strictEqual(shapes['events.events'].repeated, true);
  assert.strictEqual(shapes['game.debug.fps'].repeated, false);
  assert.strictEqual(shapes['actor.state.locomotion'].repeated, false);
  // `power.weapons` is a Bool about the weapons system, not the repeated weapons list: the root the
  // path is resolved from is what tells them apart.
  assert.strictEqual(shapes['vehicle.state.power.weapons'].repeated, false);
  // A path the schema does not have is simply not in the result. `shapes[...]` is `undefined` for
  // both "not asked about" and "not in the schema", so the test asks about it explicitly.
  assert.strictEqual(Object.keys(shapes).includes('not.a.real.path'), false);
  assert.strictEqual(shapes['not.a.real.path'], undefined);
});

test('every catalogue path resolves, or the catalogue is newer than the schema', () => {
  const paths: string[] = Object.values(catalogue.byId).map((field) => field.path).filter((path) => path !== undefined);
  const shapes = validateCataloguePaths(model, paths);
  const missing = paths.filter((path) => !Object.keys(shapes).includes(path));
  assert.deepStrictEqual(missing, []);
  // The camel forms are what the codec actually names, so a mismatch would be a silent no-data bug.
  for (const path of paths) {
    assert.strictEqual(shapes[path].camel, path.split('.').map(camelCase).join('.'));
  }
});
