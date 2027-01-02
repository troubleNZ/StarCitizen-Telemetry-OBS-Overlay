// Where the panels go: integer cells on a grid, and the arithmetic that makes the 10 % cap real.
//
// Placement is integer `(col, row)` plus span `(w, h)`, and the grid is anchored flush to the top-
// right corner so the L hugs the actual screen edges. Everything about placement therefore stays
// whole numbers, and the only place a fraction appears is the CSS `calc()` that turns cells into
// pixels at draw time — a sub-pixel grid edge is what makes a band look like it is floating.
//
// The cap is not a number we remember: it is computed from the painted cells every time the layout
// changes, and printed. Making the constraint self-enforcing is the fix; picking a cell size that
// happens to work is not, because the user can drag a card anywhere and cross it.
import { AXIS_PANEL_ROLES, COMBINED_STICK_PANELS, panelById } from './panels.ts';
import type { Accent, PanelDef, PanelMode, Span } from './panels.ts';

export const VIEWPORT_WIDTH = 1920;
export const VIEWPORT_HEIGHT = 1080;

/** The shipped default: 70 px cells, a full L, 42 painted cells = 9.92 % of the frame (§6 C). */
export const DEFAULT_CELL = 70;

/** The coverage cap's one home: whole percentages of the frame, 10..50, default 10. */
export const COVERAGE_MIN = 10;
export const COVERAGE_MAX = 50;
export const COVERAGE_DEFAULT = 10;

/** The cap the user set, as a fraction of the viewable area. */
export const COVERAGE_CAP = COVERAGE_DEFAULT / 100;

/** The large-stick panel's one home: whole percentages, 100..200 in steps of 5, default 100. */
export const HOTAS_SCALE_MIN = 100;
export const HOTAS_SCALE_MAX = 200;
export const HOTAS_SCALE_STEP = 5;
export const HOTAS_SCALE_DEFAULT = 100;

/** The cell sizes the console's slider offers. */
export const CELL_MIN = 50;
export const CELL_MAX = 120;

/** The corner the grid is flush to. The shipped wall hugs the top-right corner because that is
   where a pilot's eye already is; the console's band control offers the other three so the wall
   can sit under a different HUD. The remainder is always kept on the two far edges. */
export type Anchor = 'top-right' | 'top-left' | 'bottom-right' | 'bottom-left';

export interface Grid {
  /** Cell edge in px. */
  cell: number;
  /** Columns and rows that fit in the viewport at that cell size. */
  cols: number;
  rows: number;
  /** Transparent remainder, kept on the two edges away from the anchor. */
  gutterX: number;
  gutterY: number;
  /** Which corner the grid is flush to. */
  anchor: Anchor;
}

/** Is the grid flush to the right edge, or to the left? */
function flushRight(anchor: Anchor): boolean {
  return anchor === 'top-right' || anchor === 'bottom-right';
}

/** Is the grid flush to the bottom edge, or to the top? */
function flushBottom(anchor: Anchor): boolean {
  return anchor === 'bottom-right' || anchor === 'bottom-left';
}

export interface Slot {
  /** Integer cell the panel's top-left corner sits in. */
  col: number;
  row: number;
  /** Grid cells the panel spans. */
  span: Span;
  /**
   * Which panel is painted in each telemetry mode. A slot holding a `ship` variant and a `foot`
   * variant is how the wall reconfigures itself when the player walks out of the ship; a slot holding
   * one panel sets both to the same id.
   */
  variants: Record<PanelMode, string>;
  /** An accent chosen for this slot rather than the panel's own. */
  accent: Accent | undefined;
}

export interface Layout {
  /** Cell edge in px. */
  cell: number;
  /** The shape this layout was built from, so the console can name it. */
  preset: string;
  /** The slots on the grid, in the order the user placed them. */
  slots: Slot[];
  /** Which corner the grid is flush to. Omitted in JSON when it is the shipped top-right. */
  anchor?: Anchor;
  /**
   * How many slots this wall may hold, when the player has chosen an explicit limit. Absent means
   * the percentage coverage cap governs; a number means the slot count governs and the percentage
   * is shown as a warning rather than a refusal, so the console can grow past the shipped ~42 cells.
   */
  maxSlots?: number;
  /**
   * How large the wall's `sticks` cells draw, as a whole percentage of their 2x2 base (100..200,
   * step 5). Omitted in JSON at the shipped 100, so existing layout documents do not churn.
   */
  hotasScale?: number;
}

