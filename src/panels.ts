// Which catalogue fields exist, and what we add to turn each one into a panel: the panel layer.
//
// `fields.toml` is the game's field registry. It says what the game can send and how a value is to
// be displayed, and it deliberately says nothing about a UI: no category, no size, no colour. Those
// three are our own additions, kept here rather than in the catalogue so that a future re-vendor of
// the registry cannot overwrite them, and so that a field the registry adds later still loads — it
// simply has no panel until we give it one.
//
// A panel is a square. Its size is an integer number of grid cells and an integer span, which is
// what makes the layout editor possible: everything about placement stays whole numbers, and the
// only place a fraction appears is the CSS `calc()` that turns cells into pixels at draw time.
import type { Catalogue, FieldDef } from './catalogue.ts';
import { resolveChain } from './schema.ts';
import type { SchemaModel } from './schema.ts';

/** The picker's groups (§7-4). Ours, because the catalogue has no grouping. */
export const GROUPS: Group[] = ['flight', 'nav', 'ship', 'power', 'annunciators', 'weapons', 'location', 'vitals', 'env', 'helmet', 'meta', 'player'];

/* The picker's groups. `player` is the newest: the stick panel reads the browser, not the stream,
   so it belongs after the diagnostics rather than among the readings. */
export type Group = 'flight' | 'nav' | 'ship' | 'power' | 'annunciators' | 'weapons' | 'location' | 'vitals' | 'env' | 'helmet' | 'meta' | 'player';

/** The two combined x/y stick panels: one selectable panel per stick pair, so both can be moved
    independently on the layout card. */
export const COMBINED_STICK_PANELS = ['sticks', 'sticks_2'];

/** The split-axis panels, each one a single role drawn as a reactive bar. */
export const AXIS_PANEL_ROLES: Record<string, string> = {
  stick_1_x: 'LS-X',
  stick_1_y: 'LS-Y',
  stick_2_x: 'RS-X',
  stick_2_y: 'RS-Y',
  rot_x: 'rotX',
  rot_y: 'rotY',
  rot_z: 'rotZ',
};

/** Server-side labels for the same split-axis panels (the browser table is not imported here). */
export const AXIS_PANEL_LABELS: Record<string, { short: string; long: string }> = {
  stick_1_x: { short: 'LS-X', long: 'Left stick X (axis)' },
  stick_1_y: { short: 'LS-Y', long: 'Left stick Y (axis)' },
  stick_2_x: { short: 'RS-X', long: 'Right stick X (axis)' },
  stick_2_y: { short: 'RS-Y', long: 'Right stick Y (axis)' },
  rot_x: { short: 'ROT-X', long: 'X-rotation (axis)' },
  rot_y: { short: 'ROT-Y', long: 'Y-rotation (axis)' },
  rot_z: { short: 'ROT-Z', long: 'Z-rotation / rudder (axis)' },
};

/** The pinned control-panel button panels: one 3x2 panel per pinned button, in pin order. */
export const BUTTON_PANEL_IDS = ['buttons', 'buttons_2', 'buttons_3', 'buttons_4', 'buttons_5', 'buttons_6'];


/**
 * The telemetry categories that are ship/vehicle only. The on-foot display switch hides every
 * panel in these groups — including extracted and derived panels whose field happens to live on
 * the actor frame — while the other groups (location, vitals, env, helmet, meta and player) stay.
 */
export const SHIP_ONLY_GROUPS: readonly Group[] = ['flight', 'nav', 'ship', 'power', 'annunciators', 'weapons'];

/** Whether a panel's telemetry group belongs to the ship-only categories. */
export function isShipOnlyGroup(group: Group): boolean {
  return SHIP_ONLY_GROUPS.includes(group);
}
export type PanelMode = 'ship' | 'foot';
export type Span = readonly [width: number, height: number];
export type Accent = 'nav' | 'warn' | 'danger' | 'quantum' | 'life' | 'foot' | 'dim';

