// The formatter: one catalogue field + one snapshot value -> what a cell shows.

// Everything about how a value is *displayed* lives here, and its only inputs are the `FieldDef` and
// the value, because `fields.toml` says display rules belong to the catalogue and never to a cell or
// a widget. The order the catalogue's own header declares is the order implemented below:
//
//   sentinel -> transform -> deadband -> summarize -> precision -> unit
//
// Three things in the catalogue are traps that this module has to get exactly right:
//
//   * `zero_sentinel` is not the same rule as `sentinel`. `sentinel` is about a magnitude the game
//     uses as a marker (`abs_ge = 1_000_000` is SPACE_ALT) and about non-finite floats; `zero_sentinel`
//     is about proto3 being unable to tell "absent" from "zero", and it is set only where a zero or an
//     empty string means "we do not know". `crime_stat` of 0 is clean and has no sentinel.
//   * `kind = "Enum"` covers three value shapes — proto enums, proto strings, and `Availability`
//     tri-states — and only the resolved schema type tells them apart. An unknown enum ordinal renders
//     as the unknown state, never as the zero member's meaning.
//   * `compact` is the key-sized form (`"170k"`, not `"170.0k"`), and `short` is the same idea for
//     words. Both are a rendering choice, so they are an option here rather than a second rule set.

import type { SchemaModel } from './schema.ts';
import { enumState } from './schema.ts';
import type { FieldDef, SummarizeRule } from './catalogue.ts';
import type { RawValue } from './snapshot.ts';

export type ReadingState = 'none' | 'normal' | 'warning' | 'danger' | 'critical';

export interface Reading {
  /** The value as it reads, or the no-data sentinel. Never empty. */
  text: string;
  /** The unit slot, empty when the field has none or when the rule already printed one. */
  unit: string;
  state: ReadingState;
  /** True when the cell pulses — a flashing annunciator state, phase generated locally. */
  pulse: boolean;
  /** 0..1 fraction for a bar, or null when the field has no bar to draw. */
  ratio: number | null;
}

export interface FormatOptions {
  /** Key-sized rendering: `compact` rules and `short` word forms apply. */
  compact: boolean;
}

/** CIG's own no-data sentinel (`fields.toml`: `render = "—"`). Do not substitute `--`. */
export const NO_DATA = '—';

/** The word an enum state the schema does not name renders as — never the zero member's meaning. */
export const UNKNOWN_STATE = 'UNKNOWN';

export function formatReading(field: FieldDef, value: RawValue, model: SchemaModel, options: FormatOptions): Reading {
  if (field.kind === 'Bool') return formatBool(field, value, options);
  if (field.kind === 'Enum') return formatEnum(field, value, model, options);
  return formatNumber(field, value, options);
}

/**
 * A lamp, rather than a reading, for the ten annunciator systems.
 *
 * The stream carries state only; the two flashing states pulse on a shared 75 ms tick, which the
 * renderer owns so the whole wall pulses in step. `undefined` means there is nothing to light —
 * no data, or a state the schema does not name.
 */
export function annunciatorLamp(model: SchemaModel, value: RawValue): LampState | undefined {
  const state = enumWord(model, value);
  if (state === undefined) return undefined;
  return ANNUNCIATOR[state];
}

export interface LampState {
  level: 'off' | 'nominal' | 'caution' | 'warning';
  pulse: boolean;
}

/** Mirrors `widgets/annunciator.ts`: six states onto the wall's colour language. */
const ANNUNCIATOR: Record<string, LampState> = {
  NOMINAL: { level: 'nominal', pulse: false },
  MINOR_ON: { level: 'caution', pulse: false },
  MINOR_FLASHING: { level: 'caution', pulse: true },
  MAJOR_ON: { level: 'warning', pulse: false },
  MAJOR_FLASHING: { level: 'warning', pulse: true },
  OFF: { level: 'off', pulse: false },
  UNSPECIFIED: { level: 'off', pulse: false },
};

/** The de-prefixed state of a decoded enum value, or `undefined` when it is not a known state. */
function enumWord(model: SchemaModel, value: RawValue): string | undefined {
  if (typeof value === 'string') return enumState(model, value);
  return undefined;
}

