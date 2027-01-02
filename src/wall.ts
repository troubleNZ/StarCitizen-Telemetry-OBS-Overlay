// What the wall paints: layout slots + a snapshot -> the list of cells to draw.
//
// This is the only place the two halves of the project meet. Everything upstream is about the data
// (a catalogue field, a snapshot value); everything downstream is about the pixels (a cell, a label,
// a lamp). Doing the formatting here rather than in the browser keeps `src/format.ts` the single
// source of truth: the overlay page paints whatever it is handed, so the console preview and the
// OBS source cannot disagree about what a field reads as.
//
// Two rules from the brief are enforced here rather than remembered:
//
//   * A slot's panel is chosen by telemetry mode (`actor.state.locomotion`), which is what makes the
//     wall reconfigure itself when the player walks out of the ship (§6.3, mode swap).
//   * A panel with no data still paints — it shows the catalogue's no-data sentinel, dimmed. Dropping
//     the cell would move every other cell along the band, which reads as a glitch mid-stream.

import type { Accent, Derive, Group, PanelDef, PanelMode, Span } from './panels.ts';
import type { Grid, Layout, Slot } from './layout.ts';
import type { Catalogue, FieldDef } from './catalogue.ts';
import type { SchemaModel } from './schema.ts';
import { enumState } from './schema.ts';
import type { LampState, Reading, ReadingState, FormatOptions } from './format.ts';
import type { Fit, Hull } from './ship.ts';
import type { RawValue, Snapshot, SnapshotMode } from './snapshot.ts';
import { hullFor, poseFor, projectFit, projectHull, projectHullLines } from './ship.ts';
import { classKey } from './models.ts';
import type { GameLogInfo } from './game-log.ts';
import { COMBINED_STICK_PANELS, isShipOnlyGroup, panelById, panelInputs, panelLabel, panelResolvable } from './panels.ts';
import { HOTAS_SCALE_DEFAULT, layoutGrid, slotBox } from './layout.ts';
import { formatReading, annunciatorLamp, NO_DATA } from './format.ts';
import { DEFAULT_THEME, THEME_ACCENTS, type Theme } from './theme.ts';
import { accentEdge, defaultLook, type Look } from './look.ts';

/** The lamp's level in the wall's colour language, so an annunciator reads like every other cell. */
const LAMP_STATE: Record<string, ReadingState> = {
  off: 'none',
  nominal: 'normal',
  caution: 'warning',
  warning: 'danger',
};

/** The ten annunciator systems, in the catalogue's order, which is how the ship panel looks lamps up. */
export const ANNUNCIATORS = [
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
];

/** The nine power groups in proto order, as the catalogue spells their ids. */
export const POWER_FIELDS = [
  'pwr_plants',
  'pwr_engines',
  'pwr_weapons',
  'pwr_coolers',
  'pwr_life_support',
  'pwr_gravity_gen',
  'pwr_sensors',
  'pwr_shields',
  'pwr_shield_emitters',
];

/** The three deployment states the ship panel has a discrete pose for (§5, §13-I). */
const POSE_STATES = ['gear', 'vtol', 'transformation'];

/** The class of the on-foot figure: the imported pilot model, cached under this like a hull. */
const PILOT_CLASS = 'PILOT';

/** Approximate body-region anchors in the pilot's normalized cube, used only for old caches. */
const PILOT_INJURY_FALLBACK: Record<string, [number, number, number]> = {
  head: [0, 108, 0],
  torso: [0, 42, 0],
  left_arm: [-34, 33, 0],
  right_arm: [34, 33, 0],
  left_leg: [-14, -55, 0],
  right_leg: [14, -55, 0],
};

