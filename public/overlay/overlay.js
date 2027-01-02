/* Paints the instrument wall from the wall the server composed.

   The server already decided where every panel goes and what it says, in absolute px on the
   1920x1080 frame, so this page draws those numbers and invents nothing. What the page owns is
   only the look: the fill, the type scale, the shared pulse, and the corner chip.

   Panels are kept in a pool keyed by panel id and updated in place, because restarting an
   element restarts its animation and the whole point of the shared pulse is that the wall
   pulses in step. The token comes from the page's own query string, which is the URL the
   console prints ready to copy; it is never echoed into the DOM. */
(function () {
  'use strict';

  const wallOff = document.getElementById('wallOff');
  const wallOn = document.getElementById('wallOn');
  const corner = document.getElementById('corner');
  const cornerMode = document.getElementById('cornerMode');
  const cornerState = document.getElementById('cornerState');
  const flash = document.getElementById('flash');

  function tokenFromQuery() {
    const match = /(?:^|[?&])token=([^&\s]+)/.exec(window.location.search);
    return match === null ? '' : match[1];
  }

  function layoutFromQuery() {
    const match = /(?:^|[?&])layout=([^&\s]+)/.exec(window.location.search);
    if (match === null) return '';
    try {
      return decodeURIComponent(match[1]);
    } catch {
      return match[1];
    }
  }

  function pinFromQuery(name) {
    const match = new RegExp('(?:^|[?&])' + name + '=([^&\\s]*)').exec(window.location.search);
    if (match === null) return '';
    try {
      return decodeURIComponent(match[1]);
    } catch {
      return match[1];
    }
  }

  function worstState(panels) {
    const order = ['none', 'normal', 'warning', 'danger', 'critical'];
    let worst = 'none';
    for (const panel of panels) {
      if (order.indexOf(panel.state) > order.indexOf(worst)) worst = panel.state;
    }
    return worst;
  }

  /* A panel's parts are found by class rather than by index, because a panel gains and loses
     a bar and a lamp as its field changes kind. */
  function slot(box, className) {
    for (const child of box.children) {
      if (child.className === className) return child;
    }
    const part = document.createElement('div');
    part.className = className;
    box.appendChild(part);
    return part;
  }

  function drop(box, className) {
    for (const child of box.children) {
      if (child.className === className) {
        box.removeChild(child);
        return;
      }
    }
  }

  const pool = {};

  /** One wall can hold the same panel twice — a control-panel button is a panel whose only
     difference is what it says, and the player will want two of them — so the pool keys on the
     cell the server composed this panel for, while the panel's own id stays the thing a layout
     slot names. The wall is a fixed frame, so the cell's corner identifies it. */
  function boxKey(panel) {
    return panel.id + '@' + panel.x + ',' + panel.y;
  }

  /* Measuring a string without laying it out: one offscreen canvas carrying the page's own two
     faces, so the type scale is decided from the same glyphs the page will draw. The wall is a
     fixed frame, so a value that is too long for its box has to shrink rather than be cut off. */
  const measureCanvas = document.createElement('canvas');
  const measureContext = measureCanvas.getContext('2d');
  const MEASURE_AT = 100;

  /** Px of width per px of font size, for `text` in `font` at `weight`, letter-spacing included. */
  function advanceOf(font, weight, text, spacingEm) {
    if (text === null || text === undefined || text === '') return 0;
    measureContext.font = `${weight} ${MEASURE_AT}px ${font}`;
    const width = measureContext.measureText(text).width + text.length * spacingEm * MEASURE_AT;
    return width / MEASURE_AT;
  }

  /* Which button item a cell answers: the panel's own pin slot (`buttons` = first pinned item,
     `buttons_2` = second, …), so moving the panel around the wall never changes which button it
     shows. No item is a dark word, not a wrong one. */
  function buttonItemFor(panel) {
    const ordinal = buttonPanelIndex(panel.id);
    return ordinal < WALL_BUTTONS.length ? WALL_BUTTONS[ordinal] : null;
  }

  /** The button number shown beside the player's action word: `B8` or `2/B8` (or a role's
       mapped button/axis). */
  function buttonKeyText(item) {
    if (item === null || item === undefined) return '';
    const device = item.role !== undefined && STICK_MAP !== null
      ? Number(STICK_MAP[item.role].device)
      : Number(item.device === undefined ? 0 : item.device);
    const at = device === 0 ? '' : (device + 1) + '/';
    if (item.role !== undefined && STICK_MAP !== null) {
      const mapped = STICK_MAP[item.role];
      return at + (mapped.kind === 'button' ? 'B' : 'AX ') + mapped.axis;
    }
    return at + 'B' + item.index;
  }

  function drawPanel(panel, pads) {
    const key = boxKey(panel);
    let box = pool[key];
    if (box === undefined) {
      box = document.createElement('div');
      box.className = 'panel';
      box.setAttribute('data-id', panel.id);
      pool[key] = box;
      wallOn.appendChild(box);
    }
    box.setAttribute('data-group', panel.group);
    box.setAttribute('data-accent', panel.accent);
    box.setAttribute('data-derived', panel.derived ? 'true' : 'false');
    box.setAttribute('data-span', panel.span.join('x'));
    /* A panel whose drawing is not its whole reserved slot — the sticks widget at a scale other
       than 100 — carries its own display rectangle from the server. The slot geometry stays in
       `panel.x/y/width/height`; the paint uses the server's display box and never infers a size
       from the slot span. */
    const geometry = panel.display === undefined || panel.display === null ? panel : panel.display;
    box.setAttribute('data-reserved', `${panel.x},${panel.y},${panel.width},${panel.height}`);
    /* The grid tiles the frame exactly, so neighbouring panels would share an edge and read as one
       block of glass. Each box is pulled in by 2 px on every side — the cell it belongs to is
       unchanged, only the paint is — so every panel is a distinct button with a visible seam, and
       nothing can reach past the 1920×1080 frame the wall was composed for. */
    const gap = 2;
    box.style.left = `${geometry.x + gap}px`;
    box.style.top = `${geometry.y + gap}px`;
    box.style.width = `${geometry.width - gap * 2}px`;
    box.style.height = `${geometry.height - gap * 2}px`;

    const short = Math.min(geometry.width, geometry.height) - gap * 2;
    const pad = Math.max(3, Math.round(short * 0.06));
    /* What `overflow: hidden` would cut: the panel inside its border and its padding, which is
       exactly the box the label and the value paint into (measured here rather than asked of the
       layout, so the page needs no extra reflow). */
    const inner = geometry.width - gap * 2 - pad * 2 - 2;
    const contentH = geometry.height - gap * 2 - pad * 2 - 2;
    const stick = isStickPanel(panel.id);
    const axis = isAxisPanel(panel.id);
    const buttonKind = isButtonPanel(panel.id);
    const gamepad = stick || axis || buttonKind;
    const ship = panel.ship !== null && panel.ship !== undefined;
    /* A control-panel button's name is the player's own word, prefixed with the button number so
       the wall shows which physical button lights it. */
    const button = buttonKind ? buttonItemFor(panel) : null;
    let displayName = buttonKind
      ? (button === null ? '' : buttonKeyText(button) + ' · ' + button.label)
      : panel.label;
    if (stick) {
      const stickIndex = STICK_PANELS[panel.id];
      const custom = STICK_TITLES[stickIndex] === undefined ? '' : STICK_TITLES[stickIndex];
      if (custom !== '') displayName = custom;
      else {
        const pair = WALL_STICK_PAIRS[stickIndex];
        const pad = pair !== undefined && pair.device < pads.length ? pads[pair.device] : null;
        if (pad !== null && pad !== undefined && pad.synthetic !== true) {
          const table = window.TelemetryOverlayAxisMap;
          const deviceTitle = table !== undefined && typeof table.padTitle === 'function'
            ? table.padTitle(pad)
            : (typeof pad.id === 'string' ? pad.id.trim() : '');
          if (deviceTitle !== '') displayName = deviceTitle;
        }
      }
    }
    /* The label line carries the name and its unit side by side, so it is capped by both, and the
       6 px of gap between them is width the words cannot use. 42 % of the short side is the
       starting size, nearly twice the old 0.22, so a title reads at a glance; a long name still
       drops to the largest size that fits. The label sets first so its own line box (line-height
       1 in the CSS) is known before the value claims the height that is left. */
    let labelSize = short * 0.6 * 0.42;
    const labelAdvance = advanceOf('"Rajdhani", sans-serif', '600', displayName, 0.06);
    const unitAdvance = advanceOf('"JetBrains Mono", monospace', '400', panel.unit, 0);
    if (labelAdvance + unitAdvance > 0) labelSize = Math.min(labelSize, (inner - 6) / (labelAdvance + unitAdvance));
    labelSize = Math.max(6, Math.floor(labelSize));
    box.style.setProperty('--label-size', `${labelSize}px`);
    /* 60 % of the short side is the starting size; a value wider than the box drops to the largest
       size that fits, and one taller than the room the label left drops too, so a value shrinks
       instead of losing its tail or being pushed under the bottom edge. */
    let valueSize = Math.min(short * 0.6, (contentH - labelSize) / 1.05);
    const valueAdvance = advanceOf('"JetBrains Mono", monospace', '600', panel.text, -0.02);
    if (valueAdvance > 0) valueSize = Math.min(valueSize, inner / valueAdvance);
    box.style.setProperty('--value-size', `${Math.max(6, Math.floor(valueSize))}px`);
    /* The pad scales with the panel, in px: a percentage resolves against the wall, not the box. */
    box.style.setProperty('--panel-pad', `${pad}px`);
    if (ship) {
      /* The ship panel's name and maker lines live in a 2x2 cell, so both are fitted from the
         panel's own width rather than a fixed px size: a long ship name or maker shrinks until it
         fits, and the wireframe gets the room the old fixed 16/11 px text was eating. */
      const nameAdvance = advanceOf('"Rajdhani", sans-serif', '700', panel.text, 0.06);
      const nameMax = Math.floor(short * 0.17);
      const nameBudget = Math.max(1, inner - 8);
      const nameSize = Math.max(6, Math.floor(nameAdvance > 0 ? Math.min(nameMax, nameBudget / nameAdvance) : nameMax));
      box.style.setProperty('--ship-name-size', `${nameSize}px`);
      const makerText = panel.ship.maker || '';
      const makerAdvance = advanceOf('"JetBrains Mono", monospace', '400', makerText, 0);
      const footMax = Math.floor(short * 0.085);
      const footBudget = Math.max(1, inner - 10);
      const footSize = Math.max(5, Math.floor(makerAdvance > 0 ? Math.min(footMax, footBudget / makerAdvance) : footMax));
      box.style.setProperty('--ship-foot-size', `${footSize}px`);
    }

    box.setAttribute('data-kind', ship ? 'ship' : gamepad ? 'gamepad' : 'field');
    box.setAttribute('data-widget', stick ? 'sticks' : axis ? 'axis' : buttonKind ? 'buttons' : '');

    const label = slot(box, 'panel-label');
    /* The name and its unit read on one line — `ALT` with `m` beside it — so the label is rebuilt
       each frame as two spans rather than a bare string. The pool keeps the label element, so only
       its children change, and the unit no longer sits under the value where it read as a footnote.
       An empty display name (the on-foot pilot hologram has no SHIP caption) hides the whole line. */
    while (label.firstChild !== null) label.removeChild(label.firstChild);
    label.style.display = displayName === '' ? 'none' : '';
    const name = document.createElement('span');
    name.className = 'panel-name';
    name.textContent = displayName;
    label.appendChild(name);
    if (!ship && panel.unit !== null && panel.unit !== undefined && panel.unit !== '') {
      const unit = document.createElement('span');
      unit.className = 'panel-unit';
      unit.textContent = panel.unit;
      label.appendChild(unit);
    }
    if (gamepad) {
      /* The reading is the drawing, not a value: no text, no bar, no lamp. With no device this
         cell is not painted at all — `paint` leaves it out of what it saw, and the pool hides
         everything it did not see, which is "renders nothing" rather than an empty frame. */
      drop(box, 'panel-value');
      drop(box, 'panel-unit');
      drop(box, 'panel-ratio');
      drop(box, 'panel-lamp');
      if (!stick) drop(box, 'stick-frame');
      if (!axis) drop(box, 'axis-frame');
      if (!buttonKind) drop(box, 'button-frame');
      if (pads.length === 0) return null;
      return box;
    }

    if (ship) {
      /* The ship panel says its own piece: the name strip, the maker line and the wireframe
         replace the value, the unit and the bar, and a 2x2 panel cannot hold both. */
      drop(box, 'panel-value');
      drop(box, 'panel-unit');
      drop(box, 'panel-ratio');
      drop(box, 'panel-lamp');
      return box;
    }

    const value = slot(box, 'panel-value');
    value.textContent = panel.text;
    value.setAttribute('data-state', panel.state);
    value.setAttribute('data-pulse', panel.pulse ? 'true' : 'false');

    const bar = slot(box, 'panel-ratio');
    if (panel.ratio === null || panel.ratio === undefined) {
      drop(box, 'panel-ratio');
    } else {
      bar.style.width = `${Math.round(Math.max(0, Math.min(1, panel.ratio)) * 100)}%`;
    }

    if (panel.lamp === undefined || panel.lamp === null) {
      drop(box, 'panel-lamp');
    } else {
      const lamp = slot(box, 'panel-lamp');
      lamp.setAttribute('data-lamp', panel.lamp.level);
      lamp.setAttribute('data-pulse', panel.lamp.pulse ? 'true' : 'false');
    }
    return box;
  }

  const SVG = 'http://www.w3.org/2000/svg';

  /* The 2x2 ship panel: a name strip, the wireframe, and the maker line. The paths come from
     the server already projected, so the page only places them. */
  function drawShip(box, ship, panel) {
    const frame = slot(box, 'ship-frame');
    let svg = frame.firstChild;
    if (svg === null) {
      svg = document.createElementNS(SVG, 'svg');
      frame.appendChild(svg);
    }
    while (svg.firstChild !== null) svg.removeChild(svg.firstChild);
    /* The viewBox stays in the server's panel coordinates; the element fills the frame so the
       panel's 2 px gap does not clip the drawing on its right and bottom edges. */
    svg.setAttribute('width', '100%');
    svg.setAttribute('height', '100%');
    svg.setAttribute('viewBox', `0 0 ${panel.width} ${panel.height}`);

    const group = document.createElementNS(SVG, 'g');
    group.setAttribute('transform', `translate(${ship.origin.x} ${ship.origin.y})`);
    svg.appendChild(group);
    for (const band of ship.bands) {
      const path = document.createElementNS(SVG, 'path');
      path.setAttribute('d', band.d);
      /* The server already ordered the bands far-to-near and put the damage pass last, so painting
         in this order is what keeps damage readable on top of the hull rather than under it. */
      if (band.damaged === true) {
        path.setAttribute('data-part', 'damage');
      } else {
        path.setAttribute('opacity', String(band.opacity));
      }
      group.appendChild(path);
    }
    for (const lamp of ship.lamps) {
      const dot = document.createElementNS(SVG, 'circle');
      dot.setAttribute('cx', String(lamp.x));
      dot.setAttribute('cy', String(lamp.y));
      dot.setAttribute('r', '3');
      dot.setAttribute('data-lamp', lamp.level);
      dot.setAttribute('data-pulse', lamp.pulse ? 'true' : 'false');
      svg.appendChild(dot);
    }
    /* Injury markers on the pilot hologram: the server projected each injured body region's own
       3D anchor into the panel, so each ring moves with the model as it turns. One ring and a
       centre dot per injured part, coloured by severity and pulsed with the wall's tick. */
    const injuries = ship.injuries === undefined || ship.injuries === null ? [] : ship.injuries;
    for (const marker of injuries) {
      const radius = Math.max(5, panel.width * 0.08);
      const ring = document.createElementNS(SVG, 'circle');
      ring.setAttribute('class', 'injury-marker');
      ring.setAttribute('cx', marker.x.toFixed(2));
      ring.setAttribute('cy', marker.y.toFixed(2));
      ring.setAttribute('r', radius.toFixed(2));
      ring.setAttribute('data-part', 'injury');
      ring.setAttribute('data-region', marker.part);
      ring.setAttribute('data-tone', marker.tone);
      ring.setAttribute('data-tier', String(marker.tier));
      const title = document.createElementNS(SVG, 'title');
      const region = String(marker.part).replace(/_/g, ' ');
      title.textContent = marker.tier > 0
        ? `${region} injury — ${marker.severity}, tier ${marker.tier}`
        : `${region} injury — ${marker.severity}`;
      ring.appendChild(title);
      svg.appendChild(ring);
      const dot = document.createElementNS(SVG, 'circle');
      dot.setAttribute('class', 'injury-dot');
      dot.setAttribute('cx', marker.x.toFixed(2));
      dot.setAttribute('cy', marker.y.toFixed(2));
      dot.setAttribute('r', '1.8');
      dot.setAttribute('data-tone', marker.tone);
      svg.appendChild(dot);
    }
  }

  function drawShipText(box, panel) {
    const name = slot(box, 'ship-name');
    /* The on-foot pilot hologram has no ship name: hide the placeholder name line so the figure
       stands alone, and restore the name when a ship frame returns to the same pooled box. */
    if (panel.ship.source === 'figure') {
      name.style.display = 'none';
      name.textContent = '';
    } else {
      name.style.display = '';
      name.textContent = panel.text;
    }
    const foot = slot(box, 'ship-foot');
    /* The pool reuses this element every frame, so its children are rebuilt rather than
       appended to: appending would grow the maker line one copy per frame. */
    while (foot.firstChild !== null) foot.removeChild(foot.firstChild);
    const maker = document.createElement('span');
    maker.textContent = panel.ship.maker;
    foot.appendChild(maker);
    /* A missing pose is one `?` in the corner, with the states it could not draw in its title —
       the full sentence used to collide with the maker line in a 2x2 cell. */
    const unknown = slot(box, 'ship-unknown');
    if (panel.ship.unknown.length === 0) {
      unknown.textContent = '';
      unknown.removeAttribute('title');
    } else {
      unknown.textContent = '?';
      unknown.setAttribute('title', `${panel.ship.unknown.join(', ')} pose not known — drawing the neutral pose`);
    }
  }

  /* The one panel whose data is the browser's. The id is the wall's identity for a panel — a
     layout slot names it too — so matching it here is the same lookup the layout already does. */
  /* The browser-drawn widgets. Combined stick panels answer one stick pair each, so the second
     panel is a separate, independently movable piece of the wall; the split-axis panels each draw
     one role's reactive bar; pinned control-panel button panels are one button each. */
  const STICK_PANELS = { sticks: 0, sticks_2: 1 };
  const AXIS_PANELS = {
    stick_1_x: 'LS-X',
    stick_1_y: 'LS-Y',
    stick_2_x: 'RS-X',
    stick_2_y: 'RS-Y',
    rot_x: 'rotX',
    rot_y: 'rotY',
    rot_z: 'rotZ',
  };
  /* The two combined stick panels' words: the address may carry a custom name or hide flag, while
     an empty name defaults to the device name the browser reports for that panel's pair. */
  const STICK_TITLES = [
    pinFromQuery('stickname1').trim().slice(0, 64),
    pinFromQuery('stickname2').trim().slice(0, 64),
  ];
  const STICK_HIDDEN = [
    pinFromQuery('hidestick1') === '1' || pinFromQuery('hidestick1').toLowerCase() === 'true',
    pinFromQuery('hidestick2') === '1' || pinFromQuery('hidestick2').toLowerCase() === 'true',
  ];
  const BUTTON_PANEL_PATTERN = /^buttons(?:_(\d+))?$/;
  function isStickPanel(id) { return STICK_PANELS[id] !== undefined; }
  function isAxisPanel(id) { return AXIS_PANELS[id] !== undefined; }
  function isButtonPanel(id) { return BUTTON_PANEL_PATTERN.test(id); }
  function buttonPanelIndex(id) {
    const match = BUTTON_PANEL_PATTERN.exec(id);
    return match === null || match[1] === undefined ? 0 : Number(match[1]) - 1;
  }

  /* The control-panel buttons, in the player's words: the same query the console builds and the
     /hotas card reads, from the one table. The wall's cell reserves nothing about them, so this
     list is the truth about what the wall lights. */
  const WALL_BUTTONS = (function () {
    const shared = window.TelemetryOverlayAxisMap;
    if (typeof shared === 'undefined') return [];
    return shared.parseButtonItems(shared.decodeQuery(wallQueryFlag('buttons')));
  })();

  /* Raw sticks are not in the telemetry stream, so the server only reserved the cell. The browser
     is the only honest source, and this page is where it gets read: `getGamepads` returns a
     fixed-length list with holes for slots that were never connected, and a device shows up only
     once the browser has used it. A poll that finds nothing leaves the cell empty. The wall never
     draws a controller that is not there — the /hotas page owns the synthetic one, this page does
     not. */
  const STICK_DEAD = 0.08;

  function readGamepads() {
    if (typeof navigator !== 'object' || typeof navigator.getGamepads !== 'function') return [];
    try {
      const listed = navigator.getGamepads();
      const found = [];
      for (const pad of listed) {
        if (pad === null || pad === undefined) continue;
        found.push(pad);
      }
      return found;
    } catch (_) {
      return [];
    }
  }

  /* The same synthetic controller /hotas uses for `?demo=1`, used here only while the mock replay
     is feeding the wall and no real device is in reach. It gives every visible stick, split axis
     and pinned button panel live demo content in the mock run, while a real Gamepad still wins
     whenever the browser sees one. */
  function syntheticPad(now) {
    const axes = [];
    for (let index = 0; index < 8; index += 1) {
      axes.push(Math.sin(now / 900 + index * 0.9));
    }
    const buttons = [];
    for (let index = 0; index < 16; index += 1) {
      buttons.push(Math.floor(now / 450 + index) % 5 === 0);
    }
    return {
      index: 0,
      id: 'synthetic — mock replay demo',
      axes: axes,
      buttons: buttons,
      synthetic: true,
    };
  }

  function stickValue(axes, index) {
    const raw = axes[index];
    if (typeof raw !== 'number' || !isFinite(raw)) return 0;
    const clamped = Math.max(-1, Math.min(1, raw));
    return Math.abs(clamped) < STICK_DEAD ? 0 : clamped;
  }

  function stickPressed(buttons, index) {
    const raw = buttons[index];
    if (typeof raw === 'boolean') return raw;
    if (typeof raw === 'number') return isFinite(raw) && raw > 0.5;
    /* The Gamepad API reports each button as a GamepadButton object on real hardware; the
       synthetic pads use plain booleans. Both answer through this one check. */
    if (raw !== null && typeof raw === 'object') {
      if (raw.pressed === true) return true;
      if (typeof raw.value === 'number' && isFinite(raw.value)) return raw.value > 0.5;
    }
    return false;
  }

  function drawPart(tag, className, attrs, parent) {
    const element = document.createElementNS(SVG, tag);
    element.setAttribute('class', className);
    for (const name in attrs) element.setAttribute(name, String(attrs[name]));
    parent.appendChild(element);
    return element;
  }

  /* The same role table the /hotas page reads, so the wall and the page cannot disagree about
     which raw axis is a stick: the player who re-points `LS-X` on one page is looking at the same
     instrument on the other, and the console prints the wall's URL with the mapping in it. The
     wall's own query carries it (`?axes=` / `?map=`), and with no query this is the standard
     layout — the only honest default for a device nothing has described. */
  /* One flag out of the wall's own address — the same shape the console builds and both readers
     parse, so nothing here re-invents a query parser. */
  function wallQueryFlag(name) {
    const match = new RegExp('(?:^|[?&])' + name + '=([^&\\s]*)').exec(window.location.search);
    return match === null ? '' : match[1];
  }

  function wallAxisMap(pads) {
    const shared = window.TelemetryOverlayAxisMap;
    if (typeof shared === 'undefined') return null;
    return shared.mappingFor(wallQueryFlag('axes'), wallQueryFlag('map'), wallQueryFlag('invert'), pads, WALL_PAD_MODE);
  }

  /* A stick pair the player named — `?stick=4,5+1/6,1/7` — is the same kind of answer as a role
     pointed at an axis, so the shared table parses it and both pages draw the same pair. */
  const WALL_STICKS = (function () {
    const shared = window.TelemetryOverlayAxisMap;
    if (typeof shared === 'undefined') return [];
    return shared.parseStick(wallQueryFlag('stick'));
  })();

  const WALL_PAD_MODE = wallQueryFlag('padmode');
  /* Recomputed at the top of each paint once the browser's real Gamepad list is known, so the
     overlay's defaults match the reader page: a two-device HOTAS maps panel 2 to the second
     physical device rather than a second gamepad stick on device 1. */
  let STICK_MAP = wallAxisMap([]);
  let WALL_STICK_PAIRS = [];

  /* The stick cell, drawn in the box the server reserved: the same language the /hotas page uses
     — a reach ring, a dead-zone ring, a knob — scaled to the panel instead of to a page. Which
     axes make a stick is the shared table's answer for the devices this browser sees, and the
     panel answers ONE device: `STICK_ORDER` says which, the first `sticks` panel the first device,
     the second the next. Under each stick the cell says in its own words what it is drawing —
     `axis 2 · x0 y1`, then the roles that axis answers or `nothing mapped` — because a wall the
     player is looking at from across the room needs the number, not a guess, and the number is
     what they compare against the page that lists their devices. */
  function drawSticks(box, panel, pads, pairIndex) {
    const frame = slot(box, 'stick-frame');
    let svg = frame.firstChild;
    if (svg === null) {
      svg = document.createElementNS(SVG, 'svg');
      frame.appendChild(svg);
    }
    while (svg.firstChild !== null) svg.removeChild(svg.firstChild);
    const geometry = panel.display === undefined || panel.display === null ? panel : panel.display;
    const width = geometry.width;
    const height = geometry.height;
    svg.setAttribute('width', String(width));
    svg.setAttribute('height', String(height));
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    const short = Math.min(width, height);
    const centreY = height * 0.4;
    const axesOf = function (slot) {
      const other = slot < pads.length ? pads[slot] : null;
      if (other === null) return [];
      return other.axes === undefined || other.axes === null ? [] : other.axes;
    };
    const allPairs = [];
    if (STICK_MAP === null) {
      /* No table loaded: the standard layout, on this device's own axes. */
      const device = pairIndex < pads.length ? pairIndex : 0;
      allPairs.push(
        { device: device, horizontal: 0, vertical: 1, invertX: false, invertY: false, names: null },
        { device: device, horizontal: 2, vertical: 3, invertX: false, invertY: false, names: null }
      );
    } else {
      for (const pair of WALL_STICK_PAIRS) {
        if (axesOf(pair.horizontal.device).length === 0 || axesOf(pair.vertical.device).length === 0) continue;
        allPairs.push({
          device: pair.device,
          horizontal: pair.horizontal.axis,
          vertical: pair.vertical.axis,
          horizontalDevice: pair.horizontal.device,
          verticalDevice: pair.vertical.device,
          invertX: pair.horizontal.invert === true,
          invertY: pair.vertical.invert === true,
          names: pair.horizontal.names.concat(pair.vertical.names.filter(function (name) {
            return pair.horizontal.names.indexOf(name) < 0;
          })),
        });
      }
    }
    /* This panel is one stick pair, not every pair on a device: the first panel answers pair 0,
       the second pair 1, and a panel with no pair is silent (hidden by paint). */
    const chosen = allPairs[pairIndex];
    if (chosen === undefined) return false;
    const device = chosen.device;
    const pairs = [chosen];
    const pad = device < pads.length ? pads[device] : null;
    if (pad === null) return false;
    const buttons = pad.buttons === undefined || pad.buttons === null ? [] : pad.buttons;
    /* Every stick gets one column of the cell, and the drawing and the words under it fit inside
       that column rather than across the whole box: two sticks in a 140 px cell are 70 px each,
       and a caption or a role line sized for the cell prints over its neighbour — the ink check
       measured that collision at 5 px of overlap and 11 px past the box. The size comes from the
       column, so it never overlaps; and a role line too long even at the floor falls back to the
       keys the player types in the mapping boxes (`LS-X`), which name the same control in fewer
       letters, and a line those keys do not fit either is cut with an ellipsis — the same honest
       shortening the button words make — never drawn on top of the stick next to it. */
    const column = width / Math.max(1, pairs.length);
    const radius = Math.min(short * 0.17, (column - 4) * 0.34);
    const monoFont = '"JetBrains Mono", monospace';
    /* The keys the player types, for the fallback line: the shared table is the only role list. */
    const roleKeys = (function () {
      const table = window.TelemetryOverlayAxisMap;
      const keys = {};
      if (table === undefined) return keys;
      for (const entry of table.roles) keys[entry.name] = entry.role;
      return keys;
    })();
    /* advanceOf answers px of text per px of size, so a size that fits follows by division. */
    const advance = function (text) {
      return advanceOf(monoFont, '400', text, 0.04);
    };
    const sizeToFit = function (text, maxPx, preferred, floor) {
      const per = advance(text);
      if (per <= 0) return preferred;
      return Math.max(floor, Math.min(preferred, Math.floor(maxPx / per)));
    };
    const cutToFit = function (text, maxPx, size) {
      if (advance(text) * size <= maxPx) return text;
      let out = text;
      while (out.length > 1 && advance(out + '…') * size > maxPx) out = out.slice(0, -1);
      return out + '…';
    };
    /* One stick alone reads in the middle of its cell; more read one per column, centred in it
       so the words under each stay inside their own column. */
    const at = function (index) {
      return (index + 0.5) / Math.max(1, pairs.length);
    };
    for (let index = 0; index < pairs.length; index += 1) {
      const pair = pairs[index];
      const horizontalAxes = axesOf(pair.horizontalDevice === undefined ? device : pair.horizontalDevice);
      const verticalAxes = axesOf(pair.verticalDevice === undefined ? device : pair.verticalDevice);
      if (pair.horizontal >= horizontalAxes.length || pair.vertical >= verticalAxes.length) continue;
      const cx = width * at(index);
      drawPart('line', 'stick-guide', { x1: cx - radius, y1: centreY, x2: cx + radius, y2: centreY }, svg);
      drawPart('line', 'stick-guide', { x1: cx, y1: centreY - radius, x2: cx, y2: centreY + radius }, svg);
      drawPart('circle', 'stick-reach', { cx: cx, cy: centreY, r: radius }, svg);
      drawPart('circle', 'stick-dead', { cx: cx, cy: centreY, r: Math.max(3, STICK_DEAD * radius) }, svg);
      const hx = stickValue(horizontalAxes, pair.horizontal) * (pair.invertX ? -1 : 1);
      const vy = stickValue(verticalAxes, pair.vertical) * (pair.invertY ? -1 : 1);
      drawPart('circle', 'stick-knob', { cx: cx + hx * radius, cy: centreY - vy * radius, r: short * 0.045 }, svg);
      /* What this stick is, in the numbers the player compares against the device page. A role
         that answers the axis is named; nothing that claims it is called `nothing mapped`, which
         is the same answer the axis strips give. */
      const captionText = 'axis ' + (device + 1) + ' · x' + pair.horizontal + ' y' + pair.vertical
        + (pair.verticalDevice === pair.device || pair.verticalDevice === undefined ? '' : ' · y on ' + (pair.verticalDevice + 1));
      const captionSize = sizeToFit(captionText, column - 4, Math.max(6, Math.round(short * 0.05)), 4);
      const caption = document.createElementNS(SVG, 'text');
      caption.setAttribute('class', 'stick-axis');
      caption.setAttribute('x', String(cx));
      caption.setAttribute('y', String(centreY + radius + short * 0.055));
      caption.setAttribute('text-anchor', 'middle');
      caption.setAttribute('font-size', String(captionSize));
      caption.textContent = cutToFit(captionText, column - 4, captionSize);
      svg.appendChild(caption);
      if (pair.names !== null) {
        let subText = pair.names.length === 0 ? 'nothing mapped' : pair.names.join(' + ');
        if (advance(subText) * Math.max(5, Math.round(short * 0.04)) > column - 4) {
          /* The display names do not fit this column at the size the drawing uses, so the line
             falls back to the role keys — `LS-X LS-Y` is what the player types into the mapping
             boxes, and it is the shorter answer to the same question rather than a font nobody
             can read. A line even those keys do not fit is cut with an ellipsis. */
          const keyed = [];
          for (const name of pair.names) keyed.push(roleKeys[name] === undefined ? name : roleKeys[name]);
          subText = keyed.length === 0 ? subText : keyed.join(' ');
        }
        const subSize = sizeToFit(subText, column - 4, Math.max(5, Math.round(short * 0.04)), 5);
        subText = cutToFit(subText, column - 4, subSize);
        const sub = document.createElementNS(SVG, 'text');
        sub.setAttribute('class', 'stick-roles');
        sub.setAttribute('x', String(cx));
        sub.setAttribute('y', String(centreY + radius + short * 0.115));
        sub.setAttribute('text-anchor', 'middle');
        sub.setAttribute('font-size', String(subSize));
        sub.textContent = subText;
        svg.appendChild(sub);
      }
    }
    const count = Math.min(buttons.length, 20);
    const rowY = height * 0.85;
    if (count > 0) {
      const left = width * 0.08;
      const usable = width - left * 2;
      for (let index = 0; index < count; index += 1) {
        const cx = count === 1 ? width / 2 : left + (usable * index) / (count - 1);
        const chip = drawPart('circle', 'stick-btn', { cx: cx, cy: rowY, r: Math.max(2, short * 0.022) }, svg);
        if (stickPressed(buttons, index)) chip.setAttribute('data-pressed', '1');
      }
    }
    return true;
  }

  /* A control-panel button: one cell, the player's own word on it, and the word lights when
     the button is pressed — the look the rest of the wall uses for "this is on", the same one
     /hotas uses for a pressed chip. The cell IS the item, so nothing here guesses which button
     a player meant: the wall's own grid order answers it, and a device with nothing at that
     index leaves the word dark, which is what an un-pressed or unmapped button honestly is. */
  function drawButtons(box, panel, pads) {
    const frame = slot(box, 'button-frame');
    /* Cleared before anything else: a wall that stopped naming buttons has no chips to light, and
       a stale attribute on the box would keep a word bright from the last wall that had them. */
    frame.removeAttribute('data-pressed');
    box.removeAttribute('data-pressed');
    const item = buttonItemFor(panel);
    if (item === null) return false;
    /* The item names a device — `2/b5` is the second device's button 5 — and a role names its own
       through the mapping, so the chip reads the pad that actually answers it rather than always
       the first one, which would light a different controller's button. */
    const answered = function (device) {
      return device >= 0 && device < pads.length ? pads[device] : null;
    };
    let pressed = false;
    if (item.index !== undefined) {
      const own = answered(item.device === undefined ? 0 : item.device);
      pressed = own === null ? false : stickPressed(own.buttons, item.index);
    } else if (item.role !== undefined && STICK_MAP !== null) {
      const mapped = STICK_MAP[item.role];
      const own = answered(mapped.device === undefined ? 0 : mapped.device);
      if (own !== null) {
        pressed = mapped.kind === 'button'
          ? stickPressed(own.buttons, mapped.axis)
          : stickValue(own.axes === undefined ? [] : own.axes, mapped.axis) * (mapped.invert ? -1 : 1) < -0.5;
      }
    }
    if (pressed) {
      frame.setAttribute('data-pressed', '1');
      box.setAttribute('data-pressed', '1');
    } else {
      frame.removeAttribute('data-pressed');
      box.removeAttribute('data-pressed');
    }
    return true;
  }

  /* A split stick axis as a reactive bar: the same language /hotas uses for its axis strips,
     drawn inside a movable 2x1 (horizontal) or 1x2 (vertical) wall panel. The role's device,
     axis, reverse and +end all come from the shared mapping in the wall's address. */
  function drawAxis(box, panel, pads, role) {
    const frame = slot(box, 'axis-frame');
    let svg = frame.firstChild;
    if (svg === null) {
      svg = document.createElementNS(SVG, 'svg');
      frame.appendChild(svg);
    }
    while (svg.firstChild !== null) svg.removeChild(svg.firstChild);
    const width = panel.width;
    const height = panel.height;
    svg.setAttribute('width', '100%');
    svg.setAttribute('height', '100%');
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    const shared = window.TelemetryOverlayAxisMap;
    let mapped = null;
    if (STICK_MAP !== null) mapped = STICK_MAP[role];
    if (mapped === null || mapped === undefined) {
      const def = shared === undefined ? null : shared.roles.filter(function (entry) { return entry.role === role; })[0];
      if (def === null || def === undefined) return false;
      mapped = { device: 0, axis: def.axis, invert: false, zero: def.zero, orient: def.orient };
    }
    const device = Number(mapped.device === undefined ? 0 : mapped.device);
    const pad = device < pads.length ? pads[device] : null;
    const axes = pad === null || pad.axes === undefined || pad.axes === null ? [] : pad.axes;
    if (pad === null || mapped.axis >= axes.length) return false;
    const raw = axes[mapped.axis];
    let value = typeof raw === 'number' && isFinite(raw) ? Math.max(-1, Math.min(1, raw)) : 0;
    if (mapped.invert === true) value = -value;
    const vertical = width < height;
    const padPx = 7;
    const trackX = vertical ? width * 0.34 : padPx;
    const trackY = vertical ? height * 0.22 : height * 0.5;
    const trackW = vertical ? width * 0.32 : width - padPx * 2;
    const trackH = vertical ? height * 0.68 : Math.max(10, height * 0.26);
    drawPart('rect', 'axis-track', { x: trackX, y: trackY, width: trackW, height: trackH, rx: 2 }, svg);
    const endZero = mapped.zero === 'end';
    let zeroX = trackX + trackW / 2;
    let zeroY = trackY + trackH / 2;
    if (vertical) {
      if (endZero) { zeroY = trackY + trackH; }
      drawPart('line', 'axis-zero', { x1: trackX, y1: zeroY, x2: trackX + trackW, y2: zeroY }, svg);
      const amount = endZero ? (value + 1) / 2 : Math.abs(value) / 2;
      if (amount > 0.001) {
        const h = trackH * amount;
        const y = endZero ? zeroY - h : value >= 0 ? zeroY - h : zeroY;
        drawPart('rect', 'axis-fill', { x: trackX + 1, y: y, width: Math.max(1, trackW - 2), height: h }, svg);
      }
    } else {
      if (endZero) { zeroX = trackX; }
      drawPart('line', 'axis-zero', { x1: zeroX, y1: trackY, x2: zeroX, y2: trackY + trackH }, svg);
      const amount = endZero ? (value + 1) / 2 : Math.abs(value) / 2;
      if (amount > 0.001) {
        const w = trackW * amount;
        const x = endZero ? trackX : value >= 0 ? zeroX : zeroX - w;
        drawPart('rect', 'axis-fill', { x: x, y: trackY + 1, width: w, height: Math.max(1, trackH - 2) }, svg);
      }
    }
    const readout = document.createElementNS(SVG, 'text');
    readout.setAttribute('class', 'axis-value');
    if (vertical) {
      readout.setAttribute('x', String(width - 6));
      readout.setAttribute('y', String(trackY + trackH - 2));
      readout.setAttribute('text-anchor', 'end');
    } else {
      readout.setAttribute('x', String(width - padPx));
      readout.setAttribute('y', String(Math.min(height - 7, trackY + trackH + 2)));
      readout.setAttribute('text-anchor', 'end');
    }
    readout.textContent = value.toFixed(2);
    svg.appendChild(readout);
    return true;
  }

  let layoutError = '';
  let pinError = '';

  function paint(wall) {
    /* One poll per wall message, not one per panel: the Gamepad API is a synchronous read of
       what the browser has, and every stick cell on the wall should agree about it. Under the
       mock replay, with no real device in reach, the wall shows the same synthetic controller the
       /hotas demo uses so sticks, split axes and pinned buttons have demo content while visible. */
    const realPads = readGamepads();
    const pads = realPads.length > 0 ? realPads : wall.mock === true ? [syntheticPad(Date.now())] : [];
    STICK_MAP = wallAxisMap(pads);
    const axisTable = window.TelemetryOverlayAxisMap;
    WALL_STICK_PAIRS = STICK_MAP !== null && axisTable !== undefined && typeof axisTable.sticksFor === 'function'
      ? axisTable.sticksFor(STICK_MAP, pads, WALL_STICKS, WALL_PAD_MODE)
      : [];
    const root = document.documentElement;
    root.style.setProperty('--glow', String(wall.glow));
    /* The palette travels inside the wall, so this page never names a colour: it sets one pair of
       variables per slot the server sent — the channels and the colour itself — and `overlay.css`
       keeps the alphas that belong to each part, which is why re-colouring an accent moves its
       border and its glow with it. A wall that carries no theme paints the sheet's own stock
       values, which are the same numbers. (ask: select the colours from the control page) */
    if (wall.theme) {
      for (const name of Object.keys(wall.theme)) {
        const color = wall.theme[name];
        /* The derived accent edges travel in the same palette keyed `nav_edge` because one map is
           one reader; CSS custom names hyphenate, so the name is mapped here rather than renamed
           in the wall — which is why an accented border answers exactly the server's edge colour. */
        const cssName = name.replace(/_/g, '-');
        root.style.setProperty(`--${cssName}-rgb`, `${color.r}, ${color.g}, ${color.b}`);
        root.style.setProperty(`--${cssName}`, `rgba(${color.r}, ${color.g}, ${color.b}, ${color.a})`);
      }
    }
    /* The look's numbers travel with the colours and paint as px; the sheet's defaults are the
       stock look's own, so a wall that carries none paints the stock border anyway. */
    if (wall.look) {
      root.style.setProperty('--edge-size', `${wall.look.edgeSize}px`);
      root.style.setProperty('--corner-radius', `${wall.look.cornerRadius}px`);
    }
    const seen = {};
    for (const panel of wall.panels) {
      const hiddenStick = STICK_PANELS[panel.id] !== undefined && STICK_HIDDEN[STICK_PANELS[panel.id]] === true;
      if (hiddenStick) continue;
      const box = drawPanel(panel, pads);
      if (box === null) continue;
      if (panel.ship === null || panel.ship === undefined) {
        drop(box, 'ship-frame');
        drop(box, 'ship-name');
        drop(box, 'ship-foot');
        drop(box, 'ship-unknown');
      } else {
        drawShipText(box, panel);
        drawShip(box, panel.ship, panel);
      }
      let drew = true;
      if (isStickPanel(panel.id)) {
        drew = drawSticks(box, panel, pads, STICK_PANELS[panel.id]);
      } else if (isAxisPanel(panel.id)) {
        drew = drawAxis(box, panel, pads, AXIS_PANELS[panel.id]);
      } else if (isButtonPanel(panel.id)) {
        drew = drawButtons(box, panel, pads);
      }
      if (!drew) {
        box.className = 'panel-hidden';
        continue;
      }
      box.className = 'panel';
      seen[boxKey(panel)] = true;
    }
    for (const id in pool) {
      if (!seen[id]) pool[id].className = 'panel-hidden';
    }
    wallOn.className = 'wall-on';

    cornerMode.textContent = wall.mode === 'ship' ? 'SHIP' : wall.mode === 'foot' ? 'FOOT' : 'NO DATA';
    cornerMode.setAttribute('data-mode', wall.mode);
    const worst = worstState(wall.panels);
    cornerState.textContent = worst === 'none' ? '' : worst.toUpperCase();
    cornerState.setAttribute('data-state', worst);
    if (layoutError !== '') {
      cornerMode.textContent = 'LAYOUT ERROR';
      cornerState.textContent = layoutError;
      cornerState.setAttribute('data-state', 'danger');
    } else if (pinError !== '') {
      /* A refused colour or look pin is as visible as a refused layout — the player must know the
         wall they asked for is not the wall painted. */
      cornerMode.textContent = 'PIN REFUSED';
      cornerState.textContent = pinError;
      cornerState.setAttribute('data-state', 'danger');
    }
    /* The corner chip is a mock-mode reading: live telemetry hides it so the overlay has no
       SHIP/FOOT + NORMAL box in the corner. A layout error, a refused pin keeps it, because
       those are facts the player has to see. */
    const showCorner = wall.mock === true || layoutError !== '' || pinError !== '';
    corner.className = showCorner ? 'corner' : 'corner corner-hidden';
    flash.setAttribute('data-event', wall.event === null || wall.event === undefined ? 'none' : wall.event.toLowerCase());
  }

  const hub = window.TelemetryOverlayWs;
  const scheme = window.location.protocol === 'https:' ? 'wss' : 'ws';
  const layoutName = layoutFromQuery();
  const layoutQuery = layoutName === '' ? '' : `&layout=${encodeURIComponent(layoutName)}`;
  /* Colours and a look pinned in the page's own address belong to this wall, so they travel to
     the hub the same way the layout pin does — decoded here, encoded again for the socket — and
     a page that pinned none asks the app for its current ones. */
  const themePin = pinFromQuery('wallrgb');
  const lookPin = pinFromQuery('look');
  const themeQuery = themePin === '' ? '' : `&wallrgb=${encodeURIComponent(themePin)}`;
  const lookQuery = lookPin === '' ? '' : `&look=${encodeURIComponent(lookPin)}`;
  const socket = hub.createReconnectingWs({
    url: `${scheme}://${window.location.host}/ws?role=overlay&token=${tokenFromQuery()}${layoutQuery}${themeQuery}${lookQuery}`,
    minDelay: 500,
    maxDelay: 8000,
    onMessage: function (payload) {
      if (payload === null || payload.type !== 'snapshot' && payload.type !== 'hello') return;
      if (payload.layoutError !== undefined && payload.layoutError !== null) layoutError = String(payload.layoutError);
      if (payload.pinError !== undefined && payload.pinError !== null) pinError = String(payload.pinError);
      if (payload.wall === null || payload.wall === undefined) return;
      document.documentElement.removeAttribute('data-stale');
      paint(payload.wall);
    },
    onStatus: function (kind) {
      /* The socket died: keep the last frame on screen, but dim it, because a wall that is
         still showing a ship that flew away is worse than a wall that admits it is stale. */
      if (kind === 'closed' || kind === 'reconnecting') {
        document.documentElement.setAttribute('data-stale', 'true');
        /* A dead live socket brings the corner back so it can say the frame is stale; the next
           message recomposes the class from the wall itself. */
        corner.className = 'corner';
      }
    },
  });

  wallOn.className = 'wall-off';
  window.addEventListener('beforeunload', function () {
    socket.close();
  });
})();