export interface PanelDef {
  id: string;
  group: Group;
  /** Which telemetry modes the field is meaningful in, derived from where its data lives. */
  modes: PanelMode[];
  /** Grid cells the panel spans, as (width, height). */
  span: Span;
  /** Which accent the panel is painted with. */
  accent: Accent;
  /** The catalogue field this panel reads, or `undefined` for one we synthesise. */
  field: FieldDef | undefined;
  /** How a panel we synthesise is computed instead of read. */
  derive: Derive | undefined;
}

/* A panel that is not a catalogue field, and how it is computed instead.

   `gamepad` is the third kind and the odd one out: raw stick axes are not in the telemetry stream
   at all, so there is nothing to read here. The wall page polls the browser's own Gamepad API when
   it paints that cell. It has no inputs, and the empty list is exactly what `panelResolvable`
   means by "nothing this panel needs from the stream" — it resolves. */
export interface Derive {
  kind: 'availability' | 'ship-model' | 'gamepad';
  /** The catalogue fields it reads. Empty for `gamepad`, which reads the browser instead. */
  inputs: string[];
}

// The two additions that are not a display choice: telemetry sends no helmet state, and the game's own
// rule is that a suit only needs a helmet where the atmosphere cannot be breathed (§13 B). And the
// ship panel is not a field at all — it renders from five sources at once, and every part of it is
// either a field or a labelled derivation (§5 SHIP MODEL). Both are labelled DERIVED where drawn.
const DERIVED: PanelDef[] = [
  {
    id: 'helmet',
    group: 'helmet',
    modes: ['ship', 'foot'],
    span: [1, 1],
    accent: 'life',
    field: undefined,
    derive: { kind: 'availability', inputs: ['breathable', 'locomotion', 'oxygen'] },
  },
  {
    id: 'ship_model',
    group: 'ship',
    modes: ['ship', 'foot'],
    span: [2, 2],
    accent: 'nav',
    field: undefined,
    derive: {
      kind: 'ship-model',
      inputs: [
        'veh_name',
        'veh_class',
        'veh_manufacturer',
        'veh_type',
        'heading',
        'vsi',
        'speed',
        'hull',
        'shields',
        'shield_front',
        'shield_back',
        'shield_left',
        'shield_right',
        'lights',
        'doors_open',
        'gear',
        'vtol',
        'transformation',
        'pwr_all',
        'pwr_plants',
        'pwr_engines',
        'pwr_weapons',
        'pwr_coolers',
        'pwr_life_support',
        'pwr_gravity_gen',
        'pwr_sensors',
        'pwr_shield_emitters',
        'ann_pwr',
        'ann_wpn',
        'ann_thr',
        'ann_shld',
        'ann_cool',
        'ann_qdrv',
        'ann_radr',
        'ann_prox',
        'ann_hit',
        'ann_misl',
        // What drives the on-foot figure: the suit and the body inside it.
        'health',
        'oxygen',
        'body_temp',
        'ext_temp',
      ],
    },
  },
  {
    /* The stick inputs. The game has already eaten the raw axes by the time a frame arrives, so
       this panel is the only one whose source is not the stream: the wall page polls the browser's
       Gamepad API when it paints it, and says nothing when that finds no device — a silent cell,
       not a lie about a controller. `inputs` is empty because there is nothing in the catalogue to
       read; the pairs are axis indices, what the Gamepad API numbers. */
    id: 'sticks',
    group: 'player',
    modes: ['ship', 'foot'],
    span: [2, 2],
    accent: 'nav',
    field: undefined,
    derive: { kind: 'gamepad', inputs: [] },
  },
  {
    /* The second combined stick panel: the same widget as `sticks`, bound to the next stick pair
       in the shared table instead of the first, so a two-stick player can place and move each
       panel independently. */
    id: 'sticks_2',
    group: 'player',
    modes: ['ship', 'foot'],
    span: [2, 2],
    accent: 'nav',
    field: undefined,
    derive: { kind: 'gamepad', inputs: [] },
  },
  ...Object.keys(AXIS_PANEL_ROLES).map((id) => ({
    id,
    group: 'player' as Group,
    modes: ['ship', 'foot'] as PanelMode[],
    span: (id.endsWith('_y') ? [1, 2] : [2, 1]) as Span,
    accent: 'nav' as Accent,
    field: undefined,
    derive: { kind: 'gamepad' as const, inputs: [] as string[] },
  })),
  ...BUTTON_PANEL_IDS.map((id) => ({
    /* A control-panel button: one pinned button per panel, with the player's own label and the
       button number beside it. The 3x2 box gives a longer free-typed action room to read, and
       the panel is still an ordinary layout slot that can be moved around the wall. */
    id,
    group: 'player' as Group,
    modes: ['ship', 'foot'] as PanelMode[],
    span: [3, 2] as Span,
    accent: 'warn' as Accent,
    field: undefined,
    derive: { kind: 'gamepad' as const, inputs: [] as string[] },
  })),
];

