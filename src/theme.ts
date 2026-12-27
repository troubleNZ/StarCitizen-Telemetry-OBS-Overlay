/**
 * The wall's palette.
 *
 * The player asked for the stylesheet itself to be selectable from the control page: the tint
 * behind a panel, the text, the glow, the accents. Those are the colours in
 * `public/overlay/overlay.css`, and this file is their only copy that exists as data — the
 * defaults here are the values that stylesheet ships with, and a wall document carries the
 * current ones so the overlay page paints them. There is no second palette anywhere: the
 * console's card, the control route and the overlay page all read this table.
 *
 * A colour is channels plus an alpha rather than a string, so the page can set one CSS
 * variable per colour and the stylesheet keeps its own fixed relationships (an accent border is
 * the accent at 0.3 whatever the accent is). Text and swatch forms are parsed here, once: the
 * console sends what the player typed and the browser only ever draws numbers it was given.
 */

/** Every colour the wall paints, in the order the console shows them. */
export interface ThemeSlot {
  /** The CSS variable this colour is set into — the page sets one variable per slot. */
  name: string;
  /** What the card calls it, in the player's words. */
  label: string;
  group: 'panel' | 'text' | 'accent';
}

export const THEME_SLOTS: ThemeSlot[] = [
  { name: 'fill', label: 'Panel background', group: 'panel' },
  { name: 'edge', label: 'Panel edge', group: 'panel' },
  { name: 'line', label: 'Button chip edge', group: 'panel' },
  { name: 'ink', label: 'Measurements', group: 'text' },
  { name: 'ink-dim', label: 'Panel labels', group: 'text' },
  { name: 'ink-faint', label: 'Dark text', group: 'text' },
  { name: 'glow-halo', label: 'Text glow', group: 'text' },
  { name: 'nav', label: 'Accent — nominal', group: 'accent' },
  { name: 'warn', label: 'Accent — caution', group: 'accent' },
  { name: 'danger', label: 'Accent — danger', group: 'accent' },
  { name: 'quantum', label: 'Accent — quantum', group: 'accent' },
  { name: 'life', label: 'Accent — all good', group: 'accent' },
  { name: 'foot', label: 'Accent — on foot', group: 'accent' },
  { name: 'dim', label: 'Accent — dim', group: 'accent' },
];

/** The slot names, in the same order, for the loops that take a name. */
export const THEME_NAMES: string[] = THEME_SLOTS.map((slot) => slot.name);

export interface ThemeColor {
  /** 0…255 */
  r: number;
  /** 0…255 */
  g: number;
  /** 0…255 */
  b: number;
  /** 0…1 — the tint's own see-through, which the wall paints over OBS's transparent body. */
  a: number;
}

/** Colours by slot name. Every name in `THEME_NAMES` is always present. */
export type Theme = Record<string, ThemeColor>;

/**
 * The shipped palette — the values `public/overlay/overlay.css` declares in `:root`, kept here so
 * the console can say what the stock wall looks like and a player can compare against it.
 *
 * `line` and `glow-halo` are the two names the stylesheet referenced but never gave a value: on
 * the stock sheet a button chip's border painted nothing and pressed text had no halo. The wall
 * owns them now, so they have a value and the look they were written for.
 */
export function defaultTheme(): Theme {
  const theme: Theme = {};
  for (const slot of THEME_SLOTS) theme[slot.name] = { r: 0, g: 0, b: 0, a: 1 };
  theme['fill'] = { r: 8, g: 10, b: 14, a: 0.82 };
  theme['edge'] = { r: 86, g: 215, b: 255, a: 0.22 };
  theme['line'] = { r: 86, g: 215, b: 255, a: 0.55 };
  theme['ink'] = { r: 232, g: 242, b: 248, a: 1 };
  theme['ink-dim'] = { r: 152, g: 168, b: 180, a: 1 };
  theme['ink-faint'] = { r: 98, g: 112, b: 124, a: 1 };
  theme['glow-halo'] = { r: 232, g: 242, b: 248, a: 0.5 };
  theme['nav'] = { r: 86, g: 215, b: 255, a: 1 };
  theme['warn'] = { r: 255, g: 182, b: 74, a: 1 };
  theme['danger'] = { r: 255, g: 79, b: 94, a: 1 };
  theme['quantum'] = { r: 177, g: 115, b: 255, a: 1 };
  theme['life'] = { r: 88, g: 215, b: 139, a: 1 };
  theme['foot'] = { r: 255, g: 138, b: 76, a: 1 };
  theme['dim'] = { r: 125, g: 139, b: 153, a: 1 };
  return theme;
}

/** The stock palette, by name — the only place the console's card learns what "stock" means. */
export const DEFAULT_THEME: Theme = defaultTheme();

/** A colour as CSS: the form the page sets into its variable, and the form a card prints. */
export function cssColor(color: ThemeColor): string {
  return `rgba(${color.r}, ${color.g}, ${color.b}, ${color.a})`;
}

/** The channels alone, so the stylesheet can put its own alpha on them. */
export function channelText(color: ThemeColor): string {
  return `${color.r}, ${color.g}, ${color.b}`;
}

/** What a card prints for a colour: hex when it is solid, the rgba form when it is see-through. */
export function colorText(color: ThemeColor): string {
  if (color.a >= 1) {
    return `#${color2(color.r)}${color2(color.g)}${color2(color.b)}`;
  }
  return cssColor(color);
}

function color2(value: number): string {
  const hex = Math.round(value).toString(16);
  return hex.length === 1 ? `0${hex}` : hex;
}