function formatBool(field: FieldDef, value: RawValue, options: FormatOptions): Reading {
  if (typeof value !== 'boolean') return noData();
  const words = field.words;
  const word = value ? words?.on ?? 'ON' : words?.off ?? 'OFF';
  return {
    text: options.compact && words !== undefined ? words.short[word] ?? word : word,
    unit: '',
    state: 'normal',
    pulse: false,
    ratio: null,
  };
}

function formatEnum(field: FieldDef, value: RawValue, model: SchemaModel, options: FormatOptions): Reading {
  if (value === null) return noData();
  // `Availability { enabled, active }` is a tri-state: `enabled = false` means **not installed**,
  // which is not the same as installed-and-off. It is `kind = "Enum"` in the catalogue, so it arrives
  // here rather than at the Bool branch.
  if (typeof value === 'object' && !Array.isArray(value)) return availabilityWord(value, options);
  // `enums: String` gives the member name for a state the schema knows and the raw ordinal for one
  // it does not — a game patch adding a state. The unknown one must not borrow the zero member's
  // meaning, which is what `UNSPECIFIED` usually is.
  if (typeof value === 'number') {
    return { text: UNKNOWN_STATE, unit: '', state: 'normal', pulse: false, ratio: null };
  }
  if (typeof value !== 'string') return noData();
  // A proto *string* (`veh_name`, `seat_name`, …) has no zero member, so its zero is the empty
  // string, and `zero_sentinel` is what says an empty one means "we do not know".
  if (value === '') return sentinelOf(field, field.zeroSentinel ?? NO_DATA);
  if (field.zeroSentinel !== undefined && ordinalOf(model, value) === 0) {
    return sentinelOf(field, field.zeroSentinel);
  }
  const state = enumState(model, value);
  const words = field.words;
  const mapped = words === undefined ? undefined : words.states[state];
  const word = mapped ?? state;
  return {
    text: options.compact && words !== undefined ? words.short[word] ?? word : word,
    unit: field.unit ?? '',
    state: 'normal',
    pulse: false,
    ratio: null,
  };
}

/** An `Availability { enabled, active }` pair is a tri-state, not a boolean. */
export function availabilityState(value: RawValue): 'not-installed' | 'off' | 'on' | undefined {
  // `typeof null` is `"object"`, and a repeated field decodes to an array: neither is a tri-state.
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const { enabled, active } = value as Record<string, RawValue>;
  if (enabled !== true) return 'not-installed';
  return active === true ? 'on' : 'off';
}

/** The word an IFCS tri-state renders as, honouring "enabled=false is not installed". */
export function availabilityWord(value: RawValue, options: FormatOptions): Reading {
  const state = availabilityState(value);
  if (state === undefined) return noData();
  // `NOT INSTALLED` is the honest long form; a 72 px key cannot fit it, and truncating it to
  // `NOT INST` reads as a different instrument. `NONE` is the key form of the same fact.
  const word = state === 'not-installed' ? 'NOT INSTALLED' : state === 'on' ? 'ON' : 'OFF';
  return {
    text: options.compact ? state === 'not-installed' ? 'NONE' : word : word,
    unit: '',
    state: state === 'not-installed' ? 'none' : 'normal',
    pulse: false,
    ratio: null,
  };
}

/** The enum a member name belongs to, and its ordinal, or `undefined` for a proto string. */
function ordinalOf(model: SchemaModel, memberName: string): number | undefined {
  const qualified = model.enumOfMember[memberName];
  if (qualified === undefined) return undefined;
  return model.enums[qualified].members[memberName];
}

function noData(): Reading {
  return { text: NO_DATA, unit: '', state: 'none', pulse: false, ratio: null };
}

function sentinelOf(field: FieldDef, text: string): Reading {
  return { text, unit: '', state: 'none', pulse: false, ratio: null };
}

