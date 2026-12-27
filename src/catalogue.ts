// The field registry: reads the vendored `fields.toml` and hands out `FieldDef`s.
//
// The catalogue is the single source of truth for what can be displayed, so this module owns the
// rules the catalogue's own header declares (see `vendor/field-catalog/fields.toml`):
//
//   * `id` is required and unique — everything downstream cites the id, never a proto path.
//   * EXACTLY ONE of `path` or `extract` per entry.
//   * `access` is `ReadOnly`, `Toggle` (a game action mirrors it, named in the table) or `Cycle`
//     (a forward/back action pair). `ReadOnly` is a first-class state, not a default to ignore.
//   * `label` is what fits in a cell; `long_label` is the full phrase used where there is room.
//   * Display rules belong to the catalogue, never to a cell or a widget.
//
// Anything that breaks a rule throws at load time. A bad catalogue must be loud: a silently
// mis-read field would otherwise look like a plausible instrument reading.

import type { TomlDocument, TomlValue } from './toml.ts';
import { parseToml } from './toml.ts';

export type FieldKind = 'Scalar' | 'Ratio01' | 'Bool' | 'Enum' | 'Gauge' | 'Count';
export type FieldAccess = 'ReadOnly' | 'Toggle' | 'Cycle';

export interface TransformRule {
  multiply: number | undefined;
}

export interface SentinelRule {
  absoluteAtLeast: number | undefined;
  nonFinite: boolean;
  render: string;
}

export interface SummarizeRule {
  /** Named rule from the catalogue header: `duration` or `distance`. */
  name: 'duration' | 'distance' | undefined;
  /** Generic rule: at or above `threshold`, divide by `divisor` and append `suffix`. */
  threshold: number | undefined;
  divisor: number | undefined;
  suffix: string | undefined;
  precision: number | undefined;
}

export interface CompactRule {
  precision: number | undefined;
  summarizePrecision: number | undefined;
  style: string | undefined;
}

export interface ThresholdRule {
  /** Trips at or below the bound, in the units shown (after `transform`). */
  low: { warning: number | undefined; danger: number | undefined; critical: number | undefined } | undefined;
  /** Trips at or above the bound, in the units shown (after `transform`). */
  high: { warning: number | undefined; danger: number | undefined; critical: number | undefined } | undefined;
}

export interface WordsRule {
  on: string | undefined;
  off: string | undefined;
  /** Enum state name -> rendered word (`words`, `levels` and `short` merged). */
  states: Record<string, string>;
  /** Rendered word -> its key form (`short`, Surface::Key only). */
  short: Record<string, string>;
  /** Count/Scalar integer index -> word (`levels`, clamped). */
  levels: string[] | undefined;
}

export interface FieldDef {
  id: string;
  label: string;
  longLabel: string | undefined;
  kind: FieldKind;
  access: FieldAccess;
  /** The game action this field mirrors, when `access` is `Toggle`. */
  action: string | undefined;
  /** A `Toggle` whose polarity is inverted (`access = { Toggle = { action = …, invert = true } }`). */
  actionInverted: boolean;
  /** The forward/back action pair, when `access` is `Cycle`. */
  cycle: { forward: string; back: string } | undefined;
  /** Proto path rooted at `TelemetryStreamResponse`, dotted, snake_case. */
  path: string | undefined;
  /** Named extractor for anything a plain accessor cannot reach. */
  extract: string | undefined;
  unit: string | undefined;
  precision: number | undefined;
  zeroSentinel: string | undefined;
  transform: TransformRule | undefined;
  sentinel: SentinelRule | undefined;
  summarize: SummarizeRule | undefined;
  compact: CompactRule | undefined;
  deadband: number | undefined;
  threshold: ThresholdRule | undefined;
  words: WordsRule | undefined;
}

export interface Catalogue {
  fields: FieldDef[];
  byId: Record<string, FieldDef>;
}

export function readCatalogue(source: string): Catalogue {
  const document: TomlDocument = parseToml(source);
  const entries: Record<string, TomlValue>[] = [];
  for (const entry of document.tables.field) {
    if (typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error('catalogue: a [[field]] entry is not a table');
    }
    entries.push(entry as Record<string, TomlValue>);
  }
  if (entries.length === 0) throw new Error('catalogue: fields.toml has no [[field]] entries');

  const fields: FieldDef[] = [];
  const seen = new Map<string, FieldDef>();
  for (const entry of entries) {
    const field = toFieldDef(entry);
    if (seen.has(field.id)) throw new Error(`catalogue: duplicate id "${field.id}"`);
    seen.set(field.id, field);
    fields.push(field);
  }
  return { fields, byId: Object.fromEntries(seen) };
}