/**
 * Our additions, one line per catalogue field: group, span and accent. `modes` is not here because
 * it is not a choice — it follows from where the field's data lives. Anything missing from this
 * table gets the default line below, so a field added by a future game patch still has a panel.
 */
const ADDITIONS: Record<string, { group: Group; span?: Span; accent?: Accent }> = {
  // flight: what the pilot reads to fly
  // `alt` answers in metres with no summarising until 10 km, so a parked ship on a 4 km tower
  // reads four digits: the box is two cells so the digits have somewhere to go.
  alt: { group: 'flight', span: [2, 1], accent: 'nav' },
  radar_alt: { group: 'flight', accent: 'nav' },
  vsi: { group: 'flight', accent: 'nav' },
  speed: { group: 'flight', span: [2, 1], accent: 'nav' },
  heading: { group: 'flight', span: [2, 1], accent: 'nav' },
  atmo_density: { group: 'flight', accent: 'dim' },
  g_current: { group: 'flight', accent: 'dim' },
  g_max: { group: 'flight', accent: 'dim' },
  h2_fuel: { group: 'nav', accent: 'quantum' },
  // nav: quantum travel and the fuel that makes it possible
  qt_fuel: { group: 'nav', accent: 'quantum' },
  qt_state: { group: 'nav', accent: 'quantum' },
  qt_spool: { group: 'nav', accent: 'quantum' },
  qt_calib: { group: 'nav', accent: 'quantum' },
  qt_dest: { group: 'nav', accent: 'quantum' },
  qt_eta: { group: 'nav', span: [2, 1], accent: 'quantum' },
  qt_dist: { group: 'nav', span: [2, 1], accent: 'quantum' },
  boost_reserves: { group: 'nav', accent: 'quantum' },
  boost_output: { group: 'nav', accent: 'quantum' },
  boost_engaged: { group: 'nav', accent: 'quantum' },
  boost_critical: { group: 'nav', accent: 'danger' },
  // ship: the hull itself, and the things that can be deployed
  hull: { group: 'ship', span: [2, 1], accent: 'danger' },
  shields: { group: 'ship', span: [2, 1], accent: 'danger' },
  shield_front: { group: 'ship', accent: 'danger' },
  shield_back: { group: 'ship', accent: 'danger' },
  shield_left: { group: 'ship', accent: 'danger' },
  shield_right: { group: 'ship', accent: 'danger' },
  lights: { group: 'ship', accent: 'warn' },
  doors_open: { group: 'ship', accent: 'dim' },
  doors_lock: { group: 'ship', accent: 'dim' },
  gear: { group: 'ship', accent: 'dim' },
  vtol: { group: 'ship', accent: 'dim' },
  transformation: { group: 'ship', accent: 'dim' },
  flight_light_amp: { group: 'ship', accent: 'dim' },
  light_amp: { group: 'ship', accent: 'dim' },
  turret_light_amp: { group: 'ship', accent: 'dim' },
  // the IFCS switches: a wall of small squares, deliberately dim until they matter
  ifcs_core: { group: 'flight', accent: 'nav' },
  ifcs_coupled: { group: 'flight', accent: 'dim' },
  ifcs_esp: { group: 'flight', accent: 'dim' },
  ifcs_gravity_comp: { group: 'flight', accent: 'dim' },
  ifcs_g_safe: { group: 'flight', accent: 'dim' },
  ifcs_cruise: { group: 'flight', accent: 'dim' },
  ifcs_speed_limiter: { group: 'flight', accent: 'dim' },
  ifcs_prox_assist: { group: 'flight', accent: 'dim' },
  ifcs_prox_assist_landing: { group: 'flight', accent: 'dim' },
  ifcs_stability: { group: 'flight', accent: 'dim' },
  ifcs_wind_comp: { group: 'flight', accent: 'dim' },
  ifcs_command_behaviour: { group: 'flight', accent: 'dim' },
  ifcs_g_safe_boost_off: { group: 'flight', accent: 'dim' },
  ifcs_spacebrake_boost: { group: 'flight', accent: 'dim' },
  hud_adv_scm: { group: 'flight', accent: 'dim' },
  hud_adv_nav: { group: 'flight', accent: 'dim' },
  hud_labels: { group: 'flight', accent: 'dim' },
  course_prediction: { group: 'flight', accent: 'dim' },
  is_landed: { group: 'ship', accent: 'warn' },
  // power: nine independent systems and the one aggregate the game does not send
  pwr_plants: { group: 'power', accent: 'life' },
  pwr_engines: { group: 'power', accent: 'life' },
  pwr_weapons: { group: 'power', accent: 'life' },
  pwr_coolers: { group: 'power', accent: 'life' },
  pwr_life_support: { group: 'power', accent: 'life' },
  pwr_gravity_gen: { group: 'power', accent: 'life' },
  pwr_sensors: { group: 'power', accent: 'life' },
  pwr_shields: { group: 'power', accent: 'life' },
  pwr_shield_emitters: { group: 'power', accent: 'life' },
  pwr_all: { group: 'power', span: [2, 1], accent: 'life' },
  // annunciators: one lamp per system, all the same size, read as a lamp not a value
  ann_pwr: { group: 'annunciators', accent: 'warn' },
  ann_wpn: { group: 'annunciators', accent: 'warn' },
  ann_thr: { group: 'annunciators', accent: 'danger' },
  ann_shld: { group: 'annunciators', accent: 'danger' },
  ann_cool: { group: 'annunciators', accent: 'warn' },
  ann_qdrv: { group: 'annunciators', accent: 'warn' },
  ann_radr: { group: 'annunciators', accent: 'warn' },
  ann_prox: { group: 'annunciators', accent: 'warn' },
  ann_hit: { group: 'annunciators', accent: 'danger' },
  ann_misl: { group: 'annunciators', accent: 'danger' },
  // weapons: the armament console
  wpn_gimbal: { group: 'weapons', accent: 'warn' },
  wpn_stagger: { group: 'weapons', accent: 'warn' },
  wpn_prec_lines: { group: 'weapons', accent: 'warn' },
  wpn_single_pip: { group: 'weapons', accent: 'warn' },
  wpn_lag_pip: { group: 'weapons', accent: 'warn' },
  wpn_pip_fade: { group: 'weapons', accent: 'warn' },
  wpn_magnified: { group: 'weapons', accent: 'warn' },
  wpn_decoys: { group: 'weapons', accent: 'warn' },
  wpn_noise: { group: 'weapons', accent: 'warn' },
  wpn_ready_count: { group: 'weapons', span: [2, 1], accent: 'warn' },
  wpn_total_count: { group: 'weapons', accent: 'warn' },
  wpn_preset_name: { group: 'weapons', span: [2, 1], accent: 'warn' },
  // location: where the player is, and who says so
  // The place name is the longest string on the wall ("ORITIAN STAR", "LEONIAN TERRITORY"), so
  // this one is three cells rather than a value the player has to guess at.
  location: { group: 'location', span: [3, 1], accent: 'nav' },
  location_system: { group: 'location', span: [2, 1], accent: 'nav' },
  jurisdiction: { group: 'location', span: [2, 1], accent: 'warn' },
  armistice_zone: { group: 'location', accent: 'danger' },
  crime_stat: { group: 'location', accent: 'danger' },
  uec: { group: 'location', accent: 'nav' },
  veh_name: { group: 'location', span: [2, 1], accent: 'nav' },
  veh_class: { group: 'location', accent: 'nav' },
  veh_manufacturer: { group: 'location', accent: 'dim' },
  veh_type: { group: 'location', accent: 'dim' },
  player_name: { group: 'location', accent: 'nav' },
  // vitals: the suit's readouts
  health: { group: 'vitals', accent: 'life' },
  oxygen: { group: 'vitals', accent: 'life' },
  hunger: { group: 'vitals', accent: 'dim' },
  thirst: { group: 'vitals', accent: 'dim' },
  body_temp: { group: 'vitals', accent: 'danger' },
  heart_rate: { group: 'vitals', accent: 'life' },
  gravity: { group: 'vitals', accent: 'dim' },
  pressure: { group: 'vitals', accent: 'dim' },
  intoxication: { group: 'vitals', accent: 'warn' },
  // env: the world outside the suit
  ext_temp: { group: 'env', accent: 'danger' },
  ambient_radiation: { group: 'env', accent: 'danger' },
  breathable: { group: 'env', accent: 'life' },
  // meta: the stream's own health, never on the shipped wall
  fps: { group: 'meta', accent: 'dim' },
  frame_ms: { group: 'meta', accent: 'dim' },
  main_ms: { group: 'meta', accent: 'dim' },
  render_ms: { group: 'meta', accent: 'dim' },
  gpu_ms: { group: 'meta', accent: 'dim' },
  vram: { group: 'meta', accent: 'dim' },
  ping: { group: 'meta', accent: 'dim' },
  packet_loss: { group: 'meta', accent: 'dim' },
  server_fps: { group: 'meta', accent: 'dim' },
};