function formatNumber(field: FieldDef, value: RawValue, options: FormatOptions): Reading {
  let current = value;
  // A `path` may end at a MESSAGE: `Gauge { current, max }`. The number is `current`; `max` is for
  // the bar, which the renderer draws.
  if (current !== null && typeof current === 'object' && !Array.isArray(current)) current = (current as Record<string, RawValue>).current;
  if (current === null || current === undefined) return noData();
  if (typeof current !== 'number') return noData();

  const sentinel = field.sentinel;
  if (sentinel !== undefined) {
    const marker = sentinel.absoluteAtLeast !== undefined && Math.abs(current) >= sentinel.absoluteAtLeast;
    const notFinite = sentinel.nonFinite && !Number.isFinite(current);
    if (marker || notFinite) return sentinelOf(field, sentinel.render);
  }
  if (field.zeroSentinel !== undefined && current === 0) return sentinelOf(field, field.zeroSentinel);

  const ratio = barRatio(field, current, value);
  let scaled = current;
  const transform = field.transform;
  if (transform !== undefined && transform.multiply !== undefined) scaled *= transform.multiply;
  if (field.deadband !== undefined && Math.abs(scaled) <= field.deadband) scaled = 0;

  // `levels` is a word per integer index, clamped — `intoxication` is a Count that reads `SOBER`
  // through `OVERDOSED`, not a number. The number still drives the state colour.
  const levels = field.words?.levels;
  if (levels !== undefined && levels.length > 0) {
    const index = Math.max(0, Math.min(levels.length - 1, Math.round(current)));
    const word = levels[index];
    const short = field.words?.short[word] ?? word;
    return {
      text: options.compact ? short : word,
      unit: '',
      state: thresholdState(field, scaled),
      pulse: false,
      ratio,
    };
  }

  const shown = numberText(field, scaled, options.compact);
  return {
    text: shown.text,
    // A summarise rule that fired has already printed its own unit (`170k`, `12.35Gm`, `4:12`), so
    // the unit slot is empty; one that did not fire leaves the field's unit in place.
    unit: shown.unit ?? field.unit ?? '',
    state: thresholdState(field, scaled),
    pulse: false,
    ratio,
  };
}

/** The 0..1 fraction a bar is drawn at, or null when the field is not a bar. */
function barRatio(field: FieldDef, current: number, value: RawValue): number | null {
  if (field.kind === 'Ratio01') return clamp01(current);
  if (field.kind !== 'Gauge') return null;
  if (typeof value !== 'object') return null;
  const max = (value as Record<string, RawValue>).max;
  if (typeof max !== 'number' || max === 0) return null;
  return clamp01(current / max);
}

function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

/**
 * The catalogue's `low`/`high` tables, in the units shown (after `transform`): `low` trips at or
 * below, `high` at or above. The most severe trip wins.
 */
export function thresholdState(field: FieldDef, value: number): ReadingState {
  const threshold = field.threshold;
  if (threshold === undefined) return 'normal';
  let state: ReadingState = 'normal';
  const severe: ReadingState[] = ['normal', 'warning', 'danger', 'critical'];
  const trip = (bound: number | undefined, level: ReadingState, atOrBelow: boolean): void => {
    if (bound === undefined) return;
    if (atOrBelow ? value <= bound : value >= bound) {
      if (severe.indexOf(level) > severe.indexOf(state)) state = level;
    }
  };
  const low = threshold.low;
  if (low !== undefined) {
    trip(low.warning, 'warning', true);
    trip(low.danger, 'danger', true);
    trip(low.critical, 'critical', true);
  }
  const high = threshold.high;
  if (high !== undefined) {
    trip(high.warning, 'warning', false);
    trip(high.danger, 'danger', false);
    trip(high.critical, 'critical', false);
  }
  return state;
}

/** A rendered number plus the unit slot: `null` unit means "the field's own unit still applies". */
interface Numeric {
  text: string;
  /** `null` keeps the field's unit; a string replaces it (the rule already printed one). */
  unit: string | null;
}

/**
 * The number as it reads, in the order the catalogue declares: transform and deadband have already
 * been applied by the caller. `compact` is the key form — it drops the space in a summarised
 * distance (`12.35Gm`), takes `compact`'s tighter precision, and applies a `SiSuffix` style. A
 * field with no `compact` table still gets the key form of whatever rule it does have.
 */
