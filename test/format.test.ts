// The formatter: one catalogue field + one value -> what a cell shows (§6 visual, §13-A unknown
// states, §13-F shield faces, §13-J attitude honesty).
//
// The expected strings here are written out, not recomputed, because a wrong reading is the failure
// mode the brief calls out by name: an instrument that reads plausibly and is wrong. Every case is
// driven by the vendored `fields.toml` entry for that field, so a change to the catalogue moves the
// expectation rather than hiding it.
import { availabilityState, availabilityWord, formatReading, annunciatorLamp, NO_DATA, UNKNOWN_STATE, type FormatOptions, type LampState, type Reading, type ReadingState } from '../src/format.ts';
import { catalogue, model, type RawValue } from './support.ts';
import assert from 'node:assert/strict';
import test from 'node:test';

const wide: FormatOptions = { compact: false };
const key: FormatOptions = { compact: true };

/** Show a field as the catalogue says, and return the two slots a cell paints. */
function show(id: string, value: RawValue, options: FormatOptions): Reading {
  return formatReading(catalogue.byId[id], value, model, options);
}

function state(id: string, value: RawValue, options: FormatOptions): ReadingState {
  return show(id, value, options).state;
}

// ---------------------------------------------------------------------------
// no data
// ---------------------------------------------------------------------------
test('a missing value renders the catalogue sentinel, never a zero', () => {
  const reading = show('hull', null, wide);
  assert.strictEqual(reading.text, NO_DATA);
  assert.strictEqual(reading.state, 'none');
  assert.strictEqual(reading.ratio, null);
  // A Bool and an Enum asked about nothing land in the same place.
  assert.strictEqual(show('lights', null, wide).text, NO_DATA);
  assert.strictEqual(show('qt_state', null, wide).text, NO_DATA);
});

// ---------------------------------------------------------------------------
// Bool
// ---------------------------------------------------------------------------
test('a plain Bool reads ON/OFF', () => {
  assert.strictEqual(show('lights', true, wide).text, 'ON');
  assert.strictEqual(show('lights', false, wide).text, 'OFF');
  assert.strictEqual(show('pwr_all', true, key).text, 'ON');
});

test('a Bool with catalogue words reads those words, and the key form is the short one', () => {
  assert.strictEqual(show('breathable', true, wide).text, 'BREATHABLE');
  assert.strictEqual(show('breathable', false, wide).text, 'HAZARDOUS');
  assert.strictEqual(show('breathable', true, key).text, 'AIR OK');
  assert.strictEqual(show('breathable', false, key).text, 'HAZARD');
});

// ---------------------------------------------------------------------------
// Enum: proto enums, proto strings, and the unknown ordinal
// ---------------------------------------------------------------------------
test('a known enum state renders de-prefixed', () => {
  assert.strictEqual(show('qt_state', 'QUANTUM_TRAVEL_STATE_TRAVELING', wide).text, 'TRAVELING');
  assert.strictEqual(show('gear', 'VEHICLE_COMPONENT_DEPLOYMENT_STATE_DEPLOYED', wide).text, 'DEPLOYED');
  assert.strictEqual(show('ann_shld', 'ANNUNCIATOR_STATE_MAJOR_FLASHING', wide).text, 'MAJOR_FLASHING');
});

test('an ordinal the schema does not name reads UNKNOWN, not the zero member', () => {
  // A game patch adding a state arrives as a bare number with `enums: String`.
  const reading = show('qt_state', 7, wide);
  assert.strictEqual(reading.text, UNKNOWN_STATE);
  assert.strictEqual(reading.state, 'normal');
  // The zero member is a name the schema DOES know, and it is not the same thing.
  assert.strictEqual(show('qt_state', 'QUANTUM_TRAVEL_STATE_UNSPECIFIED', wide).text, '---');
});