const KINDS = new Set(['Scalar', 'Ratio01', 'Bool', 'Enum', 'Gauge', 'Count']);

function toFieldDef(entry: Record<string, TomlValue>): FieldDef {
  const text = (key: string): string | undefined => {
    const value = entry[key];
    return typeof value === 'string' ? value : undefined;
  };
  const number = (key: string): number | undefined => {
    const value = entry[key];
    return typeof value === 'number' ? value : undefined;
  };
  const table = (key: string): Record<string, TomlValue> | undefined => {
    const value = entry[key];
    return value !== undefined && typeof value === 'object' && !Array.isArray(value)
      ? value as Record<string, TomlValue>
      : undefined;
  };

  const id = text('id');
  if (!id) throw new Error('catalogue: a [[field]] entry has no id');
  const label = text('label');
  if (!label) throw new Error(`catalogue: ${id} has no label`);

  const kind = text('kind');
  if (kind === undefined || !KINDS.has(kind)) {
    throw new Error(`catalogue: ${id} has kind "${kind ?? '(missing)'}"`);
  }

  const { access, action, actionInverted, cycle } = readAccess(id, entry);
  const path = text('path');
  const extract = text('extract');
  if (path === undefined && extract === undefined) {
    throw new Error(`catalogue: ${id} has neither path nor extract`);
  }
  if (path !== undefined && extract !== undefined) {
    throw new Error(`catalogue: ${id} has both path and extract`);
  }
  if (path !== undefined && !/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/.test(path)) {
    throw new Error(`catalogue: ${id} has a malformed path "${path}"`);
  }

  const numeric = kind === 'Scalar' || kind === 'Ratio01' || kind === 'Gauge' || kind === 'Count';
  const words = table('words');
  if (words !== undefined && numeric) {
    throw new Error(`catalogue: ${id} puts words on a numeric kind`);
  }
  const levels = entry.levels;
  if (levels !== undefined && (kind === 'Bool' || kind === 'Enum')) {
    throw new Error(`catalogue: ${id} has levels on a kind that renders as words already`);
  }
  const short = table('short');
  if (short !== undefined && (kind === 'Gauge' || kind === 'Ratio01')) {
    throw new Error(`catalogue: ${id} has a short form on a kind that never renders as words`);
  }
  if (short !== undefined && (kind === 'Scalar' || kind === 'Count') && entry.levels === undefined) {
    throw new Error(`catalogue: ${id} has a short form with no words or levels to shorten`);
  }
  const threshold = readThreshold(id, numeric, entry);
  const deadband = number('deadband');
  if (deadband !== undefined && !numeric) {
    throw new Error(`catalogue: ${id} has a deadband on a non-numeric kind`);
  }
  const precision = number('precision');
  if (precision !== undefined && !(precision >= 0 && precision <= 6)) {
    throw new Error(`catalogue: ${id} has precision ${precision}`);
  }
  const summarize = readSummarize(id, numeric, entry);
  const compact = readCompact(id, numeric, table('compact'));
  if (compact !== undefined && compact.summarizePrecision !== undefined && summarize === undefined) {
    throw new Error(`catalogue: ${id} sets a summarize precision with nothing to summarize`);
  }

  return {
    id,
    label,
    longLabel: text('long_label'),
    kind: kind as FieldKind,
    access,
    action,
    actionInverted,
    cycle,
    path,
    extract,
    unit: text('unit'),
    precision,
    zeroSentinel: text('zero_sentinel'),
    transform: readTransform(id, numeric, table('transform')),
    sentinel: readSentinel(id, table('sentinel')),
    summarize,
    compact,
    deadband,
    threshold,
    words: readWords(id, kind, words, levels, short),
  };
}

