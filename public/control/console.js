/* The console: the only place the wall is configured.

   Everything here is the server's own numbers, never a second opinion: the coverage card prints
   the same `painted px² / 2,073,600` the layout layer computed, the map draws the same slots the
   overlay was painted from, and the status card echoes the SDK's own connection states. The
   token comes from the page's query string, the same way the overlay takes its own, and the
   ready-to-copy OBS URLs are printed for the player and never sent anywhere else. */
(function () {
  'use strict';

  const root = document.getElementById('console');
  const head = document.getElementById('head');
  /* The cards live in the tab group's five groups, one visible at a time — `showTab` and
     `CARD_TABS` below are what decide which group a card's key belongs to. */
  const grids = {
    overlay: document.getElementById('cards-overlay'),
    settings: document.getElementById('cards-settings'),
    hotas: document.getElementById('cards-hotas'),
    data: document.getElementById('cards-data'),
    dashboard: document.getElementById('cards-dashboard'),
  };
  /* The map and the panel list share one row inside the Overlay tab; the pair is still a direct
     child of the grid so the tab switch, dismissal and scroll rules keep working on the cards. */
  const pairHost = document.getElementById('overlay-pair');
  const PAIR_CARDS = { layout: true, picker: true };
  /* Which split-axis panel draws which role; the role's orientation radio decides whether the
     layout slot is 2x1 (horizontal) or 1x2 (vertical). */
  const AXIS_PANEL_ROLE_BY_ID = {
    stick_1_x: 'LS-X',
    stick_1_y: 'LS-Y',
    stick_2_x: 'RS-X',
    stick_2_y: 'RS-Y',
    rot_x: 'rotX',
    rot_y: 'rotY',
    rot_z: 'rotZ',
  };
  const ROLE_AXIS_PANEL = {};
  for (const panelId of Object.keys(AXIS_PANEL_ROLE_BY_ID)) ROLE_AXIS_PANEL[AXIS_PANEL_ROLE_BY_ID[panelId]] = panelId;
  const PIN_PANEL_IDS = ['buttons', 'buttons_2', 'buttons_3', 'buttons_4', 'buttons_5', 'buttons_6'];

  const tabbar = document.getElementById('tabbar');
  const actions = document.getElementById('actions');
  /* The update warning at the top of the page. It is one element the app owns: `showAlert` fills
     it from the same answer the Update Now card reads, so the two cannot disagree about whether
     a newer release is published. */
  const alert = document.getElementById('alert');

  function tokenFromQuery() {
    const match = /(?:^|[?&])token=([^&\s]+)/.exec(window.location.search);
    return match === null ? '' : match[1];
  }

  const token = tokenFromQuery();

  function apiPath(path) {
    return `/api/${path}${path.includes('?') ? '&' : '?'}token=${encodeURIComponent(token)}`;
  }

  /* Every card is built the same way, so a card that changes shape cannot forget its accent. */
  function card(title, accent, body, extra) {
    const box = document.createElement('div');
    box.className = extra === undefined ? 'console-card' : `console-card ${extra}`;
    box.setAttribute('data-accent', accent);
    const heading = document.createElement('h3');
    heading.textContent = title;
    const bar = document.createElement('div');
    bar.className = 'card-head';
    bar.appendChild(heading);
    /* The card's two controls, both inside the title bar: a dismissed card is the bar and
       nothing else, so the control that gets a card back has to be on the bar or it would be
       hidden with the body. Neither carries the card's own key: `swapCard` stamps it after the
       build, because the key is what a press resolves to and the builder never sees it. */
    const grip = document.createElement('b');
    grip.className = 'card-handle';
    grip.textContent = 'move';
    bar.appendChild(grip);
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'card-collapse';
    toggle.textContent = 'collapse';
    bar.appendChild(toggle);
    box.appendChild(bar);
    /* The body is one wrapper so that dismissing a card hides everything but its title bar in
       a single rule. It is `display: contents` in the stylesheet, which keeps the card's own
       flex layout: the wrapper is not a box, so the map, the picker and the controls sit in the
       card exactly as they would without it. */
    const own = document.createElement('div');
    own.className = 'card-body';
    for (const child of body) own.appendChild(child);
    box.appendChild(own);
    return box;
  }

  function pairList(pairs) {
    const list = document.createElement('dl');
    for (const pair of pairs) {
      const term = document.createElement('dt');
      term.textContent = pair[0];
      const detail = document.createElement('dd');
      detail.textContent = pair[1];
      if (pair[2] !== undefined) detail.setAttribute('data-tone', pair[2]);
      list.appendChild(term);
      list.appendChild(detail);
    }
    return list;
  }

  function list(items, tone) {
    const box = document.createElement('ul');
    for (const item of items) {
      const li = document.createElement('li');
      li.textContent = item;
      if (tone !== undefined) li.setAttribute('data-tone', tone);
      box.appendChild(li);
    }
    return box;
  }

  /* A list where each item carries its own tone, for the picker, unplaced ids and event rows. */
  function listToned(items) {
    const box = document.createElement('ul');
    for (const item of items) {
      const li = document.createElement('li');
      li.textContent = item[0];
      if (item[1] !== undefined) li.setAttribute('data-tone', item[1]);
      box.appendChild(li);
    }
    return box;
  }

  function block(text, tone) {
    const pre = document.createElement('pre');
    pre.textContent = text;
    if (tone !== undefined) pre.setAttribute('data-tone', tone);
    return pre;
  }

  function paragraph(text) {
    const p = document.createElement('p');
    p.textContent = text;
    return p;
  }

  /* The sharp control beside a printed address. Its visible text is the action word rather than
     the address, so it stays unblurred and reads as the thing to press; the real URL lives only in
     this closure and is handed to copyAddress on a press. */
  function copyField(url, label) {
    const field = document.createElement('input');
    field.type = 'button';
    field.setAttribute('class', 'copy-field');
    field.setAttribute('data-copy', 'url');
    field.setAttribute('title', `Copy ${label} to the clipboard`);
    field.value = '[Copy to Clipboard]';
    field.addEventListener('click', async function () { copyAddress(url, label); });
    return field;
  }

  /* One printed address: a sharp label, the address itself blurred where it is printed, and a
     sharp [Copy to Clipboard] field beside it that hands the real characters to the clipboard when
     pressed. The reason is the player's own — "wherever the tokens and urls are printed, can we
     censor them with a nice pixelation styling and have a copy to clipboard function tied to each
     url, so that the user doesnt accidentally leak urls through the stream": an address that
     carries a token is one of the app's own secrets, and this page is the one thing a broadcasting
     camera can see. The field says what it does rather than showing the secret, while the blurred
     span keeps the address's shape visible so a row is still recognisable. */
  function printedAddress(label, url) {
    const row = document.createElement('div');
    row.setAttribute('class', 'token-row');
    const title = document.createElement('b');
    title.textContent = label;
    row.appendChild(title);
    const printed = document.createElement('span');
    printed.setAttribute('class', 'censor');
    printed.setAttribute('data-address', '');
    printed.textContent = url === '' ? 'no address — the token is not set' : url;
    if (url === '') printed.setAttribute('data-tone', 'bad');
    row.appendChild(printed);
    if (url === '') return row;
    row.appendChild(copyField(url, label));
    return row;
  }

  /* The press sends the field's own characters to `/api/url`, which answers the address of an
     app that is not this one with the reason, and writes them to the clipboard. The route only
     hands back what it was given, so the real characters never reach a log. */
  async function copyAddress(value, label) {
    let answer = null;
    let reason = 'no answer came from the server';
    try {
      const response = await fetch(apiPath('url'), {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ url: value }),
      });
      answer = await response.json();
      if (!answer.ok) reason = answer.error === undefined ? 'the server refused with no reason' : answer.error;
    } catch (caught) {
      reason = caught.message;
    }
    if (answer === null || !answer.ok) {
      noteAction(`Copying ${label} found ${reason}`, 'bad');
      renderActions();
      return;
    }
    const address = typeof answer.url === 'string' ? answer.url : value;
    try {
      await navigator.clipboard.writeText(address);
      noteAction(`${label} copied to the clipboard — ${address.length} characters, and they are not on this page sharp.`, 'ok');
    } catch (clipboardError) {
      if (!legacyCopy(address)) {
        noteAction(`Copying ${label} found the browser would not reach the clipboard — ${clipboardError.message}`, 'bad');
      } else {
        noteAction(`${label} copied to the clipboard through the older path.`, 'ok');
      }
    }
    renderActions();
  }

  function cardConnection(status) {
    const c = status.connection;
    const tone = c.state === 'connected' ? 'ok' : c.state === 'off' ? 'dim' : 'bad';
    const rows = [
      ['State', c.state, tone],
      ['Advice', c.advice],
      ['Last sequence', c.lastSeq === null ? 'none yet' : String(c.lastSeq)],
      ['Frames per second', String(Math.round(c.framesPerSecond * 10) / 10)],
      ['gRPC code', c.code === null ? '-' : c.code, 'dim'],
    ];
    const body = [pairList(rows)];
    if (status.mode === 'none') {
      body.unshift(paragraph('No actor in the frame: the game is in menus, not disconnected.'));
    }
    return card('Telemetry', 'nav', body);
  }

  function cardCoverage(coverage) {
    const pct = Math.round(coverage.fraction * 10_000) / 100;
    const allowed = coverage.allowed !== false;
    const areaTone = allowed ? (coverage.withinCap ? 'ok' : 'warn') : 'bad';
    const rows = [
      ['Painted', `${coverage.paintedPx.toLocaleString()} px² / 2,073,600`, areaTone],
      ['Coverage', `${pct.toLocaleString()} %`, areaTone],
      ['Cells', String(coverage.cells)],
      ['Slots', coverage.maxSlots === null || coverage.maxSlots === undefined
        ? String(coverage.slots)
        : `${coverage.slots} / ${coverage.maxSlots}`, allowed ? 'ok' : 'bad'],
      ['Cap headroom', `${coverage.withinCap ? '' : '-'}${Math.abs(Math.round((coverage.headroom || 0) * 100))} %`, areaTone],
      /* The cap the wall measured itself against, next to the number the slider sets: when they
         disagree, the slider has been moved and the status frame has not arrived yet. */
      ['Maximum coverage', `${Math.round((coverage.cap === undefined ? 0 : coverage.cap) * 100)} %`, 'dim'],
    ];
    const body = [pairList(rows), coverageControl(coverage)];
    if (!allowed) {
      const why = coverage.maxSlots !== null && coverage.maxSlots !== undefined
        ? 'hard slot limit reached - raise coverage or slot max in settings'
        : 'hard percentage coverage limit reached - raise coverage or slot max in settings';
      body.unshift(block(why, 'bad'));
    } else if (!coverage.withinCap) {
      body.unshift(block('over percentage coverage limit - allowed by slot max', 'warn'));
    }
    return card('Coverage', allowed ? 'nav' : 'danger', body);
  }

  /* One native range control shared by the coverage cap, the HOTAS scale, and the look card: a styled
     `<input type="range">`, its label, and an output that shows the value and what it means.
     `input` updates only the readout; `change` — pointer release or a keyboard step — sends the
     commit, so a drag never makes one request per pixel. */
  function rangeControl(options) {
    const wrap = document.createElement('div');
    wrap.className = 'console-range';
    const label = document.createElement('label');
    label.className = 'console-range-label';
    label.textContent = options.label;
    const line = document.createElement('div');
    line.className = 'console-range-line';
    const input = document.createElement('input');
    input.type = 'range';
    input.className = 'console-range-input';
    input.min = String(options.min);
    input.max = String(options.max);
    input.step = String(options.step);
    input.value = String(options.value);
    input.setAttribute('data-range', options.name);
    input.setAttribute('aria-label', options.label);
    const output = document.createElement('output');
    output.className = 'console-range-value';
    output.setAttribute('data-range-value', options.name);
    const render = function (value) {
      output.textContent = options.format(value);
      return output;
    };
    render(options.value);
    /* `settled` is the last value the server accepted (or the initial one); a refused commit
       restores it, not the value the card was first built with. */
    let settled = options.value;
    input.addEventListener('input', function () {
      render(Number(input.value));
    });
    input.addEventListener('change', function () {
      const value = Number(input.value);
      const previous = settled;
      const committed = options.commit(value, input, render, previous);
      if (committed !== undefined && committed !== null && typeof committed.then === 'function') {
        committed.then(function (ok) {
          if (ok === true) settled = value;
        }).catch(function () {});
      } else if (committed === true) {
        settled = value;
      }
    });
    line.appendChild(input);
    line.appendChild(output);
    wrap.appendChild(label);
    wrap.appendChild(line);
    return wrap;
  }

  /* The coverage cap: a native range slider between the server's own bounds (sent in the
     coverage payload, never hard-coded here). It shows the chosen percent and the approximate
     cell count at the layout's cell size: the cap is an area, a panel's area is its cells times
     the cell size squared, so the cap decides how many panels fit. Moving it changes the limit
     only; it never resizes a wall that is already over it. */
  function coverageControl(coverage) {
    const min = Number(coverage.minPercent);
    const max = Number(coverage.maxPercent);
    if (!Number.isFinite(min) || !Number.isFinite(max)) {
      return paragraph('The server did not report the coverage cap limits, so the slider is not shown.');
    }
    const value = Math.round((coverage.cap === undefined ? Number(coverage.defaultPercent) / 100 : coverage.cap) * 100);
    const cell = data.layout === null || data.layout === undefined ? 70 : data.layout.cell;
    const cellsAt = function (percent) {
      return Math.round((percent / 100) * 1920 * 1080 / (cell * cell));
    };
    const wrap = rangeControl({
      name: 'coverage',
      min: min,
      max: max,
      step: 1,
      value: value,
      label: 'Maximum coverage — share of the 1920×1080 frame the wall may paint. It changes the limit only; the current wall stays and is flagged if over.',
      format: function (percent) {
        return `${percent} % · about ${cellsAt(percent)} cells at ${cell} px`;
      },
      commit: function (percent, input, render, previous) {
        return applyCoverageCap(percent, previous, input, render);
      },
    });
    wrap.className = 'console-range console-coverage-control';
    return wrap;
  }

  function cardConsent(consent) {
    const rows = [
      ['Cross-device push', consent.agreed ? 'agreed' : 'not agreed', consent.agreed ? 'ok' : 'warn'],
      ['Pushes to', consent.target === null ? 'nothing leaves the game PC' : consent.target],
      ['Agreed', consent.at === null ? '-' : new Date(consent.at).toISOString(), 'dim'],
    ];
    const body = [pairList(rows)];
    if (!consent.agreed) {
      body.unshift(paragraph('The bridge will not push until you agree the game PC may reach this machine.'));
    }
    return card('First run', consent.agreed ? 'life' : 'warn', body);
  }

  function cardDb(db) {
    if (!db.enabled) {
      return card('Database', 'dim', [block(`database off — DB_ENABLED=false (${db.driver === 'sqlite' ? 'SQLite' : 'MariaDB'} is the selected driver)`, 'dim')]);
    }
    const driver = db.driver === 'sqlite' ? 'SQLite' : 'MariaDB';
    const rows = [
      ['Driver', driver],
      ['Schema', db.schemaVersion === null || db.schemaVersion === undefined ? 'not found' : `version ${db.schemaVersion}`, db.ok ? 'ok' : 'bad'],
      ['Table', db.ok ? 'columns match' : 'drift', db.ok ? 'ok' : 'bad'],
      ['Rows written', String(db.rowsWritten), db.rowsWritten > 0 ? 'ok' : 'warn'],
      ['Log rows written', String(db.logRowsWritten === undefined ? 0 : db.logRowsWritten), db.logRowsWritten > 0 ? 'ok' : 'dim'],
      ['Note', db.note],
    ];
    if (db.logError !== null && db.logError !== undefined && db.logError !== '') {
      rows.push(['Log projection', db.logError, 'bad']);
    }
    const body = [pairList(rows)];
    if (!db.ok) {
      body.push(list(db.missing, 'bad'));
      body.push(block(`fix: ${db.migrate === null ? 'run `npm run db-init`' : db.migrate} — writes are disabled, the overlay still works`, 'bad'));
    } else if (db.logError !== null && db.logError !== undefined && db.logError !== '') {
      body.push(block('The game-log archive file is safe; the next boot backfill retries the projection from it.', 'warn'));
    }
    return card('Database', db.ok && (db.logError === null || db.logError === undefined) ? 'life' : 'danger', body);
  }

  function cardModels(models) {
    const age = models.ageMs === null ? 'no cache' : `${Math.round(models.ageMs / 86_400_000)} days`;
    const drawing = models.drawing === undefined ? { source: 'none', label: '' } : models.drawing;
    const files = models.files === undefined ? [] : models.files;
    const rows = [
      ['Cached hulls', String(models.cached.length)],
      ['Classes', models.cached.length === 0 ? '-' : models.cached.join(', '), 'dim'],
      ['Showing', models.current === null ? 'nothing yet' : models.current],
      /* The card says what it drew and from which file, because that is the only honest answer:
         a model that was never fetched is a blank card, and there is no stand-in to describe. */
      ['The wall draws', drawing.source === 'model' ? `the model of ${drawing.label}` : drawing.source === 'figure' ? `the figure of ${drawing.label}` : 'nothing'],
      ['From', files.length === 0 ? 'no model was ever fetched' : files.map((file) => `${file.cls} — ${file.capture}`).join('; '), 'dim'],
      ['Cache age', age],
    ];
    const body = [pairList(rows)];
    body.push(paragraph('Cache hull models: npm run models:fetch -- "Cutlass Black,Gladius" (or all), never while flying, then npm run models:import -- --all.'));
    if (files.length === 0) {
      body.push(paragraph('No model fetched yet — ship cards draw nothing.'));
    } else if (drawing.source === 'none') {
      body.push(paragraph('Nothing drawn for this frame. npm run models:check -- <capture> names the missing class.'));
    }
    if (models.cached.length > 0 && !models.cached.some((cls) => cls === 'pilot')) {
      body.push(paragraph('On foot needs the pilot figure: npm run models:import -- data/models/glb/pilot.glb PILOT.'));
    }
    return card('Ship model', drawing.source === 'none' ? 'warn' : 'quantum', body);
  }

  /* §7-13: the wall draws an attitude, so the console says what it is made of. Telemetry sends a
     heading and nothing else; pitch is ours, and roll does not exist. */
  function cardAttitude() {
    return card('Attitude', 'dim', [
      pairList([
        ['Heading', 'sent by the stream'],
        ['Pitch', 'derived from VSI and speed (not sent)', 'warn'],
        ['Roll', 'not in telemetry', 'bad'],
      ]),
    ]);
  }

  /* The shapes the console offers (§7-3). The server generates the slots for each name, so the
     preview here and the wall are the same code; the console only ever moves and assigns slots. */
  const PRESETS = [
    'row-10',
    'rows-2x5',
    'rows-5x2',
    'rows-10-tall-last',
    'band-top(n)',
    'band-right(m)',
    'band-bottom(n)',
    'band-left(m)',
    'L-top-right',
    'L-top-left',
    'L-bottom-right',
    'L-bottom-left',
    'grid-3x3',
    'custom',
  ];

  /** The shape a preset button asks the server for. The parametric names carry a letter in the
      button label, so the default thickness is what a click sends; the player drags the rest. */
  function presetRequest(name) {
    return name.replace('band-top(n)', 'band-top(6)')
      .replace('band-right(m)', 'band-right(4)')
      .replace('band-bottom(n)', 'band-bottom(6)')
      .replace('band-left(m)', 'band-left(4)');
  }

  /** Whether the current layout is the shape a preset button names, counting parametric ones. */
  function presetSelected(name, current) {
    if (typeof current !== 'string') return false;
    const now = current.toLowerCase();
    for (const family of ['band-top', 'band-right', 'band-bottom', 'band-left']) {
      if (name === `${family}(n)` || name === `${family}(m)`) {
        return new RegExp(`^${family}\\(\\d+\\)$`).test(now);
      }
    }
    return now === name.toLowerCase() || now === presetRequest(name).toLowerCase();
  }

  const ANCHORS = ['top-right', 'top-left', 'bottom-right', 'bottom-left'];

  /** A control the player can click. Handlers live in JS, so a button cannot be a `javascript:` URL. */
  function button(label, handler) {
    const box = document.createElement('button');
    box.textContent = label;
    box.setAttribute('data-action', label);
    box.addEventListener('click', function () {
      handler();
    });
    return box;
  }

  /** A labelled checkbox: the label is the click target and the handler receives its state. */
  function checkControl(label, checked, field, handler) {
    const box = document.createElement('label');
    box.className = 'console-check';
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.checked = checked;
    input.setAttribute('data-field', field);
    input.addEventListener('change', function () {
      handler(input.checked);
    });
    box.appendChild(input);
    const word = document.createElement('span');
    word.textContent = label;
    box.appendChild(word);
    return box;
  }

  /* A link that looks like the card's other compact action buttons. Used by the HOTAS reader
     card to open the stick reader page in a new tab without any script handler of its own. */
  function linkButton(label, address) {
    const link = document.createElement('a');
    link.className = 'console-link';
    link.href = address;
    link.target = '_blank';
    link.rel = 'noopener';
    link.textContent = label;
    return link;
  }

  /* The layout map: one cell per grid cell, painted from the same slots the wall was composed
     from, so the preview and the browser source agree because they read the same numbers. */
  function cardLayout(layout, grid, unplaced, coverage) {
    /* The dragged slot is skipped while the rest of the wall is painted, then drawn on top: that
       is what makes the target cell read `drag` when it is free and `bad` when something else
       already owns it, which is the answer to a collision without a separate warning. */
    const dragged = editor.drag === null ? null : editor.drag.slot;
    /* The number each cell carries is the picker's own numbering, read from the same order, so a
       panel's line and its box on the map agree because they are the same index. */
    const order = pickerOrder();
    const number = {};
    for (let i = 0; i < order.ordered.length; i += 1) number[order.ordered[i].id] = i + 1;
    const footMode = data.status !== null && data.status.mode === 'foot';
    const painted = {};
    const owner = {};
    for (const slot of layout.slots) {
      if (slot === dragged) continue;
      for (let col = slot.col; col < slot.col + slot.span[0]; col += 1) {
        for (let row = slot.row; row < slot.row + slot.span[1]; row += 1) {
          const ship = slot.variants.ship;
          const foot = slot.variants.foot;
          const key = `${col},${row}`;
          painted[key] = ship === foot ? 'painted' : 'ship';
          owner[key] = footMode ? foot : ship;
        }
      }
    }
    if (dragged !== null) {
      const right = dragged.col + dragged.span[0];
      const bottom = dragged.row + dragged.span[1];
      /* Held off the map, a placed square reads `drop` rather than `drag`: releasing here removes
         it, and the square stays clamped at the edge so the player can still see its shape. */
      const dropping = editor.drag.off === true;
      for (let col = dragged.col; col < right; col += 1) {
        for (let row = dragged.row; row < bottom; row += 1) {
          const key = `${col},${row}`;
          if (dropping) painted[key] = 'drop';
          else painted[key] = painted[key] === undefined ? 'drag' : 'bad';
          if (owner[key] === undefined) owner[key] = footMode ? dragged.variants.foot : dragged.variants.ship;
        }
      }
    }
    if (editor.flash) {
      for (const slot of layout.slots) {
        for (let col = slot.col; col < slot.col + slot.span[0]; col += 1) {
          for (let row = slot.row; row < slot.row + slot.span[1]; row += 1) painted[`${col},${row}`] = 'bad';
        }
      }
    }
    const map = document.createElement('div');
    map.className = 'console-map';
    /* The preview keeps the wall's own proportions, so a 27x15 grid reads as a wide band and a
       10x10 one as a square: the drag unit is the pitch between two cells of this very element. */
    map.style.aspectRatio = `${grid.cols} / ${grid.rows}`;
    map.style.gridTemplateColumns = `repeat(${grid.cols}, 1fr)`;
    for (let row = 0; row < grid.rows; row += 1) {
      for (let col = 0; col < grid.cols; col += 1) {
        const cell = document.createElement('i');
        const key = `${col},${row}`;
        const kind = painted[key];
        if (kind !== undefined) cell.setAttribute('data-kind', kind);
        const who = owner[key];
        /* The cell names its owner so a press on the wall grabs the square itself, the same way a
           press on a picker line grabs the panel: one identity, two surfaces. */
        if (who !== undefined && who !== '') cell.setAttribute('data-panel', who);
        /* The same name the highlighted row carries: the player sees which box on the wall a line
           is the box of, because both read the panel's own id. */
        if (who !== undefined && who === highlightId) cell.setAttribute('data-highlight', 'true');
        if (who !== undefined && number[who] !== undefined) {
          const tag = document.createElement('span');
          tag.textContent = String(number[who]);
          cell.appendChild(tag);
        }
        map.appendChild(cell);
      }
    }
    const allowed = coverage.allowed !== false;
    const areaTone = allowed ? (coverage.withinCap ? 'ok' : 'warn') : 'bad';
    const rows = [
      ['Preset', layout.preset],
      ['Anchor', layout.anchor || 'top-right'],
      ['Cell', `${layout.cell} px`, layout.cell >= 50 && layout.cell <= 120 ? undefined : 'bad'],
      ['Grid', `${grid.cols} x ${grid.rows} cells, gutters ${grid.gutterX} / ${grid.gutterY} px`],
      ['Painted', `${coverage.paintedPx.toLocaleString()} px² of 2,073,600`, areaTone],
      ['Coverage', `${(coverage.fraction * 100).toFixed(2)} %`, areaTone],
      ['Slots', layout.maxSlots === undefined ? String(layout.slots.length) : `${layout.slots.length} / ${layout.maxSlots}`, allowed ? 'ok' : 'bad'],
      ['Slot limit', layout.maxSlots === undefined ? 'auto — percentage cap governs' : 'explicit — percentage cap warns only', 'dim'],
      ['Editor', editor.drag === null ? 'drag a map square or a picker line' : editor.drag.off === true ? `dragging ${editor.drag.id} off — release removes` : `dragging ${editor.drag.id}`, editor.flash ? 'bad' : undefined],
      ['Undo', `${editor.undo.length} step(s)`, editor.undo.length > 0 ? 'ok' : 'dim'],
      ['Saved', data.saved.length === 0 ? 'none yet' : `${data.saved.length} wall(s): ${data.saved.join(', ')}`, data.saved.length > 0 ? 'ok' : 'dim'],
    ];
    const body = [pairList(rows), map];
    body.push(paragraph('Saved walls: data/layouts/<name>.json (gitignored, 0600). Add &layout=<name> to the overlay URL to pin one in OBS.'));
    if (unplaced.length > 0) body.push(listToned(unplaced.map((id) => [id, 'bad'])));
    /* §7-1: undo/redo and the parametric shapes live next to the map they act on, so the player
       never has to guess which control belongs to which wall. */
    const controls = document.createElement('div');
    controls.className = 'console-editor';
    controls.appendChild(button('undo', undoLayout));
    controls.appendChild(button('redo', redoLayout));
    /* §7-1 save-as: the name box and the two buttons that read it sit next to the map they act on,
       so a saved wall is a thing the player can name, keep and pull back without leaving the card. */
    controls.appendChild(saveBox());
    controls.appendChild(slotLimitBox(layout));
    for (const name of PRESETS) {
      const anchor = layout.anchor === undefined ? 'top-right' : layout.anchor;
      const request = presetRequest(name);
      const chosen = presetSelected(name, layout.preset);
      const control = button(name, function () {
        applyPreset(request, anchor);
      });
      control.setAttribute('aria-pressed', chosen ? 'true' : 'false');
      if (chosen) control.setAttribute('data-selected', 'true');
      controls.appendChild(control);
    }
    body.push(controls);
    return card('Layout', allowed ? 'nav' : 'danger', body, 'layout console-card-wide');
  }

  /* §7-1: the drag-and-drop editor. The console is the only place placement is decided, so the
     player can pull a panel out of the picker onto a cell, grab a square already on the wall to
     move it, send a placed square back to the picker by releasing it off the map, see it snap to
     the grid, and see a collision flash red rather than silently overlap.

     The editor never invents its own geometry: it edits the same `{cell, preset, anchor, slots}`
     document the server validates and the wall composes from, and it sends it back through
     `PUT /api/layout`. A drag that would cross the 10 % cap is refused by the server, which is
     why the cap cannot be evaded from the browser. */
  const editor = {
    layout: null,
    grid: null,
    panels: {},
    drag: null,
    undo: [],
    redo: [],
    flash: false,
    bound: '',
  };

  /* One panel at a time is read as the same thing in both cards, and it is a look rather than a
     document edit: pressing a Used row names the panel, and `cardLayout` stamps that name on the
     boxes it owns. Both cards are built from this one value, so a row and its box cannot
     disagree about which panel is highlighted, and nothing here is ever sent anywhere. */
  let highlightId = '';

  /** Name the panel the picker row and the map boxes pair on. Callers repaint both cards. */
  function highlightPanel(id) {
    highlightId = id;
  }

  /** Drop the pairing. Callers repaint both cards. */
  function clearHighlight() {
    highlightId = '';
  }

  /* While a drag is held, a pale shadow of the panel being dragged rides the cursor, so the
     player sees what a release would put down while the pointer is still travelling between the
     columns. It is `position: fixed` at the pointer's own viewport coordinates and takes no hit
     test, so it never answers for what is under the pointer and never changes a card's box. */
  let dragGhost = null;

  function showDragGhost(id) {
    if (dragGhost !== null) return;
    const panel = editor.panels[id];
    const ghost = document.createElement('div');
    ghost.className = 'console-drag-ghost';
    ghost.setAttribute('data-panel', id);
    const label = document.createElement('span');
    label.textContent = panel === undefined ? id : `${panelName(panel)} ${panel.span.join('x')}`;
    ghost.appendChild(label);
    document.body.appendChild(ghost);
    dragGhost = ghost;
  }

  function moveDragGhost(clientX, clientY) {
    if (dragGhost === null) return;
    dragGhost.style.left = `${Math.round(clientX)}px`;
    dragGhost.style.top = `${Math.round(clientY)}px`;
  }

  function hideDragGhost() {
    if (dragGhost === null) return;
    dragGhost.parentNode.removeChild(dragGhost);
    dragGhost = null;
  }

  /** A press that travelled less than this is a click on the same spot, not a drag. */
  const CLICK_TRAVEL_PX = 8;

  /** The panel a card under the pointer names, walking up from whatever element was grabbed. */
  function panelFromCard(target) {
    let node = target;
    while (node !== null) {
      const id = node.getAttribute === undefined ? null : node.getAttribute('data-panel');
      if (id !== null && id !== undefined) return id;
      node = node.parentNode;
    }
    return null;
  }

  /** Where a panel sits now, or `null` when it is not on the wall. */
  function slotOf(id) {
    if (editor.layout === null) return null;
    for (const slot of editor.layout.slots) {
      if (slot.variants.ship === id || slot.variants.foot === id) return slot;
    }
    return null;
  }

  /* The map is the drag surface. Its own box defines the unit — one CSS px per grid cell — so the
     drag is measured in cells rather than in screen pixels, which is what makes it snap.
     The card is rebuilt on every repaint, so the geometry is re-measured whenever the map in the
     document is not the one measured last time; otherwise a drag after a refresh lands where the
     old map used to be. */
  let mapBox = null;
  let unit = 1;
  let mapElement = null;

  /** Re-measure the map when the document replaced it, the page scrolled, or the pair resized. */
  function measureMap() {
    const current = document.querySelector('.console-map');
    if (current === null || current.firstChild === null) {
      mapElement = null;
      mapBox = null;
      unit = 1;
      return false;
    }
    const box = current.firstChild.getBoundingClientRect();
    if (box.width === 0) {
      mapElement = null;
      mapBox = null;
      unit = 1;
      return false;
    }
    const next = current.firstChild.nextSibling;
    const nextUnit = next === null ? box.width : Math.max(1, next.getBoundingClientRect().left - box.left);
    /* The box is in viewport coordinates and the unit is a rendered width: both move when the
       page scrolls or the window resizes, so neither can be cached across a drag. */
    mapElement = current;
    mapBox = { left: box.left, top: box.top };
    unit = nextUnit;
    return true;
  }

  /** The cell under a pointer, in grid coordinates. */
  function cellAt(clientX, clientY) {
    if (editor.grid === null || !measureMap()) return null;
    const col = Math.floor((clientX - mapBox.left) / unit);
    const row = Math.floor((clientY - mapBox.top) / unit);
    if (col < 0 || row < 0 || col >= editor.grid.cols || row >= editor.grid.rows) return null;
    return { col: col, row: row };
  }

  /** Does a slot overlap another slot's cells? This is what the red flash answers. */
  function collides(slot, id) {
    for (const other of editor.layout.slots) {
      if (other.variants.ship !== id || other.variants.foot !== id) {
        for (let col = slot.col; col < slot.col + slot.span[0]; col += 1) {
          for (let row = slot.row; row < slot.row + slot.span[1]; row += 1) {
            if (col >= other.col && col < other.col + other.span[0] && row >= other.row && row < other.row + other.span[1]) return true;
          }
        }
      }
    }
    return false;
  }

  /** Which surface a pointer target belongs to: a picker column or the map. */
  function zoneFromTarget(target) {
    let node = target;
    while (node !== null && node !== undefined) {
      if (node.getAttribute !== undefined) {
        const zone = node.getAttribute('data-zone');
        if (zone === 'available' || zone === 'used') return zone;
        if (node.classList !== undefined && node.classList.contains('console-map')) return 'map';
      }
      node = node.parentNode;
    }
    return null;
  }

  /** Which panel column is under the pointer, if any. */
  function dropZoneAt(clientX, clientY) {
    const columns = document.querySelectorAll('.picker-col');
    for (let i = 0; i < columns.length; i += 1) {
      const col = columns[i];
      const box = col.getBoundingClientRect();
      if (box.width <= 0 || box.height <= 0) continue;
      if (clientX >= box.left && clientX <= box.right && clientY >= box.top && clientY <= box.bottom) {
        return col.getAttribute('data-zone');
      }
    }
    return null;
  }

  /** Mark the column the drag is over so the add/remove target is visible before release. */
  function paintDropZones(drag) {
    const columns = document.querySelectorAll('.picker-col');
    for (let i = 0; i < columns.length; i += 1) {
      const col = columns[i];
      const zone = col.getAttribute('data-zone');
      let mark = null;
      if (drag !== null && drag.zone === zone) {
        if (zone === 'used' && drag.fromZone === 'available') mark = 'add';
        else if (zone === 'available' && drag.placed === true && drag.fromZone !== 'available') mark = 'remove';
      }
      if (mark === null) col.removeAttribute('data-drop');
      else col.setAttribute('data-drop', mark);
    }
  }

  /* A sticks panel adopts the layout's current scale footprint when the editor adds it; a split
     axis panel adopts the role's horizontal/vertical radio (2x1 or 1x2); every other panel keeps
     the catalogue's own span. */
  function panelSpan(panel) {
    if (panel.id === 'sticks' || panel.id === 'sticks_2') {
      const layout = editor.layout === null ? data.layout : editor.layout;
      const scale = layout !== null && layout !== undefined && layout.hotasScale !== undefined ? layout.hotasScale : 100;
      const side = Math.ceil((2 * scale) / 100);
      return [side, side];
    }
    const role = AXIS_PANEL_ROLE_BY_ID[panel.id];
    if (role !== undefined) {
      const map = currentFieldMapping();
      const entry = map === null || map === undefined ? null : map[role];
      return entry !== null && entry !== undefined && entry.orient === 'v' ? [1, 2] : [2, 1];
    }
    if (/^buttons(?:_\d+)?$/.test(panel.id)) return [3, 2];
    return panel.span.slice();
  }

  /** Keep a slot's top-left on the grid so a pointer at the edge cannot hang it off the frame. */
  function clampCell(col, row, span) {
    return {
      col: Math.max(0, Math.min(editor.grid.cols - span[0], col)),
      row: Math.max(0, Math.min(editor.grid.rows - span[1], row)),
    };
  }

  /** Remove a preview slot from the document (used while an Available drag leaves the map). */
  function dropSlotObject(slot) {
    const index = editor.layout.slots.indexOf(slot);
    if (index >= 0) editor.layout.slots.splice(index, 1);
  }

  /* Start dragging: the panel's own slot follows the pointer, or a new slot appears under it.
     The pointer may start on an Available row (no slot yet), a Used row (its slot exists), or a
     painted map cell (also a placed slot). Where it started decides what releasing means: a map
     square released off the map still removes, a Used row released on Available removes, and an
     Available row released on Used is added at the centre spiral. */
  function beginDrag(id, clientX, clientY, fromZone) {
    const panel = editor.panels[id];
    if (panel === undefined || editor.layout === null) return;
    const existing = slotOf(id);
    const at = cellAt(clientX, clientY);
    const origin = fromZone === 'available' || fromZone === 'used' || fromZone === 'map'
      ? fromZone
      : existing !== null ? 'used' : 'available';
    const wantedSpan = panelSpan(panel);
    let slot = null;
    if (existing !== null) {
      slot = { col: existing.col, row: existing.row, span: existing.span.slice(), variants: { ship: existing.variants.ship, foot: existing.variants.foot } };
    } else if (at !== null) {
      const spot = clampCell(at.col, at.row, wantedSpan);
      slot = { col: spot.col, row: spot.row, span: wantedSpan.slice(), variants: { ship: id, foot: id } };
    }
    editor.drag = {
      id: id,
      from: JSON.stringify(editor.layout),
      slot: slot,
      placed: existing !== null,
      off: false,
      /* The slot follows the pointer by the whole-cell offset from where the drag started, never by
         a per-move rounding: rounding each move loses a fraction of a cell every move, and that
         drift is what made the panel land two cells away from the pointer. */
      origin: { x: clientX, y: clientY },
      anchor: slot === null ? null : { col: slot.col, row: slot.row },
      fromZone: origin,
      zone: null,
      overMap: at !== null,
      enteredMap: origin === 'map',
      /* Where the press started, kept apart from `origin` because `moveDrag` moves the origin when
         the pointer enters the map: the press is what decides whether this was a click or a drag.
         `wasHighlighted` remembers the look the player had already made, so a second click on a
         row that is already paired clears it instead of re-lighting it. */
      press: { x: clientX, y: clientY },
      moved: false,
      wasHighlighted: false,
    };
    if (slot !== null) {
      const index = editor.layout.slots.indexOf(existing);
      if (index >= 0) editor.layout.slots[index] = slot;
      else editor.layout.slots.push(slot);
    }
    showDragGhost(id);
  }

  /** Move the dragged slot by whole cells only — snapping is the rounding, not a style rule. */
  function moveDrag(clientX, clientY) {
    const drag = editor.drag;
    if (drag === null || editor.grid === null) return false;
    drag.zone = dropZoneAt(clientX, clientY);
    const at = cellAt(clientX, clientY);
    drag.overMap = at !== null;
    const slot = drag.slot;

    /* Available rows have no slot until the pointer reaches the map; over Used they wait for the
       release to ask for the centre spiral instead of a pointer cell. */
    if (drag.fromZone === 'available') {
      if (drag.zone === 'used') {
        if (slot === null) {
          drag.off = false;
          return false;
        }
        dropSlotObject(slot);
        drag.slot = null;
        drag.anchor = null;
        drag.off = false;
        return true;
      }
      if (at === null) {
        if (slot === null) {
          drag.off = false;
          return false;
        }
        dropSlotObject(slot);
        drag.slot = null;
        drag.anchor = null;
        drag.off = false;
        return true;
      }
      if (slot === null) {
        const panel = editor.panels[drag.id];
        const span = panelSpan(panel);
        const spot = clampCell(at.col, at.row, span);
        const next = { col: spot.col, row: spot.row, span: span.slice(), variants: { ship: drag.id, foot: drag.id } };
        drag.slot = next;
        drag.anchor = { col: spot.col, row: spot.row };
        drag.origin = { x: clientX, y: clientY };
        editor.layout.slots.push(next);
        return true;
      }
      const dx = Math.round((clientX - drag.origin.x) / unit);
      const dy = Math.round((clientY - drag.origin.y) / unit);
      const spot = clampCell(drag.anchor.col + dx, drag.anchor.row + dy, slot.span);
      if (spot.col === slot.col && spot.row === slot.row) return false;
      slot.col = spot.col;
      slot.row = spot.row;
      return true;
    }

    if (slot === null) return false;
    /* A Used-row drag over Available is heading for removal, like a map square released off the
       grid; the map paints the square pale red while it is there. */
    if (drag.zone === 'available') {
      const changed = drag.off !== true;
      drag.off = true;
      return changed;
    }
    /* A panel released back over Used stays a Used panel: the release aborts the drag rather than
       asking the server for a move the player did not place on the map. */
    if (drag.zone === 'used') {
      const changed = drag.off !== false;
      drag.off = false;
      return changed;
    }
    if (at !== null) {
      /* Coming from a list, the first cell under the pointer becomes the slot's new home; coming
         from a map cell, the grab keeps its whole-cell offset. */
      if (drag.fromZone !== 'map' && drag.enteredMap !== true) {
        const spot = clampCell(at.col, at.row, slot.span);
        drag.enteredMap = true;
        drag.anchor = { col: spot.col, row: spot.row };
        drag.origin = { x: clientX, y: clientY };
        drag.off = false;
        if (slot.col === spot.col && slot.row === spot.row) return false;
        slot.col = spot.col;
        slot.row = spot.row;
        return true;
      }
      const offChanged = drag.off !== false;
      drag.off = false;
      const dx = Math.round((clientX - drag.origin.x) / unit);
      const dy = Math.round((clientY - drag.origin.y) / unit);
      const spot = clampCell(drag.anchor.col + dx, drag.anchor.row + dy, slot.span);
      const moved = spot.col !== slot.col || spot.row !== slot.row;
      slot.col = spot.col;
      slot.row = spot.row;
      return moved || offChanged;
    }
    /* A map square off the grid is heading for removal: clamp it at the edge so the shape stays
       visible and paint it `drop`; `off` is what the release reads. A Used-row drag that leaves
       the map without reaching Available is a cancel, not a removal. */
    if (drag.fromZone !== 'map') {
      const changed = drag.off !== false;
      drag.off = false;
      return changed;
    }
    const offChanged = drag.off !== true;
    drag.off = true;
    const dx = Math.round((clientX - drag.origin.x) / unit);
    const dy = Math.round((clientY - drag.origin.y) / unit);
    const spot = clampCell(drag.anchor.col + dx, drag.anchor.row + dy, slot.span);
    const moved = spot.col !== slot.col || spot.row !== slot.row;
    slot.col = spot.col;
    slot.row = spot.row;
    return moved || offChanged;
  }

  /** Let go: the slot stays where it snapped, and the server gets the whole document. */
  async function commitDrag() {
    if (editor.drag === null) return;
    const before = editor.drag.from;
    /* Released without ever reaching the map: nothing was placed, so nothing is saved. */
    if (editor.drag.slot === null) {
      editor.drag = null;
      paintDropZones(null);
      paintEditorCards();
      return;
    }
    /* Pressed and released in the same place: no edit, so the preset name is not rewritten. */
    if (JSON.stringify(editor.layout) === before) {
      editor.drag = null;
      paintDropZones(null);
      paintEditorCards();
      return;
    }
    /* A wall the player moved a square on is no longer the shape its preset names, so the document
       says `custom` rather than keeping a shape name the slots no longer match. Undo carries the
       whole document, so the old name comes back with the old slots. */
    editor.layout.preset = 'custom';
    const after = JSON.stringify(editor.layout);
    editor.drag = null;
    paintDropZones(null);
    if (await saveLayout(after, before)) {
      editor.undo.push(before);
      editor.redo = [];
    }
  }

  /** Let go over a collision: put the slot back and flash, rather than overlap the wall. */
  function cancelDrag() {
    if (editor.drag === null) return;
    editor.layout = JSON.parse(editor.drag.from);
    editor.flash = true;
    editor.drag = null;
    paintDropZones(null);
  }

  /** Drop a drag with no edit at all: restore the document exactly as it was before the grab. */
  function abortDrag() {
    if (editor.drag === null) return;
    editor.layout = JSON.parse(editor.drag.from);
    editor.drag = null;
    paintDropZones(null);
  }

  /* One removal, two ways in: releasing a grab off the map, and pressing the `remove` word that
     appears beside a highlighted row. Both are the same document edit — the panel's slot is
     dropped, every other slot stays, and the server judges the result — so neither path owns its
     own idea of what removing means. A panel that is not on the wall changes nothing, including
     the preset name, rather than rewriting a shape the player never touched. */
  async function removePanelFrom(before, id) {
    const panel = editor.panels[id];
    const label = panel === undefined ? id : panelName(panel);
    editor.layout = JSON.parse(before);
    const kept = [];
    for (const slot of editor.layout.slots) {
      if (slot.variants.ship === id || slot.variants.foot === id) continue;
      kept.push(slot);
    }
    if (kept.length === editor.layout.slots.length) return false;
    editor.layout.slots = kept;
    editor.layout.preset = 'custom';
    const after = JSON.stringify(editor.layout);
    if (await saveLayout(after, before)) {
      editor.undo.push(before);
      editor.redo = [];
      /* The pairing goes away with the panel: a highlight is a look at a box, and a panel that
         came back to Available has no box. Nothing is cleared when the server refuses the edit. */
      if (highlightId === id) highlightId = '';
      noteAction(`Removed ${label} from the wall — it is back under Available. Undo puts it back.`, 'ok');
      renderActions();
      return true;
    }
    return false;
  }

  async function removeDrag() {
    if (editor.drag === null) return;
    const before = editor.drag.from;
    const id = editor.drag.id;
    editor.drag = null;
    paintDropZones(null);
    void await removePanelFrom(before, id);
  }

  /** Clockwise spiral of top-left anchors around the centre of the grid; the first free one wins. */
  function spiralSpot(grid, slots, span) {
    const occupied = {};
    for (const slot of slots) {
      for (let col = slot.col; col < slot.col + slot.span[0]; col += 1) {
        for (let row = slot.row; row < slot.row + slot.span[1]; row += 1) {
          occupied[`${col},${row}`] = true;
        }
      }
    }
    function fits(col, row) {
      if (col < 0 || row < 0 || col + span[0] > grid.cols || row + span[1] > grid.rows) return false;
      for (let c = col; c < col + span[0]; c += 1) {
        for (let r = row; r < row + span[1]; r += 1) {
          if (occupied[`${c},${r}`] === true) return false;
        }
      }
      return true;
    }
    const baseCol = Math.floor((grid.cols - span[0]) / 2);
    const baseRow = Math.floor((grid.rows - span[1]) / 2);
    if (fits(baseCol, baseRow)) return { col: baseCol, row: baseRow };
    /* Screen coordinates: right, down, left, up is clockwise around the centre. */
    const dirs = [[1, 0], [0, 1], [-1, 0], [0, -1]];
    let x = 0;
    let y = 0;
    let dir = 0;
    let length = 1;
    const reach = Math.max(grid.cols, grid.rows) + 2;
    while (length <= reach) {
      for (let leg = 0; leg < 2; leg += 1) {
        for (let step = 0; step < length; step += 1) {
          x += dirs[dir][0];
          y += dirs[dir][1];
          if (fits(baseCol + x, baseRow + y)) return { col: baseCol + x, row: baseRow + y };
        }
        dir = (dir + 1) % 4;
      }
      length += 1;
    }
    return null;
  }

  /* An Available row dropped on the Used column is added at the screen centre, then spirals
     clockwise around it until a span-sized free rectangle is found. The document still goes
     through the same validated PUT as a map drag, so the area cap and slot limit judge it. */
  async function addAtSpiral() {
    if (editor.drag === null) return;
    const drag = editor.drag;
    const before = drag.from;
    const id = drag.id;
    editor.drag = null;
    paintDropZones(null);
    editor.layout = JSON.parse(before);
    const panel = editor.panels[id];
    if (panel === undefined || editor.grid === null) {
      paintEditorCards();
      return;
    }
    const span = panelSpan(panel);
    const spot = spiralSpot(editor.grid, editor.layout.slots, span);
    if (spot === null) {
      editor.flash = true;
      noteAction(`No free cell left on the ${editor.grid.cols}x${editor.grid.rows} grid for ${panelName(panel)}.`, 'bad');
      paintEditorCards();
      renderActions();
      return;
    }
    editor.layout.slots.push({ col: spot.col, row: spot.row, span: span.slice(), variants: { ship: id, foot: id } });
    editor.layout.preset = 'custom';
    const after = JSON.stringify(editor.layout);
    if (await saveLayout(after, before)) {
      editor.undo.push(before);
      editor.redo = [];
      noteAction(`Added ${panelName(panel)} at the centre spiral — cell (${spot.col}, ${spot.row}).`, 'ok');
      renderActions();
    }
  }

  /* Send the whole document and let the server decide. `before` is what the map falls back to when
     the server says no, so a refused drag never leaves the console showing a wall the game is not
     drawing; the reason is printed because the cap and the collision are different rules and the
     player needs to know which one they crossed. */
  /* The notes the actions block carries: the last few refusals and socket failures, so the player
     can see what the last click did. `renderActions` prints them; a successful save clears them. */
  const actionNotes = [];

  function noteAction(text, tone) {
    actionNotes.push({ text: text, tone: tone });
    while (actionNotes.length > 3) actionNotes.shift();
  }

  /* Put an accepted document into the editor, so the map shows the wall the server just drew
     rather than the one the player asked for. */
  function adopt(answer) {
    editor.layout = answer.layout;
    editor.grid = answer.grid;
    data.layout = answer.layout;
    data.grid = answer.grid;
    editor.bound = JSON.stringify(answer.layout);
    editor.flash = false;
    if (answer.coverage !== null && answer.coverage !== undefined) data.status.coverage = answer.coverage;
    /* Keep the Stick inputs card's HOTAS slider in step with the layout now on the wall — a
       loaded wall carries its own scale, and undo can put an older one back — without rebuilding
       the card (and its framed reader) on every edit. */
    const hotasSlider = document.querySelector('input[data-range="hotas-scale"]');
    if (hotasSlider !== null) {
      const scale = answer.layout !== null && answer.layout !== undefined && answer.layout.hotasScale !== undefined ? answer.layout.hotasScale : 100;
      hotasSlider.value = String(scale);
      const out = document.querySelector('output[data-range-value="hotas-scale"]');
      if (out !== null) {
        const side = Math.ceil((2 * scale) / 100);
        out.textContent = `${scale} % · reserves ${side}×${side} cells`;
      }
    }
    actionNotes.length = 0;
  }

  /* §7-1 save-as: a look the player built gets a name and a file under `data/layouts/`, so a wall
     can be kept across sessions and pulled back by name. The server writes the file and checks the
     name where the name becomes a path; this only sends what the map already shows. The save and
     load buttons open a small dialog for the name and the optional colours-and-style checkmark, so
     the name is not lost when the card rebuilds after an edit. */
  let lastWallName = '';
  let wallDialog = null;

  function closeWallDialog() {
    if (wallDialog === null) return;
    wallDialog.remove();
    wallDialog = null;
  }

  function openWallDialog(mode) {
    closeWallDialog();
    const backdrop = document.createElement('div');
    backdrop.className = 'console-dialog';
    backdrop.setAttribute('data-dialog', mode);
    backdrop.setAttribute('role', 'dialog');
    backdrop.setAttribute('aria-modal', 'true');
    const box = document.createElement('div');
    box.className = 'console-dialog-box';
    const heading = document.createElement('h3');
    heading.textContent = mode === 'save' ? 'Save layout' : 'Load layout';
    const intro = paragraph(
      mode === 'save'
        ? 'Name this wall. Tick the box to store the current wall colours and Look (corner radius, edge width, accent strength) in its JSON as well as its layout.'
        : 'Name a saved wall to load. Tick the box to restore the colours and Look stored in its JSON, when the file has them.',
    );
    const row = document.createElement('div');
    row.className = 'console-dialog-row';
    const field = document.createElement('input');
    field.setAttribute('type', 'text');
    field.setAttribute('maxlength', '64');
    field.setAttribute('data-field', 'wall-name');
    field.placeholder = 'wall name';
    field.value = lastWallName;
    field.setAttribute('list', 'wall-name-choices');
    const list = document.createElement('datalist');
    list.setAttribute('id', 'wall-name-choices');
    for (const name of data.saved) {
      const option = document.createElement('option');
      option.value = name;
      list.appendChild(option);
    }
    /* A visible list of the saved names: the datalist above is only a browser dropdown, so the
       player could not see what was saved until they typed. Pressing a name fills the box, ready
       to save over or load; the name does not submit on its own. */
    const savedBox = document.createElement('div');
    savedBox.className = 'console-dialog-saved';
    savedBox.setAttribute('data-saved-walls', mode);
    const savedHeading = document.createElement('div');
    savedHeading.className = 'console-dialog-saved-heading';
    savedHeading.textContent = data.saved.length === 0
      ? 'No saved walls yet.'
      : 'Saved walls — click a name to fill the box:';
    savedBox.appendChild(savedHeading);
    const picks = [];
    const markSavedChoice = function () {
      const wanted = field.value.trim();
      for (const pick of picks) {
        pick.node.setAttribute('aria-pressed', pick.name === wanted ? 'true' : 'false');
      }
    };
    if (data.saved.length > 0) {
      const savedList = document.createElement('ul');
      savedList.className = 'console-dialog-saved-list';
      for (const name of data.saved) {
        const item = document.createElement('li');
        const pick = button(name, function () {
          field.value = name;
          lastWallName = name;
          markSavedChoice();
          field.focus();
          field.setSelectionRange(name.length, name.length);
        });
        pick.setAttribute('type', 'button');
        pick.setAttribute('data-saved-name', name);
        pick.setAttribute('aria-pressed', 'false');
        picks.push({name: name, node: pick});
        item.appendChild(pick);
        savedList.appendChild(item);
      }
      savedBox.appendChild(savedList);
    }
    markSavedChoice();
    field.addEventListener('input', markSavedChoice);
    const checkLabel = document.createElement('label');
    checkLabel.className = 'console-dialog-check';
    const check = document.createElement('input');
    check.setAttribute('type', 'checkbox');
    check.setAttribute('data-field', 'wall-style');
    check.checked = true;
    const checkWord = document.createElement('span');
    checkWord.textContent = 'Include colours and style (wall colours + Look)';
    checkLabel.appendChild(check);
    checkLabel.appendChild(checkWord);
    row.appendChild(field);
    row.appendChild(checkLabel);
    const actionsRow = document.createElement('div');
    actionsRow.className = 'console-dialog-actions';
    const submit = button(mode === 'save' ? 'save layout' : 'load layout', function () {
      const name = field.value.trim();
      lastWallName = name;
      const includeStyle = check.checked;
      closeWallDialog();
      if (mode === 'save') void saveNamed(name, includeStyle);
      else void loadNamed(name, includeStyle);
    });
    actionsRow.appendChild(submit);
    actionsRow.appendChild(button('cancel', closeWallDialog));
    box.appendChild(heading);
    box.appendChild(intro);
    box.appendChild(row);
    box.appendChild(list);
    box.appendChild(savedBox);
    box.appendChild(actionsRow);
    backdrop.appendChild(box);
    backdrop.addEventListener('click', function (event) {
      if (event.target === backdrop) closeWallDialog();
    });
    field.addEventListener('keydown', function (event) {
      if (event.key === 'Enter') {
        event.preventDefault();
        submit.click();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        closeWallDialog();
      }
    });
    check.addEventListener('keydown', function (event) {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeWallDialog();
      }
    });
    document.body.appendChild(backdrop);
    wallDialog = backdrop;
    field.focus();
    field.select();
  }

  function saveBox() {
    const box = document.createElement('div');
    box.className = 'console-save';
    box.appendChild(button('save', function () { openWallDialog('save'); }));
    box.appendChild(button('load', function () { openWallDialog('load'); }));
    return box;
  }

  /* The user's own wall capacity. With no explicit limit the 10 % area cap governs; setting a
     number makes the slot count the rule, and the coverage percentage stays as a warning. */
  function slotLimitBox(layout) {
    const box = document.createElement('div');
    box.className = 'console-save';
    const field = document.createElement('input');
    field.setAttribute('type', 'number');
    field.setAttribute('min', '1');
    field.setAttribute('max', '1000');
    field.setAttribute('data-field', 'slot-limit');
    field.placeholder = 'slot limit';
    if (layout.maxSlots !== undefined) field.value = String(layout.maxSlots);
    box.appendChild(field);
    box.appendChild(button('set limit', async function () {
      const raw = field.value.trim();
      if (raw === '') {
        noteAction('Type the maximum number of slots, or press auto limit to return to the percentage cap.', 'warn');
        renderActions();
        return;
      }
      const limit = Number(raw);
      if (!Number.isInteger(limit) || limit < 1 || limit > 1000) {
        noteAction('The slot limit must be a whole number from 1 to 1000.', 'bad');
        renderActions();
        return;
      }
      await applySlotLimit(limit, true);
    }));
    box.appendChild(button('auto limit', async function () {
      await applySlotLimit(undefined, false);
    }));
    return box;
  }

  async function applySlotLimit(limit, hasLimit) {
    if (editor.layout === null) return;
    const before = JSON.stringify(editor.layout);
    const next = JSON.parse(before);
    if (hasLimit) next.maxSlots = limit;
    else delete next.maxSlots;
    if (await saveLayout(JSON.stringify(next), before)) {
      editor.undo.push(before);
      editor.redo = [];
    }
  }

  async function saveNamed(name, includeStyle) {
    if (editor.layout === null) {
      noteAction('Nothing to save yet: the wall has not loaded.', 'warn');
      renderActions();
      return;
    }
    if (name === '') {
      noteAction('Type a name in the dialog, then press save layout.', 'warn');
      renderActions();
      return;
    }
    const styleQuery = includeStyle ? '&appearance=1' : '';
    const response = await fetch(apiPath(`layout/save?name=${encodeURIComponent(name)}${styleQuery}`), {
      method: 'PUT',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify(editor.layout),
    });
    let answer = null;
    try {
      answer = await response.json();
    } catch {
      answer = null;
    }
    if (answer !== null && answer.ok === true) {
      if (answer.names !== null && answer.names !== undefined) data.saved = answer.names;
      const file = answer.file !== undefined ? answer.file : `data/layouts/${answer.name}.json`;
      const styled = answer.style === true;
      /* The saved wall's address carries the overlay token, and this note is plain text the page
         prints sharp — so it points at the rows that hold the address instead of naming it. */
      noteAction(`Saved ${answer.name} to ${file}${styled ? ' with its colours and style' : ''} — its address is a blurred row on the OBS card, and pressing that row's field copies it.`, 'ok');
      renderActions();
      if (data.links !== null) swapCard('links');
      paintEditorCards();
      return;
    }
    const reason = answer !== null && answer.error !== undefined ? String(answer.error) : `http ${response.status}`;
    noteAction(`The wall was not saved: ${reason}`, 'bad');
    renderActions();
  }

  /* A saved wall is loaded through the same validation as a drag, so a file from an older patch —
     one that names a panel the catalogue no longer has, or one that no longer fits the cap — is
     refused here rather than half-drawn. When the dialog's colours/style box is ticked and the file
     carries them, the server applies those too and this page re-reads the colour and Look cards. */
  async function loadNamed(name, includeStyle) {
    if (name === '') {
      noteAction('Type the name of a saved wall in the dialog, then press load layout.', 'warn');
      renderActions();
      return;
    }
    const styleQuery = includeStyle ? '&appearance=1' : '';
    const response = await fetch(apiPath(`layout/load?name=${encodeURIComponent(name)}${styleQuery}`), {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
    });
    let answer = null;
    try {
      answer = await response.json();
    } catch {
      answer = null;
    }
    if (answer !== null && answer.ok === true) {
      adopt(answer);
      const appearance = answer.appearance !== undefined && answer.appearance !== null ? answer.appearance : null;
      const applied = appearance !== null && appearance.applied === true;
      const hasStyle = appearance !== null && appearance.hasStyle === true;
      if (applied) {
        await refreshStatus();
        const themePayload = await grab('theme');
        if (themePayload !== null) data.theme = themePayload;
        const lookPayload = await grab('look');
        if (lookPayload !== null) data.look = lookPayload;
      }
      const warning = includeStyle && !hasStyle;
      noteAction(
        applied
          ? `Loaded ${name} with its saved colours and style — the wall and cards now use that profile.`
          : warning
            ? `Loaded ${name} — the file has no saved colours or style, so the layout alone was loaded.`
            : `Loaded ${name} — the wall that file describes is on the frame now.`,
        warning ? 'warn' : 'ok',
      );
      renderActions();
      if (applied) paint(['theme', 'look', 'links']);
      paint(EDIT_CARDS);
      paintEditorCards();
      return;
    }
    const reason = answer !== null && answer.error !== undefined ? String(answer.error) : `http ${response.status}`;
    noteAction(`That wall could not be loaded: ${reason}`, 'bad');
    renderActions();
  }

  async function saveLayout(text, before) {
    const response = await fetch(apiPath('layout'), {
      method: 'PUT',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: text,
    });
    let answer = null;
    try {
      answer = await response.json();
    } catch {
      answer = null;
    }
    if (answer !== null && answer.ok === true) {
      adopt(answer);
      paint(EDIT_CARDS);
      paintEditorCards();
      return true;
    }
    if (before !== null) editor.layout = JSON.parse(before);
    editor.flash = true;
    noteAction(`The layout was refused: ${answer === null ? `http ${response.status}` : answer.error}. Nothing changed on the wall.`, 'bad');
    paint(EDIT_CARDS);
    paintEditorCards();
    return false;
  }

  function undoLayout() {
    if (editor.undo.length === 0 || editor.layout === null) return;
    const current = JSON.stringify(editor.layout);
    const previous = editor.undo[editor.undo.length - 1];
    editor.redo.push(current);
    editor.undo.pop();
    editor.layout = JSON.parse(previous);
    saveLayout(previous, current);
  }

  function redoLayout() {
    if (editor.redo.length === 0 || editor.layout === null) return;
    const current = JSON.stringify(editor.layout);
    const next = editor.redo[editor.redo.length - 1];
    editor.redo.pop();
    editor.undo.push(current);
    editor.layout = JSON.parse(next);
    saveLayout(next, current);
  }

  /* Pull a shape from the server: the slots come from the same generator the wall uses. The shape
     is then sent back through `PUT /api/layout` rather than kept in this page, because a layout
     only the console knows about is overwritten by the next `/api/state` — that is the "I picked a
     shape and it snapped back to the default L" the player saw. The server is the only owner. */
  async function applyPreset(name, anchor) {
    if (editor.layout === null) return;
    const before = JSON.stringify(editor.layout);
    const cell = editor.layout.cell;
    const answer = await fetch(apiPath(`layout/preset?name=${encodeURIComponent(name)}&anchor=${encodeURIComponent(anchor)}&cell=${encodeURIComponent(String(cell))}`));
    if (!answer.ok) {
      noteAction(`The preset ${name} was refused: http ${answer.status}. The wall still shows the layout that was saved before.`, 'bad');
      paint(EDIT_CARDS);
      paintEditorCards();
      return;
    }
    const body = await answer.json();
    if (body.ok !== true) {
      noteAction(`The preset ${name} was refused: ${body.error}. The wall still shows the layout that was saved before.`, 'bad');
      paint(EDIT_CARDS);
      paintEditorCards();
      return;
    }
    if (editor.layout !== null && editor.layout.maxSlots !== undefined) body.layout.maxSlots = editor.layout.maxSlots;
    if (await saveLayout(JSON.stringify(body.layout), before)) {
      editor.undo.push(before);
      editor.redo = [];
    }
  }

  /* The editor adopts the server's document whenever it changes, but never while a drag is in
     flight: a refresh that arrived mid-drag must not drop the slot the player is holding. */
  function syncEditor() {
    if (data.layout === null || data.grid === null) return;
    if (editor.drag !== null) return;
    const incoming = JSON.stringify(data.layout);
    if (editor.bound === incoming) return;
    editor.layout = data.layout;
    editor.grid = data.grid;
    editor.bound = incoming;
    editor.panels = {};
    for (const panel of data.panels) editor.panels[panel.id] = panel;
  }

  /* The picker's order, and the numbers it prints, are one decision shared with the map: the
     panels already on the wall come first, in the order they were placed, then everything else in
     catalogue order. A panel's line number is the number painted in the box it owns on the map,
     which is what lets the player find a panel in 140 lines by looking at the wall. */
  function pickerOrder() {
    const doc = editor.layout === null ? data.layout : editor.layout;
    const byId = {};
    for (const panel of data.panels) byId[panel.id] = panel;
    const ordered = [];
    const placed = {};
    if (doc !== null) {
      for (const slot of doc.slots) {
        /* A panel dragged out of Available into the map has a preview slot in the document until
           the drop is committed; it must stay in the Available column while the pointer holds
           it, or the row would jump columns under the pointer and back again on a cancel. */
        if (editor.drag !== null && editor.drag.placed !== true && slot === editor.drag.slot) continue;
        const ids = [slot.variants.ship, slot.variants.foot];
        for (const id of ids) {
          if (placed[id] !== undefined || byId[id] === undefined) continue;
          placed[id] = true;
          ordered.push(byId[id]);
        }
      }
    }
    for (const panel of data.panels) {
      if (placed[panel.id] !== undefined) continue;
      ordered.push(panel);
    }
    return { ordered: ordered, placed: placed };
  }

  /* The picker's filters: each narrows the two columns below it without touching the catalogue or
     the layout, so clearing one brings every row back. The state lives beside the card rather than
     in the DOM so a refresh rebuilds the card with the player's filter still applied. */
  const filterState = { name: '', size: '', group: '', kind: '' };
  const GROUP_ORDER = ['flight', 'nav', 'ship', 'power', 'annunciators', 'weapons', 'location', 'vitals', 'env', 'helmet', 'meta', 'player'];
  const KIND_ORDER = ['Scalar', 'Ratio01', 'Bool', 'Enum', 'Gauge', 'Count', 'derived'];
  const pickerScroll = { available: 0, used: 0 };
  let pickerView = null;

  /** Carry each column's own scroll offset across a rebuild, like `carryScroll` does for a card. */
  function restorePickerScroll() {
    for (const zone of ['available', 'used']) {
      const host = document.querySelector(`.console-pair .picker-col[data-zone="${zone}"] .picker-list-host`);
      if (host !== null) host.scrollTop = pickerScroll[zone];
    }
  }

  /** The field's own name, falling back to the id when an older server has no label. */
  function panelName(panel) {
    return panel.label !== undefined && panel.label !== null && panel.label !== '' ? String(panel.label) : panel.id;
  }

  /** The formatter kind the catalogue declares; a derived panel says so instead of inventing one. */
  function panelType(panel) {
    if (panel.kind !== null && panel.kind !== undefined && panel.kind !== '') return String(panel.kind);
    return panel.derived === true ? 'derived' : 'unknown';
  }

  /** Whether a panel passes every active filter: name/id text, exact span, group and kind. */
  function matchesFilters(panel) {
    const name = filterState.name.trim().toLowerCase();
    if (name !== '' && `${panelName(panel)} ${panel.id}`.toLowerCase().indexOf(name) < 0) return false;
    if (filterState.size !== '' && panel.span.join('x') !== filterState.size) return false;
    if (filterState.group !== '' && panel.group !== filterState.group) return false;
    if (filterState.kind !== '' && panelType(panel) !== filterState.kind) return false;
    return true;
  }

  /** The distinct values a panel field carries, in first-seen order. */
  function uniquePanelValues(panels, pick) {
    const values = [];
    for (const panel of panels) {
      const value = pick(panel);
      if (values.indexOf(value) < 0) values.push(value);
    }
    return values;
  }

  /** Put known vocabulary in its reading order, unknown values after it. */
  function sortByVocabulary(values, order) {
    return values.slice().sort(function (a, b) {
      const ia = order.indexOf(a);
      const ib = order.indexOf(b);
      if (ia >= 0 && ib >= 0) return ia - ib;
      if (ia >= 0) return -1;
      if (ib >= 0) return 1;
      return a.localeCompare(b);
    });
  }

  /* One row per panel: the readable name first, then the size, the telemetry group and the data
     kind, each in its own span so the stylesheet can give the four pieces different weight and
     colour. The row carries `data-panel` so a pointer grab finds it by identity (§7-1), while
     `title` keeps the field id and proto path available without filling the list with them. */
  function pickerList(panels, number, missing, showNumber) {
    const list = document.createElement('ul');
    list.className = 'picker-list';
    for (const panel of panels) {
      const li = document.createElement('li');
      li.className = 'picker-item';
      li.setAttribute('data-panel', panel.id);
      li.setAttribute('data-group', panel.group);
      const kindText = panelType(panel);
      li.setAttribute('data-kind', kindText);
      if (missing[panel.id]) li.setAttribute('data-tone', 'warn');
      const details = [panel.id];
      if (panel.path) details.push(panel.path);
      if (panel.extract) details.push(panel.extract);
      if (panel.unit) details.push(`unit ${panel.unit}`);
      if (panel.threshold) details.push(thresholdText(panel.threshold));
      li.setAttribute('title', details.join(' · '));

      const name = document.createElement('span');
      name.className = 'panel-name';
      name.textContent = panelName(panel);
      const span = document.createElement('span');
      span.className = 'panel-span';
      span.textContent = panel.span.join('x');
      const group = document.createElement('span');
      group.className = 'panel-group';
      group.setAttribute('data-group', panel.group);
      group.textContent = panel.group;
      const kind = document.createElement('span');
      kind.className = 'panel-kind';
      kind.setAttribute('data-kind', kindText);
      kind.textContent = kindText;

      li.appendChild(name);
      li.appendChild(span);
      li.appendChild(group);
      li.appendChild(kind);
      if (showNumber === true && number[panel.id] !== undefined) {
        const index = document.createElement('span');
        index.className = 'panel-index';
        index.textContent = `#${number[panel.id]}`;
        li.appendChild(index);
      }
      /* The paired row: a press on this row also pressed the map, so the same id is painted on the
         panel's boxes in the Layout card. The word beside it is the same removal the player would
         get by dragging the row back to Available, reached by a press instead of a drag — and it
         only appears here, because a panel that is not on the wall has nothing to remove. */
      if (showNumber === true && highlightId === panel.id) {
        li.setAttribute('data-highlight', 'true');
        const kill = document.createElement('span');
        kill.className = 'picker-remove';
        kill.setAttribute('data-panel', panel.id);
        kill.textContent = 'remove';
        li.appendChild(kill);
      }
      list.appendChild(li);
    }
    return list;
  }

  /** Empty a column's list host and draw the panels that survived the filters. */
  function fillPickerHost(host, panels, number, missing, showNumber, total) {
    while (host.firstChild !== null) host.removeChild(host.firstChild);
    if (panels.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'picker-empty';
      empty.textContent = total === 0 ? 'none yet' : 'no panels match these filters';
      host.appendChild(empty);
      return;
    }
    host.appendChild(pickerList(panels, number, missing, showNumber));
  }

  /** Repaint the two columns in place, keeping the filter controls and their focus untouched. */
  function renderPickerLists(resetScroll) {
    if (pickerView === null) return;
    const view = pickerView;
    const availableTop = view.availableHost.scrollTop;
    const usedTop = view.usedHost.scrollTop;
    const availableShown = view.availablePanels.filter(matchesFilters);
    const usedShown = view.usedPanels.filter(matchesFilters);
    fillPickerHost(view.availableHost, availableShown, {}, view.missing, false, view.availablePanels.length);
    fillPickerHost(view.usedHost, usedShown, view.number, view.missing, true, view.usedPanels.length);
    view.availableHost.scrollTop = resetScroll === true ? 0 : availableTop;
    view.usedHost.scrollTop = resetScroll === true ? 0 : usedTop;
    if (resetScroll === true) {
      pickerScroll.available = 0;
      pickerScroll.used = 0;
    } else {
      pickerScroll.available = view.availableHost.scrollTop;
      pickerScroll.used = view.usedHost.scrollTop;
    }
    view.availableCount.textContent = `${availableShown.length} / ${view.availablePanels.length}`;
    view.usedCount.textContent = `${usedShown.length} / ${view.usedPanels.length}`;
  }

  /** The filter bar above the two columns: a text box and three exact-match pickers. */
  function pickerFilters(sizes, groups, kinds) {
    const bar = document.createElement('div');
    bar.className = 'picker-filters';

    const nameLabel = document.createElement('label');
    nameLabel.className = 'picker-filter';
    nameLabel.setAttribute('data-filter', 'name');
    const nameCaption = document.createElement('span');
    nameCaption.className = 'picker-filter-label';
    nameCaption.textContent = 'name';
    const search = document.createElement('input');
    search.setAttribute('type', 'search');
    search.setAttribute('data-filter', 'name');
    search.placeholder = 'name or id';
    search.value = filterState.name;
    search.addEventListener('input', function () {
      filterState.name = search.value;
      renderPickerLists(true);
    });
    nameLabel.appendChild(nameCaption);
    nameLabel.appendChild(search);
    bar.appendChild(nameLabel);

    const selects = {};
    function addSelect(field, caption, values) {
      const label = document.createElement('label');
      label.className = 'picker-filter';
      label.setAttribute('data-filter', field);
      const cap = document.createElement('span');
      cap.className = 'picker-filter-label';
      cap.textContent = caption;
      const select = document.createElement('select');
      select.setAttribute('data-filter', field);
      const all = document.createElement('option');
      all.value = '';
      all.textContent = 'all';
      select.appendChild(all);
      for (const value of values) {
        const option = document.createElement('option');
        option.value = value;
        option.textContent = value;
        select.appendChild(option);
      }
      select.value = filterState[field];
      select.addEventListener('change', function () {
        filterState[field] = select.value;
        renderPickerLists(true);
      });
      selects[field] = select;
      label.appendChild(cap);
      label.appendChild(select);
      bar.appendChild(label);
    }
    addSelect('size', 'size', sizes);
    addSelect('group', 'telemetry', groups);
    addSelect('kind', 'type', kinds);

    const clear = document.createElement('button');
    clear.type = 'button';
    clear.className = 'picker-clear';
    clear.textContent = 'clear';
    clear.addEventListener('click', function () {
      filterState.name = '';
      filterState.size = '';
      filterState.group = '';
      filterState.kind = '';
      search.value = '';
      for (const field of Object.keys(selects)) selects[field].value = '';
      renderPickerLists(true);
    });
    bar.appendChild(clear);
    return bar;
  }

  /** A column of the panel list: a header with its visible/total count, a drop hint and a host. */
  function pickerColumn(zone, title, hint) {
    const col = document.createElement('div');
    col.className = 'picker-col';
    col.setAttribute('data-zone', zone);
    const head = document.createElement('p');
    head.className = 'picker-col-head';
    const name = document.createElement('span');
    name.className = 'picker-col-title';
    name.textContent = title;
    const count = document.createElement('span');
    count.className = 'picker-col-count';
    count.textContent = '0';
    head.appendChild(name);
    head.appendChild(count);
    const note = document.createElement('p');
    note.className = 'picker-col-hint';
    note.textContent = hint;
    const host = document.createElement('div');
    host.className = 'picker-list-host';
    host.addEventListener('scroll', function () {
      pickerScroll[zone] = host.scrollTop;
    });
    col.appendChild(head);
    col.appendChild(note);
    col.appendChild(host);
    return { col: col, count: count, host: host };
  }

  /* The panel picker (§7-4), now split into the two answers a player needs at once: available
     panels on the left and the ones on the wall on the right. Each row names the panel, its span,
     its telemetry group and its data kind; dragging across between columns adds or removes it, and
     the map beside it stays a second drop target so the old drag-to-cell path still works. */
  function cardPicker(noData) {
    const missing = {};
    for (const id of noData) missing[id] = true;
    const order = pickerOrder();
    const usedPanels = [];
    const availablePanels = [];
    for (const panel of order.ordered) {
      if (order.placed[panel.id] !== undefined) usedPanels.push(panel);
      else availablePanels.push(panel);
    }
    /* The numbers are the boxes on the map: the placed panels lead `ordered`, so the used column
       takes 1..N and the map's own numbering stays in step with it. */
    const number = {};
    for (let i = 0; i < usedPanels.length; i += 1) number[usedPanels[i].id] = i + 1;

    const sizes = uniquePanelValues(data.panels, function (panel) { return panel.span.join('x'); });
    sizes.sort(function (a, b) {
      const aw = Number(a.split('x')[0]);
      const ah = Number(a.split('x')[1]);
      const bw = Number(b.split('x')[0]);
      const bh = Number(b.split('x')[1]);
      return aw * ah - bw * bh || aw - bw || ah - bh;
    });
    const groups = sortByVocabulary(uniquePanelValues(data.panels, function (panel) { return panel.group; }), GROUP_ORDER);
    const kinds = sortByVocabulary(uniquePanelValues(data.panels, panelType), KIND_ORDER);
    /* A filter whose value vanished from a refreshed catalogue resets rather than hiding the list. */
    if (filterState.size !== '' && sizes.indexOf(filterState.size) < 0) filterState.size = '';
    if (filterState.group !== '' && groups.indexOf(filterState.group) < 0) filterState.group = '';
    if (filterState.kind !== '' && kinds.indexOf(filterState.kind) < 0) filterState.kind = '';

    const available = pickerColumn('available', 'Available', 'drag to Used to add it to the wall');
    const used = pickerColumn('used', 'Used', 'drag to Available or off the map to remove it');
    const columns = document.createElement('div');
    columns.className = 'picker-columns';
    columns.appendChild(available.col);
    columns.appendChild(used.col);

    pickerView = {
      availablePanels: availablePanels,
      usedPanels: usedPanels,
      number: number,
      missing: missing,
      availableHost: available.host,
      usedHost: used.host,
      availableCount: available.count,
      usedCount: used.count,
    };
    const body = [pickerFilters(sizes, groups, kinds), columns];
    renderPickerLists();
    return card('Panels', 'nav', body, 'picker');
  }

  /* A threshold rule read back the way the catalogue wrote it, so the console shows the same
     numbers the formatter trips on rather than a paraphrase. */
  function thresholdText(threshold) {
    const sides = [];
    if (threshold.low !== null && threshold.low !== undefined) {
      sides.push(`low ${JSON.stringify(threshold.low)}`);
    }
    if (threshold.high !== null && threshold.high !== undefined) {
      sides.push(`high ${JSON.stringify(threshold.high)}`);
    }
    return sides.join(' ');
  }

  /* Trends (§14.4): a sparkline per field, same glow vocabulary as the wall, plus min/max/avg/last.
     The points come from the DB's own bucketing, so the chart is the archive's numbers. */
  const SVG_NS = 'http://www.w3.org/2000/svg';

  function sparkline(points) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 100 40');
    svg.setAttribute('preserveAspectRatio', 'none');
    if (points.length === 0) return svg;
    let min = points[0].value;
    let max = points[0].value;
    for (const point of points) {
      if (point.value < min) min = point.value;
      if (point.value > max) max = point.value;
    }
    const span = max - min || 1;
    const step = points.length === 1 ? 0 : 100 / (points.length - 1);
    const d = [];
    for (let i = 0; i < points.length; i += 1) {
      const x = i * step;
      const y = 38 - ((points[i].value - min) / span) * 36;
      d.push(`${x.toFixed(2)} ${y.toFixed(2)}`);
    }
    const line = document.createElementNS(SVG_NS, 'polyline');
    line.setAttribute('points', d.join(' '));
    svg.appendChild(line);
    const last = document.createElementNS(SVG_NS, 'circle');
    last.setAttribute('cx', '100');
    last.setAttribute('cy', String(38 - ((points[points.length - 1].value - min) / span) * 36));
    last.setAttribute('r', '2');
    svg.appendChild(last);
    return svg;
  }

  function cardTrends(series) {
    if (series.length === 0) {
      return card('Trends', 'dim', [block('no trend rows yet — the DB has nothing to bucket', 'dim')]);
    }
    const body = [];
    for (const entry of series) {
      const box = document.createElement('div');
      box.className = 'console-card';
      const heading = document.createElement('h4');
      heading.textContent = entry.label;
      box.appendChild(heading);
      box.appendChild(sparkline(entry.points));
      const stats = document.createElement('p');
      stats.textContent = `min ${entry.min} / max ${entry.max} / avg ${entry.avg} / last ${entry.last} / ${entry.samples} samples`;
      box.appendChild(stats);
      body.push(box);
    }
    return card('Trends', 'nav', body);
  }

  /* Session summary (§14.4): recent runs, newest first, straight from the `session` table. */
  function cardSessions(sessions, summary) {
    const body = [];
    if (sessions.length === 0) {
      body.push(block('no closed sessions yet — a session is one connected run', 'dim'));
    }
    for (const session of sessions.slice(0, 8)) {
      const parts = [
        new Date(session.startedAt).toLocaleString(),
        `${Math.round(session.durationS)} s`,
        `${(session.distanceM / 1000).toFixed(1)} km`,
        `${session.qtJumps} QT jumps`,
        `${session.deaths} deaths`,
        session.shipName === null ? '-' : session.shipName,
      ];
      body.push(listToned([[parts.join('  ')]]));
    }
    if (summary !== null) {
      body.push(pairList([
        ['Distance', `${(summary.distanceM / 1000).toFixed(1)} km`],
        ['Credits gained', summary.creditsDelta === null ? '-' : String(summary.creditsDelta)],
        ['Time in quantum travel', `${Math.round(summary.qtSeconds)} s`],
        ['Deaths', String(summary.deaths)],
        ['Top speed', summary.maxSpeedKmh === null ? '-' : `${Math.round(summary.maxSpeedKmh)} km/h`],
        ['Peak G', summary.maxG === null ? '-' : String(Math.round(summary.maxG * 10) / 10)],
      ]));
    }
    return card('Sessions', 'nav', body);
  }

  /* The links the player pastes into OBS. The token is in the URL because that is the only way a
     browser source can authenticate, and it is printed here and never anywhere else. A URL is
     longer than a card, so the box wraps and scrolls instead of clipping the tail, and because a
     wrapped URL cannot be selected reliably each one also has a button that copies it and says
     which one it copied. */
  function layoutOverlayUrl(name, links) {
    const base = links === undefined || links === null ? (data.links === null ? '' : data.links.overlay) : links.overlay;
    return `${base}${base.includes('?') ? '&' : '?'}layout=${encodeURIComponent(name)}`;
  }

  /* The console's copy of the stick reader. An iframe of the `/hotas` page rather than a second
     drawing of the same thing: one page, one poll, one language, and the player sees the same
     shapes the standalone page shows. It is same-origin and the route needs no token, so the
     frame asks for nothing this page does not already have. `demo=1` is the page's own fallback —
     a device this browser can see replaces the synthetic card — and `embed=1` asks the page for
     its compact look, because the axis readouts belong to a person standing at a page, not to a
     card. The frame is built once: a page that is already loaded never re-asks the browser for a
     controller plugged in afterwards, so the card says what a reload would do. */
  /* The mapping the framed reader should use. The player's own words: "the axis under my thumb
     is not the one the page says it is". Typing here changes the address the card frames, so the
     console never draws a second copy of the sticks that could disagree with the page it frames —
     one mapping, two views. */
  const buttonsField = document.createElement('textarea');
  buttonsField.setAttribute('data-field', 'button-items');
  buttonsField.setAttribute('rows', '6');
  buttonsField.placeholder = 'b5=fire+left stick, one per line';

  /* The mapping, one row per control — joyviz's Joysticks dialog in this page's language. A
     player's sentence is about ONE control ("my throttle is the lever on the base, not the
     quadrant"), and one long line of commas asks them to count roles to find the word for it,
     so each control gets its own box and the card builds the query the pages read. The box holds
     exactly what the box is next to: `2/7` is the second device's axis 7, `b4` its button 4,
     `-` or nothing keeps the default, and `+rev` / `+end` after it say which way the control
     points and where its zero is. Nothing is stored: the typed values become the address the
     framed reader and the copied wall both carry, which is the same truth as the free-text
     boxes this replaces — the card only makes it countable. */
  const controlHost = document.createElement('div');
  controlHost.setAttribute('class', 'control-rows');
  const controlFields = [];

  /* Extra stick pairs the role table cannot know about — a hat the driver reports as two axes, a
     second device's slider. One pair per line, two numbers each, the same numbers the rows above
     take; the shared table parses it so the framed page and the wall draw the same pair. */
  const stickField = document.createElement('textarea');
  stickField.setAttribute('rows', '3');
  stickField.setAttribute('data-field', 'stick-pairs');
  stickField.placeholder = '4,5 or 2/6,2/7 — one pair per line';

  /* The auto layout picks one panel per physical flight device for a two-device HOTAS (device 1
     throttle, device 2 stick), and keeps a gamepad's left/right layout available as its own
     option. A persistent select like the other typed controls. */
  const padLayoutRow = document.createElement('div');
  padLayoutRow.setAttribute('class', 'pad-layout-row');
  const padLayoutLabel = document.createElement('span');
  padLayoutLabel.setAttribute('class', 'pad-layout-label');
  padLayoutLabel.textContent = 'Stick layout';
  const padModeField = document.createElement('select');
  padModeField.setAttribute('data-field', 'pad-layout');
  for (const choice of [
    ['auto', 'auto — detect HOTAS / flight devices / gamepad'],
    ['hotas', 'HOTAS — one stick panel per flight device'],
    ['gamepad', 'gamepad — left/right sticks of one gamepad'],
  ]) {
    const option = document.createElement('option');
    option.value = choice[0];
    option.textContent = choice[1];
    padModeField.appendChild(option);
  }
  padModeField.addEventListener('change', function () {
    lastTyped = null;
    syncStickStyleControls();
    paintTypedCards();
  });
  padLayoutRow.appendChild(padLayoutLabel);
  padLayoutRow.appendChild(padModeField);

  /* The two stick panels' wall titles and visibility. Their placeholders are filled with the
     device names the browser reports, so an empty box means "keep the device name". */
  const stickLabelsHost = document.createElement('div');
  stickLabelsHost.setAttribute('class', 'stick-label-rows');
  const stickNameFields = [];
  const stickHideFields = [];
  for (let stickAt = 0; stickAt < 2; stickAt += 1) {
    const row = document.createElement('div');
    row.setAttribute('class', 'stick-label-row');
    const nameTag = document.createElement('span');
    nameTag.setAttribute('class', 'stick-label-name');
    nameTag.textContent = 'Stick inputs ' + (stickAt + 1);
    const nameField = document.createElement('input');
    nameField.setAttribute('type', 'text');
    nameField.setAttribute('maxlength', '48');
    nameField.setAttribute('data-field', 'stick-name');
    nameField.setAttribute('data-stick-index', String(stickAt + 1));
    nameField.placeholder = 'STICKS ' + (stickAt + 1);
    const hideLabel = document.createElement('label');
    hideLabel.setAttribute('class', 'stick-choice');
    const hideField = document.createElement('input');
    hideField.setAttribute('type', 'checkbox');
    hideField.setAttribute('data-field', 'stick-hide');
    hideField.setAttribute('data-stick-index', String(stickAt + 1));
    const hideWords = document.createElement('span');
    hideWords.textContent = 'hide';
    hideLabel.appendChild(hideField);
    hideLabel.appendChild(hideWords);
    hideField.addEventListener('change', function () {
      lastTyped = null;
      paintTypedCards();
    });
    row.appendChild(nameTag);
    row.appendChild(nameField);
    row.appendChild(hideLabel);
    stickLabelsHost.appendChild(row);
    stickNameFields.push(nameField);
    stickHideFields.push(hideField);
  }

  (function () {
    const shared = window.TelemetryOverlayAxisMap;
    if (typeof shared === 'undefined') {
      return;
    }
    for (const entry of shared.roles) {
      const field = document.createElement('input');
      field.setAttribute('type', 'text');
      field.setAttribute('maxlength', '24');
      field.setAttribute('data-field', 'map-role');
      field.setAttribute('data-role', entry.role);
      /* The placeholder is the control's own default, so the box reads as "this control is
         answered by" rather than as a blank the player has to guess the meaning of. */
      field.placeholder = (entry.kind === 'button' ? 'b' : '') + entry.axis;
      const row = document.createElement('div');
      row.setAttribute('class', 'control-row');
      const label = document.createElement('span');
      label.setAttribute('class', 'control-role');
      label.textContent = entry.name + ' · ' + entry.role;
      row.appendChild(label);
      row.appendChild(field);
      controlHost.appendChild(row);
      controlFields.push({ role: entry.role, field: field });
    }
    const stickRow = document.createElement('div');
    stickRow.setAttribute('class', 'control-row');
    const stickLabel = document.createElement('span');
    stickLabel.setAttribute('class', 'control-role');
    stickLabel.textContent = 'Another stick · one pair per line';
    stickRow.appendChild(stickLabel);
    stickRow.appendChild(stickField);
    controlHost.appendChild(stickRow);
  })();

  /* The typed boxes, back as the one query every reader parses. The card shows one row per
     control because a player's sentence is about one control, but what the pages read is one
     `map=` list — so the card assembles that list from the boxes rather than keeping a second,
     friendlier form of the same mapping. A blank box is a control nobody moved, which is what
     leaves it out of the list: the default comes from the table, and an address that only
     mentions the controls the player moved is the shortest honest description of the change. */
  function typedMap() {
    const parts = [];
    for (const control of controlFields) {
      const value = control.field.value.trim();
      /* A box left at its placeholder or cleared says nothing, and a `-` is the shape the older
         positional field used; all three mean "keep the default". */
      if (value === '' || value === '-' || value === control.field.placeholder) continue;
      parts.push(control.role + '=' + value);
    }
    return parts.join(',');
  }

  /* Extra stick pairs, one per line, joined the way the shared table parses them. The lines are
     echoed rather than rewritten, so the address carries the numbers the player typed. */
  function typedPairs() {
    const parts = [];
    for (const line of stickField.value.split('\n')) {
      if (line.trim() !== '') parts.push(line.trim());
    }
    return parts.join('+');
  }

  function padModeValue() {
    return padModeField.value === 'hotas' || padModeField.value === 'gamepad' ? padModeField.value : 'auto';
  }

  /* Read the current role fields back as a mapping, so the split-stick controls and the picker's
     panel spans speak the same `?map=` words every reader parses. */
  function currentFieldMapping() {
    const shared = window.TelemetryOverlayAxisMap;
    if (typeof shared === 'undefined') return null;
    return shared.mappingFor('', typedMap(), '');
  }

  function controlFieldFor(role) {
    for (const control of controlFields) {
      if (control.role === role) return control.field;
    }
    return null;
  }

  /* Change one role's modifiers (split, orientation, reverse, +end) and write the canonical value
     back into that role's own box. That keeps the boxes, the framed reader and the copied wall
     address one truth: the checkboxes do not maintain a second mapping. */
  function writeRoleModifiers(role, changes) {
    const shared = window.TelemetryOverlayAxisMap;
    const map = currentFieldMapping();
    const field = controlFieldFor(role);
    if (typeof shared === 'undefined' || map === null || map === undefined || field === null) return;
    const current = map[role];
    if (current === undefined) return;
    const next = Object.assign({}, current, changes);
    field.value = shared.roleFieldText(next);
  }

  /* Split x/y controls beside each stick graph: a radio pair (combined, the default, or split) and,
     when split, per-axis horizontal/vertical, reverse and from-one-end controls. The controls are
     persistent DOM nodes so the 300 ms typed rebuild does not lose what the player just pressed. */
  const stickStyleHost = document.createElement('div');
  stickStyleHost.setAttribute('class', 'stick-style-rows');
  const stickStyleRows = [];

  function afterMappingFieldChange() {
    lastTyped = null;
    syncStickStyleControls();
    paintTypedCards();
  }

  async function resizeAxisPanelSlots(role, orient) {
    const panelId = ROLE_AXIS_PANEL[role];
    if (panelId === undefined) return true;
    const layout = editor.layout === null ? data.layout : editor.layout;
    if (layout === null || layout === undefined || editor.grid === null) return true;
    const before = JSON.stringify(layout);
    const next = JSON.parse(before);
    const span = orient === 'v' ? [1, 2] : [2, 1];
    let changed = false;
    for (const slot of next.slots) {
      if (slot.variants.ship !== panelId && slot.variants.foot !== panelId) continue;
      if (slot.span[0] === span[0] && slot.span[1] === span[1]) continue;
      slot.span = span.slice();
      changed = true;
    }
    if (!changed) return true;
    next.preset = 'custom';
    editor.layout = next;
    return await saveLayout(JSON.stringify(next), before);
  }

  (function () {
    const shared = window.TelemetryOverlayAxisMap;
    if (typeof shared === 'undefined' || !Array.isArray(shared.stickPairs)) return;
    for (const pair of shared.stickPairs) {
      const row = document.createElement('div');
      row.setAttribute('class', 'stick-style-row');
      row.setAttribute('data-stick', pair.horizontal);
      const title = document.createElement('span');
      title.setAttribute('class', 'stick-style-name');
      title.textContent = pair.name + ' · ' + pair.horizontal + ' / ' + pair.vertical;
      row.appendChild(title);

      const mode = document.createElement('div');
      mode.setAttribute('class', 'stick-mode');
      const group = 'stick-mode-' + pair.horizontal;
      const makeMode = function (value, text) {
        const label = document.createElement('label');
        label.setAttribute('class', 'stick-choice');
        const input = document.createElement('input');
        input.setAttribute('type', 'radio');
        input.setAttribute('name', group);
        input.setAttribute('value', value);
        input.setAttribute('data-field', 'stick-mode');
        const words = document.createElement('span');
        words.textContent = text;
        label.appendChild(input);
        label.appendChild(words);
        mode.appendChild(label);
        return input;
      };
      const combinedRadio = makeMode('combined', 'combined x/y');
      const splitRadio = makeMode('split', 'split x/y');
      row.appendChild(mode);

      const details = document.createElement('div');
      details.setAttribute('class', 'stick-split-details');
      const axisControls = [];
      for (const role of [pair.horizontal, pair.vertical]) {
        const axisBlock = document.createElement('div');
        axisBlock.setAttribute('class', 'split-axis-controls');
        axisBlock.setAttribute('data-role', role);
        const heading = document.createElement('span');
        heading.setAttribute('class', 'split-axis-name');
        axisBlock.appendChild(heading);
        const orientGroup = 'axis-orient-' + pair.horizontal + '-' + role;
        const orientWrap = document.createElement('div');
        orientWrap.setAttribute('class', 'stick-mode');
        const makeOrient = function (value, text) {
          const label = document.createElement('label');
          label.setAttribute('class', 'stick-choice');
          const input = document.createElement('input');
          input.setAttribute('type', 'radio');
          input.setAttribute('name', orientGroup);
          input.setAttribute('value', value);
          input.setAttribute('data-field', 'axis-orient');
          const words = document.createElement('span');
          words.textContent = text;
          label.appendChild(input);
          label.appendChild(words);
          orientWrap.appendChild(label);
          return input;
        };
        const horizontalRadio = makeOrient('h', 'horizontal');
        const verticalRadio = makeOrient('v', 'vertical');
        axisBlock.appendChild(orientWrap);
        const makeCheck = function (field, text) {
          const label = document.createElement('label');
          label.setAttribute('class', 'stick-choice');
          const input = document.createElement('input');
          input.setAttribute('type', 'checkbox');
          input.setAttribute('data-field', field);
          const words = document.createElement('span');
          words.textContent = text;
          label.appendChild(input);
          label.appendChild(words);
          axisBlock.appendChild(label);
          return input;
        };
        const reverseCheck = makeCheck('axis-reverse', 'reverse (+rev)');
        const endCheck = makeCheck('axis-end', 'from one end (+end)');
        details.appendChild(axisBlock);
        const axis = { role: role, heading: heading, horizontal: horizontalRadio, vertical: verticalRadio, reverse: reverseCheck, end: endCheck };
        axisControls.push(axis);
        horizontalRadio.addEventListener('change', function () {
          if (!horizontalRadio.checked) return;
          const field = controlFieldFor(role);
          const previousField = field === null ? '' : field.value;
          writeRoleModifiers(role, { orient: 'h' });
          afterMappingFieldChange();
          void resizeAxisPanelSlots(role, 'h').then(function (ok) {
            if (!ok && field !== null) {
              field.value = previousField;
              afterMappingFieldChange();
            }
          });
        });
        verticalRadio.addEventListener('change', function () {
          if (!verticalRadio.checked) return;
          const field = controlFieldFor(role);
          const previousField = field === null ? '' : field.value;
          writeRoleModifiers(role, { orient: 'v' });
          afterMappingFieldChange();
          void resizeAxisPanelSlots(role, 'v').then(function (ok) {
            if (!ok && field !== null) {
              field.value = previousField;
              afterMappingFieldChange();
            }
          });
        });
        reverseCheck.addEventListener('change', function () {
          writeRoleModifiers(role, { invert: reverseCheck.checked });
          afterMappingFieldChange();
        });
        endCheck.addEventListener('change', function () {
          writeRoleModifiers(role, { zero: endCheck.checked ? 'end' : 'mid' });
          afterMappingFieldChange();
        });
      }
      row.appendChild(details);
      combinedRadio.addEventListener('change', function () {
        if (!combinedRadio.checked) return;
        writeRoleModifiers(pair.horizontal, { split: false });
        writeRoleModifiers(pair.vertical, { split: false });
        afterMappingFieldChange();
      });
      splitRadio.addEventListener('change', function () {
        if (!splitRadio.checked) return;
        writeRoleModifiers(pair.horizontal, { split: true });
        writeRoleModifiers(pair.vertical, { split: true });
        afterMappingFieldChange();
      });
      stickStyleHost.appendChild(row);
      stickStyleRows.push({ pair: pair, combined: combinedRadio, split: splitRadio, details: details, axes: axisControls });
    }
  })();

  /** Keep the split-stick controls in step with the role boxes, whether the player pressed the
      controls or typed `+split`, `+rev`, `+end` or `+h`/`+v` by hand. */
  function syncStickStyleControls() {
    const shared = window.TelemetryOverlayAxisMap;
    const map = shared === undefined ? currentFieldMapping() : shared.mappingFor('', typedMap(), '', browserPads(), padModeValue());
    if (map === null || map === undefined) return;
    for (const row of stickStyleRows) {
      const horizontal = map[row.pair.horizontal];
      const vertical = map[row.pair.vertical];
      const split = horizontal.split === true || vertical.split === true;
      row.combined.checked = !split;
      row.split.checked = split;
      row.details.hidden = !split;
      for (const axis of row.axes) {
        const mapped = map[axis.role];
        const at = (mapped.device === 0 ? '' : (mapped.device + 1) + '/') + 'axis ' + mapped.axis;
        axis.heading.textContent = axis.role + ' · ' + mapped.name + ' · ' + at;
        axis.horizontal.checked = mapped.orient !== 'v';
        axis.vertical.checked = mapped.orient === 'v';
        axis.reverse.checked = mapped.invert === true;
        axis.end.checked = mapped.zero === 'end';
      }
    }
  }

  /* ---- the button list: one row per physical button, with its free-typed action and a pin ----
     The textarea stays the canonical `b8=target next friendly` list in the wall's address; the
     visible rows are a friendlier face on it. Typing edits a pinned row's label, and pressing pin
     adds or removes that line. Labels may be up to 24 letters now that the pinned panel is 3x2. */
  function readButtonItems() {
    const shared = window.TelemetryOverlayAxisMap;
    if (typeof shared === 'undefined') return [];
    return shared.parseButtonItems(buttonsField.value);
  }

  function rawButtonRowId(device, index) {
    return 'raw:' + device + ':' + index;
  }

  function buttonItemRowId(item) {
    if (item.role !== undefined) return 'role:' + item.role;
    return rawButtonRowId(Number(item.device === undefined ? 0 : item.device), Number(item.index));
  }

  function buttonItemLine(item) {
    const key = item.role !== undefined
      ? item.role
      : (item.device !== undefined && Number(item.device) > 0 ? (Number(item.device) + 1) + '/' : '') + 'b' + item.index;
    let value = item.label;
    if (item.grip !== undefined && item.grip !== 'other') value += '+' + item.grip;
    return key + '=' + value;
  }

  function writeButtonItems(items) {
    buttonsField.value = items.map(buttonItemLine).join('\n');
  }

  const buttonRowsHost = document.createElement('div');
  buttonRowsHost.setAttribute('class', 'button-rows');
  const buttonRowCache = new Map();
  let buttonRowsSignature = '';

  function ensurePinPanel(itemIndex) {
    if (itemIndex < 0 || itemIndex >= PIN_PANEL_IDS.length) {
      noteAction(`Only the first ${PIN_PANEL_IDS.length} pinned buttons have a panel; remove one to pin another.`, 'warn');
      renderActions();
      return;
    }
    const panelId = PIN_PANEL_IDS[itemIndex];
    const panel = editor.panels[panelId] !== undefined ? editor.panels[panelId] : data.panels.filter(function (candidate) { return candidate.id === panelId; })[0];
    if (panel === undefined || editor.layout === null || editor.grid === null) return;
    const before = JSON.stringify(editor.layout);
    const next = JSON.parse(before);
    const span = [3, 2];
    const existing = next.slots.filter(function (slot) { return slot.variants.ship === panelId || slot.variants.foot === panelId; })[0];
    if (existing !== undefined) {
      if (existing.span[0] === span[0] && existing.span[1] === span[1]) return;
      existing.span = span.slice();
    } else {
      const spot = spiralSpot(editor.grid, next.slots, span);
      if (spot === null) {
        noteAction(`No free cell left on the ${editor.grid.cols}x${editor.grid.rows} grid for ${panelName(panel)}.`, 'bad');
        renderActions();
        return;
      }
      next.slots.push({ col: spot.col, row: spot.row, span: span.slice(), variants: { ship: panelId, foot: panelId } });
    }
    next.preset = 'custom';
    editor.layout = next;
    void saveLayout(JSON.stringify(next), before).then(function (ok) {
      if (ok) {
        noteAction(`Pinned ${panelName(panel)} on the wall at 3x2 — move it around on the layout map.`, 'ok');
        renderActions();
      }
      swapCard('buttons');
    });
  }

  function syncButtonRows() {
    const pads = browserPads();
    const items = readButtonItems();
    const specs = [];
    const physical = {};
    for (let device = 0; device < pads.length; device += 1) {
      for (let index = 0; index < pads[device].buttons; index += 1) {
        const id = rawButtonRowId(device, index);
        physical[id] = true;
        specs.push({
          id: id,
          device: device,
          index: index,
          role: undefined,
          display: (device === 0 ? '' : (device + 1) + '/') + 'B ' + index,
        });
      }
    }
    for (const item of items) {
      const id = buttonItemRowId(item);
      if (physical[id] === true || specs.some(function (candidate) { return candidate.id === id; })) continue;
      specs.push({
        id: id,
        device: item.device === undefined ? 0 : Number(item.device),
        index: item.index === undefined ? -1 : Number(item.index),
        role: item.role,
        display: item.role !== undefined ? item.role : (Number(item.device === undefined ? 0 : item.device) === 0 ? '' : (Number(item.device) + 1) + '/') + 'B ' + item.index,
      });
    }
    const signature = specs.map(function (spec) { return spec.id; }).join('|');
    if (signature !== buttonRowsSignature) {
      buttonRowsSignature = signature;
      while (buttonRowsHost.firstChild !== null) buttonRowsHost.removeChild(buttonRowsHost.firstChild);
      for (const spec of specs) {
        let cached = buttonRowCache.get(spec.id);
        if (cached === undefined) {
          const row = document.createElement('div');
          row.setAttribute('class', 'button-row');
          row.setAttribute('data-button-row', spec.id);
          const keyLabel = document.createElement('span');
          keyLabel.setAttribute('class', 'button-key');
          const input = document.createElement('input');
          input.setAttribute('type', 'text');
          input.setAttribute('data-field', 'button-label');
          input.setAttribute('data-button', spec.id);
          input.setAttribute('maxlength', '24');
          input.placeholder = 'action tied to this button';
          const pinLabel = document.createElement('label');
          pinLabel.setAttribute('class', 'button-pin');
          const pin = document.createElement('input');
          pin.setAttribute('type', 'checkbox');
          pin.setAttribute('data-field', 'button-pin');
          pin.setAttribute('data-button', spec.id);
          const pinWords = document.createElement('span');
          pinWords.textContent = 'pin';
          pinLabel.appendChild(pin);
          pinLabel.appendChild(pinWords);
          row.appendChild(keyLabel);
          row.appendChild(input);
          row.appendChild(pinLabel);
          cached = { row: row, keyLabel: keyLabel, input: input, pin: pin, spec: spec };
          buttonRowCache.set(spec.id, cached);
          input.addEventListener('input', function () {
            const currentItems = readButtonItems();
            const at = currentItems.map(buttonItemRowId).indexOf(spec.id);
            if (at < 0) return;
            currentItems[at].label = input.value.slice(0, 24);
            writeButtonItems(currentItems);
          });
          pin.addEventListener('change', function () {
            const currentItems = readButtonItems();
            let at = currentItems.map(buttonItemRowId).indexOf(spec.id);
            if (pin.checked) {
              const label = (input.value.trim() === '' ? (spec.role !== undefined ? spec.role : 'button ' + spec.index) : input.value.trim()).slice(0, 24);
              input.value = label;
              if (at >= 0) {
                currentItems[at].label = label;
              } else {
                const item = { label: label, grip: 'other', device: spec.device };
                if (spec.role !== undefined) item.role = spec.role;
                else item.index = spec.index;
                currentItems.push(item);
                at = currentItems.length - 1;
              }
              writeButtonItems(currentItems);
            } else if (at >= 0) {
              currentItems.splice(at, 1);
              writeButtonItems(currentItems);
            }
            lastTyped = null;
            paintTypedCards();
            const index = readButtonItems().map(buttonItemRowId).indexOf(spec.id);
            if (pin.checked && index >= 0) ensurePinPanel(index);
          });
        }
        cached.spec = spec;
        cached.keyLabel.textContent = spec.display;
        const item = items.filter(function (candidate) { return buttonItemRowId(candidate) === spec.id; })[0];
        cached.pin.checked = item !== undefined;
        if (item !== undefined && document.activeElement !== cached.input) cached.input.value = item.label;
        buttonRowsHost.appendChild(cached.row);
      }
    }
    /* Keep pin states in step even when the row list did not change. */
    for (const spec of specs) {
      const cached = buttonRowCache.get(spec.id);
      if (cached === undefined) continue;
      const item = items.filter(function (candidate) { return buttonItemRowId(candidate) === spec.id; })[0];
      cached.pin.checked = item !== undefined;
    }
    return specs.length;
  }

  /* The wall's URL carries the mapping the player typed, too: the browser source they paste into
     OBS is the same instrument the framed reader shows, and a wall that used different numbers
     would be a second, quieter answer to "which axis is my throttle". Both pages read the shared
     role table, so the query is all that differs. */
  function mappingQuery() {
    const named = typedMap();
    const sticks = typedPairs();
    const buttons = buttonsField.value.trim();
    const padMode = padModeValue();
    let suffix = '';
    if (named !== '') suffix += '&map=' + encodeURIComponent(named);
    if (sticks !== '') suffix += '&stick=' + encodeURIComponent(sticks);
    if (buttons !== '') suffix += '&buttons=' + encodeURIComponent(buttons);
    if (padMode !== 'auto') suffix += '&padmode=' + encodeURIComponent(padMode);
    for (let i = 0; i < 2; i += 1) {
      const title = stickNameFields[i].value.trim();
      if (title !== '') suffix += '&stickname' + (i + 1) + '=' + encodeURIComponent(title);
      if (stickHideFields[i].checked) suffix += '&hidestick' + (i + 1) + '=1';
    }
    return suffix;
  }

  /* The devices this browser can see. The framed reader polls them for its own drawing; this
     card reads them once per rebuild for a list, because the list is what the player types
     against — `axis 2 · x0 y1` on the wall and the `2/0` in a box only mean anything next to
     the same order the browser reported, which is the order a card title is numbered with. */
  function browserPads() {
    if (typeof navigator !== 'object' || typeof navigator.getGamepads !== 'function') {
      return [];
    }
    try {
      const found = [];
      for (const pad of navigator.getGamepads()) {
        if (pad === null || pad === undefined) continue;
        found.push({
          index: pad.index,
          id: typeof pad.id === 'string' ? pad.id : 'unnamed',
          axes: pad.axes === undefined ? 0 : pad.axes.length,
          buttons: pad.buttons === undefined ? 0 : pad.buttons.length,
        });
        if (found.length >= 4) break;
      }
      return found;
    } catch (_) {
      return [];
    }
  }

  /* One device, listed the way the player reads it: the number its card is titled with, the
     number a `2/…` counts with, then every axis it reports with the controls the current
     mapping moves with it. `unmapped` is the honest answer for an axis no role claims — which
     is exactly the axis the player has to name in a box for their own control to appear. */
  function deviceCard(parent, pads, map, device) {
    const pad = pads[device];
    const row = document.createElement('div');
    row.setAttribute('class', 'device-row');
    const head = document.createElement('span');
    head.setAttribute('class', 'device-head');
    head.textContent = 'Controller ' + (device + 1) + ' · browser slot ' + pad.index + ' · ' + pad.axes + ' axes · ' + pad.buttons + ' buttons · ' + pad.id;
    row.appendChild(head);
    parent.appendChild(row);
    if (pad.axes === 0) {
      const none = document.createElement('div');
      none.setAttribute('class', 'device-note');
      none.textContent = 'reports no axes — wall draws no stick for it';
      parent.appendChild(none);
      return;
    }
    for (let axis = 0; axis < pad.axes; axis += 1) {
      const owners = window.TelemetryOverlayAxisMap.axisOwnerNames(map, device, axis);
      const line = document.createElement('div');
      line.setAttribute('class', 'device-axis');
      line.textContent = 'axis ' + axis + ' · ' + (owners.length === 0 ? 'unmapped — name it in the box below' : owners.join(' + '));
      parent.appendChild(line);
    }
  }

  /* The default wall title of one combined stick panel: the device name the browser reports for
     that pair, falling back to STICKS 1/2 when no device answers it. */
  function stickPanelDefaultTitle(index) {
    const shared = window.TelemetryOverlayAxisMap;
    const fallback = index === 0 ? 'STICKS 1' : 'STICKS 2';
    if (typeof shared === 'undefined') return fallback;
    const pads = browserPads();
    const map = shared.mappingFor('', typedMap(), '', pads, padModeValue());
    const pairs = shared.sticksFor(map, pads, shared.parseStick(typedPairs()), padModeValue());
    const pair = pairs[index];
    if (pair === undefined) return fallback;
    const pad = pads[pair.device];
    if (pad === undefined) return fallback;
    const title = typeof shared.padTitle === 'function' ? shared.padTitle(pad) : String(pad.id === undefined ? '' : pad.id).trim();
    return title === '' ? fallback : title;
  }

  function cardStickLabels() {
    const defaults = [stickPanelDefaultTitle(0), stickPanelDefaultTitle(1)];
    for (let i = 0; i < 2; i += 1) stickNameFields[i].placeholder = defaults[i];
    const rows = [];
    for (let i = 0; i < 2; i += 1) {
      const typed = stickNameFields[i].value.trim();
      const hidden = stickHideFields[i].checked;
      const shown = hidden ? 'hidden on the wall' : (typed === '' ? defaults[i] + ' — device name' : typed + ' — renamed');
      rows.push(['Stick inputs ' + (i + 1), shown, hidden ? 'warn' : (typed === '' ? 'dim' : 'ok')]);
    }
    return card('Stick panels', 'nav', [
      paragraph('The two combined stick panels default their wall title to the controller name this browser reports. Type a name to rename one, or tick hide to leave it off the wall; an empty box keeps the device name (STICKS 1/2 when no device answers). The names and hide checks travel in the copied wall address.'),
      stickLabelsHost,
      pairList(rows),
      block('Rotation axis panels are in the picker as ROT-X, ROT-Y and ROT-Z (roles rotX, rotY, rotZ), for rotation axes bound on any HOTAS device.','dim'),
    ], 'sticklabels');
  }

  /* The HOTAS tab's short entry card: the reader is a page of its own, so the console links to
     it directly instead of only framing the embedded demo inside Stick inputs. `demo=1` is the
     reader's own synthetic controller fallback, `embed=1` its compact console look, and every
     address carries the mapping and button list typed in the cards below. */
  function cardHotasReader() {
    const suffix = mappingQuery();
    const join = function (path) {
      if (suffix === '') return path;
      return path + (path.includes('?') ? suffix : '?' + suffix.slice(1));
    };
    const full = join('/hotas');
    const demo = join('/hotas?demo=1');
    const embed = join('/hotas?embed=1');
    const embedDemo = join('/hotas?embed=1&demo=1');
    const links = document.createElement('div');
    links.className = 'hotas-links';
    links.appendChild(linkButton('open /hotas', full));
    links.appendChild(linkButton('open demo (?demo=1)', demo));
    links.appendChild(linkButton('open embedded (?embed=1)', embed));
    links.appendChild(linkButton('open embedded demo (?embed=1&demo=1)', embedDemo));
    const rows = [
      ['Full page', full],
      ['Demo', demo],
      ['Embedded', embed],
      ['Embedded demo', embedDemo],
    ];
    return card('HOTAS reader', 'nav', [
      paragraph('`/hotas` is the stick reader: it reads the controllers this browser sees (the Gamepad API), because telemetry carries no raw stick axes. `?demo=1` shows the synthetic controller when no device is in reach; `?embed=1` draws the compact view the Stick inputs card frames below. Each link carries the mapping and button list typed in the cards below.'),
      links,
      pairList(rows),
      block('The wall draws its own sticks and buttons from the same role table; `/hotas` is the live reader for this browser, not an OBS source.', 'dim'),
    ], 'hotas-reader');
  }

  function cardSticks() {
    const shared = window.TelemetryOverlayAxisMap;
    if (typeof shared === 'undefined') {
      return card('Stick inputs', 'dim', [block('The role table did not load, so no stick can be read or re-pointed.', 'bad')], 'sticks console-card-stick console-card-wide');
    }
    syncStickStyleControls();
    const named = typedMap();
    const pairs = typedPairs();
    const src = '/hotas?demo=1&embed=1' + mappingQuery();
    const frame = document.createElement('iframe');
    frame.setAttribute('src', src);
    frame.setAttribute('title', 'Stick inputs from this browser');
    frame.setAttribute('loading', 'lazy');
    const pads = browserPads();
    const layout = shared.detectLayout(pads, padModeValue());
    /* The list and the framed reader are answers to one mapping, so the list is drawn from the
       same mapping the address the frame carries was built from. */
    const map = shared.mappingFor('', named, '', pads, padModeValue());
    const deviceHost = document.createElement('div');
    deviceHost.setAttribute('class', 'device-list');
    for (let device = 0; device < pads.length; device += 1) {
      deviceCard(deviceHost, pads, map, device);
    }
    const layoutWord = padModeValue() === 'auto' ? shared.describeLayout(layout) : shared.describeLayout(layout) + ' · set to ' + padModeValue();
    const rows = [
      ['Reader address', src, 'dim'],
      ['Devices here', pads.length === 0 ? 'none — the framed card is synthetic' : String(pads.length), pads.length === 0 ? 'warn' : 'ok'],
      ['Stick layout', layoutWord, layout.mode === 'none' ? 'warn' : layout.mode === 'hotas' ? 'ok' : 'dim'],
      ['Controls moved', named === '' ? 'none — the standard layout' : named, named === '' ? 'dim' : 'ok'],
      /* Sticks the player named are a move too: the wall draws them, so the summary names them
         beside the roles, and a card that said "none — the standard layout" above a drawn extra
         stick would be the card contradicting the wall. */
      ['Sticks named by hand', pairs === '' ? 'none — the pairs the role table knows' : pairs, pairs === '' ? 'dim' : 'ok'],
    ];
    const layoutNow = editor.layout === null ? data.layout : editor.layout;
    const scaleNow = layoutNow !== null && layoutNow !== undefined && layoutNow.hotasScale !== undefined ? layoutNow.hotasScale : 100;
    const sideFor = function (percent) {
      return Math.ceil((2 * percent) / 100);
    };
    const hotasRange = rangeControl({
      name: 'hotas-scale',
      min: 100,
      max: 200,
      step: 5,
      value: scaleNow,
      label: 'Wall sticks widget size — how large a sticks cell draws on the wall (100–200 %, step 5). The slot reserves the cells the size needs; /hotas is unchanged. It changes the wall only.',
      format: function (percent) {
        return `${percent} % · reserves ${sideFor(percent)}×${sideFor(percent)} cells`;
      },
      commit: function (percent, input, render, previous) {
        return applyHotasScale(percent, previous, input, render);
      },
    });
    return card('Stick inputs', 'nav', [
      paragraph('Controllers this browser sees (Gamepad API; telemetry has no stick axes). Each stick can stay combined x/y (the default) or split into its two reactive axis bars; the split controls below write the same `+split`, `+h`/`+v`, `+rev` and `+end` words into the `?map=` address the copied links carry.'),
      stickStyleHost,
      hotasRange,
      padLayoutRow,
      deviceHost,
      paragraph('Each box is one role. Type a raw index (`7`), another device\'s (`2/7`), a button (`b4` or `2/b4`), and add `+rev` to flip, `+end` for a lever resting at one end (0…100), `+mid` for centre, or `+split` with `+h`/`+v` for a split stick axis. Blank or `-` keeps the grey default; with auto layout a two-device HOTAS puts the stick on the second physical device.'),
      block([
        'Examples — type in the box beside the role:',
        '  throttle · 2/7+end  →  throttle → 2/axis 7  reads from one end  (set by you)',
        '  rotZ · 2/0+rev      →  rotZ → 2/axis 0  reversed  (set by you)',
        '  LS-X · +split+h     →  LS-X → axis 0  split horizontal bar  (set by you)',
        '  LS-Y · +split+v+rev →  LS-Y → axis 1  split vertical bar, reversed  (set by you)',
        '',
        'Another stick · one pair per line:',
        '  4,5         draws a stick on device 1 axes 4 and 5',
        '  2/6,2/7     draws a stick on device 2 axes 6 and 7',
        '  padmode=gamepad   switch from HOTAS devices to a gamepad\'s left/right sticks',
      ].join('\n')),
      controlHost,
      pairList(rows),
      block('A device plugged in after load: press refresh. The same mapping is written into the framed reader and the copied overlay URLs. To show sticks on the wall, add `sticks 1`/`sticks 2` (2x2 combined), the `LS-X`/`LS-Y`/`RS-X`/`RS-Y` split-axis panels, or the `ROT-X`/`ROT-Y`/`ROT-Z` rotation panels from the picker — each can be moved independently on the layout map, and a split-axis panel is 2x1 or 1x2 with its orientation radio.'),
      frame,
    ], 'sticks console-card-stick console-card-wide');
  }

  /* The player's own buttons. A control-panel button is a panel whose only difference from the
     next is the word on it, so what the player types is a list of words, not a set of ids: the
     raw index is the device's answer and the word is the player's, and the grip only sorts them
     so the words can be read down a wall. Parsing lives in the shared role table, so the card
     and the wall read the same line the same way — a line this card shows is a chip the wall
     lights. Nothing here is a fact about a device: a chip stays dark until a device answers that
     index, and a number nobody has typed is a chip that never lights. */
  function cardButtons() {
    const shared = window.TelemetryOverlayAxisMap;
    if (typeof shared === 'undefined') return card('Control panel buttons', 'dim', [block('The role table did not load, so no button list can be read. The wall paints no button chip.', 'bad')], 'buttons');
    const rowCount = syncButtonRows();
    const items = readButtonItems();
    const rows = [];
    for (let at = 0; at < items.length; at += 1) {
      const item = items[at];
      const answers = item.role === undefined ? `button ${item.index}` : item.role;
      const key = item.role !== undefined ? item.role : (item.device !== undefined && Number(item.device) > 0 ? (Number(item.device) + 1) + '/' : '') + 'b' + item.index;
      let detail = `${item.label} — ${key} (${answers})`;
      if (item.truncated === true) detail += ' (shortened to ' + 24 + ')';
      if (item.gripUnknown === true) detail += ' (unknown grip → other)';
      rows.push([`${at + 1}. pin ${at + 1}`, detail, item.truncated === true || item.gripUnknown === true ? 'warn' : 'ok']);
    }
    const body = [
      paragraph('One row per physical button. Type the action tied to that button beside its number, then tick `pin` to add it to the overlay — pinned buttons travel in the wall address (`&buttons=`) and light on their 3x2 Control panel buttons panel. A pinned button can carry up to 24 letters; `B 8` is the first controller\'s button 8, `2/B 4` the second controller\'s button 4.'),
    ];
    if (rowCount === 0) body.push(block('No controller buttons detected — connect a controller, press any button, then press refresh.', 'dim'));
    body.push(buttonRowsHost);
    if (items.length > 0) body.push(pairList(rows));
    body.push(block('Each pinned button has its own 3x2 Control panel buttons panel (buttons, buttons_2, …) that can be moved around on the layout map; pinning the next button adds its panel in a free cell. Press pin again to unpin it from the overlay.'));
    return card('Control panel buttons', 'nav', body, 'buttons');
  }

  function cardLinks(links) {
    /* The typed axis mapping travels into the wall's address, so the copied browser source and the
       framed stick reader answer to the same numbers. */
    const wallSuffix = mappingQuery();
    const lines = [
      ['Browser source', links.overlay + wallSuffix],
      ['Console', `${links.console}`],
    ];
    /* the stick reader reads the controllers this browser sees, so its link is
       for whoever opened the console, not something to put in OBS */
    if (links.hotas) {
      const hotasUrl = wallSuffix === '' ? links.hotas : links.hotas + (links.hotas.includes('?') ? wallSuffix : '?' + wallSuffix.slice(1));
      lines.push(['Stick inputs (this browser)', hotasUrl]);
    }
    for (const name of data.saved) {
      lines.push([`Saved wall (${name})`, layoutOverlayUrl(name, links) + wallSuffix]);
    }
    /* Every address this card hands out carries a token, so none of it is printed sharp: each line
       is a row with a sharp label, the address blurred, and a sharp [Copy to Clipboard] field that
       copies that one address. A player's stream sees the rows and reads nothing. */
    const body = [];
    for (const pair of lines) body.push(printedAddress(pair[0], pair[1]));
    if (copyNote !== null && Date.now() - copyNote.at < 20000) body.push(block(copyNote.text, copyNote.tone));
    body.push(block('Saved walls: data/layouts/<name>.json. A saved-wall URL carries &layout=<name>, pinning it in OBS.'));
    body.push(block('OBS custom CSS for the transparency:\nbody { background: transparent; margin: 0; overflow: hidden; }'));
    return card('OBS', 'nav', body, 'links');
  }

  /* The last copy attempt, so the card can answer "did that click do anything?" without a toast
     library. Cleared when the card is rebuilt for another reason. */
  let copyNote = null;

  /* Clipboard without a permission prompt: the page is served from 127.0.0.1, which browsers treat
     as a secure context, so `navigator.clipboard` is available. Older Firefox builds only have the
     `execCommand` path, which needs a real field in the document, so the holder is added and taken
     away in the same breath. */
  async function copyLink(url, label) {
    let copied = false;
    if (navigator.clipboard !== undefined && navigator.clipboard.writeText !== undefined) {
      try {
        await navigator.clipboard.writeText(url);
        copied = true;
      } catch {
        copied = false;
      }
    }
    if (!copied) copied = legacyCopy(url);
    copyNote = copied
      ? { text: `Copied — the ${label} URL is on the clipboard. Paste it into OBS.`, tone: 'ok', at: Date.now() }
      : { text: `The clipboard is blocked here. The ${label} URL is in the box above: select it and paste it.`, tone: 'warn', at: Date.now() };
    repaint(['links']);
  }

  function legacyCopy(text) {
    const holder = document.createElement('div');
    holder.style.display = 'none';
    const field = document.createElement('textarea');
    field.value = text;
    holder.appendChild(field);
    document.body.appendChild(holder);
    let ok = false;
    try {
      field.select();
      ok = document.execCommand('copy') === true;
    } catch {
      ok = false;
    }
    document.body.removeChild(holder);
    return ok;
  }

  /* The launch choice — ask: "there could be options to open browser on launch". Like the mock
     and the on-foot switch, `.env` only seeds it and this is where the player moves it; the
     reason the answer says "the next launch" is that this session's browser was already asked
     for at start-up, and a press opens or closes nothing. The mode rows and the buttons share
     one table, so the card cannot offer a choice the app would read as something else — the
     words are `src/browser.ts`'s `modeWords`, spelled here so no page needs the server's. */
  async function openPages(mode) {
    const response = await fetch(apiPath('open-pages'), {
      method: 'PUT',
      headers: {'content-type': 'application/json', authorization: `Bearer ${token}`},
      body: JSON.stringify({pages: mode}),
    });
    let answer = null;
    try {
      answer = await response.json();
    } catch {
      answer = null;
    }
    if (answer !== null && answer.ok === true) {
      noteAction(answer.note === undefined ? 'The launch choice moved.' : String(answer.note), 'ok');
      await refreshStatus();
      paint(['openpages']);
      return;
    }
    const reason = answer !== null && answer.error !== undefined ? String(answer.error) : `http ${response.status}`;
    noteAction(`The launch choice was not moved: ${reason}`, 'bad');
    renderActions();
  }

  /* What this app did with this machine's browser at start-up, the switch deciding what the next
     launch will ask it for, and the addresses to open by hand now. The boot log printed the same
     sentence, but a player who runs the app with `LOG_LEVEL=error` never sees it — and the whole
     point of the launch is that a player should not have to type an address into a browser, so
     the fact has to be on the page. The refusal is a fact too: a page with no token in `.env`
     was never opened, and the app's own words name the file to change first. Nothing here is a
     second answer: `status.launch` is the app's LaunchDetail — the mode and the answer together,
     so the option rows and the result rows cannot disagree — and the clickable addresses are the
     ones `links` already carries: this card reports the launch, the OBS card hands out addresses
     to paste elsewhere. The addresses it opened carried their own page token, which is why there
     is no "asked for" row: a tokened address is one of the rows below, blurred like every other,
     never a pair printed sharp. */
  const LAUNCH_OFFERS = [
    {mode: 'both', words: 'both pages', label: 'open both pages at launch'},
    {mode: 'control', words: 'the console only', label: 'open the console only at launch'},
    {mode: 'overlay', words: 'the wall only', label: 'open the wall only at launch'},
    {mode: 'none', words: 'neither page', label: 'open neither page at launch'},
  ];
  function cardPages(links, launch) {
    const detail = typeof launch === 'object' && typeof launch.mode === 'string' ? launch : null;
    const answer = detail === null || typeof detail.answer !== 'object' ? null : detail.answer;
    const opened = answer === null || answer.opened === undefined ? [] : answer.opened;
    const started = answer !== null && answer.started === true;
    const rows = [];
    if (detail === null) {
      rows.push(['The app said', 'this status carried no launch answer', 'bad']);
    } else {
      rows.push(['Opened at start', started ? `${opened.length} page(s)` : 'nothing', started ? 'ok' : 'warn']);
      rows.push(['Through', answer === null || answer.program === undefined || answer.program === '' ? 'no program was chosen' : answer.program, 'dim']);
    }
    const body = [
      paragraph(
        'What this app did with a browser the moment it was listening, and which pages the next launch will ask it for. The addresses carry the token of each page from `.env` — a token travels inside the address, never as a second argument. This session keeps its pages as they are: a press changes the next launch only.'
      ),
      answer === null ? undefined : block(answer.note, started ? 'ok' : 'warn'),
      pairList(rows),
    ].filter(function (part) { return part !== undefined; });
    if (detail !== null) {
      const offers = document.createElement('dl');
      for (const offer of LAUNCH_OFFERS) {
        const term = document.createElement('dt');
        term.textContent = `At launch — ${offer.words}`;
        const choice = document.createElement('dd');
        if (offer.mode === detail.mode) {
          choice.textContent = 'what the next launch does now';
          choice.setAttribute('data-tone', 'ok');
        } else {
          choice.appendChild(button(offer.label, function () {
            void openPages(offer.mode);
          }));
        }
        offers.appendChild(term);
        offers.appendChild(choice);
      }
      body.push(offers);
    }
    const pageList = document.createElement('ul');
    for (const page of [['Console — this page', links.console], ['The wall', links.overlay]]) {
      if (!page[1]) continue;
      const line = document.createElement('li');
      const word = document.createElement('span');
      word.className = 'page-word';
      word.textContent = `${page[0]} ·`;
      line.appendChild(word);
      const anchor = document.createElement('a');
      anchor.href = page[1];
      anchor.target = '_blank';
      anchor.rel = 'noopener';
      anchor.setAttribute('class', 'censor');
      anchor.textContent = page[1];
      line.appendChild(anchor);
      /* The address is on the page blurred, and the sharp [Copy to Clipboard] field beside it
         copies that row's own address from its closure — the same press shape as every other
         printed address here. */
      line.appendChild(copyField(page[1], page[0]));
      pageList.appendChild(line);
    }
    if (pageList.hasChildNodes()) body.push(pageList);
    body.push(block('Both addresses belong to this app: opening one is the same as the address the app handed its browser. Both are printed blurred, and each row has a sharp [Copy to Clipboard] field beside it: press the field and the address is on the clipboard. `OPEN_PAGES` in `.env` is where the next-launch choice starts — both, control, overlay or none — and `BROWSER_OPENER` is the program the app asks instead of the launcher of this machine; both are .env keys, and neither one is a token.'));
    return card('Open in browser', detail !== null && detail.mode !== 'none' ? 'nav' : 'dim', body, 'pages');
  }

  /* The `user.cfg` lines the player must have set (§9), printed verbatim. The passphrase is
     never one of them, and never printed. */
  function cardUserCfg(lines) {
    return card('Game PC', 'warn', [
      paragraph('Telemetry must be enabled in the game\'s FOIP menu, or in user.cfg with the server.game.telemetry.enabled = 1 line below; the other lines are all #optional.'),
      block(lines.join('\n')),
      paragraph('Telemetry is unencrypted: anyone on the LAN with your passphrase can read your game state. Keep trigger actions off.'),
    ]);
  }

  function cardEvents(events) {
    if (events.length === 0) {
      return card('Events', 'dim', [block('no telemetry events yet', 'dim')]);
    }
    const lines = events.slice(0, 12).map((event) => [
      `${new Date(event.at).toLocaleTimeString()} ${event.type}`,
      event.type.includes('DEAD') || event.type.includes('KILL') ? 'bad' : undefined,
    ]);
    return card('Events', 'nav', [listToned(lines)]);
  }

  /* A row's own time. A session runs past midnight, so the day is part of the answer; the month
     only says which day, so a row stays readable at the size the page draws a list at. */
  function clockOf(at) {
    if (!Number.isFinite(Number(at)) || Number(at) <= 0) return 'no time';
    const when = new Date(Number(at));
    return `${when.toLocaleDateString(undefined, { month: 'short', day: '2-digit' })} ${when.toLocaleTimeString()}`;
  }

  /* The words the Dashboard prints for each record the log layer reports. The codes are
     `src/game-log.ts`'s `FEED_KINDS`, one code each, so this card and the model cannot drift
     apart; a code this table does not know prints its own name rather than nothing. The tone is
     the one the rest of the page uses — bad for a failure, ok for a success, dim for a fact. */
  const FEED_WORDS = {
    contract: ['contract accepted', 'ok'],
    'contract-changed': ['contract changed', 'dim'],
    'mission-start': ['mission started', 'ok'],
    'mission-ended': ['mission ended', 'ok'],
    'objective-new': ['objective set', 'dim'],
    'objective-upserted': ['objective seen', 'dim'],
    'objective-complete': ['objective complete', 'ok'],
    'objective-failed': ['objective failed', 'bad'],
    'objective-updated': ['objective updated', 'dim'],
    'phase-notice': ['mission phase', 'dim'],
    'notice-zone': ['zone', 'dim'],
    'notice-channel': ['channel', 'dim'],
    'notice-reward': ['reward', 'ok'],
    medical: ['medical bay', 'dim'],
    'ship-destroyed': ['ship destroyed', 'bad'],
    'respawn-scheduled': ['respawn scheduled', 'ok'],
    'respawn-done': ['respawn done', 'ok'],
  };

  /* The newest rows the card prints. The list is the game's own records rather than a summary,
     so the room is the card's and the page scrolls it; this bound only keeps a log that never
     stops writing from growing the card past what one session read. */
  const MAX_FEED_ROWS = 60;

  /* What happened, and where. One card reads the one feed the log layer built — the mission,
     objective, contract, reward and zone records and the medical, destroyed-ship and respawn
     records the game's own log carries, merged with the telemetry events by time, oldest first —
     so a player can read their own session in order.
     Every row names which source it came from, because a log line is the game's own record while
     a telemetry event is the stream's, and the wording of either is quoted rather than rewritten.
     The rows are spans, not sentences joined by a separator: the time, the source, what happened
     and the game's own words are three different things a reader uses separately. */
  /* The Dashboard's session selector state. `null` means "pick a default": the live reading
     when there is one, else the newest archived session. A real id (or 'live') is the player's
     own choice and survives a refresh. */
  let selectedLogSession = null;

  function liveLogReading(log) {
    return log !== null && log !== undefined && log.file !== null && log.file !== undefined;
  }

  function archivedSessions() {
    const history = data.logHistory;
    return history !== null && history !== undefined && Array.isArray(history.sessions) ? history.sessions : [];
  }

  function resolveFeedSelection() {
    const log = data.status === null ? null : data.status.log;
    const live = liveLogReading(log);
    const sessions = archivedSessions();
    const known = function (id) { return sessions.some(function (session) { return session.id === id; }); };
    if (selectedLogSession === 'live') return 'live';
    if (selectedLogSession !== null && known(selectedLogSession)) return selectedLogSession;
    if (live) return 'live';
    if (sessions.length > 0) return sessions[0].id;
    return 'live';
  }

  function sessionCountWord(count) {
    return `${count} record${count === 1 ? '' : 's'}`;
  }

  async function selectLogSession(id) {
    selectedLogSession = id;
    if (id !== 'live') {
      const answer = await grab(`log-history?session=${encodeURIComponent(id)}`);
      if (answer !== null) data.logHistory = answer;
    }
    paint(['feed']);
  }

  /* The session picker on the Dashboard card: "This session" reads the live status the page
     already has, and each archived session is a local start time plus its record count. The
     option list is built from server answers only — no timer and no second socket. */
  function feedSessionSelect(log, selected) {
    const sessions = archivedSessions();
    const select = document.createElement('select');
    select.setAttribute('data-field', 'log-session');
    select.className = 'feed-session';
    select.setAttribute('aria-label', 'Game-log session');
    const live = liveLogReading(log);
    const liveSession = live && log.sessionId !== null && log.sessionId !== undefined
      ? sessions.find(function (session) { return session.id === log.sessionId; })
      : undefined;
    const liveCount = liveSession !== undefined
      ? liveSession.totalRecords
      : ((log !== null && log !== undefined && Array.isArray(log.feed) ? log.feed.length : 0)
        + (live ? (Array.isArray(log.damage) ? log.damage.length : 0) : 0));
    const liveStart = liveSession !== undefined ? clockOf(liveSession.startedAt) : 'live reading';
    const liveOption = document.createElement('option');
    liveOption.value = 'live';
    liveOption.textContent = live
      ? `This session · ${liveStart} · ${sessionCountWord(liveCount)}`
      : 'This session · no live reading';
    if (selected === 'live') liveOption.selected = true;
    select.appendChild(liveOption);
    for (const session of sessions) {
      const option = document.createElement('option');
      option.value = session.id;
      const branch = session.branch === undefined || session.branch === '' ? '' : ` · ${session.branch}`;
      option.textContent = `${clockOf(session.startedAt)}${branch} · ${sessionCountWord(session.totalRecords)}`;
      if (selected === session.id) option.selected = true;
      select.appendChild(option);
    }
    select.addEventListener('change', function () {
      void selectLogSession(select.value);
    });
    return select;
  }

  /* The words the Dashboard prints for one archived record. Feed records use `FEED_WORDS`;
     structured damage marks keep their verbatim line and the ship/suit distinction. */
  function archivedEntries(history) {
    const entries = [];
    const records = history === null || history === undefined || !Array.isArray(history.records) ? [] : history.records;
    for (const record of records) {
      if (record.type === 'damage') {
        entries.push({
          at: Number(record.at),
          source: 'log',
          what: `damage · ${record.who === 'suit' ? 'suit' : 'ship'}`,
          text: String(record.line === undefined ? '' : record.line),
          tone: 'bad',
          damage: true,
        });
        continue;
      }
      const kind = String(record.kind);
      const named = FEED_WORDS[kind] === undefined ? [kind, 'dim'] : FEED_WORDS[kind];
      const label = record.label === undefined || record.label === '' ? '' : String(record.label);
      const text = record.text === undefined || record.text === '' ? '' : String(record.text);
      entries.push({
        at: Number(record.at),
        source: 'log',
        what: label === '' ? named[0] : `${named[0]} · ${label}`,
        text,
        tone: named[1],
        kind,
        damage: false,
      });
    }
    return entries;
  }

  /* What happened, and where. "This session" reads the live log feed merged with the telemetry
     events by time, exactly as before. An archived session reads the persisted records only —
     telemetry stream events are never archived, and the card says so. Both views keep the same
     60-row cap and counters per selected session. */
  function cardFeed(log, events) {
    const live = liveLogReading(log);
    const selected = resolveFeedSelection();
    const sessions = archivedSessions();
    const history = data.logHistory;
    const archived = selected !== 'live';
    const liveRecords = log === null || log === undefined || !Array.isArray(log.feed) ? [] : log.feed;
    const archivedList = archived && history !== null && history !== undefined && history.selected === selected
      ? archivedEntries(history)
      : [];
    const entries = archived ? archivedList.slice() : [];
    let missions = 0;
    let rewards = 0;
    let ships = 0;
    let respawns = 0;
    let damageMarks = 0;

    if (!archived) {
      for (let i = 0; i < liveRecords.length; i += 1) {
        const record = liveRecords[i];
        const kind = String(record.kind);
        const named = FEED_WORDS[kind] === undefined ? [kind, 'dim'] : FEED_WORDS[kind];
        const label = record.label === undefined || record.label === '' ? '' : String(record.label);
        const text = record.text === undefined || record.text === '' ? '' : String(record.text);
        if (kind === 'contract' || kind === 'mission-start' || kind === 'mission-ended') missions += 1;
        if (kind === 'notice-reward') rewards += 1;
        if (kind === 'ship-destroyed') ships += 1;
        if (kind === 'respawn-done') respawns += 1;
        entries.push({
          at: Number(record.at),
          source: 'log',
          what: label === '' ? named[0] : `${named[0]} · ${label}`,
          text,
          tone: named[1],
        });
      }
      for (let i = 0; i < events.length; i += 1) {
        const event = events[i];
        const type = String(event.type);
        entries.push({
          at: Number(event.at),
          source: 'stream',
          what: 'telemetry event',
          text: event.detail === undefined || event.detail === '' ? type : `${type} — ${String(event.detail)}`,
          tone: type.includes('DEAD') || type.includes('KILL') ? 'bad' : 'dim',
        });
      }
    } else {
      for (const entry of archivedList) {
        if (entry.damage) {
          damageMarks += 1;
          continue;
        }
        const kind = entry.kind;
        if (kind === 'contract' || kind === 'mission-start' || kind === 'mission-ended') missions += 1;
        if (kind === 'notice-reward') rewards += 1;
        if (kind === 'ship-destroyed') ships += 1;
        if (kind === 'respawn-done') respawns += 1;
      }
    }

    const selectedSession = archived ? sessions.find(function (session) { return session.id === selected; }) : null;
    const streamCount = archived ? 0 : events.length;
    const logCount = archived ? archivedList.length : liveRecords.length;
    const select = feedSessionSelect(log, selected);

    const selectorRow = document.createElement('div');
    selectorRow.className = 'feed-session-row';
    const selectorLabel = document.createElement('b');
    selectorLabel.textContent = 'Session';
    selectorRow.appendChild(selectorLabel);
    selectorRow.appendChild(select);

    const intro = archived
      ? paragraph('Archived session: parsed mission and damage records only. Telemetry stream events are not archived, so this view never mixes in the live stream.')
      : paragraph('The game\'s own records of the session, oldest first: accepted contracts, the missions and objectives under them, what the game showed in your HUD, the medical and destroyed-ship and respawn lines the game logged, and the telemetry events merged in by time. Each row names which source it came from.');

    const readingText = archived
      ? (selectedSession === null ? 'archived session' : `archive · ${selectedSession.branch === undefined || selectedSession.branch === '' ? 'unknown branch' : selectedSession.branch}`)
      : (log === null || log === undefined || log.file === null || log.file === undefined ? 'no game log named' : String(log.file));
    const readingTone = archived ? 'dim' : (log === null || log === undefined || log.file === null || log.file === undefined ? 'warn' : 'ok');
    const rows = [];
    if (!archived && entries.length === 0) {
      rows.push(block(
        'Nothing has been accepted, started, completed or ended in the log this app reads, and no telemetry event has come. The log says what the game recorded — including nothing at all about the player — rather than what a guess would have said.',
        'dim'
      ));
    } else if (archived && entries.length === 0) {
      rows.push(block('This archived session has no mission or damage records yet.', 'dim'));
    }

    entries.sort(function (left, right) { return left.at - right.at; });
    const shown = entries.slice(entries.length > MAX_FEED_ROWS ? entries.length - MAX_FEED_ROWS : 0);
    const listBox = document.createElement('ul');
    for (let i = 0; i < shown.length; i += 1) {
      const entry = shown[i];
      const li = document.createElement('li');
      const when = document.createElement('span');
      when.className = 'feed-when';
      when.textContent = clockOf(entry.at);
      li.appendChild(when);
      const source = document.createElement('span');
      source.className = 'feed-source';
      source.textContent = entry.source;
      source.setAttribute('data-tone', 'dim');
      li.appendChild(source);
      const what = document.createElement('span');
      what.className = 'feed-what';
      what.textContent = entry.what;
      if (entry.tone !== 'dim') what.setAttribute('data-tone', entry.tone);
      li.appendChild(what);
      if (entry.text !== '') {
        const more = document.createElement('span');
        more.className = 'feed-text';
        more.textContent = entry.text;
        more.setAttribute('data-tone', entry.tone !== 'dim' ? entry.tone : 'ok');
        li.appendChild(more);
      }
      listBox.appendChild(li);
    }

    const counters = [
      ['Reading', readingText, readingTone],
      ['Rows shown', `${shown.length} of ${entries.length}`, 'dim'],
      ['From the game log', `${logCount}`, logCount > 0 ? 'ok' : 'dim'],
      ['From the stream', `${streamCount}`, streamCount > 0 ? 'ok' : 'dim'],
      ['Missions named', `${missions}`, missions > 0 ? 'ok' : 'dim'],
      ['Rewards named', `${rewards}`, rewards > 0 ? 'ok' : 'dim'],
      ['Ships destroyed', `${ships}`, ships > 0 ? 'bad' : 'dim'],
      ['Respawns performed', `${respawns}`, respawns > 0 ? 'ok' : 'dim'],
    ];
    if (archived) counters.push(['Damage marks', `${damageMarks}`, damageMarks > 0 ? 'bad' : 'dim']);

    const body = [selectorRow, intro].concat(rows);
    body.push(pairList(counters));
    if (entries.length > 0) body.push(listBox);
    const note = archived && history !== null && history !== undefined && history.note !== undefined && history.note !== ''
      ? block(String(history.note), 'warn')
      : null;
    if (note !== null) body.push(note);
    return card('Mission records', archived ? 'dim' : 'nav', body);
  }
  /* What happened, and where. These two cards read the one feed the app keeps in
     `src/game-log.ts`: it tails the game's own `Logs\game.log` since the last look and keeps
     what it found, so the lines shown are the game's own words. The marks on the two
     holograms come from here, and nowhere else. */
  const logField = document.createElement('input');
  logField.setAttribute('type', 'text');
  logField.setAttribute('maxlength', '512');
  logField.setAttribute('data-field', 'log-root');
  logField.placeholder = 'live game folder';

  function logBox() {
    const box = document.createElement('div');
    box.className = 'console-save';
    box.appendChild(logField);
    box.appendChild(button('set folder', function () { void setLogRoot(logField.value); }));
    return box;
  }

  /* A folder the app itself listed is a path the player can press instead of type: they have
     already told the app where the library is, so the Live branch under it is a fact, not a
     guess. The press goes through the same seam as the typed field, so the answer — including
     "the game has never written in there" — is the same answer. */
  function branchButtons(folders) {
    const boxes = [];
    for (const folder of folders) {
      boxes.push(button(`use ${folder}`, function () { void setLogRoot(folder); }));
    }
    return boxes;
  }

  /* The field lands on the app's own seam, which tries the folder before it accepts it —
     the game has to have written into it — and answers with the reason when it has not.
     The seam takes the path as an argument so the branch the app listed can be put in the
     same seam by a press, not only by typing. */
  async function setLogRoot(root) {
    const response = await fetch(apiPath('log/root'), {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ root: root }),
    });
    let answer = null;
    try {
      answer = await response.json();
    } catch {
      answer = null;
    }
    if (answer !== null && answer.ok === true) {
      noteAction(answer.note === undefined ? 'The live game folder is set.' : String(answer.note), 'ok');
      await refreshStatus();
      paint(['log']);
      return;
    }
    const reason = answer !== null && answer.error !== undefined ? String(answer.error) : `http ${response.status}`;
    noteAction(`The game folder was not accepted: ${reason}`, 'bad');
    renderActions();
  }

  /* The wall's colours (ask: a card on the settings page for customising the stylesheet — a
     colour box beside each label, a 256-swatch grid, and a hex or rgb value typed next to it).

     The colours themselves are `src/theme.ts`'s and the app's run-time palette; this card only
     shows them and moves them. That is why every box arrives pre-filled with the colour the wall
     is painted in: the player reads `#ffb64a` off the card rather than off the wall, and "make
     the caution amber warmer" is a two-keystroke edit rather than a re-type from memory.

     The two ways of choosing are the two halves of that ask, and they end at the same place:
     a typed value is sent as the player's own words, and a swatch press sends its numbers, but
     in both cases `PUT /api/theme` applies it and `src/theme.ts` is the only parser — the page
     never decides what `#f80` or `rgb(20, 30, 40)` means, so a colour cannot look different in
     the card and on the wall. */
  const THEME_GROUPS = [
    { key: 'panel', heading: 'The panels themselves' },
    { key: 'text', heading: 'The words and the glow' },
    { key: 'accent', heading: 'The state colours' },
  ];

  /* One row per colour, built once and moved into each rebuild, like the other typed boxes: the
     value the player typed lives in the field, not in a document, so a rebuilt card that made a
     fresh box would silently drop the colour they had chosen. */
  const themeRows = {};

  function themeRowFor(name) {
    const known = themeRows[name];
    if (known !== undefined) return known;
    const row = document.createElement('div');
    row.className = 'theme-row';
    row.setAttribute('data-slot', name);
    const box = document.createElement('span');
    box.className = 'theme-box';
    box.setAttribute('data-slot', name);
    const label = document.createElement('span');
    label.className = 'theme-label';
    const field = document.createElement('input');
    field.type = 'text';
    field.maxLength = 40;
    field.setAttribute('data-field', 'theme-color');
    field.setAttribute('data-slot', name);
    row.appendChild(box);
    row.appendChild(label);
    row.appendChild(field);
    themeRows[name] = { row: row, box: box, label: label, field: field };
    return themeRows[name];
  }

  /* The 256-swatch grid: one row of greys from black to white, then the hue wheel at fifteen
     lightness steps — the shape a colour picker has, because the row a player wants is a hue and
     the column is how light it is. The grid only offers: a press sends that colour's numbers to
     the app, which is where a colour is actually applied. */
  function swatchHsl(hue, saturation, lightness) {
    const wheel = (((hue % 360) + 360) % 360) / 60;
    const chroma = (1 - Math.abs(2 * lightness - 1)) * saturation;
    const step = chroma * (1 - Math.abs((wheel % 2) - 1));
    let first = 0;
    let second = 0;
    let third = 0;
    if (wheel < 1) {
      first = chroma;
      second = step;
    } else if (wheel < 2) {
      first = step;
      second = chroma;
    } else if (wheel < 3) {
      second = chroma;
      third = step;
    } else if (wheel < 4) {
      second = step;
      third = chroma;
    } else if (wheel < 5) {
      first = step;
      third = chroma;
    } else {
      first = chroma;
      third = step;
    }
    const match = lightness - chroma / 2;
    return {
      r: Math.round((first + match) * 255),
      g: Math.round((second + match) * 255),
      b: Math.round((third + match) * 255),
    };
  }

  const SWATCH_COLORS = (function () {
    const out = [];
    for (let at = 0; at < 16; at += 1) {
      const grey = Math.round((at / 15) * 255);
      out.push({ r: grey, g: grey, b: grey });
    }
    for (let band = 1; band < 16; band += 1) {
      const lightness = 0.08 + ((band - 1) / 14) * 0.84;
      for (let column = 0; column < 16; column += 1) {
        out.push(swatchHsl(column * 22.5, 0.62, lightness));
      }
    }
    return out;
  })();

  const themeSwatchHost = document.createElement('div');
  themeSwatchHost.className = 'theme-swatches';
  for (let at = 0; at < SWATCH_COLORS.length; at += 1) {
    const swatch = document.createElement('span');
    swatch.className = 'theme-swatch';
    const color = SWATCH_COLORS[at];
    swatch.style.background = `rgb(${color.r}, ${color.g}, ${color.b})`;
    swatch.setAttribute('data-swatch', String(at));
    themeSwatchHost.appendChild(swatch);
  }

  /* The colour a swatch press moves. Pressing the box or the field beside a label arms that row,
     so one press on a grid of 256 cannot be a guess about which colour the player meant to
     change — and a swatch pressed with nothing armed says so in this line rather than doing
     nothing at all. */
  let themeArmed = '';

  const themeArmedNote = document.createElement('p');
  themeArmedNote.className = 'theme-armed-note';

  function paintThemeArmed(warn) {
    const row = themeRows[themeArmed];
    if (themeArmed !== '' && row !== undefined) {
      const label = row.label.textContent === '' ? themeArmed : row.label.textContent;
      themeArmedNote.textContent = `Armed: ${label} — press a swatch to set it, or type in its box.`;
      themeArmedNote.setAttribute('data-tone', 'armed');
    } else if (warn === true) {
      themeArmedNote.textContent = 'Pick a colour first: press the colour box or the field beside a name, then a swatch.';
      themeArmedNote.setAttribute('data-tone', 'warn');
    } else {
      themeArmedNote.textContent = 'Press the colour box or the field beside a name, then a swatch — or type a colour into the field.';
      themeArmedNote.setAttribute('data-tone', 'dim');
    }
  }

  /* Only one box carries `armed`, so the player can see which colour the next swatch moves; the
     attribute is a state, never a label, so nothing text-like is invented. */
  function armThemeSlot(name) {
    for (const key of Object.keys(themeRows)) themeRows[key].box.removeAttribute('armed');
    const row = themeRows[name];
    if (row === undefined) {
      themeArmed = '';
      paintThemeArmed(false);
      return;
    }
    row.box.setAttribute('armed', '');
    themeArmed = name;
    paintThemeArmed(false);
  }

  /* Colours leave the page only as a named document. `palette` is the player's own words — a
     hex or rgb value per slot name — or `{ reset: true }`; the app answers the reason when one of
     them is not a colour, and that wording is what the player reads back. */
  async function sendThemeColors(palette) {
    const response = await fetch(apiPath('theme'), {
      method: 'PUT',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify(palette),
    });
    let answer = null;
    try {
      answer = await response.json();
    } catch {
      answer = null;
    }
    if (answer !== null && answer.ok === true) {
      /* The current colour sits in the field as its placeholder, which is the honest place for
         it: an empty field shows what the wall paints, and a player's typing replaces that
         shown value whole — nothing here edits a half-typed hex against an old one. */
      for (const slot of answer.slots) {
        const row = themeRows[slot.name];
        if (row === undefined) continue;
        row.field.placeholder = slot.text;
      }
      data.theme = answer;
      /* The browser-source address carries the colour pin, so the address cards and the Look
         card's own copy block have to show the address this app now answers with. */
      await refreshStatus();
      paint(['theme', 'look', 'links']);
      return;
    }
    const reason = answer !== null && answer.error !== undefined ? String(answer.error) : `http ${response.status}`;
    noteAction(`The colours were not applied: ${reason}`, 'bad');
    renderActions();
  }

  /* What the player typed that the wall is not already painted in: the boxes arrive full of the
     current colours, so a box is a request only when its text differs from the colour beside it.
     Nothing here parses the colour — the app does, and refuses with the reason. */
  function themeTypedColors() {
    if (data.theme === null) return null;
    const parts = {};
    for (const slot of data.theme.slots) {
      const row = themeRows[slot.name];
      if (row === undefined) continue;
      const typed = row.field.value.trim();
      if (typed === '' || typed === slot.text) continue;
      parts[slot.name] = typed;
    }
    return Object.keys(parts).length === 0 ? null : parts;
  }

  /* The wall's look — the three numbers the stylesheet draws panels with, beside the colours card
     because they are the other half of the same appearance. The bounds come from the app's own
     payload (`lookPayload` sends its bounds beside the values it paints now), so this page renders
     a range it was told rather than one it remembers, and the accent slider's percent is judged by
     the app. Every value is put in the row's own field so the player reads and edits what they
     chose in white — a grey field is a value nobody has chosen. */
  const LOOK_ROWS = [
    {
      field: 'cornerRadius',
      word: 'corner-radius',
      label: 'Corner round',
      format: function (value) { return `${value} px of round`; },
      meaning: function (value) {
        return value <= 0
          ? 'Square corners — every panel is a hard rectangle.'
          : `Panel corners rounded by ${value} px.`;
      },
    },
    {
      field: 'edgeSize',
      word: 'edge-size',
      label: 'Edge width',
      format: function (value) { return `${value} px`; },
      meaning: function (value) {
        return `Every panel outlined ${value} px wide — in the Edge colour, or in a panel's own accent where it has one.`;
      },
    },
    {
      field: 'accentStrength',
      word: 'accent-strength',
      label: 'Accent strength',
      format: function (value) { return `${value}%`; },
      meaning: function (value) {
        return value <= 0
          ? 'Accent edges off — an accent only names the words and lamps; every outline is the plain Edge colour.'
          : `An accent's edge is that accent's own colour at ${value}% of its alpha — stronger is brighter, never a different colour, and every accent moves together.`;
      },
    },
  ];

  /* Every look edit goes through here so the three sliders, the reset button and the address
     block cannot disagree: the app judges the numbers, answers its whole look payload, and the
     cards read the app's own state only after it accepted. A refusal changes nothing. */
  async function putLook(body) {
    let response = null;
    try {
      response = await fetch(apiPath('look'), {
        method: 'PUT',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
      });
    } catch {
      return { ok: false, reason: 'the app did not answer' };
    }
    let answer = null;
    try {
      answer = await response.json();
    } catch {
      answer = null;
    }
    if (!response.ok || answer === null || answer.ok !== true) {
      const reason = answer !== null && answer.error !== undefined
        ? String(answer.error)
        : `http ${response.status}`;
      return { ok: false, reason: reason };
    }
    data.look = answer;
    /* The copied addresses carry the look pin, so the app's state is read again before any card
       prints the browser source. */
    await refreshStatus();
    return { ok: true };
  }

  async function applyLookValue(word, value, previous, input, render) {
    const restore = function () {
      if (input !== undefined && input !== null) input.value = String(previous);
      if (render !== undefined && render !== null) render(previous);
    };
    const hadFocus = input !== undefined && input !== null && document.activeElement === input;
    const result = await putLook({ [word]: value });
    if (!result.ok) {
      restore();
      noteAction(`The look was not changed: ${result.reason}`, 'bad');
      renderActions();
      return false;
    }
    noteAction(`The wall's look is now ${word} ${value}.`, 'ok');
    /* The look and the colour cards both print the pinned browser-source address, so all three
       cards read the same moved state; keyboard focus returns to the slider just used. */
    paint(['look', 'theme', 'links']);
    if (hadFocus) {
      const next = document.querySelector(`input[data-range="${word}"]`);
      if (next !== null) next.focus();
    }
    return true;
  }

  async function resetLook() {
    const result = await putLook({ reset: true });
    if (!result.ok) {
      noteAction(`The look was not reset: ${result.reason}`, 'bad');
      renderActions();
      return;
    }
    noteAction('The wall paints the stock look again.', 'ok');
    paint(['look', 'theme', 'links']);
  }

  function lookSlider(field, word, payload, format) {
    const bound = payload[field];
    const current = payload.values === undefined ? undefined : payload.values[field];
    if (bound === undefined || current === undefined) {
      return paragraph(`The app did not report bounds for ${word}, so this page cannot offer it.`);
    }
    return rangeControl({
      name: word,
      min: Number(bound.min),
      max: Number(bound.max),
      step: Number(bound.step),
      value: Number(current),
      label: `${word} — the app's own range, ${bound.min} to ${bound.max} in steps of ${bound.step}.`,
      format: format,
      commit: function (value, input, render, previous) {
        return applyLookValue(word, value, previous, input, render);
      },
    });
  }

  /* The browser-source address with whatever pins this app answers with now. The server's
     `lookSuffix()` composes `wallrgb=` and `look=` in `data.links.overlay`, so this block only
     prints that address through the same blurred row and copy field every token-bearing address
     uses, plus any mapping or buttons the player typed. It never invents a second pin source. */
  function wallPinBlock(host) {
    const links = data.links;
    const base = links === null || links === undefined || links.overlay === undefined ? '' : links.overlay;
    if (base === '') {
      host.appendChild(paragraph('The page was not given the wall address, so it cannot offer an address to copy.'));
      return;
    }
    const url = base + mappingQuery();
    const pinned = /[?&](wallrgb|look)=/.test(base);
    host.appendChild(paragraph(
      pinned
        ? 'The browser source below carries the colours and look this machine moved from stock as pins. Pasting it into OBS opens that wall in those values, without changing another wall.'
        : 'The browser source below is this machine\'s wall address. Nothing moved from stock is pinned yet, so it opens the shipped colours and look.',
    ));
    host.appendChild(printedAddress('Browser source with pins', url));
  }

  function cardLook(payload) {
    if (payload === null) {
      return card('Look', 'warn', [paragraph('The app did not answer the look — no number is shown, and the wall paints its own defaults.')]);
    }
    const rows = [];
    for (const row of LOOK_ROWS) {
      const bound = payload[row.field];
      const value = payload.values === undefined ? undefined : payload.values[row.field];
      const detail = bound === undefined || value === undefined
        ? 'the app did not report its range'
        : `${row.meaning(Number(value))} Its range is ${bound.min} to ${bound.max} in steps of ${bound.step}.`;
      rows.push([row.label, detail, 'dim']);
    }
    const body = [pairList(rows)];
    body.push(
      paragraph(
        'Press a slider and release it where you want — the value is sent when you let go, never while the pointer is held, and a value the app refuses is put back with its reason.',
      ),
    );
    for (const row of LOOK_ROWS) {
      body.push(lookSlider(row.field, row.word, payload, row.format));
    }
    body.push(paragraph('An accent edge always keeps its accent colour — the slider moves its strength, and only its strength.'));
    body.push(block(payload.stock === true
      ? 'The wall paints the stock look.'
      : 'The wall paints a look you set. The button below returns the stock look.'));
    body.push(button('look back to stock', function () { void resetLook(); }));
    const pinHost = document.createElement('div');
    pinHost.className = 'console-wall-pin';
    wallPinBlock(pinHost);
    body.push(pinHost);
    return card('Look', payload.stock === true ? 'nav' : 'warn', body);
  }

  function cardTheme(theme) {
    if (theme === null) {
      return card('Wall colours', 'dim', [block('this app has no colours to choose — the wall paints the shipped stylesheet', 'dim')]);
    }
    const body = [paragraph('Every colour the wall paints, prefilled with what it uses now. Type a new one in a box: a hex code (#ff9a3c), an rgb value (rgb(255, 154, 60)), or rgba(...) for a see-through one (rgba(8, 10, 14, 0.4)) — the see-through part of a panel is its own alpha, and typing a hex keeps the alpha that colour already had. The card sends it when the typing stops, and the wall changes. Press the colour box or the field beside a name, then a swatch, to choose without typing.')];
    for (const group of THEME_GROUPS) {
      const heading = document.createElement('div');
      heading.className = 'theme-heading';
      heading.textContent = group.heading;
      body.push(heading);
      for (const slot of theme.slots) {
        if (slot.group !== group.key) continue;
        const row = themeRowFor(slot.name);
        row.label.textContent = `${slot.label} · ${slot.name}`;
        row.box.style.background = slot.text;
        /* The current colour goes in the field's placeholder, not its value: the field shows
           what the wall paints, and the player's typing replaces that shown value whole rather
           than appending to a hex already sitting in it. */
        row.field.placeholder = slot.text;
        body.push(row.row);
      }
    }
    const moved = [];
    for (const slot of theme.slots) {
      if (slot.text === slot.stockText) continue;
      moved.push([slot.label, `${slot.text} instead of the shipped ${slot.stockText}`, 'warn']);
    }
    if (moved.length > 0) body.push(pairList(moved));
    body.push(block(theme.stock === true
      ? 'The wall paints the shipped colours.'
      : 'The wall paints colours you set. The button below returns the shipped ones.'));
    body.push(paragraph('The grid: press the colour box or the field beside a name to arm that colour, then press a swatch — only the armed one moves. A swatch sets the colour, not the see-through: keep the alpha by typing rgba(...) instead.'));
    body.push(themeSwatchHost);
    paintThemeArmed(false);
    body.push(themeArmedNote);
    body.push(button('wall colours back to stock', function () {
      void sendThemeColors({ reset: true });
    }));
    const pinHost = document.createElement('div');
    pinHost.className = 'console-wall-pin';
    wallPinBlock(pinHost);
    body.push(pinHost);
    return card('Wall colours', theme.stock === true ? 'nav' : 'warn', body, 'theme-card');
  }

  /* A swatch press, and arming a colour row (ask: click a coloured box, select from a swatch).
     The whole row counts as the selection — pressing its box, its label or its field arms that
     slot, because "the box I selected" is what a player reaches for before a swatch. Two presses
     are one move, and neither of them applies a colour here: the numbers go to the app, which
     owns the palette. */
  function bindThemeColors() {
    document.addEventListener('click', function (event) {
      if (event.target.closest === undefined) return;
      const row = event.target.closest('.theme-row');
      if (row !== null) {
        const name = row.getAttribute('data-slot');
        if (name !== null) armThemeSlot(name);
        return;
      }
      const swatch = event.target.closest('.theme-swatch');
      if (swatch === null) return;
      if (themeArmed === '') {
        paintThemeArmed(true);
        return;
      }
      const at = Number(swatch.getAttribute('data-swatch'));
      if (!Number.isInteger(at) || at < 0 || at >= SWATCH_COLORS.length) return;
      const color = SWATCH_COLORS[at];
      const target = themeArmed;
      themeArmed = '';
      if (themeRows[target] !== undefined) themeRows[target].box.removeAttribute('armed');
      paintThemeArmed(false);
      void sendThemeColors({ [target]: { r: color.r, g: color.g, b: color.b } });
    });
    /* Tabbing into a row's field selects that row too, so a keyboard player can arm a colour the
       same way a pointing player does by pressing it. */
    document.addEventListener('focusin', function (event) {
      if (event.target.closest === undefined) return;
      const field = event.target.closest('input[data-field="theme-color"]');
      if (field === null) return;
      const name = field.getAttribute('data-slot');
      if (name !== null) armThemeSlot(name);
    });
  }

  /* The mock switch (ask 1): `.env` only says where the switch starts, this is where the player
     moves it. The state on the card comes from the status payload, so the console names the
     source the wall is actually being fed — the capture file the replay is on is named too, which
     is what makes "the wall is lying" answerable rather than a guess. */
  async function setMock(on) {
    const response = await fetch(apiPath('mock'), {
      method: 'PUT',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ on: on }),
    });
    let answer = null;
    try {
      answer = await response.json();
    } catch {
      answer = null;
    }
    if (answer !== null && answer.ok === true) {
      noteAction(answer.note === undefined ? 'The mock switch moved.' : String(answer.note), 'ok');
      await refreshStatus();
      paint(['telemetry', 'mock']);
      return;
    }
    const reason = answer !== null && answer.error !== undefined ? String(answer.error) : `http ${response.status}`;
    noteAction(`The switch was not moved: ${reason}`, 'bad');
    renderActions();
  }

  function cardMock(mock) {
    if (mock === null || mock === undefined) {
      return card('Mock replay', 'dim', [block('no mock replay on this app', 'dim')]);
    }
    const rows = [
      ['Replay', mock.enabled ? 'ON — the capture files are the source' : 'off — the game is the source', mock.enabled ? 'warn' : 'ok'],
      ['Fixture', mock.fixture === null ? 'not running' : String(mock.fixture), mock.enabled ? 'warn' : 'dim'],
    ];
    const body = [pairList(rows), block(mock.note, mock.enabled ? 'warn' : 'dim')];
    if (mock.enabled) {
      body.push(block('DB rows from a mock run are not a flight record.', 'warn'));
    }
    body.push(pairList([
      ['Turn the replay on', mock.enabled ? 'it is already on' : 'press the button', 'ok'],
      ['Turn it off', mock.enabled ? 'press the button' : 'it is already off', 'ok'],
    ]));
    body.push(button('replay the capture files', function () {
      void setMock(true);
    }));
    body.push(button('stop the replay', function () {
      void setMock(false);
    }));
    return card('Mock replay', mock.enabled ? 'warn' : 'nav', body, 'console-card-wide');
  }

  /* The on-foot display switches: ship-only panels (the ship's flight, shields, hull, power,
     weapons and annunciator readings) leave the wall while the player is on foot, while the
     independent always-show checkbox keeps the 2x2 ship/pilot hologram on screen. Neither changes
     the layout; suit, helmet and browser panels always stay. */
  async function setOnFoot(change) {
    const response = await fetch(apiPath('on-foot'), {
      method: 'PUT',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify(change),
    });
    let answer = null;
    try {
      answer = await response.json();
    } catch {
      answer = null;
    }
    if (answer !== null && answer.ok === true) {
      noteAction(answer.note === undefined ? 'The on-foot switch moved.' : String(answer.note), 'ok');
      await refreshStatus();
      paint(['onfoot']);
      return;
    }
    const reason = answer !== null && answer.error !== undefined ? String(answer.error) : `http ${response.status}`;
    noteAction(`The on-foot switch was not moved: ${reason}`, 'bad');
    renderActions();
  }

  function cardOnFoot(status) {
    const onFoot = status === null || status === undefined ? null : status.onFoot;
    if (onFoot === null || onFoot === undefined) {
      return card('On foot', 'dim', [block('this app has no on-foot switch — every panel stays on the wall', 'dim')]);
    }
    const hide = onFoot.hideShip === true;
    const holo = onFoot.alwaysShowHolo === true;
    const show = !hide;
    const now = status.mode === 'foot'
      ? (hide
          ? (holo ? 'on foot — ship-only panels are hidden; the pilot hologram stays' : 'on foot — ship-only panels are hidden now')
          : 'on foot — every panel is still painted')
      : status.mode === 'ship'
        ? 'in a ship — the switches wait for on foot'
        : 'no actor — nothing is hidden right now';
    const rows = [
      ['Show ship panels on foot', show ? 'on — every panel stays on the wall on foot' : 'off — ship-only panels leave the wall on foot', show ? 'ok' : 'dim'],
      ['Always show ship/pilot holo', holo ? 'on — the 2x2 hologram stays on screen on foot' : 'off — the hologram follows the ship-panel switch', holo ? 'ok' : 'dim'],
      ['Right now', now, hide && status.mode === 'foot' ? 'warn' : 'dim'],
    ];
    const controls = document.createElement('div');
    controls.className = 'console-check-row';
    controls.appendChild(checkControl('Show ship panels on foot', show, 'on-foot-show-ship', function (checked) {
      void setOnFoot({ hideShip: !checked });
    }));
    controls.appendChild(checkControl('always show ship/pilot holo', holo, 'always-show-holo', function (checked) {
      void setOnFoot({ alwaysShowHolo: checked });
    }));
    const body = [
      pairList(rows),
      controls,
      block('Ship-only readings are the flight, nav, ship, power, annunciators and weapons telemetry groups. Location, suit vitals, environment, helmet, diagnostics and player panels stay. Always show ship/pilot holo keeps the 2x2 square on foot and swaps it to the pilot hologram.', 'dim'),
    ];
    return card('On foot', hide ? 'foot' : 'nav', body);
  }

  function cardLog(log) {
    if (log === null || log === undefined) {
      return card('Game log', 'dim', [block('no game log layer on this app', 'dim')]);
    }
    const found = log.liveFolders === undefined ? [] : log.liveFolders;
    if (log.root === null) {
      const ask = [paragraph('No game log folder yet. The wall marks damage only from the game\'s own log: type the folder that holds the game — the app looks for a Live or Legacy branch under it and reads the log in the one that exists — or type the branch itself.')];
      ask.push(logBox());
      if (found.length > 0) {
        ask.push(block('The app listed live branch folders under the path you named. Press one instead of typing the path.', 'ok'));
        for (const folder of found) ask.push(paragraph(String(folder), 'dim'));
        for (const box of branchButtons(found)) ask.push(box);
      } else if (log.error !== null && log.error !== undefined) {
        ask.push(block(String(log.error), 'bad'));
      }
      return card('Game log', 'warn', ask);
    }
    const said = log.shipDamageLines.concat(log.suitDamageLines);
    const rows = [
      ['Live folder', log.root, 'ok'],
      ['Branch', log.branch === null || log.branch === undefined ? 'the folder you named' : String(log.branch), 'dim'],
      ['Found by', log.source === 'windows-registry' ? "the game's own registry entry" : 'typed by you', 'dim'],
      ['Log file', log.file === null ? 'none' : log.file, log.file === null ? 'warn' : 'ok'],
      ['Reading', log.watching ? 'following it as the game writes' : 'not following', log.watching ? 'ok' : 'warn'],
      ['Lines read', String(log.linesRead), 'dim'],
      ['Ship damage', String(log.shipDamageLines.length), log.shipDamageLines.length > 0 ? 'bad' : 'dim'],
      ['Suit injury', String(log.suitDamageLines.length), log.suitDamageLines.length > 0 ? 'bad' : 'dim'],
    ];
    const body = [pairList(rows)];
    /* The lines are quoted verbatim, newest last — the player reads what the game wrote, not
       a paraphrase. */
    if (said.length > 0) body.push(list(said.slice(-8), 'bad'));
    if (log.error !== null && log.error !== undefined) body.push(block(String(log.error), 'warn'));
    /* The named folder had no log in it, but the app listed branches under it: press one. This
       is the player's own example — a library root whose Live branch holds the log. */
    if (log.file === null && found.length > 0) {
      body.push(block('The app listed live branch folders under that path and found no game.log in any of them. Press one to try it again, or name the branch folder itself.', 'warn'));
      for (const folder of found) body.push(paragraph(String(folder), 'dim'));
      for (const box of branchButtons(found)) body.push(box);
    }
    body.push(logBox());
    return card('Game log', log.file === null ? 'warn' : 'life', body);
  }

  /* The version check. Both numbers are files that came with the code — `package.json` names the
     build that is running, `version.txt` at the repo root names the newest published release —
     and neither is a `.env` key: `.env` is the one file a player keeps when they update, so a
     version left in it would keep the old number on the new build and the check would lie.
     Nothing here fetches anything either: the card hands the release address over, it does not
     open it, which is also what keeps `npm test` off the network. */
  function cardUpdate(update) {
    if (update === null || update === undefined) {
      return card('Update Now', 'dim', [block('This build carries no version to compare against, so there is nothing to check.', 'dim')]);
    }
    const needed = update.needed === true;
    const named = update.url !== null && update.url !== undefined;
    const rows = [
      ['This build', update.current === '' ? 'not named' : String(update.current), update.current === '' ? 'warn' : 'dim'],
      ['Newest published', update.latest === null ? 'none named' : String(update.latest), update.latest === null ? 'warn' : 'dim'],
      ['Update available', needed ? 'yes' : 'no', needed ? 'warn' : 'ok'],
      /* The app's own reason, in its own words: the card is the fact, and a card that only
         said yes or no could not say why. */
      ['Why', update.note === undefined || update.note === '' ? 'nothing further named' : String(update.note), 'dim'],
    ];
    if (named) rows.push(['Get it from', String(update.url), 'dim']);
    const body = [pairList(rows)];
    if (needed) {
      body.push(block('A newer version is published for this tool. Replace this build with it and keep your own file of settings: nothing about your setup lives in the version numbers.', 'warn'));
      if (named) {
        body.push(button('copy release address', function () { void copyLink(String(update.url), 'release address'); }));
      }
      body.push(block('Both numbers live with the code: the running one is the version field of this build, the published one is version.txt at the repo root. A build that has never been published says no rather than guessing.', 'dim'));
    } else if (update.latest === null || update.latest === '') {
      body.push(block('Nothing is published to compare against, so this build cannot know whether a newer one exists. The check is off, not passed.', 'dim'));
    } else {
      body.push(block('This build is the newest version published beside the code. Nothing to update.', 'ok'));
    }
    return card(needed ? 'Update Now' : 'Version', needed ? 'warn' : 'nav', body);
  }

  /* Each card is a named element rebuilt from scratch by its pure builder, so nothing is patched
     in place. The page builds every card once at launch and again only on the refresh button; an
     edit rebuilds the cards it changed, and the picker and layout map compare their own signatures
     via `paintEditorCards` so an unrelated edit never resets their scrollbar. */
  const builders = {
    telemetry: function () { return cardConnection(data.status); },
    /* The switch's own card: `data.status.mock` is the app's answer for what the wall is being
       fed, so the card and the wall cannot disagree about whether a reading came from the game. */
    mock: function () { return cardMock(data.status.mock); },
    onfoot: function () { return cardOnFoot(data.status); },
    coverage: function () { return cardCoverage(data.status.coverage); },
    /* The editor's own document, not the last one fetched: a committed drag or a pulled preset
       changes the wall before the next refresh arrives, and the map must show what was saved. */
    layout: function () {
      return cardLayout(editor.layout === null ? data.layout : editor.layout, editor.grid === null ? data.grid : editor.grid, data.status.unplaced, data.status.coverage);
    },
    picker: function () { return cardPicker(data.status.noData); },
    consent: function () { return cardConsent(data.status.consent); },
    db: function () { return cardDb(data.status.db); },
    models: function () { return cardModels(data.status.models); },
    attitude: cardAttitude,
    trends: function () { return cardTrends(data.trends); },
    sessions: function () { return cardSessions(data.sessions, data.summary); },
    events: function () { return cardEvents(data.events); },
    log: function () { return cardLog(data.status.log); },
    links: function () { return cardLinks(data.links); },
    /* The launch this app made (or refused): the card reads the app's own answer, so the page and
       the boot log say one thing about whether a browser was asked — and the clickable addresses
       are the ones `links` carries, never a second pair. */
    openpages: function () { return cardPages(data.links, data.status.launch); },
    cfg: function () { return cardUserCfg(data.status.userCfg); },
    /* Rebuilt on refresh so a controller plugged in after load is picked up and the framed
       reader re-reads the Gamepad API; between refreshes the frame keeps its own tick. */
    reader: function () { return cardHotasReader(); },
    sticks: function () { return cardSticks(); },
    sticklabels: function () { return cardStickLabels(); },
    buttons: function () { return cardButtons(); },
    /* Rebuilt from the app's answer for the palette — both `GET /theme` at launch and the
       `PUT /api/theme` replies — so the card always shows the colours the wall is painted in,
       never what the page last asked for. */
    theme: function () { return cardTheme(data.theme); },
    /* The look numbers beside the colours, read from `GET /api/look` at launch and refresh and
       left untouched by a failed edit until the app accepts the new value. */
    look: function () { return cardLook(data.look); },
    /* Rebuilt on refresh from the app's own answer — the two files beside the code — so the card
       and the alert at the top of the page read one version truth, never two. */
    update: function () { return cardUpdate(data.status.update); },
    /* The log's own records, the notices it carries, and the telemetry events, oldest first: one
       card reads the feed `src/game-log.ts` built, so it cannot disagree about what happened. */
    feed: function () { return cardFeed(data.status.log, data.events); },
  };

  /* The five groups, in the player's reading order: Overlay is the wall itself — what the app did
     with this machine's browser and the addresses to reach the pages, the map, the panel
     list, the coverage cost, the addresses to copy, the wall colours and Look — so they are the
     first thing on the page at 1080p. Settings is everything the player configures about what
     the overlay does: the mock switch, the on-foot switch, the launch choice, the hull caches,
     and whether this build is the newest one published. HOTAS holds the stick reader link, the
     stick boxes and the button list.
     Connections & logs is the feeds, the game PC's own lines, the record and the archive.
     Dashboard is the reading of the session itself — what the game logged as missions,
     objectives, contracts and notices, and what it said about the player's damage — beside the
     two log cards, which live here rather than in Connections & logs so one card ever reads a
     feed. The flat order is each group's order, so `cardOrder`, the dismissal and the grips all
     keep working — a grip can only drag a card over the cards of its own group, because the
     other groups are hidden. */
  const TAB_CARDS = {
    overlay: ['layout', 'picker', 'coverage', 'links', 'theme', 'look'],
    settings: ['mock', 'onfoot', 'openpages', 'models', 'update'],
    hotas: ['reader', 'sticks', 'sticklabels', 'buttons'],
    data: ['telemetry', 'attitude', 'consent', 'db', 'cfg', 'trends', 'sessions'],
    dashboard: ['feed', 'log', 'events'],
  };
  const CARD_TABS = {};
  for (const tabName of Object.keys(TAB_CARDS)) {
    for (const cardKey of TAB_CARDS[tabName]) CARD_TABS[cardKey] = tabName;
  }
  const CARD_ORDER = TAB_CARDS.overlay.concat(TAB_CARDS.settings).concat(TAB_CARDS.hotas).concat(TAB_CARDS.data).concat(TAB_CARDS.dashboard);

  /* The cards an edit repaints directly. The console never repaints on a timer: the full page
     is built once at launch and again only when the refresh button is pressed, while an edit
     repaints the cards it changed (`EDIT_CARDS` here, the picker and map through
     `paintEditorCards`'s own signatures). */
  const EDIT_CARDS = ['coverage'];

  const cardElements = {};

  /* A card's width, when the player set one by grabbing its border. It lives here with the
     card order because it is this page's own look — never sent anywhere, never the server's —
     and it is re-stamped on every rebuilt box, which is what keeps a resized card resized
     after a refresh. Inside a row the stylesheet's own readable minimum decides how far a
     width reaches; a lone card just becomes narrower, which is how a wide line stops needing
     its card's scrollbar. */
  const cardWidth = {};

  function applyWidth(box, key) {
    const px = cardWidth[key];
    if (px === undefined) {
      box.style.width = '';
      box.style.flex = '';
      return;
    }
    /* A width the player set is the width the card gets. `flex: none` is what makes it so inside
       a row: the row's own rule shares its width between the cards, and a sized card keeps out of
       that share. Outside a row only the width matters. It is a page-local look either way, never
       something the server is told. */
    box.style.flex = 'none';
    box.style.width = `${px}px`;
  }

  /** The bounds of a hand-set card width. The maximum is deliberately wider than the page: the
      ask is that a row of three readable cards overflows and the page grows a horizontal
      scrollbar, so a card may be asked for wider than the viewport. The minimum is the width a
      card's own text still reads at, which is the same floor the stylesheet keeps a row at. */
  const CARD_MIN_WIDTH = 220;
  const CARD_MAX_WIDTH = 2000;

  function clampWidth(px) {
    const wanted = Number(px);
    if (!isFinite(wanted)) return 0;
    const whole = Math.round(wanted);
    if (whole < CARD_MIN_WIDTH) return CARD_MIN_WIDTH;
    return whole > CARD_MAX_WIDTH ? CARD_MAX_WIDTH : whole;
  }

  /** The element a card lives in: its row wrapper when the player dropped it beside another card,
      the shared pair for the map and picker, else its tab grid. */
  function cardHost(key) {
    if (PAIR_CARDS[key] === true) return pairHost;
    const previous = cardElements[key];
    /* A rebuilt card goes back where its old box was, and a card in a row belongs to that row:
       sending it to the grid instead would take a side-by-side card back to full width. */
    if (previous !== undefined && previous.parentNode !== null && previous.parentNode.className === 'console-row') {
      return previous.parentNode;
    }
    return grids[CARD_TABS[key]];
  }

  /** Rebuild one card and put it where the old one was, so the card order never changes. */
  function swapCard(key) {
    const box = builders[key]();
    const previous = cardElements[key];
    /* The group is the card's own, decided by its key alone — a rebuilt card cannot end up in
       another tab, which is what keeps a typed mapping's card on the tab the player reads, and
       the map and picker stay inside their shared row. */
    const host = cardHost(key);
    if (previous === undefined) host.appendChild(box);
    else {
      /* The new box goes in before the old one comes out, and only then does it inherit the offset:
         a detached element has no scroll area, so carrying first would be carrying nothing. */
      host.insertBefore(box, previous);
      carryScroll(previous, box);
      host.removeChild(previous);
    }
    /* The key is stamped here rather than in the builder: it is what a press on the card's own
       controls resolves to, and a rebuilt card that lost it would answer a drag with nothing.
       The dismissal lives in `dismissed`, so a repaint carries it over rather than opening a
       card the player had closed. */
    box.setAttribute('data-card', key);
    applyDismissal(box, key);
    applyWidth(box, key);
    cardElements[key] = box;
    if (key === 'picker') restorePickerScroll();
  }

  /* A card that still scrolls keeps the offset the player was reading at. Long cards now expand
     so the page scrolls vertically, but a wide line still scrolls across its own card, and a
     rebuilt card starts at the top — which is what made the list jump away mid-read. The browser
     clamps the carried value to the new content, so a list that got shorter lands at its own
     edge. */
  function carryScroll(from, to) {
    if (from.scrollTop !== 0) to.scrollTop = from.scrollTop;
    if (from.scrollLeft !== 0) to.scrollLeft = from.scrollLeft;
    const boxes = from.querySelectorAll('pre');
    const next = to.querySelectorAll('pre');
    for (let i = 0; i < boxes.length && i < next.length; i += 1) {
      if (boxes[i].scrollTop !== 0) next[i].scrollTop = boxes[i].scrollTop;
      if (boxes[i].scrollLeft !== 0) next[i].scrollLeft = boxes[i].scrollLeft;
    }
  }

  /* The same promise across a closed tab: a group that is `hidden` has no layout box, so its
     cards' offsets read 0, and a card rebuilt while its group is closed would carry nothing back.
     So the offsets are remembered here rather than read off a hidden box — `keepScroll` records
     what a card reports while its group is open, `restoreScroll` writes the remembered values,
     and `showTab` calls it after a group is shown, because setting an offset on a box with no
     layout does nothing. */
  const scrollKept = {};

  function keepScroll(box) {
    const key = box.getAttribute('data-card');
    if (key === null || grids[CARD_TABS[key]].hidden === true) return;
    const pres = [];
    for (const inner of Array.from(box.querySelectorAll('pre'))) pres.push({ top: inner.scrollTop, left: inner.scrollLeft });
    scrollKept[key] = { top: box.scrollTop, left: box.scrollLeft, pres: pres };
  }

  function restoreScroll(box) {
    const key = box.getAttribute('data-card');
    const kept = key === null ? undefined : scrollKept[key];
    if (kept === undefined) return;
    box.scrollTop = kept.top;
    box.scrollLeft = kept.left;
    const next = box.querySelectorAll('pre');
    for (let i = 0; i < kept.pres.length && i < next.length; i += 1) {
      next[i].scrollTop = kept.pres[i].top;
      next[i].scrollLeft = kept.pres[i].left;
    }
  }

  function repaint(keys) {
    if (data.status === null || data.layout === null || data.grid === null || data.links === null) return;
    for (const key of keys) swapCard(key);
  }

  function renderHead() {
    while (head.firstChild !== null) head.removeChild(head.firstChild);
    const title = document.createElement('h2');
    title.textContent = `${data.status.connection.state} · ${data.status.mode} · ${data.status.coverage.cells} cells`;
    head.appendChild(title);
  }

  /* The actions block stays hidden (`display: none`) until there is something to do, so a
     healthy console shows nothing rather than a wall of instructions. */
  function renderActions() {
    while (actions.firstChild !== null) actions.removeChild(actions.firstChild);
    if (data.status.coverage.allowed === false) {
      actions.className = 'console-actions-on';
      const note = document.createElement('pre');
      note.setAttribute('data-tone', 'bad');
      const coverage = data.status.coverage;
      const why = coverage.maxSlots !== null && coverage.maxSlots !== undefined
        ? 'hard slot limit reached - raise coverage or slot max in settings'
        : 'hard percentage coverage limit reached - raise coverage or slot max in settings';
      note.textContent = why;
      actions.appendChild(note);
    }
    if (data.status.db.enabled && !data.status.db.ok) {
      actions.className = 'console-actions-on';
      const note = document.createElement('pre');
      note.setAttribute('data-tone', 'bad');
      note.textContent = `DB drift: apply ${data.status.db.migrate === null ? 'deploy/db-init.sql' : data.status.db.migrate} — writes are disabled until the table matches.`;
      actions.appendChild(note);
    }
    for (const entry of actionNotes) {
      actions.className = 'console-actions-on';
      const note = document.createElement('pre');
      if (entry.tone !== undefined) note.setAttribute('data-tone', entry.tone);
      note.textContent = entry.text;
      actions.appendChild(note);
    }
  }

  /** Paint the cards a payload can change, and nothing else. */
  function paint(keys) {
    if (data.status === null || data.layout === null || data.grid === null || data.links === null) return;
    root.className = 'console-on';
    renderHead();
    for (const key of keys) swapCard(key);
    renderActions();
  }

  /* The picker and the map only repaint when their own content moves: an edit elsewhere must
     not rebuild 140 lines and reset the scrollbar. */
  let lastPicker = '';
  let lastLayout = '';

  function editorSignatures() {
    const order = pickerOrder();
    const usedIds = [];
    const availableIds = [];
    for (const panel of order.ordered) {
      if (order.placed[panel.id] !== undefined) usedIds.push(panel.id);
      else availableIds.push(panel.id);
    }
    /* The highlight is in both keys because it is drawn by both cards: the row in this one and the
       panel's boxes in the Layout card. One value decides both, so the two cannot be repainted
       apart and a row can never be paired with the boxes of another panel. */
    const pickerKey = `${data.status.noData.join(',')}|${usedIds.join(',')}|${availableIds.join(',')}|${highlightId}`;
    /* The `off` flag is in the key because it changes what the map paints: a placed square held
       off the grid shows `drop`, and a repaint has to happen for the player to see it. */
    const layoutKey = `${JSON.stringify(editor.layout === null ? data.layout : editor.layout)}|${data.status.coverage.paintedPx}|${editor.drag === null ? '' : editor.drag.id}|${editor.drag !== null && editor.drag.off === true ? 'off' : ''}|${data.saved.join(',')}|${highlightId}`;
    return { pickerKey: pickerKey, layoutKey: layoutKey };
  }

  function paintEditorCards() {
    if (data.status === null || data.layout === null || data.grid === null) return;
    const keys = editorSignatures();
    if (keys.pickerKey !== lastPicker) {
      lastPicker = keys.pickerKey;
      swapCard('picker');
    }
    if (keys.layoutKey !== lastLayout) {
      lastLayout = keys.layoutKey;
      swapCard('layout');
    }
  }

  const data = {
    status: null,
    layout: null,
    grid: null,
    panels: [],
    events: [],
    trends: [],
    sessions: [],
    summary: null,
    links: null,
    saved: [],
    theme: null,
    look: null,
    logHistory: null,
  };

  /* The fields the trends card draws: the four the player actually watches across a run, and
     every one is a promoted column in the shipped SQL, so the chart is the archive's numbers. */
  const TREND_FIELDS = ['hull', 'shields', 'speed', 'qt_fuel'];

  async function fetchJson(path) {
    const response = await fetch(apiPath(path));
    if (!response.ok) throw new Error(`http ${response.status}`);
    const body = await response.json();
    return body;
  }

  /* One fetch per endpoint, each kept separate so a 404 on the stats routes (DB off) cannot
     blank the cards the rest of the payload filled. */
  async function grab(path) {
    try {
      return await fetchJson(path);
    } catch {
      return null;
    }
  }

  async function refresh() {
    const state = await grab('state');
    if (state !== null) {
      data.status = state.status;
      data.layout = state.layout;
      data.grid = state.grid;
      data.links = state.links;
    }
    const panels = await grab('panels');
    if (panels !== null) data.panels = panels.panels;
    const events = await grab('events');
    if (events !== null) data.events = events;
    /* Bounded persisted game-log history. One fetch at launch/refresh; selecting another session
       fetches only that session's bounded records. Never a timer and never a second socket. */
    const history = await grab('log-history');
    if (history !== null) data.logHistory = history;
    const chosenLog = resolveFeedSelection();
    if (chosenLog !== 'live' && (history === null || history.selected !== chosenLog)) {
      const chosen = await grab(`log-history?session=${encodeURIComponent(chosenLog)}`);
      if (chosen !== null) data.logHistory = chosen;
    }
    /* The names on disk, so the card can say what is there to load before the player presses save. */
    const saved = await grab('layout/saved');
    if (saved !== null && saved.names !== null && saved.names !== undefined) data.saved = saved.names;
    /* The wall's colours, so the theme card's boxes arrive full of what the wall paints now —
       the app always answers, shipped values and all. */
    const theme = await grab('theme');
    if (theme !== null) data.theme = theme;
    /* The look numbers and their bounds, read from the app so a slider's range is the server's
       own and the values arrive as the values the wall paints now. */
    const look = await grab('look');
    if (look !== null) data.look = look;
    const catalogue = await grab('catalogue');
    const labels = {};
    if (catalogue !== null) {
      for (const field of catalogue.fields) labels[field.id] = field.label;
    }
    const trends = [];
    for (const field of TREND_FIELDS) {
      const series = await grab(`stats/series?field=${encodeURIComponent(field)}&window=1h&bucket=1m`);
      if (series === null) continue;
      trends.push({
        label: labels[field] === undefined ? field : labels[field],
        points: series.points,
        min: series.min,
        max: series.max,
        avg: series.avg,
        last: series.last,
        samples: series.samples,
      });
    }
    data.trends = trends;
    const sessions = await grab('stats/sessions?limit=20');
    if (sessions !== null) data.sessions = sessions.sessions;
    const summary = await grab('stats/summary?window=7d');
    if (summary !== null) data.summary = summary.summary;
    /* The editor adopts the server's document on every read, so the map the player drags on
       is the wall the server just composed — and it never adopts mid-drag. */
    syncEditor();
    /* The page is built once at launch and again only on the refresh button, in the current
       reading order, keeping dismissals, tab choice and typed fields intact. */
    paint(cardOrder);
    reflowCards();
    const keys = editorSignatures();
    lastPicker = keys.pickerKey;
    lastLayout = keys.layoutKey;
    showAlert(data.status);
    return state !== null;
  }

  /* Re-read just the status payload after an action (mock switch, log folder) so the card
     shows the server's new answer without waiting for the player to press refresh. */
  async function refreshStatus() {
    const state = await grab('state');
    if (state === null) return false;
    data.status = state.status;
    data.layout = state.layout;
    data.grid = state.grid;
    data.links = state.links;
    syncEditor();
    showAlert(data.status);
    return true;
  }

  /* The top-of-page warning. The app's own check answered `needed`, so the only thing left to
     decide here is whether the warning is drawn — and it is drawn from the same answer the
     Settings card reads, never a second guess. It stays hidden until a newer published release
     exists and disappears when the check turns off or says the running build is the published
     one. A press moves to the tab the card lives in and scrolls to that card, which is the whole
     point of the warning: it tells the player where to act without leaving this read. */
  function showAlert(data) {
    const update = data && data.update ? data.update : null;
    if (alert === null || update === null || update.needed !== true) {
      if (alert !== null) alert.hidden = true;
      return;
    }
    if (alertBody(alert, update) !== true) {
      alert.hidden = true;
      return;
    }
    alert.hidden = false;
  }

  function alertBody(host, update) {
    host.replaceChildren();
    const title = document.createElement('h3');
    title.textContent = 'An update is available';
    const line = document.createElement('p');
    line.textContent = `This build is ${String(update.current)}; a newer release, ${String(update.latest)}, is published.`;
    const why = document.createElement('p');
    why.textContent = String(update.note);
    const address = document.createElement('button');
    address.textContent = 'Open Settings where the update card is';
    address.setAttribute('data-action', 'update-alert');
    host.append(title, line, why, address);
    return host.children.length === 4;
  }

  function bindAlertPress() {
    document.addEventListener('click', function (event) {
      if (alert === null || alert.hidden === true) return;
      if (!alert.contains(event.target)) return;
      showTab('settings');
      scrollToCard('update');
    });
  }

  /* The card the warning points at, brought on screen. The page is the only vertical scroller
     (`#console`, fixed with `overflow: auto`), so the way to move the reading is a scroll of
     that box — nothing about the card is rebuilt, so its order, dismissal state and typed
     fields are untouched by the press. A card already whole on screen is left where it is. */
  function scrollToCard(key) {
    const card = document.querySelector(`.console-card[data-card="${key}"]`);
    if (card === null) return;
    const where = card.getBoundingClientRect();
    if (where.height <= 0) return;
    const frame = root.getBoundingClientRect();
    if (where.top >= frame.top && where.bottom <= frame.bottom) return;
    const wanted = root.scrollTop + (where.top - frame.top) - 12;
    root.scrollTop = wanted < 0 ? 0 : wanted;
  }

  /** Is this a press on the `remove` word beside a highlighted row? */
  function isRemoveWord(target) {
    return target !== null && target.className !== undefined && String(target.className).indexOf('picker-remove') >= 0;
  }

  /* §7-1: the pointer. A picker line or a painted map cell names a panel; grabbing either starts a
     drag, moving snaps the slot to whole cells, and letting go commits — or flashes red and puts
     the slot back when the target cell is already painted, or sends a placed panel back to the
     picker when the release is off the map. Nothing here decides whether the wall changes: the
     server does, and this only ever sends the document it was given. */
  function bindPointer() {
    document.addEventListener('pointerdown', function (event) {
      /* `button` is 0 for a primary mouse press and -1 for a touch or pen, which Firefox reports and
         Chromium does not; both grab a panel, only a right or middle button does not. */
      if (event.button > 0 || editor.layout === null) return;
      /* A picker row must remain grabbable even when the map is collapsed, so measuring the map is
         best-effort here; `cellAt` itself returns null while there is no map to hit. */
      measureMap();
      const id = panelFromCard(event.target);
      if (id === null) return;
      /* The word beside a highlighted row is a press, not a grab: it removes the panel through the
         same edit as releasing it off the map, and the grab is never started. It is answered
         before the grab because the word sits inside the very row that is grabbed. */
      if (isRemoveWord(event.target)) {
        void removePanelFrom(JSON.stringify(editor.layout), id);
        return;
      }
      editor.flash = false;
      const wasHighlighted = slotOf(id) !== null && highlightId === id;
      beginDrag(id, event.clientX, event.clientY, zoneFromTarget(event.target));
      if (editor.drag === null) return;
      if (wasHighlighted) editor.drag.wasHighlighted = true;
      /* A panel already on the wall pairs its row with its boxes on the map; a panel under
         Available has no box, so a press there stays only the grab it always was. */
      if (editor.drag.placed === true && wasHighlighted !== true) highlightPanel(id);
      paintEditorCards();
    });
    document.addEventListener('pointermove', function (event) {
      if (editor.drag === null) return;
      const drag = editor.drag;
      /* A press that travelled more than a few pixels is a drag; one that stayed where it was
         pressed is a click, and a click is what turns a pairing off again. */
      const dx = event.clientX - drag.press.x;
      const dy = event.clientY - drag.press.y;
      if (drag.moved !== true && dx * dx + dy * dy > CLICK_TRAVEL_PX * CLICK_TRAVEL_PX) drag.moved = true;
      const changed = moveDrag(event.clientX, event.clientY);
      paintDropZones(editor.drag);
      moveDragGhost(event.clientX, event.clientY);
      if (changed) paintEditorCards();
    });
    document.addEventListener('pointerup', function () {
      if (editor.drag === null) return;
      const drag = editor.drag;
      /* The release is the end of the drag, so the shadow that rode the cursor goes away here —
         every branch below is a release. */
      hideDragGhost();
      /* A press that never travelled is a click, and a click on a row that is already paired is a
         second press of the same look — the pairing is what the player wanted off, and the `remove`
         word is what deletes it. This is checked before the release branches because a click never
         moves the pointer, so `drag.zone` is still whatever the press itself learned. */
      if (drag.moved !== true && drag.wasHighlighted === true) clearHighlight();
      /* Available -> Used is the add gesture: the panel lands on the centre clockwise spiral and
         the server judges the resulting document. */
      if (drag.fromZone === 'available' && drag.zone === 'used') {
        void addAtSpiral();
        return;
      }
      /* A placed panel released back on Used stays where it was before the grab. */
      if (drag.fromZone !== 'available' && drag.zone === 'used') {
        /* A click on a row that was already paired is a second press of the same thing: the
           pairing is what the player wanted off, so it is cleared rather than re-lit. The
           `remove` word is what deletes it. */
        if (drag.moved !== true && drag.wasHighlighted === true) clearHighlight();
        abortDrag();
        paintEditorCards();
        return;
      }
      /* Released off the map over a panel that was on the wall, or from Used onto Available: remove
         it. The collision check is skipped because nothing is being parked anywhere. */
      if (drag.placed === true && drag.off === true) {
        void removeDrag();
        return;
      }
      /* A Used row dragged out of its column without landing on the map or Available is a cancel,
         not a document edit. */
      if (drag.fromZone === 'used' && (drag.enteredMap !== true || drag.overMap !== true)) {
        abortDrag();
        paintEditorCards();
        return;
      }
      if (drag.slot !== null && collides(drag.slot, drag.id)) {
        cancelDrag();
        paintEditorCards();
        return;
      }
      void commitDrag();
    });
    document.addEventListener('dragend', function () {
      if (editor.drag !== null) {
        hideDragGhost();
        cancelDrag();
        paintEditorCards();
      }
    });
  }

  /* §7-16: the cards are the player's to arrange. A grip on a title bar drags that card to
     whatever card the pointer is over: a mostly-vertical drag puts it above or below that card
     by which half of it is under the pointer, and a mostly-horizontal one puts it beside it —
     the two then share a row and split the page's width. A press on a card's own button
     dismisses it, which leaves only its title bar on the page and sorts it below every card
     still showing; expanding it opens it where it was left, because opening a card is not a
     request to move it. The order is this page's own: it is a reading order, never something
     the server knows, so it is never sent anywhere, and a rebuild of a card keeps its place
     because `swapCard` puts the new box where the old one was. */
  const cardOrder = CARD_ORDER.slice();
  /* The long logs start dismissed: the first thing a player wants is the wall, not a trend
     chart they have to scroll past it to see. One press opens any card that is out of the way. */
  const dismissed = { trends: true, sessions: true, events: true };
  let cardDrag = null;
  /* The open group. The page's own markup opens Overlay — the wall comes first — so this only
     ever moves with a press on a tab button, through `showTab`. */
  let activeTab = 'overlay';

  /* Cards the player dropped beside each other share a row. The order stays the ONE flat reading
     list it has always been: `beside` only says a card continues the row of the card before it,
     so dismissal, the tab groups and the grips keep working, and a row is a wrapper built here
     rather than a second order to keep in step. A row of one is no row at all — a lone card stays
     a direct child of its grid and keeps the full-width reading look. */
  const beside = {};

  /** Put the cards back in DOM order: the ones still showing first, in `cardOrder`, then the
      dismissed ones in the same order below them — which is what "dismissed sorts to the bottom"
      means without rewriting the player's own order of the cards they still read. The bottom is
      each group's bottom: a dismissed card belongs to its tab, not to the top of another one. */
  function reflowCards() {
    const visible = [];
    const hidden = [];
    for (const key of cardOrder) {
      if (dismissed[key] === true) hidden.push(key);
      else visible.push(key);
    }
    /* The blocks in reading order: the map and the panel list are two halves of one shared row
       that has its own wrapper, and any other card either stands alone or joins the run before it. */
    const blocks = [];
    for (const key of visible.concat(hidden)) {
      if (PAIR_CARDS[key] === true) {
        blocks.push({ pair: true, tab: CARD_TABS[key], keys: [key] });
        continue;
      }
      const tab = CARD_TABS[key];
      const last = blocks.length === 0 ? undefined : blocks[blocks.length - 1];
      if (last !== undefined && !last.pair && last.tab === tab && beside[key] === true) last.keys.push(key);
      else blocks.push({ pair: false, tab: tab, keys: [key] });
    }
    /* Empty the grids first, rows and all: a leftover empty wrapper would be a gap on the page,
       and moving each card with `appendChild` is what keeps one DOM order rather than a copy of
       one — the old boxes are the new boxes, so their scroll offsets and typed fields survive. */
    for (const tabName of Object.keys(grids)) {
      const grid = grids[tabName];
      for (const child of Array.from(grid.children)) grid.removeChild(child);
    }
    let pairPlaced = false;
    for (const block of blocks) {
      const grid = grids[block.tab];
      if (block.pair) {
        for (const key of block.keys) {
          const el = cardElements[key];
          if (el !== undefined) pairHost.appendChild(el);
        }
        if (!pairPlaced) {
          /* The pair travels as one row: its position is where its first card appears in the
             reading order, and the two cards stay side by side inside it whatever the DOM order. */
          grid.appendChild(pairHost);
          pairPlaced = true;
        }
        continue;
      }
      if (block.keys.length === 1) {
        const el = cardElements[block.keys[0]];
        if (el !== undefined) grid.appendChild(el);
        continue;
      }
      const row = document.createElement('div');
      row.className = 'console-row';
      grid.appendChild(row);
      for (const key of block.keys) {
        const el = cardElements[key];
        if (el !== undefined) row.appendChild(el);
      }
    }
  }

  /** The card the pointer is over, by its own box — not by which element was hit, because a card
      with its body hidden is a thin strip and the point may be over the gap between two. Only
      the open group can answer: the other groups have no boxes on the page. The dragged card
      itself is skipped so its own grip cannot be the card it is dropped onto. */
  function cardAt(x, y, skip) {
    for (const key of TAB_CARDS[activeTab]) {
      if (key === skip) continue;
      const candidate = cardElements[key];
      if (candidate === undefined) continue;
      const box = candidate.getBoundingClientRect();
      if (box.left <= x && x <= box.right && box.top <= y && y <= box.bottom) return key;
    }
    return null;
  }

  /* The dismissal is stamped on the live card, not only on a rebuilt one: a card the player just
     closed has to look closed the moment the button comes up, and cards like `layout` are only
     rebuilt when the wall changes — waiting for that rebuild would leave a whole card open below
     the run. The text is the same reason: the only control a dismissed card has is its own button,
     and it has to say what it now does. */
  function applyDismissal(box, key) {
    const closed = dismissed[key] === true;
    box.classList.toggle('collapsed', closed);
    const controls = box.querySelectorAll('.card-collapse');
    for (let at = 0; at < controls.length; at += 1) {
      controls[at].setAttribute('data-card', key);
      controls[at].textContent = closed ? 'expand' : 'collapse';
    }
  }

  function toggleCard(key) {
    /* Expanding opens the card where the player left it. It used to jump to the top of the
       reading order, which answered "open this one" with "and put it above everything you were
       reading" — a card the player is looking at is not a card they want elsewhere, and moving
       it is a separate gesture: the grip. `reflowCards` still sorts the dismissed run below the
       cards still showing, so opening one lifts it out of that run without moving it anywhere
       else, and its row — a card the player had dropped beside another — keeps it there. */
    if (dismissed[key] === true) delete dismissed[key];
    else dismissed[key] = true;
    const box = cardElements[key];
    if (box !== undefined) applyDismissal(box, key);
    reflowCards();
  }

  /* The card under the pointer is the insertion target, and the direction the pointer travelled
     is the landing: a mostly-vertical drag puts the card above or below its target, the reading
     order, and a mostly-horizontal one puts it beside it — in the same row, side by side. The
     half of the target that decides left/right is its own middle, so dragging in from the left
     lands the card on the target's left and in from the right on its right. Nothing is
     reordered while the pointer moves: a live reflow under the cursor would move the card the
     pointer is choosing out from under it, so the order changes once, on release, and the drop
     edge is an inset shadow that cannot change any card's measured height mid-drag. */
  function clearCardDrag(drag) {
    const owner = cardElements[drag.key];
    if (owner !== undefined) owner.classList.remove('dragging');
    if (drag.target !== null) {
      const target = cardElements[drag.target];
      if (target !== undefined) target.removeAttribute('data-drop');
    }
  }

  function updateCardDrop(x, y) {
    if (cardDrag === null) return;
    const target = cardAt(x, y, cardDrag.key);
    const side = Math.abs(x - cardDrag.x0) > Math.abs(y - cardDrag.y0);
    let after = false;
    if (target !== null) {
      const rect = cardElements[target].getBoundingClientRect();
      after = side ? x > rect.left + rect.width / 2 : y > rect.top + rect.height / 2;
    }
    if (target !== cardDrag.target || side !== cardDrag.side || after !== cardDrag.after) {
      if (cardDrag.target !== null) {
        const previous = cardElements[cardDrag.target];
        if (previous !== undefined) previous.removeAttribute('data-drop');
      }
      cardDrag.target = target;
      cardDrag.side = side;
      cardDrag.after = after;
    }
    if (target !== null) {
      const token = side ? (after ? 'right' : 'left') : (after ? 'after' : 'before');
      cardElements[target].setAttribute('data-drop', token);
    }
  }

  function finishCardDrag(commit) {
    if (cardDrag === null) return;
    const drag = cardDrag;
    cardDrag = null;
    clearCardDrag(drag);
    if (!commit || drag.target === null) return;
    const from = cardOrder.indexOf(drag.key);
    if (from < 0) return;
    cardOrder.splice(from, 1);
    const targetAt = cardOrder.indexOf(drag.target);
    if (targetAt < 0) {
      cardOrder.splice(from, 0, drag.key);
      return;
    }
    cardOrder.splice(drag.after ? targetAt + 1 : targetAt, 0, drag.key);
    /* A side drop joins the row; a reading-order drop leaves the card out of one. The link only
       ever points at the card before, so taking a card out of a row needs no repair — the rest
       of the row still continues from whatever card now precedes it. Joining a target that is
       already in a row joins that row rather than starting a second one beside it. */
    delete beside[drag.key];
    if (drag.side) {
      if (drag.after) beside[drag.key] = true;
      else {
        const targetJoinedRow = beside[drag.target] === true;
        beside[drag.target] = true;
        if (targetJoinedRow) beside[drag.key] = true;
      }
    }
    reflowCards();
  }

  function bindCardDrag() {
    document.addEventListener('pointerdown', function (event) {
      if (event.button > 0) return;
      const grip = event.target.closest === undefined ? null : event.target.closest('.card-handle');
      if (grip === null) return;
      /* The card is the grip's owner, not the grip itself: the key is stamped where a card is
         built, and the grip is one of its controls. */
      const owner = grip.closest('.console-card');
      if (owner === null) return;
      const key = owner.getAttribute('data-card');
      if (key === null || key === '' || cardElements[key] === undefined) return;
      event.preventDefault();
      /* The origin is recorded where the press happens because the drop names the direction the
         pointer travelled from it: a travel wider than it is tall is a side drop, which is what
         continues a row, and a tall travel is a reading-order drop. */
      cardDrag = { key: key, target: null, after: false, side: false, x0: event.clientX, y0: event.clientY };
      owner.classList.add('dragging');
    });
    document.addEventListener('pointermove', function (event) {
      if (cardDrag === null) return;
      updateCardDrop(event.clientX, event.clientY);
    });
    document.addEventListener('pointerup', function () {
      finishCardDrag(true);
    });
    document.addEventListener('pointercancel', function () {
      finishCardDrag(false);
    });
    document.addEventListener('dragend', function () {
      finishCardDrag(false);
    });
  }

  function bindCardControls() {
    document.addEventListener('click', function (event) {
      const button = event.target.closest === undefined ? null : event.target.closest('.card-collapse');
      if (button === null) return;
      const owner = button.closest('.console-card');
      if (owner === null) return;
      const key = owner.getAttribute('data-card');
      if (key === null || key === '' || cardElements[key] === undefined) return;
      toggleCard(key);
    });
  }

  /* A card's border is a grab for its width. A press within CARD_EDGE px of a card's left, right
     or bottom edge sets that card's width by how far the pointer travels and commits on release;
     a press further in is the card's own — its collapse button, a field, a grip that moves it —
     so the grab only ever reads a border and cannot steal a press meant for a control. A card
     that is collapsed is not resized: its whole box is its handle. The width is page-local,
     never sent anywhere, and a card with no hand-set width keeps its natural one. */
  const CARD_EDGE = 9;
  let resize = null;

  function beginResize(event) {
    const card = event.target.closest === undefined ? null : event.target.closest('.console-card');
    if (card === null || card.parentElement === null) return;
    const box = card.getBoundingClientRect();
    if (box.height < 60) return;
    const x = event.clientX - box.left;
    const y = event.clientY - box.top;
    const nearRight = box.width - x <= CARD_EDGE;
    const nearLeft = x <= CARD_EDGE;
    const nearBottom = box.height - y <= CARD_EDGE;
    if (!nearRight && !nearLeft && !nearBottom) return;
    const key = card.getAttribute('data-card');
    if (key === null || key === '') return;
    resize = {
      key: key,
      edge: nearBottom ? 'bottom' : nearRight ? 'right' : 'left',
      start: Math.round(box.width),
      x: event.clientX,
      y: event.clientY,
      moved: false,
      card: card,
    };
    card.style.opacity = '0.72';
  }

  function moveResize(event) {
    if (resize === null) return;
    const dx = event.clientX - resize.x;
    const dy = event.clientY - resize.y;
    if (Math.abs(dx) > 3 || Math.abs(dy) > 3) resize.moved = true;
    if (!resize.moved) return;
    /* Which way the pointer travels decides which way the card grows: off the right edge, down
       from the bottom edge widen; pulling in from the left edge widen the other way. */
    const travel = resize.edge === 'left' ? -dx : resize.edge === 'bottom' ? dy : dx;
    const wanted = clampWidth(resize.start + travel);
    resize.card.style.width = `${wanted}px`;
    /* A row shares its width by flex basis, so a basis the player asked for has to win; a lone
       card is stretched by its grid, so its own width has to win too. Both say the same thing
      to the one element the player is holding. */
    resize.card.style.flex = 'none';
  }

  function finishResize(commit) {
    if (resize === null) return;
    const current = resize;
    resize = null;
    current.card.style.opacity = '';
    if (!commit || !current.moved) {
      applyWidth(current.card, current.key);
      return;
    }
    const box = current.card.getBoundingClientRect();
    cardWidth[current.key] = clampWidth(Math.round(box.width));
    applyWidth(current.card, current.key);
  }

  function bindCardResize() {
    document.addEventListener('pointerdown', function (event) {
      beginResize(event);
    });
    document.addEventListener('pointermove', function (event) {
      if (cardDrag !== null || resize === null || editor.drag !== null) return;
      moveResize(event);
    });
    document.addEventListener('pointerup', function () {
      finishResize(true);
    });
    document.addEventListener('pointercancel', function () {
      finishResize(false);
    });
    document.addEventListener('dragend', function () {
      finishResize(false);
    });
  }

  /* The tab group's open group. A switch is `hidden` toggling — visibility, never a rebuild —
     so the other groups keep their cards, their scroll offsets, their dismissals and the
     fields the player typed in them; coming back finds the page exactly as it was left.
     The order and dismissal state live in the one page, so nothing here re-paints. */
  function showTab(name) {
    if (grids[name] === undefined || name === activeTab) return;
    /* First the offsets of the group being closed: a hidden box reports 0, so the last thing
       its cards were reading has to be recorded before the group goes away. */
    for (const key of TAB_CARDS[activeTab]) {
      const box = cardElements[key];
      if (box !== undefined) keepScroll(box);
    }
    grids[activeTab].hidden = true;
    grids[name].hidden = false;
    activeTab = name;
    /* Then the offsets of the group being opened — only now does setting one do anything. */
    for (const key of TAB_CARDS[name]) {
      const box = cardElements[key];
      if (box !== undefined) restoreScroll(box);
    }
    if (name === 'overlay') restorePickerScroll();
    /* The bar says which group is open, so the next load cannot pick a different one. */
    for (const tabButton of Array.from(tabbar.children)) {
      if (tabButton.getAttribute('data-tab') === name) tabButton.setAttribute('data-active', '1');
      else tabButton.removeAttribute('data-active');
    }
  }

  function bindTabs() {
    document.addEventListener('click', function (event) {
      const hit = event.target.closest === undefined ? null : event.target.closest('.console-tab');
      if (hit === null) return;
      showTab(hit.getAttribute('data-tab'));
    });
  }

  /* The fields the player types into — the button list, the per-control boxes, the extra stick
     pairs — never travel to a server: their whole life is the wall's address, which the copied
     browser source and the framed reader both carry. Nothing polls these cards, so typing and
     pasting rebuild them on their own pause: one rebuild carries the whole word, and the player
     reads the card when the typing stops. */
  function typedSignature() {
    let signature = buttonsField.value;
    for (const control of controlFields) {
      signature += '\u0000' + control.field.value;
    }
    signature += '\u0000' + stickField.value;
    signature += '\u0000' + padModeField.value;
    for (const field of stickNameFields) signature += '\u0000' + field.value;
    for (const field of stickHideFields) signature += '\u0000' + (field.checked ? '1' : '0');
    /* The colour boxes are typed fields too: a pause after typing `#ff9a3c` into one is what
       sends it, the same as a pause after typing a button list. */
    for (const name in themeRows) {
      signature += '\u0000' + themeRows[name].field.value;
    }
    return signature;
  }

  let lastTyped = typedSignature();
  let typedPending = 0;

  function paintTypedCards() {
    const signature = typedSignature();
    if (signature === lastTyped) return;
    lastTyped = signature;
    swapCard('buttons');
    /* The stick card carries both the typed mapping and the copied address, and the links card
       carries the same address for OBS: rebuilding only one of them would leave the other
       quoting a mapping the card above no longer shows. The HOTAS reader card's links carry the
       same typed mapping and button list, so they rebuild with it. */
    swapCard('sticks');
    swapCard('sticklabels');
    swapCard('reader');
    swapCard('links');
    /* Typed colours are a request to the app, not a new address: the card sends only the boxes
       whose text differs from the colour beside them, and repaints from the answer. */
    const typed = themeTypedColors();
    if (typed !== null) void sendThemeColors(typed);
  }

  function bindTypedFields() {
    document.addEventListener('keyup', function () {
      if (typedSignature() === lastTyped) return;
      if (typedPending !== 0) clearTimeout(typedPending);
      typedPending = setTimeout(function () {
        typedPending = 0;
        paintTypedCards();
      }, 300);
    });
  }

  /* Committing the coverage slider (native change: release or keyboard step). `previous` is the
     position the card was built with; if the server refuses, the input and its readout return to
     it and the server's reason is printed. */
  async function applyCoverageCap(percent, previous, input, render) {
    const restore = function () {
      if (input !== undefined && input !== null) input.value = String(previous);
      if (render !== undefined && render !== null) render(previous);
    };
    const response = await fetch(apiPath('coverage-cap'), {
      method: 'PUT',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ percent: percent }),
    });
    let why = null;
    try {
      why = await response.json();
    } catch (error) {
      why = null;
    }
    if (!response.ok) {
      restore();
      const reason = why !== null && why.error !== undefined ? String(why.error) : `http ${response.status}`;
      noteAction(`${reason} The cap was not changed.`, 'bad');
      renderActions();
      return false;
    }
    /* The cap moved, so the card's own numbers have to move with it: re-reading state here is
       what makes the card say the new number without waiting for a manual refresh. */
    const state = await fetch(apiPath('state'));
    if (state.ok) {
      const body = await state.json();
      if (body.status !== null && body.status.coverage !== null) {
        data.status.coverage = body.status.coverage;
        const hadFocus = input !== undefined && input !== null && document.activeElement === input;
        paint(['coverage']);
        if (hadFocus) {
          const next = document.querySelector('input[data-range="coverage"]');
          if (next !== null) next.focus();
        }
      }
    }
    return true;
  }

  /* Committing the HOTAS scale slider. The server resizes every `sticks` slot atomically and
     refuses the whole change if any slot cannot fit; a refusal puts the input back and names the
     blocking panel or cap. An accepted change replaces the editor's document and repaints the
     cards that read it, without rebuilding this card so keyboard focus stays on the slider. */
  async function applyHotasScale(scale, previous, input, render) {
    const restore = function () {
      if (input !== undefined && input !== null) input.value = String(previous);
      if (render !== undefined && render !== null) render(previous);
    };
    const response = await fetch(apiPath('hotas-scale'), {
      method: 'PUT',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ scale: scale }),
    });
    let answer = null;
    try {
      answer = await response.json();
    } catch (error) {
      answer = null;
    }
    if (!response.ok || answer === null || answer.ok !== true) {
      restore();
      const reason = answer !== null && answer.error !== undefined ? String(answer.error) : `http ${response.status}`;
      noteAction(`The HOTAS scale was not changed: ${reason}`, 'bad');
      renderActions();
      return false;
    }
    adopt(answer);
    noteAction(answer.note === undefined ? `The wall's sticks panels draw at ${scale}%.` : String(answer.note), 'ok');
    renderActions();
    paint(['coverage']);
    paintEditorCards();
    return true;
  }

  /* The manual refresh: one press re-reads every endpoint and rebuilds every card in its
     current order, keeping the open tab, dismissals, scroll offsets and typed fields. The
     page never refreshes on its own after launch. */
  function bindRefresh() {
    const button = document.getElementById('refresh');
    if (button === null) return;
    button.addEventListener('click', function () {
      void (async function () {
        const ok = await refresh();
        if (!ok) {
          noteAction('Refresh failed — the console could not reach the server.', 'bad');
          renderActions();
        }
      })();
    });
  }

  async function boot() {
    if (token === '') {
      const note = document.createElement('pre');
      note.setAttribute('data-tone', 'bad');
      note.textContent = 'Open the console as /control?token=<CONTROL_TOKEN>. The token is in .env, never in a log.';
      actions.appendChild(note);
      actions.className = 'console-actions-on';
      return;
    }
    bindPointer();
    bindCardDrag();
    bindCardControls();
    bindCardResize();
    bindAlertPress();
    bindTabs();
    bindRefresh();
    bindThemeColors();
    bindTypedFields();
    await refresh();
  }

  boot();
})();
