// The palette's own contract: parsing the card's words, the URL pin the console prints, and the
// pin reader the wall uses. The round-trip test is the regression guard for the copied addresses
// the console prints — the emitter and the reader must speak one spelling.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_THEME,
  THEME_NAMES,
  THEME_SLOTS,
  colorText,
  defaultTheme,
  mergeTheme,
  parseColorText,
  parseThemeText,
  themeIsDefault,
  themePin,
  themeText,
  type Theme,
} from '../src/theme.ts';

function movedTheme(): Theme {
  const theme = defaultTheme();
  theme['fill'] = { r: 8, g: 33, b: 33, a: 0.82 };
  theme['ink'] = { r: 48, g: 207, b: 207, a: 1 };
  theme['ink-dim'] = { r: 37, g: 157, b: 157, a: 1 };
  theme['ink-faint'] = { r: 73, g: 212, b: 160, a: 1 };
  theme['glow-halo'] = { r: 123, g: 224, b: 224, a: 0.5 };
  return theme;
}

test('the stock palette names all fourteen slots and asks for no pin', () => {
  assert.deepStrictEqual(THEME_SLOTS.map((slot) => slot.name), THEME_NAMES);
  assert.strictEqual(THEME_NAMES.length, 14);
  for (const name of THEME_NAMES) assert.ok(DEFAULT_THEME[name], `${name} has a stock colour`);
  assert.strictEqual(themeIsDefault(defaultTheme()), true);
  assert.strictEqual(themePin(defaultTheme()), '');
  assert.deepStrictEqual(parseThemeText(''), null);
});

test('the pin the console prints is the pin the wall reads back', () => {
  const theme = movedTheme();
  const pin = themePin(theme);
  // The exact shape from the player's copied URL, with no `#` in the channel form.
  assert.strictEqual(
    pin,
    'fill:8-33-33-0.82;ink:48-207-207-1;ink-dim:37-157-157-1;ink-faint:73-212-160-1;glow-halo:123-224-224-0.5',
  );
  // A URL query decodes to the pin before the server reads it.
  const parsed = parseThemeText(decodeURIComponent(encodeURIComponent(pin)));
  assert.notStrictEqual(parsed, null);
  assert.deepStrictEqual(parsed, theme);
  const merged = mergeTheme(theme, parsed);
  assert.strictEqual(merged.problem, null);
  assert.deepStrictEqual(merged.theme, theme);
  // The same round-trip through the whole-palette form, including every slot.
  assert.deepStrictEqual(parseThemeText(themeText(theme)), theme);
  // A hand-written pin that kept the old `#` spelling is tolerated rather than refused.
  const hashed = parseThemeText('fill:#8-33-33-0.82');
  assert.deepStrictEqual(hashed?.['fill'], { r: 8, g: 33, b: 33, a: 0.82 });
  assert.deepStrictEqual(hashed?.['edge'], DEFAULT_THEME['edge']);
});

test('the exact copied overlay URL decodes to the player palette', () => {
  const url = new URL(
    'http://192.168.1.69:3500/overlay?token=zxcvbn4321hgfds87654&wallrgb=fill%3A8-33-33-0.82%3Bink%3A48-207-207-1%3Bink-dim%3A37-157-157-1%3Bink-faint%3A73-212-160-1%3Bglow-halo%3A123-224-224-0.5&layout=trouble',
  );
  assert.strictEqual(url.searchParams.get('token'), 'zxcvbn4321hgfds87654');
  assert.strictEqual(url.searchParams.get('layout'), 'trouble');
  assert.strictEqual(
    url.searchParams.get('wallrgb'),
    'fill:8-33-33-0.82;ink:48-207-207-1;ink-dim:37-157-157-1;ink-faint:73-212-160-1;glow-halo:123-224-224-0.5',
  );
  assert.deepStrictEqual(parseThemeText(url.searchParams.get('wallrgb') ?? ''), movedTheme());
});

test('an invalid pin is refused whole, never guessed at', () => {
  for (const bad of [
    '',
    'fill',
    'unknown:1-2-3-1',
    'fill:1-2-3',
    'fill:1-2-3-1-5',
    'fill:a-2-3-1',
    'fill:256-2-3-1',
    'fill:1-2-3-2',
    'fill:1-2-3--1',
    'fill:1-2-3-',
    ';',
  ]) {
    assert.strictEqual(parseThemeText(bad), null, `${JSON.stringify(bad)} should be refused`);
  }
});

test('the card words parse to channels while a hex keeps the slot alpha', () => {
  assert.deepStrictEqual(parseColorText('#22ff88', 0.4), { r: 34, g: 255, b: 136, a: 0.4 });
  assert.deepStrictEqual(parseColorText('#0af', 0.2), { r: 0, g: 170, b: 255, a: 0.2 });
  assert.deepStrictEqual(parseColorText('rgba(148, 230, 230, 0.82)', 1), { r: 148, g: 230, b: 230, a: 0.82 });
  assert.deepStrictEqual(parseColorText('12, 34, 56, 0.5', 1), { r: 12, g: 34, b: 56, a: 0.5 });
  assert.strictEqual(parseColorText('nope', 1), null);
  assert.strictEqual(colorText({ r: 255, g: 154, b: 60, a: 1 }), '#ff9a3c');
  assert.strictEqual(colorText({ r: 8, g: 10, b: 14, a: 0.82 }), 'rgba(8, 10, 14, 0.82)');
});

test('mergeTheme applies all-or-nothing and names the offending slot', () => {
  const current = defaultTheme();
  const reset = mergeTheme(current, { reset: true });
  assert.strictEqual(reset.problem, null);
  assert.deepStrictEqual(reset.theme, defaultTheme());
  const bad = mergeTheme(current, { fill: '#0a0c12', bogus: '#ffffff' });
  assert.match(String(bad.problem), /there is no colour called bogus/);
  assert.deepStrictEqual(bad.theme, current);
  const invalid = mergeTheme(current, { fill: 'not-a-colour' });
  assert.match(String(invalid.problem), /^fill needs a colour/);
  assert.deepStrictEqual(invalid.theme, current);
  assert.match(String(mergeTheme(current, []).problem), /the colours go in a list of named slots/);
  assert.match(String(mergeTheme(current, {}).problem), /name at least one colour/);
});