/** The ship panel's own detail: what the corner draws besides a value. */
export interface ShipDetail {
  /** Which link of the fallback chain answered, so the console can say which one it used. */
  source: 'cache' | 'figure' | 'none';
  /** Depth-cued path bands in the panel's px, relative to `origin`. Empty for a name-only card.
     Edges the game's own `game.log` reported as damage are one extra marked band rather than a
     hidden second model; a log that reported none draws no marks. */
  bands: { d: string; opacity: number; damaged?: boolean }[];
  /** Where the model's own box landed inside the panel, in the panel's own px. */
  origin: { x: number; y: number };
  /** Hull health (0..1) for a ship, suit health on foot; `null` means no source, never 0. */
  tint: number | null;
  /** Suit oxygen on the on-foot silhouette, `null` for a ship (§5, on-foot variant). */
  oxygen: number | null;
  /** Annunciator lamps at their anchors on the model; no anchor means no lamp. */
  lamps: { x: number; y: number; lamp: LampState }[];
  /** Power groups that are off: their edges are dimmed, never hidden. */
  dim: number[];
  /** Injury markers projected onto the on-foot pilot's body regions from the game log. */
  injuries: { x: number; y: number; part: string; severity: string; tier: number; tone: 'warn' | 'danger' }[];
  /** Deployment states the hull file has no pose for, drawn as the neutral pose plus a `?`. */
  unknown: string[];
  /** Door edges to highlight and light anchors to glow. */
  doors: boolean;
  lights: boolean;
  /** The maker / class line, bottom-left. */
  maker: string;
  /** The attitude the model is drawn at, so the console can echo it. */
  yawDeg: number;
  pitchRad: number;
}

/** One painted cell of the wall, in px and already formatted. */
export interface PanelRender {
  id: string;
  group: Group;
  /** The panel's box in px on the 1920x1080 frame. */
  x: number;
  y: number;
  width: number;
  height: number;
  span: Span;
  accent: Accent;
  label: string;
  /** The value as it reads, or the no-data sentinel. Never empty. */
  text: string;
  unit: string;
  state: ReadingState;
  pulse: boolean;
  ratio: number | null;
  lamp: LampState | undefined;
  /** A panel we synthesise rather than read, which the renderer must mark as derived (§13-B). */
  derived: boolean;
  /** The ship panel's geometry, present only on that panel. */
  ship: ShipDetail | undefined;
  /**
   * The display rectangle for a panel whose drawing may be smaller than its reserved slot: the
   * `sticks` widget draws at `2 * cell * scale`%, centred inside the slot it reserved. Present
   * only on that panel, so the page paints the server's own rectangle rather than inferring a
   * size from the slot span.
   */
  display?: { x: number; y: number; width: number; height: number };
}

export interface Wall {
  /** The mode the wall is painted for. */
  mode: SnapshotMode;
  panels: PanelRender[];
  /** Panel ids the layout names that have no panel or no readable data, so the console can say so. */
  unplaced: string[];
  /** Panel ids painted with nothing to show, so the console can list them rather than guess. */
  noData: string[];
  /** A short full-wall flash, driven by the frame's events (§6.3, events). */
  flash: boolean;
  /** The corner event chip's text, or `null` when nothing happened. */
  event: string | null;
  /** The one glow knob, GLOW in `.env` scaled to 0..1.5, so the page paints it rather than guessing. */
  glow: number;
  /**
   * The colours the wall is painted in, always present so the page has a palette to set even when
   * the app was never given one. The console's card and the overlay page read this same map, which
   * is why a colour the player set is on the wall and in the card without either page deciding one.
   */
  theme: Theme;
  /**
   * The wall's look — corner radius, border thickness, and how loud the accents read — always
   * present so the page has numbers to set even when the app was never given any. The panel
   * borders and the glow are painted from these numbers, never from the page's guesses, and the
   * accent edges inside `theme` are already derived from the accent colours at `accentStrength`,
   * which is why one number sets every accent's glow proportionally.
   */
  look: Look;
  /**
   * Whether this wall is being fed by the mock replay rather than the game. The overlay keeps its
   * bottom-right corner chip for the mock and hides it on live telemetry, where it is only a label
   * reading `SHIP`/`FOOT` and the worst state.
   */
  mock: boolean;
}