/** The reserved cell side a 2x2 `sticks` panel needs at the given scale. */
export function hotasSlotSide(scale = HOTAS_SCALE_DEFAULT): number {
  return Math.ceil((2 * scale) / 100);
}

/** Whether a value is a scale this build accepts: whole percent 100..200, in steps of 5. */
export function isHotasScale(value: number): boolean {
  return Number.isInteger(value)
    && value >= HOTAS_SCALE_MIN
    && value <= HOTAS_SCALE_MAX
    && (value - HOTAS_SCALE_MIN) % HOTAS_SCALE_STEP === 0;
}

/** A cell of the grid, as the key of a painted-cell set. */
function cellKey(col: number, row: number): string {
  return `${col},${row}`;
}

/** Every grid cell a slot paints, as a list. A span paints every cell it covers. */
export function slotCells(slot: Slot): string[] {
  const cells: string[] = [];
  for (let col = slot.col; col < slot.col + slot.span[0]; col += 1) {
    for (let row = slot.row; row < slot.row + slot.span[1]; row += 1) cells.push(cellKey(col, row));
  }
  return cells;
}

/** Every painted cell of a layout. Unallocated cells are not in this set, and are not painted at all. */
export function paintedCells(layout: Layout): Set<string> {
  const cells = new Set<string>();
  for (const slot of layout.slots) for (const cell of slotCells(slot)) cells.add(cell);
  return cells;
}

/** The grid a viewport and cell size produce: whole cells, flush to the anchor corner. */
export function createGrid(cell: number, width = VIEWPORT_WIDTH, height = VIEWPORT_HEIGHT, anchor: Anchor = 'top-right'): Grid {
  if (cell < CELL_MIN || cell > CELL_MAX) throw new RangeError(`cell size must be between ${CELL_MIN} and ${CELL_MAX} px`);
  const cols = Math.floor(width / cell);
  const rows = Math.floor(height / cell);
  return { cell, cols, rows, gutterX: width - cols * cell, gutterY: height - rows * cell, anchor };
}

/**
 * What is wrong with a layout: a slot off the grid, or two slots painting the same cell. Overlap is
 * rejected rather than resolved, because silently dropping one panel is how a wall ends up with a
 * hole nobody can explain.
 */
export function layoutErrors(layout: Layout, grid: Grid, panels: Record<string, PanelDef>): string[] {
  const errors: string[] = [];
  if (layout.maxSlots !== undefined && (!Number.isInteger(layout.maxSlots) || layout.maxSlots < 1)) {
    errors.push(`layout slot limit ${layout.maxSlots} must be a positive whole number`);
  }
  const painted = new Map<string, Slot>();
  const sticksScale = layout.hotasScale ?? HOTAS_SCALE_DEFAULT;
  const sticksSide = hotasSlotSide(sticksScale);
  for (const slot of layout.slots) {
    const [width, height] = slot.span;
    if (width < 1 || height < 1) errors.push(`slot at (${slot.col},${slot.row}) spans ${width}x${height}: a span must be at least 1x1`);
    if (slot.col < 0 || slot.row < 0) errors.push(`slot at (${slot.col},${slot.row}) is off the grid`);
    if (slot.col + width > grid.cols || slot.row + height > grid.rows) {
      errors.push(`slot at (${slot.col},${slot.row}) spanning ${width}x${height} hangs off the ${grid.cols}x${grid.rows} grid`);
    }
    for (const key of slotCells(slot)) {
      const previous = painted.get(key);
      if (previous !== undefined) {
        errors.push(`cell ${key} is painted by the slot at (${previous.col},${previous.row}) and the slot at (${slot.col},${slot.row})`);
      }
      painted.set(key, slot);
    }
    for (const id of Object.values(slot.variants)) {
      if (panels[id] === undefined) errors.push(`slot at (${slot.col},${slot.row}) paints ${id}, which is not a panel`);
      if (COMBINED_STICK_PANELS.includes(id) && (width !== sticksSide || height !== sticksSide)) {
        errors.push(`slot at (${slot.col},${slot.row}) paints ${id} and must span ${sticksSide}x${sticksSide} at ${sticksScale}%`);
      }
      if (AXIS_PANEL_ROLES[id] !== undefined && !((width === 2 && height === 1) || (width === 1 && height === 2))) {
        errors.push(`slot at (${slot.col},${slot.row}) paints ${id} and must span 2x1 or 1x2`);
      }
    }
  }
  return errors;
}