/** The line a catalogue field with no entry above gets: a plain 1x1 square in the dim accent. */
function additionFor(id: string, field: FieldDef): { group: Group; span: Span; accent: Accent } {
  const addition = ADDITIONS[id];
  if (addition === undefined) return { group: groupOf(field), span: [1, 1], accent: 'dim' };
  return { group: addition.group, span: addition.span ?? [1, 1], accent: addition.accent ?? 'dim' };
}

/**
 * Which modes a field is meaningful in, from where its data lives rather than from a guess: the
 * game sends the `actor` frame while the player is in a seat, so a suit readout exists in both
 * modes, and a `vehicle`/`weapons`/`turret` readout exists only while flying.
 */
function modesOf(field: FieldDef): PanelMode[] {
  const path = field.path ?? '';
  if (path.startsWith('vehicle.') || path.startsWith('weapons.') || path.startsWith('turret.')) return ['ship'];
  return ['ship', 'foot'];
}

/** The group a field falls into when we have not chosen one, from its proto path. */
function groupOf(field: FieldDef): Group {
  const path = field.path ?? '';
  if (path.startsWith('actor.vitals.')) return 'vitals';
  if (path.startsWith('actor.environment.')) return 'env';
  if (path.startsWith('actor.state.location.')) return 'location';
  if (path.startsWith('game.')) return 'meta';
  if (path.startsWith('weapons.')) return 'weapons';
  if (field.id.startsWith('ann_')) return 'annunciators';
  if (field.id.startsWith('pwr_')) return 'power';
  if (field.id.startsWith('qt_')) return 'nav';
  return 'ship';
}