export interface WallOptions {
  /** Key-sized rendering: `compact` rules and `short` word forms apply. */
  compact: boolean;
  /** Use the catalogue's `long_label` rather than its key form. */
  long: boolean;
  /** Qualified root message name, so resolvability is checked against the stream's frame type. */
  root: string;
  /** Downloaded hulls by `classKey(veh_class)`, as read from `data/models/` at boot. May be empty. */
  hulls: Record<string, Hull>;
  /** The one glow knob, GLOW in `.env` scaled to 0..1.5; the page reads it back off the wall. */
  glow: number;
  /**
   * The palette to paint with. Optional: a caller that gives none gets `DEFAULT_THEME`, which is
   * what the shipped stylesheet draws, so the wall always carries colours the page can set and no
   * app has to know about the layer. The control route owns the one caller that gives another.
   */
  theme?: Theme;
  /**
   * The look to paint with — corner radius, border thickness, and accent strength. Optional like
   * the palette: a caller that gives none gets `defaultLook()`, the stock look the shipped
   * stylesheet was drawn for, so the wall always carries numbers the page can set and no app has
   * to know about the layer. The control route's Look card owns the one caller that gives another.
   */
  look?: Look;
  /**
   * What the game's own `game.log` has reported so far, from the live game folder. Optional: an
   * app without a log layer draws no damage marks, which is the honest answer for "the game never
   * said anything was hurt". The marks are never filled from telemetry's damage guesses — those
   * describe what a subsystem reports, not what was hurt.
   */
  log?: GameLogInfo;
  /**
   * Whether the current snapshot came from the mock replay. Optional so an app with no mock keeps
   * a live wall, which is the default: the overlay hides the corner chip when this is false.
   */
  mock?: boolean;
  /**
   * When true, every panel in the ship-only telemetry groups (flight, nav, ship, power,
   * annunciators, weapons) is left off the wall while the player is on foot. Location, suit
   * vitals, environment, helmet, diagnostics and player/browser panels stay. Optional and off by
   * default, so existing walls are unchanged until the player turns the Settings toggle on.
   */
  hideShipOnFoot?: boolean;
  /**
   * When true, the 2x2 `ship_model` slot is exempt from the on-foot hiding switch: it stays on the
   * wall and swaps from the ship hologram to the pilot hologram while the player is on foot.
   */
  alwaysShowHolo?: boolean;
}

/**
 * The wall options for a pinned URL: the colours and look the URL named win, and the app's current
 * ones fill whichever half the URL did not pin. `null` means "this URL pinned none of that", never
 * "paint the stock palette" — so a colours-only pin keeps the app's current look and the other way
 * round. The hub has already resolved each pinned value against the app's state; this is only the
 * join between one connection's pins and the composition options.
 */
export function pinnedWallOptions(options: WallOptions, pinnedTheme: Theme | null, pinnedLook: Look | null): WallOptions {
  return {
    ...options,
    theme: pinnedTheme ?? options.theme,
    look: pinnedLook ?? options.look,
  };
}

/**
 * The palette the wall is painted in: the colours the player set, plus the accent edges derived
 * from the accents themselves. `THEME_ACCENTS` says which slot's edge answers to which accent and
 * `accentStrength` is one percentage of that accent's own alpha, so one slider moves every accent
 * edge together while each keeps its own colour — which is why these entries are never something
 * the page hard-codes and never a colour the player sets directly. They go in the same map, keyed
 * `<accent>_edge`, because the page reads one map.
 */
export function composePalette(theme: Theme, look: Look): Theme {
  const palette: Theme = {};
  for (const name in theme) palette[name] = theme[name];
  for (const name of THEME_ACCENTS) {
    palette[`${name}_edge`] = accentEdge(theme[name], look.accentStrength);
  }
  return palette;
}