test('zero_sentinel is only where a zero means unknown', () => {
  // `qt_state` declares `zero_sentinel = "---"`: an unspecified drive is unknown.
  assert.strictEqual(show('qt_state', 'QUANTUM_TRAVEL_STATE_UNSPECIFIED', wide).text, '---');
  assert.strictEqual(show('qt_state', 'QUANTUM_TRAVEL_STATE_UNSPECIFIED', wide).state, 'none');
  // `gear` declares none, so UNSPECIFIED is shown as the fact that it is.
  assert.strictEqual(show('gear', 'VEHICLE_COMPONENT_DEPLOYMENT_STATE_UNSPECIFIED', wide).text, 'UNSPECIFIED');
  // `crime_stat` of 0 is clean, not missing: the catalogue gives it no sentinel at all.
  assert.strictEqual(show('crime_stat', 0, wide).text, '0');
  assert.strictEqual(state('crime_stat', 0, wide), 'normal');
});

test('a proto string has no zero member, so its empty string is the sentinel', () => {
  assert.strictEqual(show('veh_name', '', wide).text, '---');
  assert.strictEqual(show('veh_name', '325A Super Short Hauler', wide).text, '325A Super Short Hauler');
});

// ---------------------------------------------------------------------------
// Availability: the tri-state that is not a Bool
// ---------------------------------------------------------------------------
test('an Availability pair is a tri-state, and not-installed is not off', () => {
  assert.strictEqual(availabilityState({ enabled: false, active: false }), 'not-installed');
  assert.strictEqual(availabilityState({ enabled: true, active: false }), 'off');
  assert.strictEqual(availabilityState({ enabled: true, active: true }), 'on');
  // `typeof null` is "object", and a repeated field decodes to an array: neither is a tri-state.
  assert.strictEqual(availabilityState(null), undefined);
  assert.strictEqual(availabilityState([]), undefined);
  assert.strictEqual(availabilityState('ON'), undefined);
});

test('the key form of NOT INSTALLED is NONE, never a truncation', () => {
  const installed = { enabled: false, active: false } as { enabled: boolean; active: boolean };
  assert.strictEqual(show('ifcs_coupled', installed, wide).text, 'NOT INSTALLED');
  assert.strictEqual(show('ifcs_coupled', installed, wide).state, 'none');
  assert.strictEqual(show('ifcs_coupled', installed, key).text, 'NONE');
  assert.strictEqual(show('ifcs_coupled', { enabled: true, active: false }, wide).text, 'OFF');
  assert.strictEqual(show('ifcs_coupled', { enabled: true, active: true }, key).text, 'ON');
});

// ---------------------------------------------------------------------------
// Numbers: transform, deadband, sentinel, summarize, precision, unit
// ---------------------------------------------------------------------------
test('transform is applied before precision, in the units the catalogue names', () => {
  // speed: raw m/s, `transform = { multiply = 3.6 }`, unit km/h, precision 1.
  const speed = show('speed', 200, wide);
  assert.strictEqual(speed.text, '720.0');
  assert.strictEqual(speed.unit, 'km/h');
  // pressure: the proto carries atmospheres, the deck shows hectopascals.
  const pressure = show('pressure', 1, wide);
  assert.strictEqual(pressure.text, '1013');
  assert.strictEqual(pressure.unit, 'hPa');
  // hull: 0..1 -> percent.
  assert.strictEqual(show('hull', 1, wide).text, '100');
  assert.strictEqual(show('hull', 0.5, wide).text, '50');
});

test('the deadband zeroes a jittering instrument rather than showing drift', () => {
  // vsi: `deadband = 0.05`.
  assert.strictEqual(show('vsi', 0.04, wide).text, '0.0');
  assert.strictEqual(show('vsi', -0.04, wide).text, '0.0');
  assert.strictEqual(show('vsi', 120, wide).text, '120.0');
});

