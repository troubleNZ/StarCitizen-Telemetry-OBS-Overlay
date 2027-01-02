/* What a flight stick's axes mean, in one place both readers can share.

   A player's own words: "the axis under my thumb is not the one the page says it is". The
   browser's Gamepad API numbers axes by slot — 0 and 1 are the left stick, 2 and 3 the right —
   but that is the *standard* layout, and a HOTAS is not standard: a throttle quadrant, a
   separate rudder pedal set, and a hat that the driver reports as axes all move the numbers.
   A HOTAS is usually TWO devices too — the browser sees the stick and the throttle quadrant as
   separate gamepads, each numbering its own axes from 0 — so a mapping answer is a device
   ordinal and an axis: `1/0` is the first device's axis 0, `2/3` the second device's axis 3.
   A bare number is the first device's, which is all a single-controller player ever types.
   A pair whose two halves come from different devices is legal — "the left stick's north/south
   is the throttle lever" is exactly that — and it belongs to the panel of the device its
   horizontal half lives on. So the numbers here are defaults, never facts: every role can be
   pointed at another device and index, and an axis that no role claims is still shown, with
   its index, so a real device can be identified rather than guessed at.

   A CH flight system's own layout is what the defaults aim at: left stick 0/1, right stick
   2/3, twist/rudder/throttle on 4…7 (`rotX`, `rotY`, `rotZ`, `thrust`), and the trigger
   hat on the four buttons the standard mapping uses. The roles the wall and the page draw —
   two sticks, three rotations, the DPad cross and the throttle — cover all the axes one of
   those devices reports, and a device that reports more shows them as unmapped. */
