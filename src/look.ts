/**
 * The look numbers that sit beside the colours.
 *
 * `src/theme.ts` owns what the wall is *painted in*. This owns the three shapes that belong to the
 * same card and the same copied address and are not colours: how round a panel's corners are, how
 * thick its edge is, and how strong an accent's own edge and glow read. `GLOW` in `.env` scaled the
 * whole wall's pulse from `.env`; these belong to the player's card because the ask that put the
 * colours there asked for the corner and the edge beside them — and a control the player cannot
 * reach from the page is a control the page should not pretend to have.
 *
 * Bounds live here and travel to the console in the status payload, which is why the card draws its
 * slider range out of `LookBounds` rather than typing one: a page that hard-codes `0…12` and a
 * server that accepts `20` is one bug waiting in front of a player. Refusals name the reason and
 * keep the current values, the same rule `COVERAGE_CAP` and `Layout.hotasScale` follow.
 *
 * Accent strength is a percentage rather than a raw alpha so the card's slider is about the look
 * ("how loud the accents read") and not about a number a player would have to know the meaning of.
 * It is one value for the whole wall: the accents' own colours are already six separate slots in
 * the palette, and each one's edge and glow are *that* colour at a proportion of its own alpha —
 * which is why there is no per-accent control here and why a colour the player sets stays the
 * colour that paints. `accentEdge` is the whole of that rule, and the wall is the only place that
 * applies it, so the derived edge cannot be spelled differently in a stylesheet.
 *
 * The document codec is the address codec: `lookText` prints it, `parseLookText` reads it, and
 * `parseLookText` is strict about the three names rather than ignoring what it does not know. A
 * typo in a pasted link is a wall that keeps the app's look and a page that says which one it kept.
 *
 * `mergeLookEdit` answers a whole edit rather than throwing so the card and the API can name the
 * reason in the player's words.
 */

import type { ThemeColor } from './theme.ts';

export interface Look {
  cornerRadius: number;
  edgeSize: number;
  accentStrength: number;
}

/** The three settings, as the one order every reader walks. */
export type LookKey = 'cornerRadius' | 'edgeSize' | 'accentStrength';

export const LOOK_KEYS: LookKey[] = ['cornerRadius', 'edgeSize', 'accentStrength'];

/** How each key is written in a document, and what it means on the wall. */
const LOOK_WORDS: Record<LookKey, string> = {
  cornerRadius: 'corner-radius',
  edgeSize: 'edge-size',
  accentStrength: 'accent-strength',
};

/** The words a player types, back to the field they set. */
const LOOK_FIELDS: Record<string, LookKey> = {
  'corner-radius': 'cornerRadius',
  'edge-size': 'edgeSize',
  'accent-strength': 'accentStrength',
};

export interface LookBounds {
  cornerRadius: { min: number; max: number; step: number; default: number };
  edgeSize: { min: number; max: number; step: number; default: number };
  accentStrength: { min: number; max: number; step: number; default: number };
}

/** The bounds every reader shares — the card renders these, and the refusals quote them. */
export const CORNER_MIN = 0;
export const CORNER_MAX = 16;
export const CORNER_DEFAULT = 2;
export const EDGE_MIN = 1;
export const EDGE_MAX = 6;
export const EDGE_DEFAULT = 1;
export const ACCENT_MIN = 0;
export const ACCENT_MAX = 250;
export const ACCENT_DEFAULT = 100;

export function lookBounds(): LookBounds {
  return {
    cornerRadius: { min: CORNER_MIN, max: CORNER_MAX, step: 1, default: CORNER_DEFAULT },
    edgeSize: { min: EDGE_MIN, max: EDGE_MAX, step: 1, default: EDGE_DEFAULT },
    accentStrength: { min: ACCENT_MIN, max: ACCENT_MAX, step: 5, default: ACCENT_DEFAULT },
  };
}

/** The look the shipped stylesheet was drawn for. */
export function defaultLook(): Look {
  return { cornerRadius: CORNER_DEFAULT, edgeSize: EDGE_DEFAULT, accentStrength: ACCENT_DEFAULT };
}

export function lookIsDefault(look: Look): boolean {
  const stock = defaultLook();
  return LOOK_KEYS.every(key => look[key] === stock[key]);
}

/** Why a look is not one this tool can paint, in words a player can act on. */
export function lookErrors(look: Look): string[] {
  const bounds = lookBounds();
  const faults: string[] = [];
  for (const key of LOOK_KEYS) {
    const bound = bounds[key];
    if (
      !Number.isFinite(look[key]) || !Number.isInteger(look[key]) ||
      look[key] < bound.min || look[key] > bound.max || (look[key] - bound.default) % bound.step !== 0
    ) {
      faults.push(`${LOOK_WORDS[key]} needs a whole number between ${bound.min} and ${bound.max} in steps of ${bound.step}`);
    }
  }
  return faults;
}

/**
 * A partial look — what one `key=value` pair or one slider asks for. An absent key means "keep
 * the value the app paints now", which is what makes a link that changed one thing still a link:
 * a pin that silently reset the other two would repaint a wall the player never chose.
 */
export interface LookEdit {
  cornerRadius?: number;
  edgeSize?: number;
  accentStrength?: number;
}

/**
 * Read a player's document — `corner-radius=4; edge-size=2` — into an edit. The same three names
 * the API body and the address use, so one typo cannot mean different things in two places. An
 * empty or unreadable document is `null`; anything out of range names the reason instead, because
 * a pasted link whose numbers were edited by hand is a fact the page should state rather than a
 * wall that quietly paints stock corners.
 */