test('the space sentinel renders the catalogue glyph, not a number', () => {
  // alt: `sentinel = { abs_ge = 1_000_000, also_non_finite = true, render = "—" }`.
  const space = show('alt', 1_000_000, wide);
  assert.strictEqual(space.text, NO_DATA);
  assert.strictEqual(space.state, 'none');
  assert.strictEqual(show('alt', -2_000_000, wide).text, NO_DATA);
  assert.strictEqual(show('alt', Number.NaN, wide).text, NO_DATA);
  assert.strictEqual(show('alt', Number.POSITIVE_INFINITY, wide).text, NO_DATA);
  assert.strictEqual(show('alt', Number.NEGATIVE_INFINITY, wide).text, NO_DATA);
});

test('a summarised value replaces the unit slot; an unsummarised one keeps it', () => {
  // alt: `summarize = { threshold = 10_000, divisor = 1000, suffix = "k", precision = 1 }`.
  const low = show('alt', 600, wide);
  assert.strictEqual(low.text, '600');
  assert.strictEqual(low.unit, 'm');
  const high = show('alt', 170_000, wide);
  assert.strictEqual(high.text, '170.0k');
  assert.strictEqual(high.unit, '');
  // The catalogue's own comment: the 72 px key reads "170k", not "170.0k".
  const compact = show('alt', 170_000, key);
  assert.strictEqual(compact.text, '170k');
  assert.strictEqual(compact.unit, '');
});

test('a named summarize rule carries its own unit and its own rounding', () => {
  // qt_eta: `summarize = "duration"` — rounded UP, so a countdown never reads 0 while time is left.
  assert.strictEqual(show('qt_eta', 3, wide).text, '0:03');
  assert.strictEqual(show('qt_eta', 0.4, wide).text, '0:01');
  assert.strictEqual(show('qt_eta', 3725, wide).text, '1:02:05');
  assert.strictEqual(show('qt_eta', -5, wide).text, '0:00');
  assert.strictEqual(show('qt_eta', 3725, wide).unit, '');
  // qt_dist: `summarize = "distance"` — the unit is chosen on the unrounded value.
  assert.strictEqual(show('qt_dist', 999.6, wide).text, '1000 m');
  assert.strictEqual(show('qt_dist', 12_345, wide).text, '12.3 km');
  assert.strictEqual(show('qt_dist', 12_345_678_901, wide).text, '12.35 Gm');
  assert.strictEqual(show('qt_dist', 12_345_678_901, key).text, '12.35Gm');
});

test("SiSuffix is the catalogue's own example: 1_234_567 reads 1.23M", () => {
  const uec = show('uec', 1_234_567, key);
  assert.strictEqual(uec.text, '1.23M');
  assert.strictEqual(uec.unit, 'aUEC');
  // Trailing zeros are dropped, so a round million reads 1M.
  assert.strictEqual(show('uec', 1_000_000, key).text, '1M');
  // Below the first suffix it is still the field's own precision.
  assert.strictEqual(show('uec', 216, key).text, '216');
  // The long form does not use the suffix style at all.
  assert.strictEqual(show('uec', 1_234_567, wide).text, '1234567');
  // speed carries the same style, and the unit survives it.
  const fast = show('speed', 500_000, key);
  assert.strictEqual(fast.text, '1.8M');
  assert.strictEqual(fast.unit, 'km/h');
});

test('a Gauge message reads its current and drives the bar from current / max', () => {
  // oxygen: `actor.vitals.oxygen` is a Gauge { current, max }, `transform = { multiply = 100 }`.
  const oxygen = show('oxygen', { current: 0.24, max: 1 }, wide);
  assert.strictEqual(oxygen.text, '24');
  assert.strictEqual(oxygen.unit, '%');
  assert.strictEqual(oxygen.ratio, 0.24);
  assert.strictEqual(oxygen.state, 'danger');
  // A Gauge with no usable max has no bar.
  const noBar = show('oxygen', { current: 0.5 }, wide);
  assert.strictEqual(noBar.text, '50');
  assert.strictEqual(noBar.ratio, null);
  // health is a Gauge already in 0..100, one decimal, and carries no unit.
  const health = show('health', 58, wide);
  assert.strictEqual(health.text, '58.0');
  assert.strictEqual(health.unit, '');
  assert.strictEqual(health.ratio, null);
  // Ratio01 always has a bar, clamped.
  assert.strictEqual(show('shield_front', 1.4, wide).ratio, 1);
  assert.strictEqual(show('boost_reserves', 0.75, wide).text, '0.75');
});