/**
 * Every panel we can paint: one per catalogue field, plus the ones we synthesise. A catalogue field
 * with no entry in `ADDITIONS` still gets a panel, so a field added by a future game patch does not
 * disappear from the picker.
 */
export function createPanels(catalogue: Catalogue): PanelDef[] {
  const panels: PanelDef[] = [];
  for (const field of Object.values(catalogue.byId)) {
    const addition = additionFor(field.id, field);
    panels.push({
      id: field.id,
      group: addition.group,
      modes: modesOf(field),
      span: addition.span,
      accent: addition.accent,
      field,
      derive: undefined,
    });
  }
  for (const panel of DERIVED) panels.push(panel);
  return panels;
}

/** Look a panel up by id, including the derived ones. */
export function panelById(panels: PanelDef[]): Record<string, PanelDef> {
  const byId: Record<string, PanelDef> = {};
  for (const panel of panels) byId[panel.id] = panel;
  return byId;
}

/** The catalogue fields a panel reads, so the renderer can ask the snapshot for them. */
export function panelInputs(panel: PanelDef): string[] {
  const derive = panel.derive;
  if (derive !== undefined) return [...derive.inputs];
  const field = panel.field;
  return [field === undefined ? panel.id : field.id];
}

/**
 * A panel's own label. The catalogue's `label` is the key form and its `long_label` the full one;
 * a derived panel has neither, so it says what it is and — for the panels that invent something
 * rather than read a source — that it is derived. The ship model and the stick reader name their
 * sources instead: the model that was cached and the browser's own gamepads.
 */