/**
 * The coverage a layout paints, as a fraction of the viewable area. Painted area is whole cells, so
 * the arithmetic is exact: cells x cell^2 / (width x height).
 */
export interface Coverage {
  /** Painted cells, counting a span once per cell it covers. */
  cells: number;
  /** Painted px^2. */
  paintedPx: number;
  /** Painted px^2 / the viewable area. */
  fraction: number;
  /** The configured percentage cap, as a fraction of the viewable area. */
  cap: number;
  /** The cap bounds and default, in whole percent, so the console needs no hard-coded numbers. */
  minPercent: number;
  maxPercent: number;
  defaultPercent: number;
  /** Whether the layout is within the percentage cap. */
  withinCap: boolean;
  /** How much of the percentage cap is left, as a fraction, negative when over. */
  headroom: number;
  /** The number of slots the layout holds. */
  slots: number;
  /** The explicit slot limit, or null when the percentage cap is the limit. */
  maxSlots: number | null;
  /** Whether the slot count is within the explicit limit; always true when no limit is set. */
  withinSlots: boolean;
  /** Whether the layout is accepted: the explicit slot limit when set, otherwise the cap. */
  allowed: boolean;
}

export function coverage(layout: Layout, width = VIEWPORT_WIDTH, height = VIEWPORT_HEIGHT, cap = COVERAGE_CAP): Coverage {
  const cells = paintedCells(layout).size;
  const paintedPx = cells * layout.cell * layout.cell;
  const area = width * height;
  const fraction = paintedPx / area;
  const withinCap = fraction <= cap;
  const slots = layout.slots.length;
  const maxSlots = layout.maxSlots ?? null;
  const withinSlots = maxSlots === null ? true : slots <= maxSlots;
  return {
    cells,
    paintedPx,
    fraction,
    cap,
    minPercent: COVERAGE_MIN,
    maxPercent: COVERAGE_MAX,
    defaultPercent: COVERAGE_DEFAULT,
    withinCap,
    headroom: cap - fraction,
    slots,
    maxSlots,
    withinSlots,
    allowed: maxSlots === null ? withinCap : withinSlots,
  };
}

/**
 * The one sentence a refused wall carries. The console prints it and `PUT /api/layout` answers it,
 * so an edit over the limit fails with the same reason in both places.
 */
export function layoutProblem(layout: Layout, panels: PanelDef[], cap = COVERAGE_CAP): string | null {
  const errors = layoutErrors(layout, layoutGrid(layout), panelById(panels));
  if (errors.length > 0) return errors.join('; ');
  const cov = coverage(layout, VIEWPORT_WIDTH, VIEWPORT_HEIGHT, cap);
  if (cov.allowed) return null;
  if (cov.maxSlots !== null) return `layout has ${cov.slots} slots, over its ${cov.maxSlots}-slot limit`;
  return `painted ${cov.paintedPx.toLocaleString()} px² = ${(cov.fraction * 100).toFixed(2)} % of the frame, over the ${(cap * 100).toFixed(2).replace(/\.?0+$/, '')} % cap`;
}

/** The coverage line the console prints: `42 cells / 200,900 px^2 = 9.7 % of 2,073,600`. */
export function coverageText(c: Coverage, width = VIEWPORT_WIDTH, height = VIEWPORT_HEIGHT): string {
  const percent = (c.fraction * 100).toFixed(2).replace(/\.?0+$/, '');
  return `${c.cells} cells / ${c.paintedPx.toLocaleString('en-US')} px² = ${percent} % of ${(width * height).toLocaleString('en-US')}`;
}