/**
 * Compose the wall for one snapshot.
 *
 * A slot whose panel id is empty is an allocated cell with nothing assigned — the console shows the
 * grid with an empty cell rather than inventing a field to fill it with.
 */
export function composeWall(layout: Layout, panels: PanelDef[], catalogue: Catalogue, model: SchemaModel, snapshot: Snapshot, options: WallOptions): Wall {
  const grid = layoutGrid(layout);
  const byId = panelById(panels);
  const mode: PanelMode = snapshot.mode === 'foot' ? 'foot' : 'ship';
  const renders: PanelRender[] = [];
  const unplaced: string[] = [];
  const noData: string[] = [];

  for (const slot of layout.slots) {
    const id = slot.variants[mode] ?? '';
    if (id === '') continue;
    const panel = byId[id];
    if (panel === undefined) {
      unplaced.push(id);
      continue;
    }
    if (!panelResolvable(panel, options.root, model, catalogue)) {
      unplaced.push(panel.id);
      continue;
    }
    /* The on-foot display switch: every panel in the ship-only telemetry groups (flight, nav, ship,
       power, annunciators, weapons) is left off the wall rather than painted as a no-data sentinel.
       The category decides, so extracted/derived fields and actor-frame fields grouped as ship are
       hidden too. The slot keeps its cells; only the reading disappears, and a slot whose foot
       variant is a non-ship panel (vitals, helmet, location, etc.) is unaffected. */
    if (mode === 'foot' && options.hideShipOnFoot === true && isShipOnlyGroup(panel.group)
      && !(options.alwaysShowHolo === true && panel.id === 'ship_model')) continue;
    const box = slotBox(slot, grid);
    renders.push(renderPanel(panel, box, catalogue, model, snapshot, options, grid.cell, layout.hotasScale ?? HOTAS_SCALE_DEFAULT));
    if (!hasData(panel, catalogue, model, snapshot)) noData.push(panel.id);
  }

  const look = options.look ?? defaultLook();
  const events = snapshot.events;
  return {
    mode: snapshot.mode,
    panels: renders,
    unplaced,
    noData,
    flash: events.length > 0,
    event: events.length === 0 ? null : events[events.length - 1].type,
    glow: options.glow,
    // The palette always travels, plus the accent edges derived from the accents at this look's
    // strength — the page reads one map and paints exactly what it is given.
    theme: composePalette(options.theme ?? DEFAULT_THEME, look),
    // The three numbers the page paints borders, corners and glow from. Always present, like the
    // palette: an app that was never given a look carries the stock one.
    look: look,
    mock: options.mock === true,
  };
}

/** Whether a panel currently has anything to show, which is what the console's "no data" means. */
function hasData(panel: PanelDef, catalogue: Catalogue, model: SchemaModel, snapshot: Snapshot): boolean {
  /* The stick panel's data is the browser's, so the server cannot judge it either way. Calling it
     "no data" here would put it in the console's list of dead panels every time, which is a lie as
     often as not: the page fills the cell when its own Gamepad poll finds a device. It always
     renders; whether it paints is the page's call. */
  if (panel.derive?.kind === 'gamepad') return true;
  for (const id of panelInputs(panel)) {
    const value = snapshot.values[id];
    if (value === null || value === undefined) continue;
    if (typeof value === 'string' && value === '') continue;
    return true;
  }
  return false;
}

/**
 * One cell of the wall.
 *
 * Every panel except the derived ones is one catalogue field through the formatter, so the display
 * rules stay in `fields.toml` (§6.3 says the colours come from the catalogue's `low`/`high` tables,
 * and `formatReading` is where those tables are read).
 */