// ---------------------------------------------------------------------------
// Thresholds
// ---------------------------------------------------------------------------
test('low and high thresholds trip in the units shown, most severe wins', () => {
  // oxygen: `low = { warning = 50, danger = 25, critical = 10 }`, after the x100 transform.
  assert.strictEqual(state('oxygen', 0.9, wide), 'normal');
  assert.strictEqual(state('oxygen', 0.4, wide), 'warning');
  assert.strictEqual(state('oxygen', 0.24, wide), 'danger');
  assert.strictEqual(state('oxygen', 0.05, wide), 'critical');
  // ext_temp: `low = { warning = -20 }` and `high = { warning = 40 }`.
  assert.strictEqual(state('ext_temp', 20, wide), 'normal');
  assert.strictEqual(state('ext_temp', 40, wide), 'warning');
  assert.strictEqual(state('ext_temp', -20, wide), 'warning');
  // ambient_radiation: `high = { warning = 0.3, danger = 0.7, critical = 1.5 }`.
  assert.strictEqual(state('ambient_radiation', 0.62, wide), 'warning');
  assert.strictEqual(state('ambient_radiation', 0.8, wide), 'danger');
  assert.strictEqual(state('ambient_radiation', 2, wide), 'critical');
  // A field with no threshold is always normal, whatever the value.
  assert.strictEqual(state('gravity', 6, wide), 'normal');
});

test('a levels field reads words and still drives the state colour', () => {
  // intoxication: `levels = ["SOBER", "MILD", "INTOXICATED", "OVERDOSED"]`, clamped.
  assert.strictEqual(show('intoxication', 0, wide).text, 'SOBER');
  assert.strictEqual(show('intoxication', 2, wide).text, 'INTOXICATED');
  assert.strictEqual(show('intoxication', 2, key).text, 'INTOX');
  assert.strictEqual(show('intoxication', 9, wide).text, 'OVERDOSED');
  assert.strictEqual(show('intoxication', -3, wide).text, 'SOBER');
});

// ---------------------------------------------------------------------------
// Annunciator lamps
// ---------------------------------------------------------------------------
test("the six annunciator states map onto the wall's colour language", () => {
  const lamp = annunciatorLamp(model, 'ANNUNCIATOR_STATE_MAJOR_FLASHING');
  assert.ok(lamp !== undefined);
  assert.strictEqual(lamp.level, 'warning');
  assert.strictEqual(lamp.pulse, true);
  const caution = annunciatorLamp(model, 'ANNUNCIATOR_STATE_MINOR_FLASHING');
  assert.ok(caution !== undefined);
  assert.strictEqual(caution.level, 'caution');
  assert.strictEqual(caution.pulse, true);
  assert.strictEqual(annunciatorLamp(model, 'ANNUNCIATOR_STATE_NOMINAL')?.level, 'nominal');
  assert.strictEqual(annunciatorLamp(model, 'ANNUNCIATOR_STATE_OFF')?.level, 'off');
  assert.strictEqual(annunciatorLamp(model, 'ANNUNCIATOR_STATE_UNSPECIFIED')?.level, 'off');
});

test('a lamp that cannot be lit is undefined, not off', () => {
  // No data, and a state the schema does not name, both mean "nothing to light".
  assert.strictEqual(annunciatorLamp(model, null), undefined);
  assert.strictEqual(annunciatorLamp(model, 42), undefined);
  assert.strictEqual(annunciatorLamp(model, 'ANNUNCIATOR_STATE_SOMETHING_NEW'), undefined);
});