/** A slot's top-left corner in px, from the grid's flush-to-the-anchor origin. */
export function slotOrigin(slot: Slot, grid: Grid): { x: number; y: number } {
  const x = (flushRight(grid.anchor) ? grid.gutterX : 0) + slot.col * grid.cell;
  const y = (flushBottom(grid.anchor) ? grid.gutterY : 0) + slot.row * grid.cell;
  return { x, y };
}

/** A slot's box in px, for the console's preview and for the renderer. */
export function slotBox(slot: Slot, grid: Grid): { x: number; y: number; width: number; height: number } {
  const origin = slotOrigin(slot, grid);
  return { ...origin, width: slot.span[0] * grid.cell, height: slot.span[1] * grid.cell };
}

/** The grid a layout implies, so nothing downstream recomputes the anchor by hand. */
export function layoutGrid(layout: Layout): Grid {
  return createGrid(layout.cell, VIEWPORT_WIDTH, VIEWPORT_HEIGHT, layout.anchor ?? 'top-right');
}

/**
 * The grid implied by a layout as it came off the wire, before it has been validated. The console
 * reads the same JSON this returns, so its preview and the wall cannot disagree about where the
 * gutter is; an unreadable document falls back to the shipped grid rather than throwing at a route.
 */
export function gridForLayoutJson(document: unknown): Grid {
  const record = typeof document === 'object' && !Array.isArray(document) ? document as Record<string, unknown> : {};
  const cell = typeof record.cell === 'number' && Number.isInteger(record.cell) ? (record.cell as number) : DEFAULT_CELL;
  const anchor = record.anchor === 'top-left' || record.anchor === 'bottom-right' || record.anchor === 'bottom-left'
    ? (record.anchor as Anchor)
    : 'top-right';
  return createGrid(cell, VIEWPORT_WIDTH, VIEWPORT_HEIGHT, anchor);
}

/**
 * The parametric shapes the console offers (§7-3). Each returns slots with no panel assigned, so the
 * user can fill them in; `L-top-right` is the shipped default and is the only one that fills itself.
 */