function renderPanel(panel: PanelDef, box: { x: number; y: number; width: number; height: number }, catalogue: Catalogue, model: SchemaModel, snapshot: Snapshot, options: WallOptions, cell: number, hotasScale: number): PanelRender {
  const derive = panel.derive;
  if (derive !== undefined) {
    if (derive.kind === 'ship-model') return renderShipPanel(panel, box, catalogue, model, snapshot, options);
    /* The stick panel. Its data source is the browser, not the stream, so there is nothing to
       format here: the cell is reserved and handed over empty, and the wall page draws sticks
       into it — or leaves it empty, which is what "silent when no device" means. `text` is the
       no-data sentinel only so that anything reading the document without the page still sees
       a cell that means "nothing right now" rather than a blank one. */
    if (derive.kind === 'gamepad') {
      /* The sticks widget is drawn larger or smaller than the 2x2 base while the slot reserves
         the whole footprint its scale needs. The server sends both: the slot stays the panel's
         own box, and `display` is the rectangle the drawing is centred inside. */
      const side = COMBINED_STICK_PANELS.includes(panel.id) ? 2 * cell * (hotasScale / 100) : 0;
      const display = COMBINED_STICK_PANELS.includes(panel.id)
        ? {
            x: box.x + (box.width - side) / 2,
            y: box.y + (box.height - side) / 2,
            width: side,
            height: side,
          }
        : undefined;
      return {
        id: panel.id,
        group: panel.group,
        x: box.x,
        y: box.y,
        width: box.width,
        height: box.height,
        span: panel.span,
        accent: panel.accent,
        label: panelLabel(panel, options.long),
        text: NO_DATA,
        unit: '',
        state: 'none' as ReadingState,
        pulse: false,
        ratio: null,
        lamp: undefined,
        ship: undefined,
        ...(display === undefined ? {} : { display }),
        derived: true,
      };
    }
    return {
      id: panel.id,
      group: panel.group,
      x: box.x,
      y: box.y,
      width: box.width,
      height: box.height,
      span: panel.span,
      accent: panel.accent,
      label: panelLabel(panel, options.long),
      ...deriveReading(derive, model, snapshot),
      lamp: undefined,
      ship: undefined,
      derived: true,
    };
  }
  const field = panel.field ?? catalogue.byId[panel.id];
  const value = snapshot.values[field.id];
  const reading = formatReading(field, value, model, { compact: options.compact });
  const lamp = field.id.startsWith('ann_') ? annunciatorLamp(model, value) : undefined;
  return {
    id: panel.id,
    group: panel.group,
    x: box.x,
    y: box.y,
    width: box.width,
    height: box.height,
    span: panel.span,
    accent: panel.accent,
    label: panelLabel(panel, options.long),
    text: reading.text,
    unit: reading.unit,
    state: lamp === undefined ? reading.state : LAMP_STATE[lamp.level],
    pulse: lamp === undefined ? reading.pulse : lamp.pulse,
    ratio: reading.ratio,
    lamp,
    ship: undefined,
    derived: false,
  };
}

/**
 * The helmet card (§13-B): telemetry has no helmet field, and the game's own rule is that a suit only
 * needs a helmet where the atmosphere cannot be breathed.
 *
 * `locomotion` is read so the card can say which body the reading is for — the seat's life support or
 * the suit on foot — because that changes which oxygen the number belongs to, and showing one as the
 * other would be a lie.
 */
function deriveReading(derive: Derive, model: SchemaModel, snapshot: Snapshot): Reading {
  const breathable = snapshot.values[derive.inputs[0]];
  const locomotionRaw = snapshot.values[derive.inputs[1]];
  const locomotion = typeof locomotionRaw === 'string' ? enumState(model, locomotionRaw) : undefined;
  const oxygen = snapshot.values[derive.inputs[2]];
  const where = locomotion === undefined ? '' : locomotion === 'SEATED' ? 'SEAT' : 'SUIT';
  if (breathable !== true && breathable !== false) {
    return { text: NO_DATA, unit: where, state: 'none', pulse: false, ratio: null };
  }
  if (breathable === true) return { text: 'SAFE', unit: where, state: 'normal', pulse: false, ratio: null };
  const low = typeof oxygen === 'number' && oxygen <= 0.2;
  return {
    text: low ? 'O2 LOW' : 'HELMET',
    unit: where,
    state: low ? 'danger' : 'warning',
    pulse: false,
    ratio: typeof oxygen === 'number' ? oxygen : null,
  };
}

