// The look numbers' contract: the one place their bounds, words, and merged values are judged.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  accentEdge,
  defaultLook,
  lookBounds,
  lookEditFrom,
  lookErrors,
  lookIsDefault,
  lookPin,
  lookText,
  mergeLookEdit,
  mergeLookText,
  parseLookDocument,
  parseLookText,
} from '../src/look.ts';

test('the stock look is the documented default and asks nothing of an address', () => {
  const stock = defaultLook();
  assert.deepStrictEqual(stock, { cornerRadius: 2, edgeSize: 1, accentStrength: 100 });
  assert.strictEqual(lookIsDefault(stock), true);
  assert.strictEqual(lookPin(stock), '');
  assert.deepStrictEqual(lookErrors(stock), []);
  // The whole document is every key, so a saved wall carries the look it was painted with.
  assert.strictEqual(lookText(stock), 'corner-radius=2;edge-size=1;accent-strength=100');
});

test('a player document keeps the numbers it did not name', () => {
  const merged = mergeLookText(defaultLook(), 'corner-radius=7;edge-size=3');
  assert.deepStrictEqual(merged.look, { cornerRadius: 7, edgeSize: 3, accentStrength: 100 });
  assert.strictEqual(merged.problem, null);
  // An address's own document reads the same three numbers.
  const pinned = parseLookDocument('accent-strength=160');
  assert.deepStrictEqual(pinned, { cornerRadius: 2, edgeSize: 1, accentStrength: 160 });
  // The pin carries only what moved, which is what makes an unedited link stay short.
  assert.strictEqual(lookPin(pinned ?? defaultLook()), 'accent-strength=160');
  // A partial edit merges the same way.
  const read = parseLookText('edge-size=4');
  assert.deepStrictEqual(read.edit, { edgeSize: 4 });
  assert.strictEqual(read.problem, null);
  assert.deepStrictEqual(mergeLookEdit({ cornerRadius: 9, edgeSize: 1, accentStrength: 100 }, read.edit),
    { cornerRadius: 9, edgeSize: 4, accentStrength: 100 });
});

test('a look pin round-trips through the address as the wall reads it', () => {
  const look = { cornerRadius: 6, edgeSize: 3, accentStrength: 175 };
  const pin = lookPin(look);
  assert.strictEqual(pin, 'corner-radius=6;edge-size=3;accent-strength=175');
  const decoded = decodeURIComponent(encodeURIComponent(pin));
  assert.deepStrictEqual(parseLookDocument(decoded), look);
  assert.strictEqual(parseLookText(decoded).problem, null);
  // A moved look merges onto the app's current look without resetting the parts it did not pin.
  const merged = mergeLookText({ cornerRadius: 9, edgeSize: 1, accentStrength: 100 }, 'accent-strength=160');
  assert.deepStrictEqual(merged.look, { cornerRadius: 9, edgeSize: 1, accentStrength: 160 });
  assert.strictEqual(merged.problem, null);
});

test('the look companion on the copied overlay URL decodes to the player look', () => {
  const url = new URL(
    'http://192.168.1.69:3500/overlay?token=zxcvbn4321hgfds87654&wallrgb=fill%3A8-33-33-0.82%3Bink%3A48-207-207-1%3Bink-dim%3A37-157-157-1%3Bink-faint%3A73-212-160-1%3Bglow-halo%3A123-224-224-0.5&layout=trouble&look=corner-radius%3D6%3Bedge-size%3D3%3Baccent-strength%3D175',
  );
  assert.strictEqual(
    url.searchParams.get('look'),
    'corner-radius=6;edge-size=3;accent-strength=175',
  );
  assert.deepStrictEqual(parseLookDocument(url.searchParams.get('look') ?? ''), {
    cornerRadius: 6,
    edgeSize: 3,
    accentStrength: 175,
  });
});