function readAccess(id: string, entry: Record<string, TomlValue>): {
  access: FieldAccess;
  action: string | undefined;
  actionInverted: boolean;
  cycle: { forward: string; back: string } | undefined;
} {
  const raw = entry.access;
  if (typeof raw === 'string') {
    if (raw === 'ReadOnly') return { access: 'ReadOnly', action: undefined, actionInverted: false, cycle: undefined };
    if (raw === 'Toggle') return { access: 'Toggle', action: undefined, actionInverted: false, cycle: undefined };
    throw new Error(`catalogue: ${id} has access "${raw}"`);
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`catalogue: ${id} has no access`);
  }
  const table = raw as Record<string, TomlValue>;
  const toggle = table.Toggle;
  if (typeof toggle === 'string') {
    return { access: 'Toggle', action: toggle, actionInverted: false, cycle: undefined };
  }
  if (typeof toggle === 'object' && !Array.isArray(toggle)) {
    const pair = toggle as Record<string, TomlValue>;
    const { action, invert } = pair;
    if (typeof action !== 'string') throw new Error(`catalogue: ${id} Toggle needs an action`);
    if (invert !== undefined && typeof invert !== 'boolean') {
      throw new Error(`catalogue: ${id} Toggle invert is not a boolean`);
    }
    return { access: 'Toggle', action, actionInverted: invert === true, cycle: undefined };
  }
  const cycle = table.Cycle;
  if (typeof cycle === 'object' && !Array.isArray(cycle)) {
    const pair = cycle as Record<string, TomlValue>;
    const { forward, back } = pair;
    if (typeof forward !== 'string' || typeof back !== 'string') {
      throw new Error(`catalogue: ${id} cycle needs forward and back actions`);
    }
    return { access: 'Cycle', action: undefined, actionInverted: false, cycle: { forward, back } };
  }
  throw new Error(`catalogue: ${id} has an access table that is not Toggle or Cycle`);
}

function readThreshold(id: string, numeric: boolean, entry: Record<string, TomlValue>): ThresholdRule | undefined {
  const low = entry.low;
  const high = entry.high;
  if (low === undefined && high === undefined) return undefined;
  if (!numeric) throw new Error(`catalogue: ${id} has a threshold on a non-numeric kind`);
  const read = (raw: TomlValue, side: string): { warning: number | undefined; danger: number | undefined; critical: number | undefined } => {
    if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`catalogue: ${id} ${side} threshold is not an inline table`);
    const table = raw as Record<string, TomlValue>;
    const out: { warning: number | undefined; danger: number | undefined; critical: number | undefined } = { warning: undefined, danger: undefined, critical: undefined };
    for (const key of ['warning', 'danger', 'critical']) {
      const value = table[key];
      if (value !== undefined && typeof value !== 'number') throw new Error(`catalogue: ${id} ${side} threshold ${key} is not a number`);
      if (typeof value === 'number') out[key as 'warning' | 'danger' | 'critical'] = value;
    }
    return out;
  };
  return {
    low: low === undefined ? undefined : read(low, 'low'),
    high: high === undefined ? undefined : read(high, 'high'),
  };
}

function readTransform(id: string, numeric: boolean, raw: Record<string, TomlValue> | undefined): TransformRule | undefined {
  if (raw === undefined) return undefined;
  if (!numeric) throw new Error(`catalogue: ${id} transforms a non-numeric kind`);
  const multiply = raw.multiply;
  if (typeof multiply !== 'number') throw new Error(`catalogue: ${id} transform needs a numeric multiply`);
  return { multiply };
}

function readSentinel(id: string, raw: Record<string, TomlValue> | undefined): SentinelRule | undefined {
  if (raw === undefined) return undefined;
  const absoluteAtLeast = raw['abs_ge'];
  const nonFinite = raw.also_non_finite === true;
  const render = raw.render;
  if (typeof render !== 'string') throw new Error(`catalogue: ${id} sentinel needs a render string`);
  return {
    absoluteAtLeast: typeof absoluteAtLeast === 'number' ? absoluteAtLeast : undefined,
    nonFinite,
    render,
  };
}

function readSummarize(id: string, numeric: boolean, entry: Record<string, TomlValue>): SummarizeRule | undefined {
  const raw = entry.summarize;
  if (raw === undefined) return undefined;
  if (!numeric) throw new Error(`catalogue: ${id} summarizes a non-numeric kind`);
  if (typeof raw === 'string') {
    if (raw === 'duration' || raw === 'distance') {
      return { name: raw, threshold: undefined, divisor: undefined, suffix: undefined, precision: undefined };
    }
    throw new Error(`catalogue: ${id} summarizes "${raw}", which is not a named rule`);
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`catalogue: ${id} summarize is neither a named rule nor a table`);
  }
  const table = raw as Record<string, TomlValue>;
  const { threshold, divisor, suffix, precision } = table;
  if (typeof threshold !== 'number' || typeof divisor !== 'number' || typeof suffix !== 'string') {
    throw new Error(`catalogue: ${id} summarize table needs a numeric threshold, divisor and a suffix`);
  }
  if (precision !== undefined && typeof precision !== 'number') {
    throw new Error(`catalogue: ${id} summarize precision is not a number`);
  }
  return {
    name: undefined,
    threshold,
    divisor,
    suffix,
    precision: typeof precision === 'number' ? precision : undefined,
  };
}