/**
 * A colour the player wrote, or `null`.
 *
 * Accepted: `#rgb`, `#rrggbb`, `#rrggbbaa`, `rgb(r, g, b)`, `rgba(r, g, b, a)`, or a bare
 * `r, g, b` / `r, g, b, a`. A value with no alpha keeps the slot's current one — the ask's
 * "type a hex code" and the ask's "the alpha" are the same field this way, and typing a hex
 * never silently turns a translucent panel opaque.
 */
export function parseColorText(text: string, keepAlpha: number): ThemeColor | null {
  const words = text.trim();
  if (words === '') return null;
  const channels: number[] = [];
  let alpha: number | null = null;

  if (words.startsWith('#')) {
    const hex = words.slice(1);
    const digits: number[] = [];
    for (const character of hex) {
      const value = '0123456789abcdef'.indexOf(character.toLowerCase());
      if (value < 0) return null;
      digits.push(value);
    }
    if (digits.length === 3) {
      for (const nibble of digits) channels.push(nibble * 17);
    } else if (digits.length === 6 || digits.length === 8) {
      for (let at = 0; at + 1 < digits.length; at += 2) channels.push(digits[at] * 16 + digits[at + 1]);
      if (digits.length === 8) alpha = channels[3] / 255;
    } else {
      return null;
    }
  } else {
    /* `rgb(…)`, `rgba(…)` and the bare list are all the same numbers once the words are off. */
    const bare = words.replace(/^rgba?\s*\(/i, '').replace(/\)\s*$/i, '').replace(/\s+/g, ',');
    for (const piece of bare.split(/[,;/]/)) {
      if (piece === '') continue;
      const value = Number(piece);
      if (!Number.isFinite(value)) return null;
      if (channels.length === 3) alpha = value;
      else channels.push(value);
    }
  }

  if (channels.length !== 3) return null;
  const color: number[] = [];
  for (const value of channels) {
    const whole = Math.round(value);
    if (whole < 0 || whole > 255) return null;
    color.push(whole);
  }
  let seen = keepAlpha;
  if (alpha !== null) {
    if (alpha < 0 || alpha > 1) return null;
    /* Two decimals: the alpha a card can type back is the alpha it prints. */
    seen = Math.round(alpha * 100) / 100;
  }
  return { r: color[0], g: color[1], b: color[2], a: seen };
}

/**
 * A theme document against the colours as they are now: the merged palette plus the reason the
 * document was refused, or `null` when it was applied.
 *
 * All or nothing, in the shape every control route uses: a document with one bad value changes
 * nothing, and the reason names the slot and what it was given, because the player's own words
 * are what comes back. An unknown slot name is refused rather than ignored — a typo would else
 * quietly paint nothing.
 */
export function mergeTheme(current: Theme, document: unknown): { theme: Theme; problem: string | null } {
  if (typeof document !== 'object' || document === null || Array.isArray(document)) {
    return { theme: current, problem: 'the colours go in a list of named slots, as in {"warn": "#ff9a3c"}' };
  }
  const body = document as Record<string, unknown>;
  /* The reset word: the stock palette, which is what a player who wants to start over presses. */
  if (body.reset === true && Object.keys(body).length === 1) {
    return { theme: defaultTheme(), problem: null };
  }
  if (Object.keys(body).length === 0) {
    return { theme: current, problem: 'name at least one colour to change — `{"fill": "#0a0c12"}` sets the panel background' };
  }
  const merged: Theme = {};
  for (const name of THEME_NAMES) merged[name] = { ...current[name] };
  for (const key of Object.keys(body)) {
    if (THEME_NAMES.indexOf(key) < 0) {
      return { theme: current, problem: `there is no colour called ${key} — the wall paints only these: ${THEME_NAMES.join(', ')}` };
    }
    const given = body[key];
    const keep = current[key].a;
    let color: ThemeColor | null = null;
    if (typeof given === 'string') color = parseColorText(given, keep);
    else if (typeof given === 'object' && given !== null && !Array.isArray(given)) {
      /* The channels form, which is what a card sends for a swatch it already has as numbers. */
      const raw = given as Record<string, unknown>;
      const parts = [raw.r, raw.g, raw.b];
      let known = true;
      const whole: number[] = [];
      for (const value of parts) {
        if (typeof value !== 'number' || !Number.isFinite(value)) known = false;
        else whole.push(Math.round(value));
      }
      if (known && whole.every((value) => value >= 0 && value <= 255)) {
        let alpha = keep;
        if (typeof raw.a === 'number' && Number.isFinite(raw.a) && raw.a >= 0 && raw.a <= 1) alpha = Math.round(raw.a * 100) / 100;
        color = { r: whole[0], g: whole[1], b: whole[2], a: alpha };
      }
    }
    if (color === null) {
      return {
        theme: current,
        problem: `${key} needs a colour: a hex code (#ff9a3c), \`rgb(255, 154, 60)\` or \`rgba(255, 154, 60, 0.5)\` for a see-through one`,
      };
    }
    merged[key] = color;
  }
  return { theme: merged, problem: null };
}

/** Whether one theme is the stock one, which is what the card says back after a reset. */
export function themeIsDefault(theme: Theme): boolean {
  for (const name of THEME_NAMES) {
    const color = theme[name];
    const stock = DEFAULT_THEME[name];
    if (color.r !== stock.r || color.g !== stock.g || color.b !== stock.b || color.a !== stock.a) return false;
  }
  return true;
}