export function presetSlots(preset: string, grid: Grid): Slot[] {
  const slots: Slot[] = [];
  const add = (col: number, row: number, width = 1, height = 1) => {
    slots.push({ col, row, span: [width, height], variants: { ship: '', foot: '' }, accent: undefined });
  };
  // `.env` is read with `readString`, which trims but not case, and a shell or a Windows editor will
  // type `L-TOP-RIGHT`. The preset names stay spelled as the console lists them; the input is
  // normalised to them.
  const name = preset.toLowerCase();
  // `band-top(6)` and `L-bottom-left(2)` carry a count, so read it once rather than in each branch.
  const param = /\((\d+)\)/.exec(name);
  const thickness = param === null ? 1 : Number(param[1]);
  // The shape is the name without its count, so `L-top-right(2)` is the same shape as `L-top-right`
  // and `band-top(6)` is a band. Matching on the shape keeps the count in one place.
  const base = param === null ? name : name.slice(0, param.index);
  if (base === 'l-top-right' || base === 'l-top-left' || base === 'l-bottom-right' || base === 'l-bottom-left') {
    // A 2-cell-thick L is still an L; past half the frame it is a wall, so clamp rather than reject.
    const thick = Math.max(1, Math.min(thickness, Math.floor(grid.rows / 2), Math.floor(grid.cols / 2)));
    const alongTop = base === 'l-top-right' || base === 'l-top-left';
    const alongRight = base === 'l-top-right' || base === 'l-bottom-right';
    // The run along the top/bottom edge, then the run down the left/right edge, both `thick` cells
    // wide and meeting at the named corner. The corner block is counted once, which is why a 2-thick
    // L paints cols*thick + rows*thick - thick*thick cells.
    for (let row = 0; row < thick; row += 1) {
      const at = alongTop ? row : grid.rows - thick + row;
      for (let col = 0; col < grid.cols; col += 1) add(col, at);
    }
    for (let row = 0; row < grid.rows; row += 1) {
      if (alongTop && row < thick) continue;
      if (!alongTop && row >= grid.rows - thick) continue;
      for (let k = 0; k < thick; k += 1) {
        add(alongRight ? grid.cols - thick + k : k, row);
      }
    }
    return slots;
  }
  if (base === 'row-10') {
    for (let col = 0; col < Math.min(10, grid.cols); col += 1) add(col, 0);
    return slots;
  }
  if (base === 'rows-2x5') {
    for (let row = 0; row < 2; row += 1) for (let col = 0; col < Math.min(5, grid.cols); col += 1) add(grid.cols - 1 - col, row);
    return slots;
  }
  if (base === 'rows-5x2') {
    for (let row = 0; row < 5; row += 1) for (let col = 0; col < Math.min(2, grid.cols); col += 1) add(grid.cols - 1 - col, row);
    return slots;
  }
  if (base === 'rows-10-tall-last') {
    for (let row = 0; row < 10; row += 1) add(grid.cols - 1, row);
    for (let col = 0; col < Math.min(10, grid.cols - 1); col += 1) add(grid.cols - 2 - col, 0);
    return slots;
  }
  if (base === 'grid-3x3') {
    for (let row = 0; row < 3; row += 1) for (let col = 0; col < 3; col += 1) add(grid.cols - 1 - col, row);
    return slots;
  }
  if (base === 'band-top' || base === 'band-bottom' || base === 'band-right' || base === 'band-left') {
    // A band needs its count; `band-top` on its own is a name the console never offers.
    if (param === null) throw new RangeError(`band ${base} needs a cell count, as in band-top(6)`);
    const count = thickness;
    if (base === 'band-top') for (let col = 0; col < Math.min(count, grid.cols); col += 1) add(col, 0);
    else if (base === 'band-bottom') for (let col = 0; col < Math.min(count, grid.cols); col += 1) add(col, grid.rows - 1);
    else if (base === 'band-right') for (let row = 0; row < Math.min(count, grid.rows); row += 1) add(grid.cols - 1, row);
    else for (let row = 0; row < Math.min(count, grid.rows); row += 1) add(0, row);
    return slots;
  }
  if (name === 'custom') return slots;
  throw new RangeError(`unknown preset ${preset}: expected one of row-10, rows-2x5, rows-5x2, rows-10-tall-last, band-top(n), band-right(m), band-bottom(n), band-left(m), L-top-right, L-top-left, L-bottom-right, L-bottom-left, grid-3x3, custom`);
}

/**
 * The shipped default wall: the full L at the shipped cell size, with the panels assigned. The
 * corner is a 2x2 ship panel, which is where the L already doubles up — three of its cells are in
 * the band, so the span adds one painted cell and takes the wall to 42 cells, 9.92 % as printed.
 */
export function defaultLayout(panels: PanelDef[], cell = DEFAULT_CELL): Layout {
  const grid = createGrid(cell);
  const byId = panelById(panels);
  const slots: Slot[] = [];
  // The corner first, because the band's cells are numbered around it rather than under it.
  const corner: Slot = { col: grid.cols - 2, row: 0, span: [2, 2], variants: { ship: 'ship_model', foot: 'ship_model' }, accent: 'nav' };
  slots.push(corner);
  // The top run of the L is the ship's own instruments, and the right column below the corner is
  // the player's own status: the wall is arranged the way the player reads it, not the way the
  // catalogue is ordered. A panel whose span does not fit the run it is being placed into is
  // skipped rather than made to straddle a gutter, which is what keeps the band a band.
  const topRun = new Set<string>();
  for (let col = 0; col < grid.cols - 2; col += 1) topRun.add(cellKey(col, 0));
  const sideRun = new Set<string>();
  for (let row = 2; row < grid.rows; row += 1) sideRun.add(cellKey(grid.cols - 1, row));
  const order = defaultOrder(panels);
  const isSuit = (id: string) => {
    const group = byId[id].group;
    return group === 'vitals' || group === 'env' || group === 'helmet';
  };
  fill(topRun, order.filter((id) => !isSuit(id)), byId, slots);
  fill(sideRun, order.filter(isSuit), byId, slots);
  return { cell, preset: 'L-top-right', slots, anchor: 'top-right' };
}