test('bounds refuse outside the range and name the range the card renders', () => {
  const bounds = lookBounds();
  assert.deepStrictEqual(bounds, {
    cornerRadius: { min: 0, max: 16, step: 1, default: 2 },
    edgeSize: { min: 1, max: 6, step: 1, default: 1 },
    accentStrength: { min: 0, max: 250, step: 5, default: 100 },
  });
  for (const [words, reason] of [
    ['corner-radius=17', 'corner-radius needs a whole number between 0 and 16 in steps of 1'],
    ['corner-radius=-1', 'corner-radius needs a whole number between 0 and 16 in steps of 1'],
    ['edge-size=0', 'edge-size needs a whole number between 1 and 6 in steps of 1'],
    ['accent-strength=255', 'accent-strength needs a whole number between 0 and 250 in steps of 5'],
    ['accent-strength=147', 'accent-strength needs a whole number between 0 and 250 in steps of 5'],
  ]) {
    const merged = mergeLookText(defaultLook(), words);
    assert.strictEqual(merged.problem, reason);
    assert.deepStrictEqual(merged.look, defaultLook()); // nothing half-applied
  }
  // The endpoints themselves are legal, so the card's extremes are the server's.
  assert.deepStrictEqual(mergeLookText(defaultLook(), 'corner-radius=0;edge-size=6;accent-strength=250').look,
    { cornerRadius: 0, edgeSize: 6, accentStrength: 250 });
  assert.deepStrictEqual(lookErrors({ cornerRadius: 40, edgeSize: 1, accentStrength: 100 }),
    ['corner-radius needs a whole number between 0 and 16 in steps of 1']);
});

test('an unknown word or a half pair is refused, never ignored', () => {
  const unknown = parseLookText('corner-radius=7;corner=3');
  assert.strictEqual(String(unknown.problem),
    '"corner" is not a look this tool reads — the words are corner-radius, edge-size and accent-strength');
  const half = parseLookText('edge-size');
  assert.match(String(half.problem), /"edge-size" is not a look this tool reads/);
  // A blank document asks for nothing rather than for the stock look.
  assert.strictEqual(parseLookText('').problem, null);
  assert.deepStrictEqual(parseLookText('').edit, {});
  assert.strictEqual(mergeLookText(defaultLook(), '').problem, null);
});

test('an API body reads the same words, and reset asks for the stock look', () => {
  const typed = lookEditFrom({ 'edge-size': 3, 'accent-strength': 150 });
  assert.deepStrictEqual(typed.edit, { edgeSize: 3, accentStrength: 150 });
  assert.strictEqual(typed.problem, null);
  assert.deepStrictEqual(lookEditFrom({ reset: true }).edit,
    { cornerRadius: 2, edgeSize: 1, accentStrength: 100 });
  assert.strictEqual(lookEditFrom({ cornerSize: 4 }).problem,
    '"cornerSize" is not a look this tool reads — the words are corner-radius, edge-size and accent-strength');
  assert.strictEqual(lookEditFrom({ 'edge-size': 1.5 }).problem, 'edge-size needs a whole number');
  assert.strictEqual(lookEditFrom({ 'edge-size': 9 }).problem,
    'edge-size needs a whole number between 1 and 6 in steps of 1');
  assert.match(String(lookEditFrom(undefined).problem), /the look needs \{"corner-radius"/);
  // A string body is the same document the address carries.
  assert.deepStrictEqual(lookEditFrom('edge-size=2').edit, { edgeSize: 2 });
});

test('an accent edge is that accent colour at a percentage of its own alpha', () => {
  const danger = { r: 255, g: 60, b: 60, a: 0.8 };
  // The stock strength keeps the accent's own alpha, which is what the shipped sheet drew.
  assert.deepStrictEqual(accentEdge(danger, 100), danger);
  // The colour never moves; only its alpha does.
  const loud = accentEdge(danger, 250);
  assert.deepStrictEqual(loud, { r: 255, g: 60, b: 60, a: 1 });
  assert.deepStrictEqual(accentEdge(danger, 0), { r: 255, g: 60, b: 60, a: 0 });
  // The alpha is a proportion of the accent's own, clamped to one, so a loud accent
  // caps at solid rather than inventing a new colour.
  assert.deepStrictEqual(accentEdge(danger, 150), { r: 255, g: 60, b: 60, a: 1 });
  // A different accent keeps its own colour at the same strength — no invented teal.
  assert.deepStrictEqual(accentEdge({ r: 20, g: 220, b: 200, a: 0.5 }, 150),
    { r: 20, g: 220, b: 200, a: 0.75 });
  assert.deepStrictEqual(accentEdge({ r: 0, g: 0, b: 0, a: 0.04 }, 180), { r: 0, g: 0, b: 0, a: 0.07 });
});