/** A decoded enum value as the catalogue's state word (`OPENED`), or `undefined` when it is not one. */
function stateWord(model: SchemaModel, value: RawValue): string | undefined {
  if (typeof value !== 'string') return undefined;
  return enumState(model, value);
}

/** A number where the snapshot may have put anything, so the geometry can fall back to a default. */
function number(value: RawValue, fallback = 0): number {
  return typeof value === 'number' && value - value === 0 ? value : fallback;
}

/** A string where the snapshot may have put anything, or `undefined` for "not present". */
function text(value: RawValue): string | undefined {
  if (typeof value !== 'string' || value === '') return undefined;
  return value;
}

/**
 * A value as a plain ratio: a bare number, or a `Gauge { current, max }` pair unwrapped.
 *
 * `health` and `oxygen` arrive as pairs and `hull` as a bare 0..1, so the tint has to accept both
 * rather than reading a pair as a number and coming back `NaN`.
 */
function ratioOf(value: RawValue): number | null {
  if (typeof value === 'number') return value - value === 0 ? value : null;
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const pair = value as Record<string, RawValue>;
  const current = pair.current;
  const max = pair.max;
  if (typeof current !== 'number' || typeof max !== 'number' || !(max > 0)) return null;
  return current / max;
}

/** `count` copies of `value`. */
function repeat(value: boolean, count: number): boolean[] {
  const out: boolean[] = [];
  for (let at = 0; at < count; at += 1) out.push(value);
  return out;
}

/**
 * The ship panel (§5 SHIP MODEL): one panel, five sources, and every part of it either a field or a
 * labelled derivation.
 *
 * The honesty rules live here because this is where the sources meet: a ship with no `hull` value has
 * no tint rather than a red one, a face the ship does not have is absent rather than 0 %, a pose the
 * hull file does not carry is the neutral pose plus a `?` mark, and roll does not exist at all so the
 * model is held level. Nothing here invents a subsystem inventory: the ten lamps are as
 * much of the ship as telemetry actually describes.
 */