(function () {
  'use strict';

  /* Roles in the order they are read from the query string, so `?axes=` is positional:
     the entry for `rotY` is the 6th number. A role's default index is its position except
     where the standard layout says otherwise; the DPad roles name buttons, because a hat
     is pressed, not pushed — and a driver that reports one as an axis is answered by
     pointing the role at that axis index.

     `zero` is the second half of what joyviz's per-axis "diapason" says: `mid` means the
     role's neutral sits halfway between its extremes (a stick, a pedal), `end` means it
     sits at one end (a throttle lever resting at the bottom). Every Gamepad axis answers
     -1…1 whatever it is, so this word is display truth, not device truth — it decides
     where the drawing calls zero, and `rev` decides which way the positive end is. */
  const ROLES = [
    { role: 'LS-X', name: 'Left stick X', kind: 'axis', axis: 0, zero: 'mid', orient: 'h' },
    { role: 'LS-Y', name: 'Left stick Y', kind: 'axis', axis: 1, zero: 'mid', orient: 'v' },
    { role: 'RS-X', name: 'Right stick X', kind: 'axis', axis: 2, zero: 'mid', orient: 'h' },
    { role: 'RS-Y', name: 'Right stick Y', kind: 'axis', axis: 3, zero: 'mid', orient: 'v' },
    { role: 'rotX', name: 'X-rotation', kind: 'axis', axis: 4, zero: 'mid', orient: 'h' },
    { role: 'rotY', name: 'Y-rotation', kind: 'axis', axis: 5, zero: 'mid', orient: 'v' },
    { role: 'rotZ', name: 'Z-rotation / rudder', kind: 'axis', axis: 6, zero: 'mid', orient: 'h' },
    { role: 'throttle', name: 'Throttle', kind: 'axis', axis: 7, zero: 'end', orient: 'h' },
    { role: 'dpadUp', name: 'DPad up', kind: 'button', axis: 12, zero: 'mid', orient: 'h' },
    { role: 'dpadDown', name: 'DPad down', kind: 'button', axis: 13, zero: 'mid', orient: 'h' },
    { role: 'dpadLeft', name: 'DPad left', kind: 'button', axis: 14, zero: 'mid', orient: 'h' },
    { role: 'dpadRight', name: 'DPad right', kind: 'button', axis: 15, zero: 'mid', orient: 'h' },
  ];

  /* The sticks a player means by "the left one" and "the right one", as role pairs: which raw
     axes make a stick is the part a player re-assigns most, and the reason the mapping is a role
     table rather than two numbers. A pair's two halves may come from different devices — "the
     left stick's north/south is the throttle lever" is one such pair — so `stickPairsOf` below
     reads the pairs off the current mapping and the detected devices rather than off fixed
     numbers, which is what makes every stick of every device show up. */
  const STICK_PAIRS = [
    { name: 'Left stick', horizontal: 'LS-X', vertical: 'LS-Y' },
    { name: 'Right stick', horizontal: 'RS-X', vertical: 'RS-Y' },
  ];

  /* A control is a grip and its controls; a player's own words are "the button on my throttle",
     which is a grip, not a raw index. The grip only sorts a list so the console card can read
     one grip's buttons together: the wall's cells answer the typed order through the grid, so a
     second sort here would be a second answer to "which word is on which panel". */
  const GRIPS = ['left stick', 'right stick', 'throttle', 'hat', 'tracked', 'other'];

  /* A chip is one cell wide, so a word longer than this is not the player's word any more. The
     cap lives here so the parser can say it shortened one and the card can tell the player. */
  const LABEL_MAX = 24;

  const GRIP_WORDS = {
    'left stick': ['left stick', 'leftstick', 'left', 'ls', 'ls-x', 'ls-y'],
    'right stick': ['right stick', 'rightstick', 'right', 'rs', 'rs-x', 'rs-y'],
    'throttle': ['throttle', 'thrust', 'quadrant', 'left base'],
    'hat': ['hat', 'dpad', 'pad'],
    'tracked': ['tracked', 'handle', 'grip body', 'stick body'],
    other: ['other', 'else', 'unknown'],
  };

  /** The wall's button items, from `b5=fire+b6=thrust+throttle`. Each item is one wall chip:
     a raw button index (`b5`, or a bare `5`, or `2/b5` — a second device's button, the device
     numbered as its card is), or a role name like `dpadUp` — which resolves through the
     current mapping, because a hat that answers an axis is pressed on that axis. The label
     after the `=` is what the chip says, in the player's own word, capped at `LABEL_MAX` with
     `truncated` saying so; the grip after a `+` only groups the list in the console card.
     One item per line works too, which is the shape the console's field is in; the address
     carries the same items joined by commas. */
  function parseButtonItems(text) {
    const items = [];
    if (typeof text !== 'string' || text === '') return items;
    /* One item per line is how the player types them; a comma still separates entries on one
       line, because that is the shape the address carries. */
    for (const chunk of text.split('\n')) {
      for (const entry of chunk.split(',')) {
        const at = entry.indexOf('=');
        if (at < 0) continue;
        let key = entry.slice(0, at).trim();
        /* An entry with nothing before the `=` names no button, so there is no chip to make and
           no raw index to guess at — a bare `=fire` would otherwise read as button 0. */
        if (key === '') continue;
        const parts = entry.slice(at + 1).split('+');
        const label = parts.slice(0, 1).join('+').trim();
        if (label === '') continue;
        const role = ROLES.filter((candidate) => candidate.role.toLowerCase() === key.toLowerCase());
        const item = {
          label: label.slice(0, LABEL_MAX),
          grip: 'other',
          device: 0,
          truncated: label.length > LABEL_MAX,
        };
        let matchedGrip = false;
        for (let i = 1; i < parts.length; i += 1) {
          const word = parts[i].trim().toLowerCase();
          for (const grip in GRIP_WORDS) {
            if (GRIP_WORDS[grip].indexOf(word) < 0) continue;
            item.grip = grip;
            matchedGrip = true;
          }
        }
        /* A grip word that matches none of the known grips is the player's own word for a handle
           this table has no name for, not a mistake to invent one for: the chip still works, and
           the card says the grip stayed `other` rather than showing the player's word as if it
           had been understood. */
        if (parts.length > 1 && !matchedGrip) item.gripUnknown = true;
        if (role.length > 0) {
          item.role = role[0].role;
          items.push(item);
          continue;
        }
        /* A key may name a device before the number: `2/b5` is device 2's button 5, the device
           number the player read off its own card. Roles carry their device in the mapping
           instead, so only a raw index needs the prefix. */
        const devicePrefix = /^(\d+)\s*\/\s*/.exec(key);
        if (devicePrefix !== null) {
          item.device = Math.floor(Number(devicePrefix[1])) - 1;
          if (!isFinite(item.device) || item.device < 0) item.device = 0;
          key = key.slice(devicePrefix[0].length);
        }
        const index = Number(key.replace(/^[bB]/, ''));
        if (!isFinite(index) || index < 0 || index > 63) continue;
        item.index = Math.floor(index);
        items.push(item);
      }
    }
    return items;
  }

  /** Parse a positional list — `0,1,2,3,-,-,6,7` — where `-` or an empty entry keeps the
     default and a bare number is an axis index. Answers only the roles the player named.
     A name prefixed `b` is a button index, which is how a hat that comes as buttons is
     pointed at something else. */
  function parsePositions(text) {
    const moves = {};
    if (typeof text !== 'string' || text === '') return moves;
    const parts = text.split(',');
    for (let i = 0; i < parts.length && i < ROLES.length; i += 1) {
      const part = parts[i].trim();
      if (part === '' || part === '-' || part === 'default') continue;
      const asButton = /^b/i.test(part);
      const number = Number(part.replace(/^[ab]/i, ''));
      if (!isFinite(number) || number < 0) continue;
      moves[ROLES[i].role] = { kind: asButton ? 'button' : 'axis', axis: Math.floor(number) };
    }
    return moves;
  }

  /** Parse `rotY=5,throttle=6,dpadUp=99` — the named form, for a player who only wants to
     move one thing and can read what they moved. A device may be named before the index:
     `LS-X=2/6` points at the second detected device's axis 6, and `2/b4` at its button 4 —
     the numbers exactly as the device cards print them. A number with no device in front is
     the first device's, which is all a single-controller player ever types. A pair may also
     carry display words after the index, joined by `+`: `LS-Y=1+rev` flips that axis,
     `throttle=b4+end` also says its control reads from one end, `LS-X=0+split+h` marks the stick
     pair split and its horizontal bar horizontal (with `+v` for vertical). The words are the same
     `rev`/`mid`/`end`/`split`/`h`/`v` the page prints, so what the player typed and what the page
     shows are one language. A pair with no index — `LS-Y=+rev` — keeps the default device and index
     and changes only the reading. */
  function parseNamed(text) {
    const moves = {};
    if (typeof text !== 'string' || text === '') return moves;
    for (const entry of text.split(',')) {
      const at = entry.indexOf('=');
      if (at < 0) continue;
      const name = entry.slice(0, at).trim();
      const role = ROLES.filter((candidate) => candidate.role.toLowerCase() === name.toLowerCase());
      if (role.length === 0) continue;
      const parts = entry.slice(at + 1).split('+');
      const move = {};
      const value = parts[0].trim();
      if (value !== '' && value !== '-' && value !== 'default') {
        /* `2/6` is device 2's axis 6 — the device number is the one its card is titled with,
           so what the player reads off a device list is what this parser accepts. A bare
           number stays on the first device, which is all a one-controller player types. */
        let rest = value;
        const devicePrefix = /^(\d+)\s*\/\s*/.exec(rest);
        if (devicePrefix !== null) {
          const device = Math.floor(Number(devicePrefix[1])) - 1;
          if (isFinite(device) && device >= 0) move.device = device;
          rest = rest.slice(devicePrefix[0].length);
        }
        const asButton = /^b/i.test(rest);
        const number = Number(rest.replace(/^[ab]/i, ''));
        if (isFinite(number) && number >= 0) {
          move.kind = asButton ? 'button' : 'axis';
          move.axis = Math.floor(number);
        }
      }
      for (let i = 1; i < parts.length; i += 1) {
        const mod = parts[i].trim().toLowerCase();
        if (mod === 'rev' || mod === 'invert') move.invert = true;
        else if (mod === 'mid' || mod === 'midpoint') move.zero = 'mid';
        else if (mod === 'end') move.zero = 'end';
        else if (mod === 'split') move.split = true;
        else if (mod === 'h' || mod === 'horiz' || mod === 'horizontal') move.orient = 'h';
        else if (mod === 'v' || mod === 'vert' || mod === 'vertical') move.orient = 'v';
      }
      if (Object.keys(move).length === 0) continue;
      moves[role[0].role] = move;
    }
    return moves;
  }

  /** Parse `?invert=rotY,LS-Y` — the plain-words form of the same `rev` word, for a player
     whose sentence is "the throttle is backwards". An unknown role is ignored, the same way
     an unknown role in `map=` is: the page keeps the defaults and prints the mapping it uses. */
  function parseInvert(text) {
    const inverted = {};
    if (typeof text !== 'string' || text === '') return inverted;
    for (const token of text.split(',')) {
      const wanted = token.trim().toLowerCase();
      for (const entry of ROLES) {
        if (entry.role.toLowerCase() === wanted) inverted[entry.role] = true;
      }
    }
    return inverted;
  }

  /** Which roles claim one device's raw axis, by their display names — so a caption can say what
     moves without any page inventing a role, and two pages cannot disagree about it. */
  function axisOwnerNames(map, device, axis) {
    const names = [];
    for (const role in map) {
      const entry = map[role];
      if (entry.kind !== 'axis' || Number(entry.device) !== Number(device) || Number(entry.axis) !== Number(axis)) continue;
      if (names.indexOf(entry.name) < 0) names.push(entry.name);
    }
    return names;
  }

  /** Parse `?stick=4,5+1/6,1/7` — extra pairs the role table cannot know about: a hat the driver
     reports as two axes, a second toe-brake slider. A pair is two axis numbers, and either half
     may name a device the way `map=` does (`1/4` is the first device's axis 4), because a real
     two-device HOTAS re-arranges them. Pairs are joined with `+`, the same join `map=` uses. A
     pair whose halves are the same index is refused as a pair rather than answered as a stick that
     cannot move sideways; a pair with one half reads flat on the other. */
  function parseStick(text) {
    const pairs = [];
    if (typeof text !== 'string' || text === '') return pairs;
    for (const entry of decodeQuery(text).split('+')) {
      const parts = entry.split(',');
      if (parts.length < 2) continue;
      const pair = [];
      for (const half of parts.slice(0, 2)) {
        const target = { device: 0 };
        let rest = half.trim();
        const devicePrefix = /^(\d+)\s*\/\s*/.exec(rest);
        if (devicePrefix !== null) {
          const device = Math.floor(Number(devicePrefix[1])) - 1;
          if (isFinite(device) && device >= 0) target.device = device;
          rest = rest.slice(devicePrefix[0].length);
        }
        const index = Number(rest.replace(/^[ab]/i, ''));
        if (!isFinite(index) || index < 0) continue;
        target.axis = Math.floor(index);
        pair.push(target);
      }
      if (pair.length === 2) pairs.push(pair);
    }
    return pairs;
  }

  /* ---- Which physical controllers are plugged in, and what layout suits them ----
     A gamepad has two sticks on one device. A HOTAS or HOSAS is two devices in the same browser
     list: the throttle quadrant and the flight stick are separate gamepads, each numbering its own
     axes from 0. The defaults below therefore cannot be static for every player: when the browser
     reports two flight devices, the second one is the stick, not a second stick on the first
     device. Device names are read only for generic words (`throttle`, `quadrant`, `stick`,
     `joystick`, `gamepad`, …) so the rule is about the kind of control, not a brand; two
     otherwise unnamed flight devices fall back to the HOTAS convention (first throttle, second
     stick). A gamepad is kept as its own layout option (auto / hotas / gamepad). */
  const PAD_LAYOUT_MODES = ['auto', 'hotas', 'gamepad'];

  function padAxisCount(pad) {
    if (pad === null || pad === undefined) return 0;
    if (Array.isArray(pad.axes)) return pad.axes.length;
    if (typeof pad.axes === 'number') return pad.axes;
    if (typeof pad.axesLength === 'number') return pad.axesLength;
    return 0;
  }

  function padButtonCount(pad) {
    if (pad === null || pad === undefined) return 0;
    if (Array.isArray(pad.buttons)) return pad.buttons.length;
    if (typeof pad.buttons === 'number') return pad.buttons;
    if (typeof pad.buttonsLength === 'number') return pad.buttonsLength;
    return 0;
  }

  /** The controller's own name for a panel title, without Chromium's trailing vendor id block. */
  function padTitle(pad) {
    const id = typeof pad === 'object' && pad !== null && typeof pad.id === 'string' ? pad.id.trim() : '';
    if (id === '') return '';
    return id
      .replace(/\s*\(Vendor:\s*[^)]*\)\s*$/i, '')
      .replace(/\s*\(STANDARD GAMEPAD Vendor:\s*[^)]*\)\s*$/i, '')
      .trim();
  }

  function padKind(pad) {
    const id = typeof pad === 'object' && pad !== null && typeof pad.id === 'string' ? pad.id.toLowerCase() : '';
    if (/\b(?:throttle|quadrant|collective|thrust lever|power lever|engine lever|throttle lever|throttle quadrant)\b/.test(id)) return 'throttle';
    if (/\b(?:stick|joystick|flight stick|flightsim|flight sim)\b/.test(id)) return 'stick';
    const gamepadName = /\b(?:gamepad|game controller|controller|xbox|x-box|dualshock|dualsense|playstation|nintendo|switch pro|joy-con|steam controller)\b/.test(id)
      || (/xinput|x-input/.test(id) && !/flight|stick|throttle|hotas/.test(id));
    if (gamepadName && padAxisCount(pad) <= 4 && padButtonCount(pad) <= 22) return 'gamepad';
    return 'other';
  }

  function padMode(text) {
    const word = typeof text === 'string' ? text.trim().toLowerCase() : '';
    if (word === 'hotas' || word === 'flight' || word === 'devices' || word === 'sticks') return 'hotas';
    if (word === 'gamepad' || word === 'pad' || word === 'controller') return 'gamepad';
    return 'auto';
  }

  /** What the browser's controller list looks like, for one requested layout mode. */
  function detectLayout(pads, modeText) {
    const list = Array.isArray(pads) ? pads : [];
    const requested = padMode(modeText);
    const present = [];
    const kinds = {};
    for (let i = 0; i < list.length; i += 1) {
      if (list[i] === null || list[i] === undefined) continue;
      present.push(i);
      kinds[i] = padKind(list[i]);
    }
    const gamepads = [];
    const flight = [];
    for (const index of present) {
      if (kinds[index] === 'gamepad') gamepads.push(index);
      else flight.push(index);
    }
    const layout = {
      requested: requested,
      mode: present.length === 0 ? 'none' : 'single',
      devices: present,
      flightDevices: flight,
      gamepadDevice: gamepads.length > 0 ? gamepads[0] : null,
      throttleDevice: null,
      stickDevice: null,
      kinds: kinds,
      axes: {},
    };
    for (const index of present) layout.axes[index] = padAxisCount(list[index]);

    const classifyFlight = (devices) => {
      if (devices.length === 0) return;
      const throttles = devices.filter((index) => kinds[index] === 'throttle');
      const sticks = devices.filter((index) => kinds[index] === 'stick');
      if (throttles.length > 0 && devices.length >= 2) {
        layout.mode = 'hotas';
        layout.throttleDevice = throttles[0];
        layout.stickDevice = sticks.find((index) => index !== layout.throttleDevice);
        if (layout.stickDevice === undefined) layout.stickDevice = devices.find((index) => index !== layout.throttleDevice);
      } else if (devices.length >= 2 && sticks.length === devices.length) {
        layout.mode = 'dual-stick';
        layout.stickDevice = devices[0];
      } else if (devices.length >= 2 && sticks.length === 1) {
        layout.mode = 'hotas';
        layout.stickDevice = sticks[0];
        layout.throttleDevice = devices.find((index) => index !== layout.stickDevice);
      } else if (devices.length >= 2) {
        // Two flight devices with no helpful names: the HOTAS convention is throttle then stick.
        layout.mode = 'hotas';
        layout.throttleDevice = devices[0];
        layout.stickDevice = devices[1];
      } else if (kinds[devices[0]] === 'throttle') {
        layout.throttleDevice = devices[0];
      } else if (kinds[devices[0]] === 'stick') {
        layout.stickDevice = devices[0];
      }
    };

    if (requested === 'gamepad') {
      layout.mode = present.length === 0 ? 'none' : 'gamepad';
      layout.gamepadDevice = gamepads.length > 0 ? gamepads[0] : (present.length > 0 ? present[0] : null);
      return layout;
    }
    if (requested === 'hotas') {
      const devices = flight.length > 0 ? flight : present;
      if (devices.length === 0) return layout;
      layout.flightDevices = devices;
      layout.mode = devices.length >= 2 ? 'hotas' : 'single';
      classifyFlight(devices);
      if (layout.mode === 'single' && devices.length === 1) {
        // An explicit flight layout with one device still uses that device's own axes.
        layout.mode = 'hotas';
        layout.throttleDevice = kinds[devices[0]] === 'throttle' ? devices[0] : null;
        layout.stickDevice = kinds[devices[0]] === 'stick' || kinds[devices[0]] === 'other' ? devices[0] : null;
      }
      return layout;
    }
    if (flight.length >= 2) {
      layout.flightDevices = flight;
      classifyFlight(flight);
      return layout;
    }
    if (gamepads.length > 0) {
      layout.mode = 'gamepad';
      layout.gamepadDevice = gamepads[0];
      return layout;
    }
    if (flight.length === 1) {
      layout.mode = 'single';
      layout.flightDevices = flight;
      classifyFlight(flight);
      return layout;
    }
    if (present.length >= 1) {
      layout.mode = 'single';
    }
    return layout;
  }

  /** Auto role defaults for the detected layout, before any player `?map=` moves are merged. */
  function layoutDefaults(layout, pads) {
    const list = Array.isArray(pads) ? pads : [];
    const out = {};
    if (layout === null || layout === undefined || layout.mode === 'none' || layout.mode === 'single') return out;
    if (layout.mode === 'gamepad') {
      const device = layout.gamepadDevice === null || layout.gamepadDevice === undefined ? 0 : layout.gamepadDevice;
      if (device === 0) return out;
      for (const entry of ROLES) out[entry.role] = { device: device };
      return out;
    }
    const devices = layout.flightDevices !== undefined && layout.flightDevices.length > 0 ? layout.flightDevices : layout.devices;
    const drawable = devices.filter((index) => padAxisCount(list[index]) >= 2);
    const pairDevices = drawable.length > 0 ? drawable : devices;
    if (pairDevices.length >= 1) {
      out['LS-X'] = { device: pairDevices[0], axis: 0 };
      out['LS-Y'] = { device: pairDevices[0], axis: 1 };
    }
    if (pairDevices.length >= 2) {
      out['RS-X'] = { device: pairDevices[1], axis: 0 };
      out['RS-Y'] = { device: pairDevices[1], axis: 1 };
    }
    if (layout.mode === 'hotas') {
      if (layout.throttleDevice !== null && layout.throttleDevice !== undefined && padAxisCount(list[layout.throttleDevice]) >= 1) {
        out.throttle = { device: layout.throttleDevice, axis: 0, zero: 'end' };
      }
      if (layout.stickDevice !== null && layout.stickDevice !== undefined) {
        if (padAxisCount(list[layout.stickDevice]) >= 3) out.rotZ = { device: layout.stickDevice, axis: 2 };
        if (layout.gamepadDevice === null) out.dpadUp = { device: layout.stickDevice };
        if (layout.gamepadDevice === null) out.dpadDown = { device: layout.stickDevice };
        if (layout.gamepadDevice === null) out.dpadLeft = { device: layout.stickDevice };
        if (layout.gamepadDevice === null) out.dpadRight = { device: layout.stickDevice };
      }
    } else if (layout.mode === 'dual-stick') {
      const first = pairDevices[0];
      if (first !== undefined && padAxisCount(list[first]) >= 3) out.rotZ = { device: first, axis: 2 };
    }
    return out;
  }

  /** The player-facing words for one detected layout. */
  function describeLayout(layout) {
    if (layout === null || layout === undefined || layout.mode === 'none') return 'no controller detected';
    if (layout.mode === 'hotas') {
      const throttle = layout.throttleDevice === null || layout.throttleDevice === undefined ? null : layout.throttleDevice + 1;
      const stick = layout.stickDevice === null || layout.stickDevice === undefined ? null : layout.stickDevice + 1;
      const parts = [];
      if (throttle !== null) parts.push('throttle on device ' + throttle);
      if (stick !== null) parts.push('stick on device ' + stick);
      const extra = layout.gamepadDevice !== null && layout.gamepadDevice !== undefined ? ' (gamepad layout also available)' : '';
      return 'dual-device HOTAS layout' + (parts.length > 0 ? ' — ' + parts.join(', ') : '') + extra;
    }
    if (layout.mode === 'dual-stick') return 'dual-stick layout — one stick per device';
    if (layout.mode === 'gamepad') {
      const device = layout.gamepadDevice === null || layout.gamepadDevice === undefined ? 0 : layout.gamepadDevice;
      const extra = layout.flightDevices !== undefined && layout.flightDevices.length > 0 ? ' — flight devices are also present' : '';
      return 'gamepad layout — controller ' + (device + 1) + extra;
    }
    return 'single controller layout';
  }

  /** Which sticks to draw, for the devices the browser actually sees and the mapping as it runs.
     This is the one answer to "show me every stick I have", and both readers call it so the wall
     and the reader page draw the same sticks from the same numbers:
     - a role pair goes with the device its horizontal half lives on, and each half keeps its own
       device, so "the left stick's north/south is the throttle lever" is one pair across devices;
     - a pair the player named through `?stick=` is drawn where they said, whatever it is;
     - a detected device no role points at gets its own axes taken two at a time (0 and 1, 2 and 3),
       because a device the browser sees is a control the player has — hiding one because no role
       claims it would hide a whole second gamepad;
     - a pair whose device the browser does not see is left out rather than drawn at centre, since
       there is no value for it and inventing one is worse than silence.
     `pads` is the detected devices in the order the browser reports them — the same order the
     `device` in a mapping counts through, and the number a card titles itself with is this index
     plus one. A half carries the role that answers it, or nothing when the device is unlabelled,
     and the names of every role that claims it, so a caption can say what moves without the page
     inventing a role. A pair's `device` is the one its caption counts — the first half's device,
     because the player reads the pair by its horizontal. */
  function sticksFor(map, pads, named, modeText) {
    const found = [];
    for (let device = 0; device < pads.length; device += 1) {
      if (pads[device] === null || pads[device] === undefined) continue;
      found.push(device);
    }
    const seen = {};
    for (const index of found) {
      seen[index] = true;
    }
    const pairs = [];
    const used = {};
    const pushPair = (pair) => {
      if (pair === null || pair === undefined) return;
      const key = pair.horizontal.device + ':' + pair.horizontal.axis + ':' + pair.vertical.device + ':' + pair.vertical.axis;
      if (used[key] === true) return;
      used[key] = true;
      pairs.push(pair);
    };
    const rolePairs = [];
    for (let i = 0; i < STICK_PAIRS.length; i += 1) {
      const pair = STICK_PAIRS[i];
      const horizontal = map[pair.horizontal];
      const vertical = map[pair.vertical];
      if (horizontal === undefined || vertical === undefined) { rolePairs.push(null); continue; }
      if (seen[horizontal.device] !== true || seen[vertical.device] !== true) { rolePairs.push(null); continue; }
      rolePairs.push({
        name: pair.name,
        role: pair.name,
        device: horizontal.device,
        split: horizontal.split === true || vertical.split === true,
        horizontal: {
          device: horizontal.device,
          axis: horizontal.axis,
          invert: horizontal.invert === true,
          zero: horizontal.zero,
          orient: horizontal.orient === 'v' ? 'v' : 'h',
          split: horizontal.split === true,
          axisRole: pair.horizontal,
          role: pair.name,
          names: axisOwnerNames(map, horizontal.device, horizontal.axis),
        },
        vertical: {
          device: vertical.device,
          axis: vertical.axis,
          invert: vertical.invert === true,
          zero: vertical.zero,
          orient: vertical.orient === 'v' ? 'v' : 'h',
          split: vertical.split === true,
          axisRole: pair.vertical,
          role: pair.name,
          names: axisOwnerNames(map, vertical.device, vertical.axis),
        },
      });
    }
    const layout = detectLayout(pads, modeText);
    const multi = layout.mode === 'hotas' || layout.mode === 'dual-stick';
    const roleUsed = {};
    if (multi) {
      /* In a two-device flight layout the primary pair of each physical device comes first, in
         the browser's device order: a HOTAS's throttle device answers panel 1 and its separate
         flight stick answers panel 2, instead of both panels reading two sticks off device 1.
         A role pair already pointing at that device's 0/1 axes keeps its split/orientation words;
         otherwise the device's own two axes 0/1 are drawn. */
      const devices = layout.flightDevices !== undefined && layout.flightDevices.length > 0 ? layout.flightDevices : layout.devices;
      for (const device of devices) {
        if (seen[device] !== true) continue;
        if (padAxisCount(pads[device]) < 2) continue;
        let matched = -1;
        for (let i = 0; i < rolePairs.length; i += 1) {
          const rp = rolePairs[i];
          if (rp === null || roleUsed[i] === true) continue;
          if (rp.horizontal.device === device && rp.vertical.device === device
            && rp.horizontal.axis === 0 && rp.vertical.axis === 1) { matched = i; break; }
        }
        if (matched >= 0) {
          roleUsed[matched] = true;
          let pair = rolePairs[matched];
          if (layout.mode === 'hotas' && layout.throttleDevice === device) {
            /* The throttle device's primary panel is the throttle's own raw pair; the stick-pair
               role names that get it into that position should not crowd its caption. */
            const hName = map[STICK_PAIRS[matched].horizontal] === undefined ? '' : map[STICK_PAIRS[matched].horizontal].name;
            const vName = map[STICK_PAIRS[matched].vertical] === undefined ? '' : map[STICK_PAIRS[matched].vertical].name;
            const hNames = pair.horizontal.names.filter((name) => name !== hName);
            const vNames = pair.vertical.names.filter((name) => name !== vName);
            if (hNames.length + vNames.length > 0) {
              pair = {
                ...pair,
                horizontal: { ...pair.horizontal, names: hNames },
                vertical: { ...pair.vertical, names: vNames },
              };
            }
          }
          pushPair(pair);
        } else {
          pushPair({
            name: 'Device ' + (device + 1),
            role: null,
            device: device,
            split: false,
            horizontal: {
              device: device,
              axis: 0,
              invert: false,
              zero: 'mid',
              orient: 'h',
              split: false,
              axisRole: null,
              role: null,
              names: axisOwnerNames(map, device, 0),
            },
            vertical: {
              device: device,
              axis: 1,
              invert: false,
              zero: 'mid',
              orient: 'v',
              split: false,
              axisRole: null,
              role: null,
              names: axisOwnerNames(map, device, 1),
            },
          });
        }
      }
      /* Remaining role pairs are drawn only when the player named a role in that pair, so a
         default "second gamepad stick" pair does not reappear beside the two physical devices. */
      for (let i = 0; i < rolePairs.length; i += 1) {
        if (rolePairs[i] === null || roleUsed[i] === true) continue;
        const horiz = map[STICK_PAIRS[i].horizontal];
        const vert = map[STICK_PAIRS[i].vertical];
        const namedRole = (horiz !== undefined && horiz.named === true) || (vert !== undefined && vert.named === true);
        if (namedRole) pushPair(rolePairs[i]);
      }
    } else {
      for (let i = 0; i < rolePairs.length; i += 1) {
        if (rolePairs[i] !== null) pushPair(rolePairs[i]);
      }
    }
    for (const namedPair of named === undefined ? [] : named) {
      const left = namedPair[0];
      const right = namedPair[1];
      if (seen[left.device] !== true || seen[right.device] !== true) continue;
      pushPair({
        name: 'A pair the player named',
        role: null,
        device: left.device,
        split: false,
        horizontal: {
          device: left.device,
          axis: left.axis,
          invert: false,
          zero: 'mid',
          orient: 'h',
          split: false,
          axisRole: null,
          role: null,
          names: axisOwnerNames(map, left.device, left.axis),
        },
        vertical: {
          device: right.device,
          axis: right.axis,
          invert: false,
          zero: 'mid',
          orient: 'v',
          split: false,
          axisRole: null,
          role: null,
          names: axisOwnerNames(map, right.device, right.axis),
        },
      });
    }
    for (const device of found) {
      let owns = false;
      for (const role in map) {
        if (map[role].device === device) owns = true;
      }
      if (owns) continue;
      const pad = pads[device];
      const count = padAxisCount(pad);
      let taken = 0;
      for (let axis = 0; axis + 1 < count && taken < 2; axis += 2) {
        const key = device + ':' + axis + ':' + device + ':' + (axis + 1);
        if (used[key] === true) continue;
        pushPair({
          name: 'Device ' + (device + 1),
          role: null,
          device: device,
          split: false,
          horizontal: { device: device, axis: axis, invert: false, zero: 'mid', orient: 'h', split: false, axisRole: null, role: null, names: [] },
          vertical: { device: device, axis: axis + 1, invert: false, zero: 'mid', orient: 'v', split: false, axisRole: null, role: null, names: [] },
        });
        taken += 1;
      }
    }
    return pairs;
  }

  /** A query's axis parameters become one mapping. All three readers call this instead of
     assembling it themselves, so the wall, the reader page, and the console's embed cannot
     disagree about what the player asked for. With `pads` supplied the defaults also follow the
     detected controllers (a two-device HOTAS maps its stick to the second device); an explicit
     move in `map=`/`axes=` still wins over that default. */
  function mappingFor(axes, named, inverted, pads, modeText) {
    const moves = parsePositions(decodeQuery(axes));
    const moved = parseNamed(decodeQuery(named));
    for (const role in moved) moves[role] = moved[role];
    const reversed = parseInvert(decodeQuery(inverted));
    for (const role in reversed) {
      const move = moves[role] === undefined ? {} : moves[role];
      move.invert = true;
      moves[role] = move;
    }
    const layout = pads === undefined || pads === null ? null : detectLayout(pads, modeText);
    const defaults = layout === null ? {} : layoutDefaults(layout, pads);
    return axisMapping(moves, defaults);
  }

  /** The mapping as it runs: every role, with the device ordinal and raw index it was pointed
     at, where its zero reads, whether it is reversed, and whether the player or the default
     decided it. Both readers ask for this, so the wall and the page cannot disagree about
     which axis is the throttle. `device` is a 0-based ordinal into the detected devices; the
     static default is the first device, while layout defaults may move a role to another device
     and an explicit `2/6`-style move still wins. */
  function axisMapping(moves, defaults) {
    const map = {};
    const auto = defaults === null || defaults === undefined ? {} : defaults;
    for (const entry of ROLES) {
      const moved = moves === null ? undefined : moves[entry.role];
      const base = auto[entry.role] === undefined ? {} : auto[entry.role];
      const baseAxis = base.axis === undefined ? entry.axis : base.axis;
      const baseDevice = base.device === undefined ? 0 : base.device;
      const baseZero = base.zero === undefined ? entry.zero : base.zero;
      map[entry.role] = {
        role: entry.role,
        name: entry.name,
        kind: moved === undefined || moved.kind === undefined ? (base.kind === undefined ? entry.kind : base.kind) : moved.kind,
        axis: moved === undefined || moved.axis === undefined ? baseAxis : moved.axis,
        device: moved === undefined || moved.device === undefined ? baseDevice : moved.device,
        zero: moved === undefined || moved.zero === undefined ? baseZero : moved.zero,
        orient: moved === undefined || moved.orient === undefined ? entry.orient : moved.orient,
        split: moved !== undefined && moved.split === true,
        invert: moved !== undefined && moved.invert === true,
        named: moved !== undefined,
      };
    }
    return map;
  }

  /** The query value for one role's current mapping, e.g. `2/7+end`, `+rev`, `+split+h+rev`.
     Empty when the role sits at its own default with no modifiers. Used by the console's
     split-stick controls so what those checkboxes write is the same `map=` text the page reads. */
  function roleFieldText(entry) {
    const def = ROLES.filter((candidate) => candidate.role === entry.role)[0];
    let base = '';
    if (def !== undefined) {
      const kind = entry.kind === undefined ? def.kind : entry.kind;
      const axis = entry.axis === undefined ? def.axis : entry.axis;
      const device = entry.device === undefined ? 0 : Number(entry.device);
      if (kind !== def.kind || axis !== def.axis || device !== 0) {
        base = (device === 0 ? '' : (device + 1) + '/') + (kind === 'button' ? 'b' : '') + axis;
      }
    } else {
      base = (entry.device === undefined || Number(entry.device) === 0 ? '' : (Number(entry.device) + 1) + '/')
        + (entry.kind === 'button' ? 'b' : '') + entry.axis;
    }
    const mods = [];
    if (entry.split === true) {
      mods.push('split');
      mods.push(entry.orient === 'v' ? 'v' : 'h');
    }
    if (entry.invert === true) mods.push('rev');
    if (def !== undefined && entry.zero !== undefined && entry.zero !== def.zero) mods.push(entry.zero);
    if (base === '' && mods.length === 0) return '';
    return base + (mods.length === 0 ? '' : '+' + mods.join('+'));
  }

  /** The whole mapping as the compact `role=value,…` string `?map=` carries. Roles left at their
     defaults with no modifiers are omitted, so a combined stick adds nothing to the address. */
  function mapQueryText(map) {
    const parts = [];
    for (const entry of ROLES) {
      const mapped = map === undefined || map === null ? undefined : map[entry.role];
      if (mapped === undefined) continue;
      const text = roleFieldText(mapped);
      if (text !== '') parts.push(entry.role + '=' + text);
    }
    return parts.join(',');
  }

  /** Where the roles' defaults came from and how to move them, for the page that shows its own
     answer. The player needs the syntax on the page, not in a manual: this is the page that
     tells them which raw index their throttle is on. */
  function mappingSyntax() {
    return '?axes=' + ROLES.map((entry) => String(entry.axis)).join(',');
  }

  /** Percent-decode a query value. The console builds the address with `encodeURIComponent`,
     which escapes the `=` of a named pair, so the page has to undo that before reading it; a
     hand-typed address with literal `=` is already fine, and a stray `%` that is not an escape
     stays as the player typed it. Shared so both readers decode the same way. */
  function decodeQuery(text) {
    if (typeof text !== 'string') return '';
    try {
      return decodeURIComponent(text);
    } catch (_) {
      return text;
    }
  }

  window.TelemetryOverlayAxisMap = {
    roles: ROLES,
    stickPairs: STICK_PAIRS,
    grips: GRIPS,
    parsePositions: parsePositions,
    parseNamed: parseNamed,
    parseInvert: parseInvert,
    parseButtonItems: parseButtonItems,
    parseStick: parseStick,
    padLayoutModes: PAD_LAYOUT_MODES,
    padMode: padMode,
    padTitle: padTitle,
    detectLayout: detectLayout,
    describeLayout: describeLayout,
    mappingFor: mappingFor,
    axisMapping: axisMapping,
    sticksFor: sticksFor,
    axisOwnerNames: axisOwnerNames,
    mappingSyntax: mappingSyntax,
    roleFieldText: roleFieldText,
    mapQueryText: mapQueryText,
    decodeQuery: decodeQuery,
  };
})();