/** Place panels into the free cells of one run of the band, in the order given. */
function fill(run: Set<string>, order: string[], byId: Record<string, PanelDef>, slots: Slot[]): void {
  const placed = new Set<string>();
  for (const id of order) {
    if (!placed.has(id)) placed.add(id);
    else continue;
    const panel = byId[id];
    if (panel === undefined) continue;
    for (const cell of run) {
      const [col, row] = cell.split(',').map(Number);
      const wanted = slotCells({ col, row, span: panel.span, variants: { ship: id, foot: id }, accent: undefined });
      if (!wanted.every((key) => run.has(key))) continue;
      slots.push({ col, row, span: panel.span, variants: { ship: id, foot: id }, accent: undefined });
      for (const key of wanted) run.delete(key);
      break;
    }
  }
}

/**
 * Which panels go on the shipped wall, and in what order: the flight and nav readings first where
 * the pilot's eye starts, then the ship's own state, then the suit readouts down the right edge
 * where the player's own status is. The list is longer than the band, so the wall shows the front of
 * it and the console says which panels did not fit rather than shrinking any of them.
 */
export function defaultOrder(panels: PanelDef[]): string[] {
  const byId = panelById(panels);
  const wanted = [
    // top band: flight, then nav
    'speed', 'vsi', 'alt', 'heading', 'radar_alt', 'location',
    'master_mode', 'master_spooled', 'h2_fuel', 'qt_state', 'boost_engaged', 'boost_critical',
    // the ship's own state, and the annunciator strip
    'hull', 'shields',
    'lights', 'is_landed', 'ann_pwr', 'ann_thr', 'ann_shld', 'ann_hit', 'gear', 'doors_open', 'doors_lock',
    'pwr_all', 'pwr_plants', 'pwr_engines', 'pwr_shields', 'pwr_coolers', 'pwr_life_support',
    'ann_pwr', 'ann_wpn', 'ann_thr', 'ann_shld', 'ann_cool', 'ann_radr', 'ann_prox', 'ann_hit', 'ann_misl',
    // the armament console, then where the player is
    'wpn_preset_name', 'wpn_ready_count', 'wpn_decoys', 'wpn_noise',
    'location_system', 'jurisdiction', 'armistice_zone', 'crime_stat', 'uec',
    // down the right edge: the suit
    'health', 'oxygen', 'body_temp', 'heart_rate', 'intoxication', 'hunger', 'thirst',
    'ext_temp', 'ambient_radiation', 'breathable', 'helmet', 'pressure', 'gravity',
  ];
  return wanted.filter((id) => byId[id] !== undefined);
}

/**
 * A preset shape with panels assigned to its cells, i.e. what `LAYOUT=` in `.env` asks for.
 *
 * The shipped L gets its hand-arranged layout; every other preset takes the shipped order into its
 * cells in turn. A preset's cells are 1×1, so a panel that needs a bigger span (the ship model) is
 * skipped rather than squeezed, which is why the shipped default is the L: the ship panel only
 * appears where the L already doubles up at the corner.
 */
export function layoutForPreset(panels: PanelDef[], cell: number, preset: string, anchor: Anchor = 'top-right'): Layout {
  if (preset.toLowerCase() === 'l-top-right') return defaultLayout(panels, cell);
  const byId = panelById(panels);
  const order = defaultOrder(panels);
  const slots = presetSlots(preset, createGrid(cell, VIEWPORT_WIDTH, VIEWPORT_HEIGHT, anchor));
  const assigned: Slot[] = [];
  let at = 0;
  for (const slot of slots) {
    while (at < order.length) {
      const panel = byId[order[at]];
      if (panel.span[0] <= slot.span[0] && panel.span[1] <= slot.span[1]) break;
      at += 1;
    }
    const id = at < order.length ? order[at] : '';
    if (id !== '') at += 1;
    assigned.push({ col: slot.col, row: slot.row, span: slot.span, variants: { ship: id, foot: id }, accent: slot.accent });
  }
  return { cell, preset, slots: assigned, anchor };
}

