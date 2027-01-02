// A saved wall profile: the layout document plus optional colours and Look numbers.
//
// The file is the same layout JSON `data/layout.json` uses, with two optional top-level keys:
// `theme` (all fourteen wall colours in channel form) and `look` (`cornerRadius`, `edgeSize`,
// `accentStrength`). Old layout-only files load unchanged because both keys are absent. When the
// console's save/load checkmark is off, neither key is written; when it is on, both are written and
// validated through the same theme/look codecs the cards use.
import { layoutJson, parseLayout, type Layout } from './layout.ts';
import { DEFAULT_THEME, mergeTheme, type Theme } from './theme.ts';
import { lookErrors, type Look } from './look.ts';

export interface SavedWallAppearance {
  theme?: Theme;
  look?: Look;
}

export interface SavedWall extends SavedWallAppearance {
  layout: Layout;
}

/** The saved-wall file text: the layout JSON, plus optional theme/look when the checkmark is on. */
export function savedWallJson(layout: Layout, appearance?: SavedWallAppearance): string {
  const document = JSON.parse(layoutJson(layout)) as Record<string, unknown>;
  if (appearance?.theme !== undefined) document.theme = appearance.theme;
  if (appearance?.look !== undefined) document.look = appearance.look;
  if (appearance?.theme === undefined && appearance?.look === undefined) return layoutJson(layout);
  return `${JSON.stringify(document, null, 2)}\n`;
}

/**
 * Read a saved profile from disk. The layout part uses `parseLayout`; the optional appearance parts
 * are checked against the one palette and Look tables rather than trusted, so a hand-edited or
 * damaged file is refused with the offending slot/word and never half-applied.
 */
export function parseSavedWall(text: string): SavedWall {
  const parsed = JSON.parse(text);
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new TypeError('saved wall must be an object');
  }
  const layout = parseLayout(text);
  const record = parsed as Record<string, unknown>;
  const out: SavedWall = { layout };
  if (record.theme !== undefined) {
    const merged = mergeTheme(DEFAULT_THEME, record.theme);
    if (merged.problem !== null) throw new TypeError(`saved wall colours are invalid: ${merged.problem}`);
    out.theme = merged.theme;
  }
  if (record.look !== undefined) out.look = parseSavedLook(record.look);
  return out;
}

function parseSavedLook(value: unknown): Look {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError('saved wall look must be an object with cornerRadius, edgeSize and accentStrength');
  }
  const raw = value as Record<string, unknown>;
  if (
    typeof raw.cornerRadius !== 'number' ||
    typeof raw.edgeSize !== 'number' ||
    typeof raw.accentStrength !== 'number'
  ) {
    throw new TypeError('saved wall look needs whole numbers for cornerRadius, edgeSize and accentStrength');
  }
  const look: Look = {
    cornerRadius: raw.cornerRadius,
    edgeSize: raw.edgeSize,
    accentStrength: raw.accentStrength,
  };
  const faults = lookErrors(look);
  if (faults.length > 0) throw new TypeError(`saved wall look is invalid: ${faults.join('; ')}`);
  return look;
}