function readCompact(id: string, numeric: boolean, raw: Record<string, TomlValue> | undefined): CompactRule | undefined {
  if (raw === undefined) return undefined;
  if (!numeric) throw new Error(`catalogue: ${id} compacts a non-numeric kind`);
  const { precision, summarize_precision: summarizePrecision, style } = raw;
  for (const [key, value] of [['precision', precision], ['summarize_precision', summarizePrecision]]) {
    if (value !== undefined && typeof value !== 'number') throw new Error(`catalogue: ${id} compact ${key} is not a number`);
  }
  if (style !== undefined && typeof style !== 'string') throw new Error(`catalogue: ${id} compact style is not a string`);
  const out: CompactRule = {
    precision: typeof precision === 'number' ? precision : undefined,
    summarizePrecision: typeof summarizePrecision === 'number' ? summarizePrecision : undefined,
    style: typeof style === 'string' ? style : undefined,
  };
  if (out.precision === undefined && out.summarizePrecision === undefined && out.style === undefined) {
    throw new Error(`catalogue: ${id} has an empty compact table`);
  }
  return out;
}

function readWords(id: string, kind: string, raw: Record<string, TomlValue> | undefined, levels: TomlValue | undefined, short: Record<string, TomlValue> | undefined): WordsRule | undefined {
  const states: Record<string, string> = {};
  if (raw !== undefined) {
    for (const [key, value] of Object.entries(raw)) {
      if (key === 'on' || key === 'off') continue;
      if (typeof value === 'string') states[key] = value;
    }
  }
  const shortForms: Record<string, string> = {};
  if (short !== undefined) {
    for (const [key, value] of Object.entries(short)) {
      if (typeof value === 'string') shortForms[key] = value;
    }
  }
  let levelWords: string[] | undefined;
  if (levels !== undefined) {
    if (!Array.isArray(levels)) throw new Error(`catalogue: ${id} levels is not a list`);
    levelWords = [];
    for (const value of levels) {
      if (typeof value !== 'string') throw new Error(`catalogue: ${id} levels has a non-string entry`);
      levelWords.push(value);
    }
  }
  for (const [key, value] of Object.entries(shortForms)) {
    if (value.length > 8) throw new Error(`catalogue: ${id} short form "${value}" exceeds 8 characters`);
  }
  for (const value of Object.values(states)) checkWordWidth(id, value, shortForms);
  if (levelWords !== undefined) {
    for (const value of levelWords) checkWordWidth(id, value, shortForms);
  }
  if (kind === 'Bool') {
    // A Bool without a `words` table renders as the default ON/OFF, so `words` is optional here.
    // When it is present it must give both halves — a half-set of words would render one state
    // as a word and the other as ON, which reads as a different instrument.
    if (raw === undefined) {
      if (Object.keys(shortForms).length > 0) {
        throw new Error(`catalogue: ${id} has short forms but no words to shorten`);
      }
      return undefined;
    }
    const { on, off } = raw;
    if (typeof on !== 'string' || typeof off !== 'string') {
      throw new Error(`catalogue: ${id} words needs on and off`);
    }
    for (const key of Object.keys(raw)) {
      if (key !== 'on' && key !== 'off') throw new Error(`catalogue: ${id} words on a Bool has a state key "${key}"`);
    }
    checkWordWidth(id, on, shortForms);
    checkWordWidth(id, off, shortForms);
    return { on, off, states, short: shortForms, levels: levelWords };
  }
  if (Object.keys(states).length === 0 && levelWords === undefined) {
    if (Object.keys(shortForms).length > 0) {
      throw new Error(`catalogue: ${id} has short forms but no words or levels`);
    }
    return undefined;
  }
  return { on: undefined, off: undefined, states, short: shortForms, levels: levelWords };
}

// The catalogue header: "Any word from `words` or `levels` wider than 8 characters must have one
// [a short form], and no short form may exceed 8." A 72 px key cannot fit a wider word, so a
// catalogue that breaks this is caught here rather than rendering an unreadable cell.
function checkWordWidth(id: string, word: string, shortForms: Record<string, string>): void {
  if (word.length > 8 && shortForms[word] === undefined) {
    throw new Error(`catalogue: ${id} renders "${word}" with no short form`);
  }
}