/** The layout as the console reads and writes it (`data/layout.json`). */
export function parseLayout(text: string): Layout {
  const parsed = JSON.parse(text);
  if (typeof parsed !== 'object' || Array.isArray(parsed)) throw new TypeError('layout must be an object');
  const record = parsed as Record<string, unknown>;
  const cell = record.cell;
  if (typeof cell !== 'number' || !Number.isInteger(cell)) throw new TypeError('layout cell must be a whole number of px');
  const rawSlots = record.slots;
  if (!Array.isArray(rawSlots)) throw new TypeError('layout slots must be a list');
  const slots: Slot[] = [];
  for (const entry of rawSlots) {
    if (typeof entry !== 'object' || Array.isArray(entry)) throw new TypeError('layout slot must be an object');
    const slot = entry as Record<string, unknown>;
    const [col, row] = [slot.col, slot.row];
    if (typeof col !== 'number' || typeof row !== 'number' || !Number.isInteger(col) || !Number.isInteger(row)) {
      throw new TypeError('layout slot cell must be whole numbers');
    }
    const span = slot.span;
    if (!Array.isArray(span) || span.length !== 2 || !span.every((n) => typeof n === 'number' && Number.isInteger(n))) {
      throw new TypeError('layout slot span must be two whole numbers');
    }
    const variants = slot.variants;
    if (typeof variants !== 'object' || Array.isArray(variants)) throw new TypeError('layout slot variants must be an object');
    const ship = (variants as Record<string, unknown>).ship;
    const foot = (variants as Record<string, unknown>).foot ?? ship;
    if (typeof ship !== 'string' || typeof foot !== 'string') throw new TypeError('layout slot variants must be panel ids');
    const accent = slot.accent;
    slots.push({ col, row, span: [span[0] as number, span[1] as number], variants: { ship, foot }, accent: typeof accent === 'string' ? accent as Accent : undefined });
  }
  const preset = record.preset;
  const rawAnchor = record.anchor;
  const anchor = rawAnchor === 'top-left' || rawAnchor === 'bottom-right' || rawAnchor === 'bottom-left' ? rawAnchor : 'top-right';
  const rawMaxSlots = record.maxSlots;
  let maxSlots: number | undefined;
  if (rawMaxSlots !== undefined && rawMaxSlots !== null) {
    if (typeof rawMaxSlots !== 'number' || !Number.isInteger(rawMaxSlots) || rawMaxSlots < 1 || rawMaxSlots > 1000) {
      throw new TypeError('layout maxSlots must be a whole number between 1 and 1000');
    }
    maxSlots = rawMaxSlots;
  }
  const rawHotasScale = record.hotasScale;
  let hotasScale: number | undefined;
  if (rawHotasScale !== undefined && rawHotasScale !== null) {
    if (typeof rawHotasScale !== 'number' || !isHotasScale(rawHotasScale)) {
      throw new TypeError(`layout hotasScale must be a whole percent from ${HOTAS_SCALE_MIN} to ${HOTAS_SCALE_MAX} in steps of ${HOTAS_SCALE_STEP}`);
    }
    if (rawHotasScale !== HOTAS_SCALE_DEFAULT) hotasScale = rawHotasScale;
  }
  return {
    cell,
    preset: typeof preset === 'string' ? preset : 'custom',
    slots,
    anchor,
    ...(maxSlots === undefined ? {} : { maxSlots }),
    ...(hotasScale === undefined ? {} : { hotasScale }),
  };
}

/** The layout as JSON, for `PUT /api/layout` and for `data/layout.json`. */
export function layoutJson(layout: Layout): string {
  const slots = layout.slots.map((slot) => ({
    col: slot.col,
    row: slot.row,
    span: [...slot.span],
    variants: slot.variants,
    ...(slot.accent === undefined ? {} : { accent: slot.accent }),
  }));
  const document = {
    cell: layout.cell,
    preset: layout.preset,
    slots,
    // The shipped corner is left out of the JSON so the committed default stays readable.
    ...(layout.anchor === undefined || layout.anchor === 'top-right' ? {} : { anchor: layout.anchor }),
    ...(layout.maxSlots === undefined ? {} : { maxSlots: layout.maxSlots }),
    ...(layout.hotasScale === undefined || layout.hotasScale === HOTAS_SCALE_DEFAULT ? {} : { hotasScale: layout.hotasScale }),
  };
  return `${JSON.stringify(document, null, 2)}\n`;
}