export function parseLookText(text: string): { edit: LookEdit; problem: string | null } {
  const edit: LookEdit = {};
  for (const part of decodeURIComponent(text).split(';')) {
    const pair = /^\s*([a-z-]+)\s*=\s*(-?\d+)\s*$/.exec(part);
    if (pair === null) {
      return {
        edit,
        problem: part.trim() === ''
          ? null
          : `"${part.trim()}" is not a look this tool reads — the words are corner-radius, edge-size and accent-strength, each with a whole number`,
      };
    }
    const field = LOOK_FIELDS[pair[1]];
    if (field === undefined) {
      return { edit, problem: `"${pair[1]}" is not a look this tool reads — the words are corner-radius, edge-size and accent-strength` };
    }
    const value = Number.parseInt(pair[2], 10);
    const bound = lookBounds()[field];
    if (
      value < bound.min || value > bound.max ||
      (value - bound.default) % bound.step !== 0
    ) {
      return {
        edit,
        problem: `${pair[1]} needs a whole number between ${bound.min} and ${bound.max} in steps of ${bound.step}`,
      };
    }
    edit[field] = value;
  }
  return { edit, problem: null };
}

/** The document of a whole look, always every key. */
export function lookText(look: Look): string {
  return LOOK_KEYS.map(key => `${LOOK_WORDS[key]}=${look[key]}`).join(';');
}

/** A player's own words back into the three numbers, or null. */
export function parseLookDocument(text: string): Look | null {
  const read = parseLookText(text);
  if (read.problem !== null) return null;
  const look = defaultLook();
  for (const key of LOOK_KEYS) {
    if (read.edit[key] !== undefined) look[key] = read.edit[key] as number;
  }
  return look;
}

/**
 * Apply an edit to the look the app paints now. Missing keys keep the current values; the result is
 * always a look this tool can paint, because an edit only ever arrives from `parseLookText` or the
 * API reader, both of which checked the bounds.
 */
export function mergeLookEdit(current: Look, edit: LookEdit): Look {
  const merged = { ...current };
  for (const key of LOOK_KEYS) {
    if (edit[key] !== undefined) merged[key] = edit[key] as number;
  }
  return merged;
}

/**
 * Read a whole document — the API body's or the address's — against the look the app paints now.
 * `problem` is the reason an out-of-range or unknown word is refused; nothing is half-applied.
 */
export function mergeLookText(current: Look, text: string): { look: Look; problem: string | null } {
  const read = parseLookText(text);
  if (read.problem !== null) return { look: current, problem: read.problem };
  return { look: mergeLookEdit(current, read.edit), problem: null };
}

/**
 * The address's look — only the numbers this look moved from stock, so an unedited wall adds
 * nothing to a link. `''` means "the stock look": the page paints the stylesheet's own defaults.
 */
export function lookPin(look: Look): string {
  if (lookIsDefault(look)) return '';
  const stock = defaultLook();
  return LOOK_KEYS
    .filter(key => look[key] !== stock[key])
    .map(key => `${LOOK_WORDS[key]}=${look[key]}`)
    .join(';');
}

/**
 * Read an API body — `{"edge-size": 2, "accent-strength": 150}` or `{"reset": true}` — into an
 * edit. The hyphenated names are the address's names, so the card's fields, the address and this
 * body are one vocabulary. `reset` asks for the stock look rather than a partial edit.
 */
export function lookEditFrom(body: unknown): { edit: LookEdit; problem: string | null } {
  if (typeof body === 'string') return mergeTextOnly(body);
  if (typeof body !== 'object' || body === null) {
    return { edit: {}, problem: 'the look needs {"corner-radius": number, "edge-size": number, "accent-strength": number} or {"reset": true}' };
  }
  const record = body as Record<string, unknown>;
  if (record.reset === true) {
    const stock = defaultLook();
    return { edit: { cornerRadius: stock.cornerRadius, edgeSize: stock.edgeSize, accentStrength: stock.accentStrength }, problem: null };
  }
  const edit: LookEdit = {};
  const bounds = lookBounds();
  for (const name in record) {
    const field = LOOK_FIELDS[name];
    if (field === undefined) {
      return { edit, problem: `"${name}" is not a look this tool reads — the words are corner-radius, edge-size and accent-strength` };
    }
    const given = record[name];
    const value = typeof given === 'number' ? given : typeof given === 'string' ? Number.parseInt(given, 10) : Number.NaN;
    if (!Number.isFinite(value) || !Number.isInteger(value)) {
      return { edit, problem: `${name} needs a whole number` };
    }
    const bound = bounds[field];
    if (value < bound.min || value > bound.max || (value - bound.default) % bound.step !== 0) {
      return { edit, problem: `${name} needs a whole number between ${bound.min} and ${bound.max} in steps of ${bound.step}` };
    }
    edit[field] = value;
  }
  return { edit, problem: null };
}

function mergeTextOnly(body: string): { edit: LookEdit; problem: string | null } {
  const read = parseLookText(body);
  return read;
}

/**
 * An accent's own edge: that accent's colour at a percentage of its own alpha. The accent stays the
 * colour the player set, so a wall with a teal danger accent glows teal and one with a red one glows
 * red — one slider moves every accent together (which is what makes the look feel like one
 * adjustment) while each keeps its own colour. The result is rounded to two decimal places of alpha
 * so the same strength always produces the same channels, in this module and in a replay.
 */
export function accentEdge(color: ThemeColor, strength: number): ThemeColor {
  const scaled = color.a * (strength / 100);
  const clamped = Math.max(0, Math.min(1, scaled));
  return { r: color.r, g: color.g, b: color.b, a: Math.round(clamped * 100) / 100 };
}