function renderShipPanel(panel: PanelDef, box: { x: number; y: number; width: number; height: number }, catalogue: Catalogue, model: SchemaModel, snapshot: Snapshot, options: WallOptions): PanelRender {
  const cls = text(snapshot.values['veh_class']) ?? '';
  const name = text(snapshot.values['veh_name']) ?? (cls === '' ? NO_DATA : cls);
  const maker = [text(snapshot.values['veh_manufacturer']), stateWord(model, snapshot.values['veh_type'])].filter((part) => part !== undefined).join(' · ');

  // Yaw is the only real attitude; pitch is derived from climb over ground speed, and the raw `speed`
  // is m/s in the proto even though the panel's own display multiplies it by 3.6 (§5, §13-J).
  const yawDeg = number(snapshot.values['heading'], 0) % 360;
  const pitchRad = Math.atan2(number(snapshot.values['vsi'], 0), number(snapshot.values['speed'], 0));

  // The cache is keyed by `classKey`, so `ORIG_325A` from the game finds the `orig_325a` the index
  // wrote. A class the cache has never heard of draws no model at all — the card names what it has
  // and shows nothing for the rest (§5, "the panel never invents a hull"). The on-foot figure is
  // the same rule with the pilot model: `scripts/models-import.ts` imports the game PC's own
  // figure once, and until that import exists the foot card stays blank.
  const cached = options.hulls[classKey(cls)];
  const hull = hullFor(cls, cached);
  const source = hull === null ? 'none' : 'cache';

  const onFoot = snapshot.mode === 'foot';
  // The name strip is 28 % of the panel's height, the maker line owns the bottom strip, and the
  // model is centred in the room between them (§6). Keeping the bottom strip out of the model's
  // box is what keeps a long maker line from sitting on the hull. On foot there are no name or
  // maker lines, so the pilot figure uses the whole square instead.
  const pad = onFoot ? Math.max(3, Math.round(box.width * 0.03)) : Math.max(4, Math.round(box.width * 0.05));
  const strip = onFoot ? pad : Math.round(box.height * 0.28);
  const footStrip = onFoot ? 0 : Math.round(box.height * 0.14);
  const areaWidth = Math.max(1, box.width - pad * 2);
  const areaHeight = onFoot
    ? Math.max(1, box.height - pad * 2)
    : Math.max(1, box.height - strip - footStrip - Math.round(pad * 0.25));
  // Panel-local, not page px: the page puts the bands inside an SVG whose own viewBox is the panel,
  // so a page-space origin would land the whole model outside it.
  const origin = { x: pad, y: strip };
  // The figure is the game PC's own pilot model (`data/models/PILOT.json`, imported from
  // the SpoonerSystems .glb the game ships), not invented art — and no import means no figure.
  const figure = onFoot ? options.hulls[classKey(PILOT_CLASS)] : undefined;
  const drawnHull: Hull | null = onFoot ? (figure === undefined ? null : figure) : hull;
  const segments = drawnHull === null ? [] : drawnHull.segments;
  const groups = drawnHull === null ? [] : drawnHull.groups;
  const unknown: string[] = [];
  let drawn = segments;
  let drawnGroups = groups;
  let usingPose = false;
  if (!onFoot && hull !== null) {
    // Four discrete poses per state, never an angle. The committed format carries a whole-model
    // segment list per state, so a hull that knows two deployment states shows the last one it
    // knows rather than a blend of both. A known pose uses the segment list; the rich line set
    // describes the neutral model.
    for (const state of POSE_STATES) {
      const word = stateWord(model, snapshot.values[state]);
      if (word === undefined) continue;
      const pose = poseFor(hull, state, word.toLowerCase());
      if (pose.known) {
        drawn = pose.segments;
        drawnGroups = pose.groups;
        usingPose = true;
      } else unknown.push(state);
    }
  }

  const dim: number[] = [];
  if (hull !== null && !onFoot) {
    for (let at = 0; at < POWER_FIELDS.length; at += 1) {
      if (snapshot.values[POWER_FIELDS[at]] === false) dim.push(at);
    }
  }

  // What the game itself reported as damage, per drawn segment: a line in the live folder's
  // `game.log` that said the ship was hurt marks the hull, and one that said the player's suit
  // was injured marks the figure. The log saying nothing is no marks — and the marks are never
  // filled from telemetry's damage guesses, which describe what a subsystem reports, not what
  // was hurt. A power group off still dims its edges above; that is a state, not a record.
  const structuredInjuries = onFoot ? (options.log?.injuries ?? []) : [];
  let segmentDamage: boolean[] | null = null;
  if (drawn.length > 0 && options.log !== undefined) {
    if (!onFoot && options.log.shipDamageLines.length > 0) {
      segmentDamage = repeat(true, drawn.length / 6);
    }
    // Structured injury notices mark their body regions; the old all-red whole-figure mark stays
    // only for a suit line the medical parser could not place.
    if (onFoot && options.log.suitDamageLines.length > 0 && structuredInjuries.length === 0) {
      segmentDamage = repeat(true, drawn.length / 6);
    }
  }

  const bands: { d: string; opacity: number; damaged?: boolean }[] = [];
  let fit: Fit | undefined;
  const rich = usingPose ? undefined : drawnHull?.lines;
  if (rich !== undefined && rich.length > 0) {
    const turned = projectHullLines(rich, yawDeg, pitchRad, areaWidth, areaHeight, segmentDamage !== null, onFoot ? { allLevels: true } : {});
    for (const band of turned.bands) bands.push(band);
    fit = turned.fit;
  } else if (drawn.length > 0) {
    const turned = projectHull(drawn, yawDeg, pitchRad, areaWidth, areaHeight, segmentDamage);
    for (const band of turned.bands) bands.push(band);
    fit = turned.fit;
  }

  const injuryMarkers: ShipDetail['injuries'] = [];
  if (onFoot && fit !== undefined && structuredInjuries.length > 0) {
    for (const injury of structuredInjuries) {
      // The imported pilot hull stores an exact 3D anchor per body region from its named meshes;
      // the fallback keeps the same parts addressable on an older cache without those anchors.
      const anchor = drawnHull?.anchors?.[`injury_${injury.part}`] ?? PILOT_INJURY_FALLBACK[injury.part];
      if (anchor === undefined || anchor.length < 3) continue;
      const at = projectFit(fit, yawDeg, pitchRad, anchor);
      const severe = injury.severity === 'severe' || injury.severity === 'critical' || injury.tier === 1;
      injuryMarkers.push({
        x: at[0] + origin.x,
        y: at[1] + origin.y,
        part: injury.part,
        severity: injury.severity,
        tier: injury.tier,
        tone: severe ? 'danger' : 'warn',
      });
    }
  }

  const lamps: { x: number; y: number; lamp: LampState }[] = [];
  if (fit !== undefined && hull !== null && !onFoot) {
    for (const id of ANNUNCIATORS) {
      const anchor = hull.anchors[id];
      if (anchor === undefined) continue;
      const lamp = annunciatorLamp(model, snapshot.values[id]);
      if (lamp === undefined) continue;
      const at = projectFit(fit, yawDeg, pitchRad, anchor);
      // The page puts lamps in the SVG but outside the band group, so they carry the same
      // pad-and-strip offset the group's transform would have given them.
      lamps.push({ x: at[0] + pad, y: at[1] + strip, lamp });
    }
  }

  // Absent means "no health source", never 0 % (§5): the tint is `null` and the renderer leaves the
  // ink at its base rather than reading the ship as destroyed.
  const hullValue = snapshot.values['hull'];
  const healthValue = snapshot.values['health'];
  const oxygenValue = snapshot.values['oxygen'];
  const tint = onFoot ? ratioOf(healthValue) : ratioOf(hullValue);
  const reading = formatReading(catalogue.byId['hull'], hullValue, model, { compact: options.compact });
  return {
    id: panel.id,
    group: panel.group,
    x: box.x,
    y: box.y,
    width: box.width,
    height: box.height,
    span: panel.span,
    accent: panel.accent,
    /* On foot this square is the pilot hologram, not a ship card: the SHIP caption is left off
       while the figure is drawn. */
    label: onFoot ? '' : panelLabel(panel, options.long),
    text: name,
    unit: maker,
    state: onFoot ? 'normal' : reading.state,
    pulse: false,
    ratio: tint,
    lamp: undefined,
    ship: {
      source: drawnHull === null ? 'none' : onFoot ? 'figure' : 'cache',
      bands,
      origin,
      tint,
      oxygen: onFoot ? ratioOf(oxygenValue) : null,
      lamps,
      dim,
      injuries: injuryMarkers,
      unknown,
      doors: stateWord(model, snapshot.values['doors_open']) === 'OPENED',
      lights: snapshot.values['lights'] === true,
      maker,
      yawDeg,
      pitchRad,
    },
    // Not "derived": every part of this card is either a field the game sent or a model the game
    // PC's own .glb was imported from, and a card that has neither draws nothing rather than
    // inventing something (§5, "the panel never invents a hull").
    derived: false,
  };
}