export function panelLabel(panel: PanelDef, long: boolean): string {
  if (panel.field !== undefined) return long ? panel.field.longLabel ?? panel.field.label : panel.field.label;
  if (panel.derive?.kind === 'availability') return long ? 'Helmet (derived)' : 'HELMET';
  if (panel.derive?.kind === 'ship-model') return long ? 'Ship model' : 'SHIP';
  if (panel.derive?.kind === 'gamepad') {
    if (panel.id === 'buttons') return long ? 'Control panel buttons' : 'BUTTONS';
    if (/^buttons_\d+$/.test(panel.id)) {
      const number = Number(panel.id.slice('buttons_'.length));
      return long ? `Control panel buttons ${number}` : `BUTTONS ${number}`;
    }
    if (panel.id === 'sticks') return long ? 'Stick inputs 1' : 'STICKS 1';
    if (panel.id === 'sticks_2') return long ? 'Stick inputs 2' : 'STICKS 2';
    if (AXIS_PANEL_LABELS[panel.id] !== undefined) {
      return long ? AXIS_PANEL_LABELS[panel.id].long : AXIS_PANEL_LABELS[panel.id].short;
    }
    return long ? 'Stick inputs (this browser)' : 'STICKS';
  }
  return panel.id;
}

/** Whether the panel's data can be resolved at all, so the picker can say "no data" honestly. */
export function panelResolvable(panel: PanelDef, root: string, model: SchemaModel, catalogue: Catalogue): boolean {
  const derive = panel.derive;
  if (derive === undefined) return fieldResolvable(panel.field, root, model);
  return derive.inputs.every((id) => fieldResolvable(catalogue.byId[id], root, model));
}

/** Whether a catalogue field can be read: an extractor is trusted, a path is resolved. */
function fieldResolvable(field: FieldDef | undefined, root: string, model: SchemaModel): boolean {
  if (field === undefined) return false;
  if (field.extract !== undefined) return true;
  return field.path !== undefined && (resolveChain(model, root, field.path)?.length ?? 0) > 0;
}
