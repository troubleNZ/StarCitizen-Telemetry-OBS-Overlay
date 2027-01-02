/* Reads the controllers this browser can see and draws them.

   Joyviz's job, in this project's language: poll the Gamepad API on a tick,
   map whatever the device reports, and draw it — dual-axis stick panels with
   a dead-zone ring, one strip per axis, a grid for the buttons. Nothing here
   needs the server: the raw sticks are not in the telemetry stream (the game
   has already eaten them), so the browser is the only honest source.

   The look lives in hotas.css: every part of the SVG carries a class and the
   script only sets geometry — the one style it sets inline is the measured
   width of an axis fill. `?demo=1` is a fallback rather than a mode: a device
   the browser can see always wins, and the synthetic controller animates only
   when nothing else is on the page, so the drawing can be looked at without a
   device and the console can embed this page with the flag set. Every card
   that comes from it says it is synthetic. */
(function () {
  'use strict';

  const padsHost = document.getElementById('pads');
  const notice = document.getElementById('notice');

  const SVG_NS = 'http://www.w3.org/2000/svg';

  const TICK_MS = 50;
  const MAX_PADS = 4;

  /* Joyviz ran on the browser's own units; these are ours. A stick inside
     the dead zone parks at centre — the knob lying still is clearer than a
     jittering one. */
  const DEAD_ZONE = 0.08;
  const TRAIL_LEN = 18;

  const STICK_SIZE = 190;
  const STICK_CENTER = STICK_SIZE / 2;
  const STICK_REACH = 62;
  const KNOB_RADIUS = 10;

  function queryFlag(name) {
    const match = new RegExp('(?:^|[?&])' + name + '=([^&\\s]*)').exec(window.location.search);
    return match === null ? '' : match[1];
  }

  /* `?demo=1` is a fallback, not a mode. A device the browser can see always wins, so the flag
     only fills the page when there is nothing to see — which is what lets the console embed this
     page with the flag set and still show a real controller when the player has one. A device
     connected after the page loaded is invisible to a frame that is already running, so the
     console tells the player to refresh. */
  const demoRequested = queryFlag('demo') === '1';

  /* `embed=1` is the console's card, not a page: the page only marks itself here, and hotas.css
     swaps to a compact look. The header and the per-axis readouts are what a person standing in
     front of a page wants; a card that is 300 px wide wants the sticks and the buttons. */
  const embedRequested = queryFlag('embed') === '1';

  if (embedRequested) {
    document.documentElement.setAttribute('data-embed', '1');
  }

  /* The axis mapping is shared with the wall, so the two cannot disagree about which raw index is
     the throttle. `?axes=` is positional over the role table in one file — the order the table
     reads, `-` keeping a default — and `?map=` names roles one at a time, which is what a player
     who only wants to move the throttle types. The page then prints the mapping it is using, so
     "the axis under my thumb is AX 5" is answerable on the page rather than in a manual. */
  const AxisMap = window.TelemetryOverlayAxisMap;
  const axesQuery = queryFlag('axes');
  const mapQuery = queryFlag('map');
  const invertQuery = queryFlag('invert');
  const padModeRequest = queryFlag('padmode');
  /* The mapping is recalculated each tick once the detected devices are known: a dual-device HOTAS
     maps its stick to the second physical device rather than treating it as a second gamepad stick.
     An explicit `?map=`/`?axes=` move still wins over the detected default. */
  let AXIS = AxisMap.mappingFor(axesQuery, mapQuery, invertQuery, [], padModeRequest);
  let currentLayout = AxisMap.detectLayout([], padModeRequest);

  /* Extra sticks: `?stick=4,5+1/6,1/7` says a hat sits on axes 4 and 5, or that a second
     device's pair answers a stick — the shared table parses it the way it parses `map=`, because
     a pair the player named is the same kind of answer as a role pointed at an axis, and the wall
     and this page must draw the same pair from the same numbers. */
  const extraSticks = AxisMap.parseStick(queryFlag('stick'));

  /* The buttons the player cares about, in their own words: `?buttons=b5=fire+b6=thrust+throttle`
     (the `+` before a grip word, so the label keeps its spaces). The wall chips and this card
     read the same list from the shared table in the same order — the order the player typed — so
     a card can confirm a number against the label before the wall is asked for it. Sorting here
     would be a second answer to "which word is on which panel": the wall's cells are the grid,
     and the grid keeps the typed order. */
  /* Decoded like the wall decodes it: the console builds this address with `encodeURIComponent`,
     which escapes the `=` of every item, and the card must see the player's own words, not
     `%3D`. A hand-typed address with literal `=` was already fine either way. */
  const namedButtons = AxisMap.parseButtonItems(AxisMap.decodeQuery(queryFlag('buttons')));

  /** The roles that claim one device's raw axis, by their display names — so a strip can be
     labelled with what the mapping says it is, or honestly with `unmapped`. The device is part of
     the answer because a HOTAS is two of them and each numbers its own axes from 0. */
  function ownerNames(device, index, kind) {
    const names = [];
    for (const entry of AxisMap.roles) {
      const mapped = AXIS[entry.role];
      if (Number(mapped.device) !== Number(device)) continue;
      if (mapped.axis === index && mapped.kind === kind) names.push(mapped.name);
    }
    return names;
  }

  /** What a raw index reads like: reversed if any role claiming it was asked to be, and from
     one end if any role claiming it reads from an end. A strip is drawn from these words, not
     from a guess about the throttle, so `?map=throttle=4+end` moves the drawing to whichever
     number the throttle is on. */
  function axisMods(device, index, kind) {
    const mods = { invert: false, end: false };
    for (const entry of AxisMap.roles) {
      const mapped = AXIS[entry.role];
      if (Number(mapped.device) !== Number(device) || mapped.axis !== index || mapped.kind !== kind) {
        continue;
      }
      if (mapped.invert) {
        mods.invert = true;
      }
      if (mapped.zero === 'end') {
        mods.end = true;
      }
    }
    return mods;
  }

  const mappingHost = document.getElementById('mapping');
  let lastMappingKey = '';

  function svgElement(tag, attrs, parent) {
    const element = document.createElementNS(SVG_NS, tag);
    for (const name in attrs) {
      element.setAttribute(name, String(attrs[name]));
    }
    if (parent !== null) {
      parent.appendChild(element);
    }
    return element;
  }

  function makeElement(tag, classes, parent) {
    const element = document.createElement(tag);
    if (classes !== '') {
      element.setAttribute('class', classes);
    }
    if (parent !== null) {
      parent.appendChild(element);
    }
    return element;
  }

  function sayText(parent, text) {
    parent.appendChild(document.createTextNode(text));
  }

  /* Gamepad axes come back as numbers, but drivers lie: a missing axis is
     undefined, some report buttons as numbers, and pressed can be a boolean
     or a float. Normalise at the edge so the drawing code has one thing. */
  function axisAt(pad, index) {
    const raw = pad.axes[index];
    if (typeof raw !== 'number' || !isFinite(raw)) {
      return 0;
    }
    return Math.max(-1, Math.min(1, raw));
  }

  /** A raw axis read the way the player asked. `rev` turns the reading; the number the device
     reports stays the number the strips print as `AX n`. */
  function axisRead(pad, index, invert) {
    const value = axisAt(pad, index);
    return invert ? -value : value;
  }

  function buttonPressed(pad, index) {
    const raw = pad.buttons[index];
    if (typeof raw === 'boolean') {
      return raw;
    }
    if (typeof raw === 'number') {
      return isFinite(raw) && raw > 0.5;
    }
    /* Real Gamepad API buttons are objects ({pressed, touched, value}); the synthetic pad uses
       booleans. Both answer through this one check. */
    if (raw !== null && typeof raw === 'object') {
      if (raw.pressed === true) return true;
      if (typeof raw.value === 'number' && isFinite(raw.value)) return raw.value > 0.5;
    }
    return false;
  }

  /* One reactive axis strip, shared by the standalone axis rows below the sticks and the split-x/y
     view of a stick. `orient` is the player's radio choice: horizontal is the strip as it always
     was, vertical is the same bar turned upright. */
  function renderAxisStrip(row, mods, value, orient) {
    const vertical = orient === 'v';
    const strip = makeElement('div', 'axis-strip', row);
    if (vertical) strip.setAttribute('data-orient', 'v');
    if (mods.end) strip.setAttribute('data-scale', 'end');
    const readout = makeElement('div', 'axis-value', row);
    if (vertical) {
      const zero = makeElement('i', 'axis-strip-zero', strip);
      zero.setAttribute('style', mods.end ? 'left:0;right:0;bottom:0;width:auto;height:1px' : 'left:0;right:0;top:50%;width:auto;height:1px');
      if (mods.end) {
        const percent = (value + 1) / 2;
        if (percent > 0.001) {
          const fill = makeElement('i', 'axis-strip-fill', strip);
          fill.setAttribute('data-side', 'vend');
          fill.setAttribute('style', 'left:0;right:0;bottom:0;height:' + (percent * 100).toFixed(1) + '%');
        }
        sayText(readout, value.toFixed(2) + '  ' + (percent * 100).toFixed(0) + '%');
      } else {
        const percent = Math.abs(value) * 0.5;
        if (percent > 0.001) {
          const fill = makeElement('i', 'axis-strip-fill', strip);
          fill.setAttribute('data-side', 'vnav');
          fill.setAttribute('style', value >= 0
            ? 'left:0;right:0;bottom:50%;height:' + (percent * 100).toFixed(1) + '%'
            : 'left:0;right:0;top:50%;height:' + (percent * 100).toFixed(1) + '%');
        }
        sayText(readout, value.toFixed(2));
      }
      return;
    }
    if (mods.end) {
      const percent = (value + 1) / 2;
      makeElement('i', 'axis-strip-zero', strip);
      if (percent > 0.001) {
        const fill = makeElement('i', 'axis-strip-fill', strip);
        fill.setAttribute('data-side', 't');
        fill.setAttribute('style', 'width: ' + (percent * 100).toFixed(1) + '%');
      }
      sayText(readout, value.toFixed(2) + '  ' + (percent * 100).toFixed(0) + '%');
    } else {
      makeElement('i', 'axis-strip-zero', strip);
      if (Math.abs(value) > 0.001) {
        const fill = makeElement('i', 'axis-strip-fill', strip);
        fill.setAttribute('data-side', value < 0 ? 'l' : 'r');
        fill.setAttribute('style', 'width: ' + (Math.abs(value) * 50).toFixed(1) + '%');
      }
      sayText(readout, value.toFixed(2));
    }
  }

  function gamepadList() {
    if (typeof navigator !== 'object' || typeof navigator.getGamepads !== 'function') {
      return [];
    }
    try {
      const listed = navigator.getGamepads();
      const found = [];
      for (const pad of listed) {
        if (pad === null || pad === undefined) {
          continue;
        }
        found.push({
          index: pad.index,
          id: typeof pad.id === 'string' ? pad.id : 'unnamed',
          axes: Array.from(pad.axes === undefined ? [] : pad.axes),
          buttons: Array.from(pad.buttons === undefined ? [] : pad.buttons),
        });
        if (found.length >= MAX_PADS) {
          break;
        }
      }
      return found;
    } catch (_) {
      return [];
    }
  }

  function syntheticPad(now) {
    const axes = [];
    /* Eight axes, not six: the defaults put the rudder on 6 and the throttle on 7, and a demo
       that stops at 5 would look like a device the mapping does not cover. */
    for (let index = 0; index < 8; index += 1) {
      const phase = index * 0.9;
      axes.push(Math.sin(now / 900 + phase));
    }
    const buttons = [];
    for (let index = 0; index < 16; index += 1) {
      buttons.push(Math.floor(now / 450 + index) % 5 === 0);
    }
    return {
      index: 0,
      id: 'synthetic — not a device',
      axes: axes,
      buttons: buttons,
      synthetic: true,
    };
  }

  /* the knob trails, kept across ticks so the motion shows; keyed by pad
     slot and stick so two controllers never share a wake */
  const wakes = {};

  function noteWake(key, x, y) {
    const wake = wakes[key];
    if (wake === undefined) {
      wakes[key] = [{ x: x, y: y }];
      return wakes[key];
    }
    wake.push({ x: x, y: y });
    while (wake.length > TRAIL_LEN) {
      wake.shift();
    }
    return wake;
  }

  /* The devices this tick answers, in the order the browser reported them. Every caption and every
     reading counts through this list — `axis 2 · x0 y1` is the second entry — so the number on the
     card is exactly the number the player types into `map=2/…`, and a half that belongs to another
     device is read from the pad that actually answers it. */
  let currentPads = [];

  function padFor(device) {
    return device >= 0 && device < currentPads.length ? currentPads[device] : null;
  }

  /* One stick, in the words the player reads back: `axis 2 · x0 y1` — the device the browser sees
     second, and the two axes that answer this stick's horizontal and vertical. A half may belong to
     another device, so the reading comes from the pad that actually answers it and the caption says
     which one when it is not the card's own. Under the title, what the pair moves — the roles that
     claim those axes, or `nothing mapped`, the honest answer for a device the defaults do not know. */
  function buildStick(parent, pair, ordinal) {
    const box = makeElement('div', 'stick', parent);
    const cap = makeElement('div', 'stick-cap', box);
    sayText(cap, 'axis ' + (pair.device + 1) + ' · x' + pair.horizontal.axis + ' y' + pair.vertical.axis
      + (pair.vertical.device === pair.device ? '' : ' · y on ' + (pair.vertical.device + 1)));
    /* Split x/y: this stick's graph becomes two reactive axis bars instead of the knob. The
       orientation, reverse and +end flags are the same mapping words the wall reads. */
    if (pair.split === true && pair.horizontal.axisRole !== null && pair.horizontal.axisRole !== undefined) {
      const split = makeElement('div', 'stick-split', box);
      for (const role of [pair.horizontal.axisRole, pair.vertical.axisRole]) {
        const mapped = AXIS[role];
        const pad = padFor(Number(mapped.device));
        if (pad === null) continue;
        const one = makeElement('div', 'split-axis', split);
        const orient = mapped.orient === 'v' ? 'v' : 'h';
        one.setAttribute('data-orient', orient);
        const label = makeElement('div', 'axis-label', one);
        sayText(label, role + ' · ' + mapped.name + ' · ' + (mapped.device === 0 ? '' : (mapped.device + 1) + '/') + 'AX ' + mapped.axis
          + (mapped.invert ? ' · reversed' : '') + (mapped.zero === 'end' ? ' · from one end' : ''));
        const row = makeElement('div', 'axis split-row', one);
        row.setAttribute('data-orient', orient);
        renderAxisStrip(row, { invert: mapped.invert === true, end: mapped.zero === 'end' }, axisRead(pad, mapped.axis, mapped.invert === true), orient);
        const sub = makeElement('div', 'stick-sub', one);
        const moves = pair.horizontal.names.concat(pair.vertical.names.filter(function (name) {
          return pair.horizontal.names.indexOf(name) < 0;
        }));
        sayText(sub, (moves.length === 0 ? 'nothing mapped' : moves.join(' + ')) + '  · ' + role);
      }
      return;
    }
    const svg = svgElement('svg', { viewBox: '0 0 ' + STICK_SIZE + ' ' + STICK_SIZE }, box);
    svgElement('rect', { class: 'frame', x: 4, y: 4, width: STICK_SIZE - 8, height: STICK_SIZE - 8, rx: 10 }, svg);
    svgElement('line', { class: 'guide', x1: 14, y1: STICK_CENTER, x2: STICK_SIZE - 14, y2: STICK_CENTER }, svg);
    svgElement('line', { class: 'guide', x1: STICK_CENTER, y1: 14, x2: STICK_CENTER, y2: STICK_SIZE - 14 }, svg);
    svgElement('circle', { class: 'reach', cx: STICK_CENTER, cy: STICK_CENTER, r: STICK_REACH }, svg);
    svgElement('circle', { class: 'dead-zone', cx: STICK_CENTER, cy: STICK_CENTER, r: Math.max(6, DEAD_ZONE * STICK_REACH) }, svg);

    /* A half whose device this browser does not see is not drawn: there is no value for it, and a
       knob parked at centre would read as a working stick. The shared table already leaves such a
       pair out, so this is the same answer in the page's own words. */
    const horizontalPad = padFor(pair.horizontal.device);
    const verticalPad = padFor(pair.vertical.device);
    if (horizontalPad === null || verticalPad === null) {
      return;
    }
    const rawX = axisRead(horizontalPad, pair.horizontal.axis, pair.horizontal.invert === true);
    const rawY = axisRead(verticalPad, pair.vertical.axis, pair.vertical.invert === true);
    const key = pair.device + ':' + pair.horizontal.device + '/' + pair.horizontal.axis + '/' + pair.vertical.device + '/' + pair.vertical.axis;
    const wake = noteWake(key, rawX, rawY);
    for (let age = wake.length - 2; age >= 0; age -= 1) {
      const faded = (1 - (wake.length - 1 - age) / TRAIL_LEN) * 0.34;
      if (faded <= 0.02) {
        continue;
      }
      svgElement('circle', { class: 'trail', cx: STICK_CENTER + wake[age].x * STICK_REACH, cy: STICK_CENTER + wake[age].y * STICK_REACH, r: 3, 'fill-opacity': faded.toFixed(3) }, svg);
    }
    svgElement('circle', { class: 'knob', cx: STICK_CENTER + rawX * STICK_REACH, cy: STICK_CENTER + rawY * STICK_REACH, r: KNOB_RADIUS }, svg);

    const sub = makeElement('div', 'stick-sub', box);
    const moves = pair.horizontal.names.concat(pair.vertical.names.filter(function (name) {
      return pair.horizontal.names.indexOf(name) < 0;
    }));
    sayText(sub, (moves.length === 0 ? 'nothing mapped' : moves.join(' + ')) + '  · x ' + rawX.toFixed(2) + '  y ' + rawY.toFixed(2));
  }

  /* Every axis the device reports gets a strip, whatever it is. The point of this page is
     finding out which number is which, so a strip only for the two sticks would hide the
     throttle, the rudder and a hat: a row is labelled with its raw index first, because that
     is the number the player compares against the mapping, and with what the mapping claims it
     is — `unmapped` when nothing claims it, which is the honest answer on a device the
     defaults do not fit. */
  function buildAxisRows(parent, pad, device) {
    if (pad.axes.length === 0) {
      const none = makeElement('div', 'axes-none', parent);
      sayText(none, 'no axes reported');
      return;
    }
    for (let index = 0; index < pad.axes.length; index += 1) {
      const owners = ownerNames(device, index, 'axis');
      const mods = axisMods(device, index, 'axis');
      const value = axisRead(pad, index, mods.invert);
      const row = makeElement('div', 'axis', parent);
      const label = makeElement('div', 'axis-label', row);
      sayText(label, 'AX ' + index + (owners.length === 0 ? ' — unmapped' : ' · ' + owners.join(' + ')) + (mods.invert ? ' · reversed' : '') + (mods.end ? ' · from one end' : ''));
      renderAxisStrip(row, mods, value, 'h');
    }
  }

  /* The DPad cross: a hat is pressed, not pushed, so the four directions are read as buttons —
     which is what the standard mapping calls them. A driver that reports the hat as axes is
     answered by pointing those roles at the axis numbers the axis strips name, and the cross
     then reads the axis value instead. */
  function buildDpad(parent, device) {
    const grid = makeElement('div', 'dpad', parent);
    for (const entry of AxisMap.roles) {
      if (entry.role.indexOf('dpad') !== 0) continue;
      const mapped = AXIS[entry.role];
      /* A hat that answers another device belongs to that device's card, not this one — drawing it
         here with this pad's buttons would light someone else's control. */
      if (Number(mapped.device) !== Number(device)) continue;
      const pad = padFor(device);
      if (pad === null) {
        continue;
      }
      const chip = makeElement('div', 'dpad-' + entry.role.slice(4).toLowerCase(), grid);
      chip.setAttribute('data-role', entry.role);
      sayText(chip, mapped.name + ' · ' + (mapped.kind === 'button' ? 'B' : 'AX ') + mapped.axis);
      const on = mapped.kind === 'button'
        ? buttonPressed(pad, mapped.axis)
        : axisRead(pad, mapped.axis, mapped.invert) < -0.5;
      if (on) {
        chip.setAttribute('data-pressed', '1');
      }
    }
  }

  function buildButtons(parent, pad) {
    if (pad.buttons.length === 0) {
      const none = makeElement('div', 'buttons-none', parent);
      sayText(none, 'no buttons reported');
      return;
    }
    const grid = makeElement('div', 'buttons-grid', parent);
    for (let index = 0; index < pad.buttons.length; index += 1) {
      const chip = makeElement('div', 'btn', grid);
      sayText(chip, 'B ' + index);
      if (buttonPressed(pad, index)) {
        chip.setAttribute('data-pressed', '1');
      }
    }
  }

  /* A button the player named, read however it is currently answered — a raw index is a button,
     and a role like the hat may answer a button or an axis after a move. The item's own device
     (`2/b5`) and a role's device both decide which pad is read, so a word on the second
     controller's trigger cannot be lit by the first one's. */
  function buttonOn(item) {
    if (item.role !== undefined) {
      const mapped = AXIS[item.role];
      const pad = padFor(Number(mapped.device));
      if (pad === null) {
        return false;
      }
      if (mapped.kind === 'button') {
        return buttonPressed(pad, mapped.axis);
      }
      return axisRead(pad, mapped.axis, mapped.invert) < -0.5;
    }
    const pad = padFor(Number(item.device === undefined ? 0 : item.device));
    if (pad === null) {
      return false;
    }
    return buttonPressed(pad, item.index);
  }

  /* The number a word answers, in the same counting the cards are titled with: a second device
     numbers its own axes from 0 again, so its answers are prefixed. */
  function itemKey(item) {
    const device = item.role === undefined ? Number(item.device === undefined ? 0 : item.device) : Number(AXIS[item.role].device);
    const at = device === 0 ? '' : (device + 1) + '/';
    if (item.role !== undefined) {
      const mapped = AXIS[item.role];
      return at + (mapped.kind === 'button' ? 'B' : 'AX ') + mapped.axis;
    }
    return at + 'B' + item.index;
  }

  /* The player's own buttons, with their own words on them, beside the raw grid: the card's job
     is answering "which number is FIRE", so both answers are on the page. Only the words this
     device answers — a two-device HOTAS gets its words on the card of the control they sit on. */
  function buildNamedButtons(parent, device, items) {
    const mine = items.filter(function (item) {
      const at = item.role !== undefined && AXIS[item.role] !== undefined
        ? Number(AXIS[item.role].device)
        : Number(item.device === undefined ? 0 : item.device);
      return at === Number(device);
    });
    if (mine.length === 0) {
      return;
    }
    const grid = makeElement('div', 'named-buttons', parent);
    for (const item of mine) {
      const chip = makeElement('div', 'btn named-btn', grid);
      sayText(chip, item.label);
      const key = makeElement('span', 'btn-key', chip);
      sayText(key, ' ' + itemKey(item) + ' · ' + item.grip);
      if (buttonOn(item)) {
        chip.setAttribute('data-pressed', '1');
      }
    }
  }

  /* One card per detected device, in the order the browser reports them: a HOTAS is two devices,
     and the point of the page is telling the player which number is which on each of them. The
     sticks a card shows are the shared table's answer for that device — the same pairs the wall
     draws — so the two pages cannot disagree about which axes make a stick. */
  function buildCard(parent, device, pairs) {
    const pad = padFor(device);
    if (pad === null) {
      return;
    }
    /* The card says what it is, per card rather than per page: with a real device and the flag
       set, the real card reads as a real card and only the synthetic one is marked. */
    const synthetic = pad.synthetic === true;
    const card = makeElement('section', synthetic ? 'card demo' : 'card', parent);
    const head = makeElement('header', 'card-head', card);
    const title = makeElement('h2', synthetic ? 'card-title demo-title' : 'card-title', head);
    sayText(title, synthetic ? 'Synthetic controller' : 'Controller ' + (device + 1));
    const kind = makeElement('p', 'card-kind', head);
    sayText(kind, pad.id + ' · browser slot ' + pad.index);
    const sticks = makeElement('div', 'sticks', card);
    let drawn = 0;
    for (const pair of pairs) {
      if (pair.device !== device) {
        continue;
      }
      const horizontalPad = padFor(pair.horizontal.device);
      const verticalPad = padFor(pair.vertical.device);
      if (horizontalPad === null || verticalPad === null) {
        continue;
      }
      if (pair.horizontal.axis >= horizontalPad.axes.length || pair.vertical.axis >= verticalPad.axes.length) {
        continue;
      }
      buildStick(sticks, pair, device);
      drawn += 1;
    }
    if (drawn === 0) {
      const none = makeElement('div', 'sticks-none', card);
      sayText(none, 'this device reports no stick — its axes are still listed below');
    }
    buildAxisRows(card, pad, device);
    buildDpad(card, device);
    buildButtons(card, pad);
    buildNamedButtons(card, device, namedButtons);
  }

  /* The notice is a standing message, not a per-tick readout: `sayText` appends, so writing it
     every 50 ms would grow the red line forever. Set it only when its words change, once, and
     leave it in place until a different state (or a real device) clears it. */
  let noticeText = '';

  function setNotice(text) {
    if (text === noticeText) return;
    noticeText = text;
    while (notice.firstChild !== null) {
      notice.removeChild(notice.firstChild);
    }
    if (text === '') {
      notice.hidden = true;
      return;
    }
    sayText(notice, text);
    notice.hidden = false;
  }

  function render() {
    const found = gamepadList();
    /* Real devices first, the synthetic one only when there is nothing else to show. */
    const pads = found.length > 0 ? found : demoRequested ? [syntheticPad(Date.now())] : [];
    /* Recalculate the layout defaults before drawing: the browser list is the only source of
       which devices are present, and the synthetic pad is a single standard layout. */
    AXIS = AxisMap.mappingFor(axesQuery, mapQuery, invertQuery, pads, padModeRequest);
    currentLayout = AxisMap.detectLayout(pads, padModeRequest);
    const mappingKey = JSON.stringify(AXIS) + '|' + AxisMap.describeLayout(currentLayout);
    if (mappingKey !== lastMappingKey) {
      lastMappingKey = mappingKey;
      describeMapping();
    }
    while (padsHost.firstChild !== null) {
      padsHost.removeChild(padsHost.firstChild);
    }
    if (pads.length === 0) {
      setNotice('No controller in reach of this browser. The Gamepad API stays quiet until a real device has been seen — press any button once, and the card appears on the next tick. Add ?demo=1 to the page address to watch the synthetic one.');
      return;
    }
    /* A page that is already running never re-asks the browser for devices that appeared after
       it started, so the honest instruction is the one the console repeats: reload. */
    setNotice(found.length === 0 ? 'The card above is synthetic — nothing in this browser reports a device yet. Connect one and reload the page, and the real one takes its place.' : '');
    /* The pairs are the shared table's answer for the devices this tick sees, so a device nobody
       mapped still gets its own axes two at a time and a two-device HOTAS gets one card per
       control rather than one card that only answers the first. */
    currentPads = pads;
    const pairs = AxisMap.sticksFor(AXIS, pads, extraSticks, padModeRequest);
    for (let device = 0; device < pads.length; device += 1) {
      buildCard(padsHost, device, pairs);
    }
  }

  /* The mapping the page is using, printed once on the page rather than in a manual: this is the
     page that answers "which number is my throttle", and the syntax it prints is the syntax that
     moves it. The defaults are marked as defaults and the roles the query moved are marked as the
     player's, so a re-assigned axis cannot be mistaken for the standard layout. */
  function describeMapping() {
    if (mappingHost === null) return;
    while (mappingHost.firstChild !== null) {
      mappingHost.removeChild(mappingHost.firstChild);
    }
    for (const entry of AxisMap.roles) {
      const mapped = AXIS[entry.role];
      /* A device number is printed for every role, not only the moved ones: the cards on this page
         are titled by the same counting, so "the axis under my thumb is on the second card" is
         answerable from the table without guessing which device a default belongs to. */
      const at = (mapped.device === 0 ? '' : (mapped.device + 1) + '/') + (mapped.kind === 'button' ? 'button ' : 'axis ') + mapped.axis;
      const line = document.createElement('div');
      line.appendChild(document.createTextNode(
        mapped.role + ' → ' + at +
        (mapped.invert ? '  reversed' : '') + (mapped.zero === 'end' ? '  reads from one end' : '') +
        (mapped.named ? '  (set by you)' : '  (default)')
      ));
      mappingHost.appendChild(line);
    }
    for (const item of namedButtons) {
      const line = document.createElement('div');
      line.appendChild(document.createTextNode('button ' + item.label + ' → ' + itemKey(item) + '  (' + item.grip + ')'));
      mappingHost.appendChild(line);
    }
    const layoutLine = document.createElement('div');
    sayText(layoutLine, 'layout → ' + AxisMap.describeLayout(currentLayout));
    mappingHost.appendChild(layoutLine);
    const how = document.createDocumentFragment();
    for (const line of [
      'Syntax — nothing is stored; the address is the setting:',
      '  padmode=hotas|gamepad|auto  choose one panel per flight device or a gamepad\'s left/right sticks',
      '  map=role=index[,role=index…]   move roles; 2/7 = device 2 axis 7; b4 = button; 2/b4 = device 2 button 4',
      '  +rev flips an axis; +end rests at one end (strip 0…100); +mid is the default centre; +rev alone keeps the default axis',
      '  +split+h or +split+v: split a stick into horizontal/vertical axis bars; h/v chooses each bar orientation',
      '  stick=4,5+2/6,2/7              draw extra sticks on named axis pairs; invert=rotY,throttle flips named roles',
      '  buttons=b5=fire+left stick,12=landing gear,2/b4=lights+throttle   key=label[+grip]; labels cap at 24 letters',
      'Examples:',
      '  ?map=throttle=2/7+end    →  throttle → 2/axis 7  reads from one end  (set by you)',
      '  ?map=rotZ=2/0+rev        →  rotZ → 2/axis 0  reversed  (set by you)',
      '  ?map=dpadUp=b12          →  dpadUp → button 12  (set by you)',
      '  ?map=LS-Y=+rev           →  LS-Y → axis 1  reversed  (set by you)',
    ]) {
      const row = document.createElement('div');
      sayText(row, line);
      how.appendChild(row);
    }
    mappingHost.appendChild(how);
  }

  render();
  setInterval(render, TICK_MS);
})();