function numberText(field: FieldDef, value: number, compact: boolean): Numeric {
  const summarize = field.summarize;
  const rule = field.compact;
  if (compact && rule?.style === 'SiSuffix') return { text: siSuffix(value, field.precision ?? 0), unit: null };
  if (summarize !== undefined && summarize.name !== undefined) {
    return { text: summarizeNamed(summarize.name, value, compact), unit: '' };
  }
  if (summarize !== undefined) {
    // Two precisions are in play: the rule's own, for the divided value, and the field's, for a
    // value that never reached the threshold. `compact`'s `summarize_precision` overrides the rule's
    // — that is the whole point of `alt`'s `compact = { precision = 0, summarize_precision = 0 }`.
    const rulePrecision = (compact ? rule?.summarizePrecision : undefined) ?? summarize.precision ?? field.precision ?? 0;
    const plainPrecision = (compact ? rule?.precision : undefined) ?? field.precision ?? 0;
    return summarizeTable(value, summarize, plainPrecision, rulePrecision);
  }
  const precision = (compact ? rule?.precision : undefined) ?? field.precision ?? 0;
  return { text: fixed(value, precision), unit: null };
}

function fixed(value: number, precision: number): string {
  return value.toFixed(precision);
}

/**
 * `summarize = "duration"`: seconds, rounded up, negative as zero, as `m:ss` or `h:mm:ss` from an
 * hour. `qt_eta` and `qt_dist` "clear early if the travel ends early", which is why a countdown
 * rounds up rather than to nearest: it must not read 0 while there is still time left.
 */
function formatDuration(seconds: number): string {
  const total = Math.max(0, Math.ceil(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const rest = total % 60;
  return hours > 0 ? `${hours}:${pad2(minutes)}:${pad2(rest)}` : `${minutes}:${pad2(rest)}`;
}

/**
 * `summarize = "distance"`: metres, negative as zero, in the in-game HUD's units — `n m` below 1 km,
 * then `n.n km`, `n.nn Mm`, `n.nn Gm`. The unit is picked on the unrounded value, so 999.6 m reads
 * `1000 m` and not `1.00 km`. A key drops the space (`12.35Gm`); the long form keeps it.
 */
function formatDistance(metres: number, compact: boolean): string {
  const value = Math.max(0, metres);
  const [scaled, unit, precision] =
    value < 1e3 ? [value, 'm', 0] : value < 1e6 ? [value / 1e3, 'km', 1] : value < 1e9 ? [value / 1e6, 'Mm', 2] : [value / 1e9, 'Gm', 2];
  return `${scaled.toFixed(precision)}${compact ? '' : ' '}${unit}`;
}

function summarizeNamed(name: 'duration' | 'distance', value: number, compact: boolean): string {
  return name === 'duration' ? formatDuration(value) : formatDistance(value, compact);
}

/** `summarize = { threshold, divisor, suffix, precision }`: at or above the threshold, divide and suffix. */
function summarizeTable(value: number, rule: SummarizeRule, plainPrecision: number, rulePrecision: number): Numeric {
  const { threshold, divisor, suffix } = rule;
  if (threshold === undefined || divisor === undefined || suffix === undefined) {
    return { text: fixed(value, rulePrecision), unit: null };
  }
  if (Math.abs(value) < threshold) return { text: fixed(value, plainPrecision), unit: null };
  return { text: `${(value / divisor).toFixed(rulePrecision)}${suffix}`, unit: '' };
}

/**
 * `compact = { style = "SiSuffix" }`: the same idea as `summarize` but generic, and the catalogue's
 * own example is `1_234_567 -> "1.23M"`. Two decimals, trailing zeros dropped, so a round million
 * reads `1M` rather than `1.00M`.
 */
function siSuffix(value: number, precision: number): string {
  const magnitude = Math.abs(value);
  for (const [suffix, scale] of SI_SUFFIXES) {
    if (magnitude >= scale) return `${trimZeros((value / scale).toFixed(2))}${suffix}`;
  }
  return fixed(value, precision);
}

/** Drop a `.00` tail from an already-fixed decimal — a round million reads `1M`, not `1.00M`. */
function trimZeros(text: string): string {
  if (!text.includes('.')) return text;
  return text.replace(/0+$/, '').replace(/\.$/, '');
}

const SI_SUFFIXES: [string, number][] = [['T', 1e12], ['G', 1e9], ['M', 1e6], ['k', 1e3]];

function pad2(value: number): string {
  return value < 10 ? `0${value}` : `${value}`;
}
