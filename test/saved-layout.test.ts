// Saved wall profiles: layout-only files stay plain, styled profiles round-trip colours and Look.
import assert from 'node:assert/strict';
import test from 'node:test';
import { defaultLayout, layoutJson } from '../src/layout.ts';
import { defaultTheme, type Theme } from '../src/theme.ts';
import type { Look } from '../src/look.ts';
import { parseSavedWall, savedWallJson } from '../src/saved-layout.ts';
import { catalogue } from './support.ts';
import { createPanels } from '../src/panels.ts';

const panels = createPanels(catalogue);

test('a layout-only saved wall is plain layout JSON and loads with no appearance', () => {
  const layout = defaultLayout(panels, 70);
  const text = savedWallJson(layout);
  assert.strictEqual(text, layoutJson(layout));
  const parsed = parseSavedWall(text);
  assert.strictEqual(parsed.theme, undefined);
  assert.strictEqual(parsed.look, undefined);
  assert.strictEqual(layoutJson(parsed.layout), layoutJson(layout));
  // A pre-existing file with no theme/look keys is the same document with the same absent style.
  const old = parseSavedWall(layoutJson(layout));
  assert.strictEqual(old.theme, undefined);
  assert.strictEqual(old.look, undefined);
});

test('a styled saved wall round-trips full colours and Look numbers beside its layout', () => {
  const layout = defaultLayout(panels, 70);
  const theme: Theme = defaultTheme();
  theme['fill'] = { r: 8, g: 33, b: 33, a: 0.82 };
  theme['ink'] = { r: 48, g: 207, b: 207, a: 1 };
  const look: Look = { cornerRadius: 6, edgeSize: 3, accentStrength: 175 };
  const text = savedWallJson(layout, { theme, look });
  const raw = JSON.parse(text) as Record<string, unknown>;
  assert.ok(raw.theme !== undefined, 'the saved JSON carries the colours');
  assert.ok(raw.look !== undefined, 'the saved JSON carries the Look numbers');
  assert.strictEqual(raw.cell, layout.cell);
  const parsed = parseSavedWall(text);
  assert.strictEqual(layoutJson(parsed.layout), layoutJson(layout));
  assert.deepStrictEqual(parsed.theme, theme);
  assert.deepStrictEqual(parsed.look, look);
});

test('a damaged saved appearance is refused whole with the offending slot or Look word', () => {
  const layout = defaultLayout(panels, 70);
  const base = JSON.parse(layoutJson(layout)) as Record<string, unknown>;
  assert.throws(
    () => parseSavedWall(JSON.stringify({ ...base, theme: { fill: '#0a0c12', bogus: '#ffffff' } })),
    /saved wall colours are invalid: there is no colour called bogus/,
  );
  assert.throws(
    () => parseSavedWall(JSON.stringify({ ...base, theme: { fill: 'not-a-colour' } })),
    /saved wall colours are invalid: fill needs a colour/,
  );
  assert.throws(
    () => parseSavedWall(JSON.stringify({ ...base, look: { cornerRadius: 6, edgeSize: 9, accentStrength: 100 } })),
    /saved wall look is invalid: edge-size needs a whole number between 1 and 6 in steps of 1/,
  );
  assert.throws(
    () => parseSavedWall(JSON.stringify({ ...base, look: { cornerRadius: 6, edgeSize: '3', accentStrength: 100 } })),
    /saved wall look needs whole numbers/,
  );
  assert.throws(
    () => parseSavedWall(JSON.stringify({ ...base, look: { cornerRadius: 6, edgeSize: 3, accentStrength: 147 } })),
    /accent-strength needs a whole number between 0 and 250 in steps of 5/,
  );
  assert.throws(() => parseSavedWall('[]'), /saved wall must be an object/);
});