/**
 * Resize every `sticks` slot to the footprint a new scale needs, anchored at its current top-left.
 * All-or-nothing: if any resized slot would leave the grid, overlap another panel, or push the
 * layout over the coverage cap, nothing changes and the reason names the blocking panel or cap.
 */
export type HotasResizeResult = { ok: true; layout: Layout } | { ok: false; error: string };

export function resizeHotasSlots(layout: Layout, scale: number, panels: PanelDef[], cap = COVERAGE_CAP): HotasResizeResult {
  if (!isHotasScale(scale)) {
    return { ok: false, error: `HOTAS scale must be a whole percent from ${HOTAS_SCALE_MIN} to ${HOTAS_SCALE_MAX} in steps of ${HOTAS_SCALE_STEP}` };
  }
  const grid = layoutGrid(layout);
  const side = hotasSlotSide(scale);
  const isSticks = (slot: Slot): boolean => COMBINED_STICK_PANELS.includes(slot.variants.ship) || COMBINED_STICK_PANELS.includes(slot.variants.foot);
  const slots = layout.slots.map((slot) => {
    if (!isSticks(slot)) return { ...slot, span: [slot.span[0], slot.span[1]] as Span };
    return { ...slot, span: [side, side] as Span };
  });
  for (let index = 0; index < layout.slots.length; index += 1) {
    const original = layout.slots[index];
    if (!isSticks(original)) continue;
    const resized = slots[index];
    if (resized.col + side > grid.cols || resized.row + side > grid.rows) {
      return { ok: false, error: `the sticks panel at cell (${resized.col},${resized.row}) needs a ${side}x${side} slot at ${scale}%, which hangs off the ${grid.cols}x${grid.rows} grid` };
    }
  }
  const owner: number[] = new Array(grid.cols * grid.rows).fill(-1);
  for (let index = 0; index < slots.length; index += 1) {
    const slot = slots[index];
    for (const key of slotCells(slot)) {
      const [col, row] = key.split(',').map(Number);
      const at = row * grid.cols + col;
      const previousIndex = owner[at];
      if (previousIndex >= 0 && previousIndex !== index) {
        const sticksHere = isSticks(layout.slots[index]);
        const sticksPrev = isSticks(layout.slots[previousIndex]);
        if (sticksHere && sticksPrev) {
          return { ok: false, error: `the sticks panels at cells (${layout.slots[previousIndex].col},${layout.slots[previousIndex].row}) and (${layout.slots[index].col},${layout.slots[index].row}) overlap when resized to ${side}x${side} at ${scale}%` };
        }
        if (sticksHere) {
          const blocker = layout.slots[previousIndex];
          const blockerName = blocker.variants.ship || blocker.variants.foot || 'empty slot';
          return { ok: false, error: `the sticks panel at cell (${slots[index].col},${slots[index].row}) resized to ${side}x${side} at ${scale}% would overlap ${blockerName} at cell (${blocker.col},${blocker.row})` };
        }
        if (sticksPrev) {
          const blocker = layout.slots[index];
          const blockerName = blocker.variants.ship || blocker.variants.foot || 'empty slot';
          return { ok: false, error: `the sticks panel at cell (${slots[previousIndex].col},${slots[previousIndex].row}) resized to ${side}x${side} at ${scale}% would overlap ${blockerName} at cell (${blocker.col},${blocker.row})` };
        }
        return { ok: false, error: `layout slots at (${layout.slots[previousIndex].col},${layout.slots[previousIndex].row}) and (${layout.slots[index].col},${layout.slots[index].row}) overlap` };
      }
      owner[at] = index;
    }
  }
  const next: Layout = {
    ...layout,
    slots,
    ...(scale === HOTAS_SCALE_DEFAULT ? { hotasScale: undefined } : { hotasScale: scale }),
  };
  if (next.hotasScale === undefined) delete next.hotasScale;
  const problem = layoutProblem(next, panels, cap);
  if (problem !== null) {
    return { ok: false, error: `the sticks panel at ${scale}% (${side}x${side}) was refused: ${problem}` };
  }
  return { ok: true, layout: next };
}
