// The entry point: config -> catalogue -> bridge -> wall -> server + hub + DB writer.
//
// This is the machine running OBS. It owns the web server, the overlay, the console, and the only
// database writer (SQLite by default, MariaDB optional; §14: writes happen here, never on the
// game PC). The bridge either runs here too
// (`BRIDGE_MODE=local`, the shipped default — Option A, where the game and OBS share one machine
// and nothing crosses a network) or lives on the game PC and pushes snapshots to `/api/bridge/state`
// (`BRIDGE_MODE=split`, the two-PC branch) — in which case this process never connects to the game
// at all, it only receives what the other machine decided to send.
//
// The order matters and is not incidental:
//
//   1. Read and validate config, and register every secret with the logger before anything can log.
//   2. Read the catalogue and the schema, and validate every catalogue path against the schema, so
//      a schema/catalogue mismatch is a boot failure with a named field, not a wall of sentinels.
//   3. Compose the panels and the layout, so coverage is known before the first frame arrives.
//   4. Check the live DB shape read-only, so a drifted table is reported at boot and writes are
//      disabled rather than silently corrupting the archive.
//   5. Connect the bridge, or start the mock replay, and only then start serving.
//
// Nothing here reaches the network except the bridge's own LAN hop and an optional MariaDB on
// this machine (the default SQLite database is a local file under `data/`).

import http from 'node:http';
import { readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createLogger, registerSecret } from './logger.ts';
import { readConfig } from './config.ts';
import { readCatalogue, type Catalogue } from './catalogue.ts';
import { readSchema, type SchemaModel } from './schema.ts';
import { loadTelemetrySchema, validateCataloguePaths, type TelemetrySchema } from './ingest.ts';
import { createSnapshotReader, type Snapshot, type GameEvent } from './snapshot.ts';
import { createPanels, panelById, type PanelDef } from './panels.ts';
import { coverage, coverageText, layoutJson, parseLayout, layoutForPreset, layoutErrors, layoutProblem, createGrid, type Layout } from './layout.ts';
import { composeWall, pinnedWallOptions, type Wall, type WallOptions } from './wall.ts';
import { defaultTheme, mergeTheme, parseThemeText, themeIsDefault, type Theme } from './theme.ts';
/* The look's three numbers are run-time state like the colours, and the ws-hub resolves a pinned
   one through the same parser the Look card's words go through. */
import { defaultLook, lookBounds, lookEditFrom, lookIsDefault, mergeLookEdit, mergeLookText, parseLookText, type Look } from './look.ts';
import { WsHub, type WsHubOptions } from './ws-hub.ts';
import { createApp } from './server.ts';
import { Bridge, type BridgeOptions } from './bridge.ts';
import { MockTelemetry, mockFixtures, type MockOptions } from './mock.ts';
import { DbWriter, dbOptions, type DbDrift } from './db.ts';
import { readConsent, writeConsent, CONSENT_QUESTION, consentFileNote, consentPrivacyWarning } from './consent.ts';
import { readHulls, modelsDirFor, cacheAgeMs, hullSources, classKey } from './models.ts';
import { createGameLog } from './game-log.ts';
import { LogArchive } from './log-archive.ts';
import { parseSavedWall, savedWallJson, type SavedWall, type SavedWallAppearance } from './saved-layout.ts';
import { type ConnectionDetail, type ConsentDetail, type ConsentRecord, type StatusPayload, type DbDetail, type ModelDetail, type MockDetail } from './status.ts';
/* The version check reads `package.json` and `version.txt` beside this file once — those two ship
   with the build, so the answer cannot change during a session. */
import { readUpdate, type UpdateDetail } from './version.ts';
/* A browser is opened once, after the server answers, and only for pages that have a token: the
   answer is a fact the console prints as well as the log, because a player may run with
   `LOG_LEVEL=error` and still needs to know whether the pages opened. */
import { askedFor, launchBrowser, modeWords, notLaunched, type LaunchAnswer, type LaunchMode } from './browser.ts';

const log = createLogger('main');

/** The root message every catalogue path is written against, and the wall checks resolvability on. */
const ROOT = 'sc.game.telemetry.v1.TelemetryStreamResponse';

/** The wall is painted for the console's key sizes: `compact` rules and `short` word forms apply. */
// The rendering knobs the wall is composed with. `glow` is filled in from `.env` at each call, and
// the colours and the look are the run-time state below — this constant carries neither, so a
// caller that never passes them still paints the stock palette and the stock look.
const WALL_OPTIONS: WallOptions = { compact: true, long: false, root: ROOT, hulls: {}, glow: 1 };

/** How often the overlay wall is recomputed and pushed: 30 fps for smooth display animations. */
const OVERLAY_FPS = 30;
const TICK_MS = 1000 / OVERLAY_FPS;
/** How often the console status is pushed, and the DB/log tick cadence's slow half. */
const STATUS_MS = 250;
/** How often queued DB rows are written out. One batch per tick keeps a write per second. */
const FLUSH_MS = 2_000;

/** Recent telemetry events the console lists, newest first. */
const EVENT_KEEP = 40;

/** A stream this quiet is not a stream any more (§3.1's `Stale` state, §7-7's frozen card). */
const STALE_MS = 5_000;

/** The `user.cfg` lines the console prints verbatim (§9). The passphrase is never one of them. */
const USER_CFG = [
  'server.game.telemetry.enabled = 1',
  'server.game.telemetry.passphrase = <yours>',
  'server.game.telemetry.stream.interval.ms = 50',
  'server.game.telemetry.debug.displayinfo = 1',
  'server.game.telemetry.trigger.actions.enabled = 1',
];

function main(): void {
  const config = readConfig();

  // Registered before anything can log, so a log line written during boot is already scrubbed.
  registerSecret(config.telemetryPassphrase);
  registerSecret(config.controlToken);
  registerSecret(config.overlayToken);
  registerSecret(config.bridgeToken);
  registerSecret(config.dbPassword);
  registerSecret(config.twitchClientSecret);

  // Entry points live in src/, so the project root is one level up.
  const root = path.resolve(import.meta.dirname, '..');
  const protoDir = `${root}/vendor/protos`;
  const dataDir = config.dataDir;
  const layoutFile = `${dataDir}/layout.json`;
  const layoutDir = `${dataDir}/layouts`;
  const consentFile = `${dataDir}/consent.json`;
  const hullDir = modelsDirFor(import.meta.url);

  const catalogue = readCatalogue(readFileSync(`${root}/vendor/field-catalog/fields.toml`, 'utf8'));
  const model: SchemaModel = readSchema(`${protoDir}/sc/game/telemetry/v1`);
  const schema: TelemetrySchema = loadTelemetrySchema(protoDir);

  // A catalogue path the schema does not have is a version skew, and the wall would answer with a
  // sentinel for every affected field. Naming them at boot is the difference between "the schema
  // moved" and "the wall is quietly wrong".
  const declared: string[] = [];
  for (const field of catalogue.fields) {
    if (field.path !== undefined) declared.push(field.path);
  }
  const shapes = validateCataloguePaths(model, declared);
  const missing = catalogue.fields
    .filter((field) => field.path !== undefined && shapes[field.path] === undefined)
    .map((field) => field.id);
  if (missing.length > 0) {
    log.warn(`Catalogue paths the schema does not have: ${missing.join(', ')}`);
  }

  const panels = createPanels(catalogue);
  const byId = panelById(panels);
  const reader = createSnapshotReader(model, catalogue);

  let layout = readLayout(layoutFile, panels, config.cell, config.layout);
  if (layout.maxSlots === undefined && config.maxSlots > 0) layout.maxSlots = config.maxSlots;
  // The coverage cap is the one number the console may change at run time (ask 4): the player
  // drags it, the wall re-measures against it, and a boot restart must not undo that. `config`
  // stays the boot truth — this is the running value, seeded from it, and the only writer of it
  // is the control route, through the seam below.
  let coverageCapPct = config.coverageCap;
  // The wall's colours are run-time state too, and for the same reason: the player selects them
  // from the control page mid-session, and every composition below reads this one variable. There
  // is no `.env` key for a colour — the stock palette is `src/theme.ts`, the same numbers the
  // shipped stylesheet carries, so an app that was never given one still paints a wall.
  let theme: Theme = defaultTheme();
  // The look's three numbers are the same kind of state, for the same reason: the player sets
  // them from the Look card, and every composition reads this one variable. There is no `.env`
  // key for them either — `src/look.ts` holds the stock look and the bounds, and a page that
  // pinned none of them still paints.
  let look: Look = defaultLook();
  for (const problem of layoutErrors(layout, createGrid(layout.cell), byId)) log.warn(`Layout: ${problem}`);

  let hulls = readHulls(hullDir, log);
  const cacheAge = cacheAgeMs(hullDir);
  // Where each cached edge list came from, read once at boot like the cache itself: the cache
  // never changes at run time, and the ship card and the console name the file, not a count.
  const hullFiles = hullSources(hullDir);

  // The game-log layer, off the boot config: on Windows the registry finds the live folder,
  // everywhere else the console's field takes one, so this is born without a folder and gets
  // one later through the seam below. Its info is what the status card and the wall's damage
  // marks read — the marks only ever come from lines that actually reported damage.
  /* The persistent game-log archive: parsed mission records and structured damage marks under
     `data/`, survived across restarts and independent of the DB switch. It owns the private
     JSONL file and cursor; the tailer only feeds it parsed records and reads back its cursor. */
  const logArchive = new LogArchive({ dataDir, logger: log.child('log-archive') });
  if (logArchive.warning !== '') log.warn(`Game-log history: ${logArchive.warning}`);
  const gameLog = createGameLog({
    at: config.gameLogSource,
    root: config.gameLogRoot === '' ? null : config.gameLogRoot,
    /* the app's own address decides whether the registry may answer at all — the game's install
       is only knowable to the machine the game runs on, and that is where the app is opened. */
    appHost: config.host,
    logger: log.child('game-log'),
    archive: logArchive,
  });

  /* The mock's runtime switch. `.env` seeds it — the shipped default is off, the game is the source
     — but the player may turn it on from the control page without restarting the app, and turn it
     off again when the game starts. Which way it runs is state here, not a rebuild: `mock` always
     exists so a later "on" has something to start, and only `mockEnabled` decides whether it does. */
  let mockEnabled = config.mockTelemetry;
  /* Whether the wall hides panels that are only meaningful in a ship while the player is on foot.
     The Settings card's toggle moves this for the session; it starts off so an existing wall keeps
     every panel until the player asks for the quieter on-foot wall. */
  let hideShipOnFoot = false;
  /* Whether the 2x2 hologram is exempt from that switch. It is independent: ticks on its own even
     while every other ship-only panel leaves the wall, and the corner swaps ship <-> pilot by
     mode. Starts off so the wall keeps the old on-foot behaviour until the player asks. */
  let alwaysShowHolo = false;
  /* Whether this app opened its own pages in the player's browser, and what happened. The answer is
     state rather than a boot constant because the only moment there is an address to open is after
     `server.listen`, while the console's card reads the status from then onward — and a player who
     left the page tokens out of `.env` gets a refusal naming the file to change, never a browser.
     The initial value says nothing was tried yet, so the card cannot claim a launch that has not
     happened. */
  let launchAnswer: LaunchAnswer = notLaunched(
    'the app has not asked a browser yet, because the server is not listening.',
  );
  /* Which pages the app asks a browser for at launch. The boot default is OPEN_PAGES in `.env`; the
   * Settings card moves it at run time through `setLaunchMode`, the same shape as the mock and the
   * on-foot switches — a player who has already started the app is choosing what the NEXT launch
   * does, since a browser has already been asked for this one. A page is opened by the address that
   * carries its own token from `.env`, which is the address a browser can reach on its own; the
   * page's token is registered as a secret before anything prints it, so it stays out of the log and
   * out of a commit, and the card prints it blurred. */
  let launchMode: LaunchMode = config.launchPages;

  /** Every wall composition reads the same run-time switches — theme, mock source and on-foot
   * hiding — so a recomposition after a control-page press cannot keep a stale copy of one. */
  const currentWallOptions = (): WallOptions => ({
    ...WALL_OPTIONS,
    hulls,
    glow: config.glow,
    theme,
    // The look's three numbers travel with the colours through the same channel, so every
    // composition — boot, a press, a frame — paints the current look and its derived accent
    // edges rather than the stock one.
    look,
    log: gameLog.info,
    mock: mockEnabled,
    hideShipOnFoot,
    alwaysShowHolo,
  });

  let snapshot: Snapshot = reader.read({}, Date.now());
  let wall: Wall = composeWall(layout, panels, catalogue, model, snapshot, currentWallOptions());
  const events: GameEvent[] = [];

  // Publishes seen in the last few seconds, so split mode can report a frame rate the same way the
  // bridge does in local mode.
  const arrivals: number[] = [];

  // The DB writer: opened read-only first, so a drifted table disables writes rather than corrupting
  // the archive. The app never creates a table (§14.7).
  let db: DbWriter | null = null;

  const publish = (incoming: Snapshot): void => {
    const now = Date.now();
    snapshot = incoming;
    wall = composeWall(layout, panels, catalogue, model, snapshot, currentWallOptions());
    for (const event of snapshot.events) {
      events.push(event);
      if (events.length > EVENT_KEEP) events.shift();
    }
    arrivals.push(now);
    while (arrivals.length > 0 && now - arrivals[0] > STALE_MS) arrivals.shift();
    if (snapshot.interpolated !== true) db?.record(snapshot);
  };

  if (config.dbEnabled) {
    db = new DbWriter(catalogue, dbOptions(config), log.child('db'), model);
  }

  let consent: ConsentRecord = readConsent(consentFile);
  if (config.bridgeMode === 'split' && !consent.agreed) {
    log.warn(`Split mode is not enabled: ${CONSENT_QUESTION} Record the choice in ${consentFileNote(consentFile)}.`);
  }
  const consentWarning = consentPrivacyWarning(consentFile);
  if (consentWarning !== null) log.warn(consentWarning);

  let bridge: Bridge | null = null;
  let mock: MockTelemetry | null = null;

  /** The runtime switch the console's press lands here. Answers `null` when it worked and the
   * player's reason when it did not, in the same shape as every other control route's refusal.
   * Turning it off is not a rebuild: `MockTelemetry.start()` resumes the same replay from the same
   * fixture, so switching the mock on again mid-session continues the flight rather than restarting
   * it. When the boot default was the mock and the game is not connected here, turning it off
   * leaves the wall without a source — the note says so instead of pointing at a bridge that is not
   * there. */
  const setMockEnabled = (on: boolean): string | null => {
    if (mock === null) return 'this app has no mock replay to switch — the capture files are not part of it';
    if (on === mockEnabled) return null;
    mockEnabled = on;
    if (on) {
      mock.start();
      log.info('Mode: MOCK TELEMETRY is on — the capture files under test/fixtures are replayed; the game is not the source.');
    } else {
      mock.stop();
      log.info('Mode: MOCK TELEMETRY is off — the wall is fed by the game, not by a replay.');
    }
    /* The wall carries whether it is mock-fed so the overlay can hide its corner chip on live
       telemetry; recomposing now means the next broadcast already has the right answer. */
    wall = composeWall(layout, panels, catalogue, model, snapshot, currentWallOptions());
    return null;
  };

  /** Move the on-foot display switch for the Session Settings card. `null` when it worked; the
   * wall is recomposed immediately so the overlay changes with the press, not on the next frame. */
  const setHideShipOnFoot = (on: boolean): string | null => {
    if (on === hideShipOnFoot) return null;
    hideShipOnFoot = on;
    wall = composeWall(layout, panels, catalogue, model, snapshot, currentWallOptions());
    log.info(on
      ? 'On foot: ship-only panels are hidden while the player is on foot.'
      : 'On foot: every panel stays on the wall while the player is on foot.');
    return null;
  };

  /** Keep the 2x2 ship/pilot hologram on the wall on foot, independent of the ship-panel switch. */
  const setAlwaysShowHolo = (on: boolean): string | null => {
    if (on === alwaysShowHolo) return null;
    alwaysShowHolo = on;
    wall = composeWall(layout, panels, catalogue, model, snapshot, currentWallOptions());
    log.info(on
      ? 'On foot: the 2x2 ship/pilot hologram stays on the wall.'
      : 'On foot: the 2x2 hologram follows the ship-panel switch.');
    return null;
  };

  /** Which pages the app asks a browser for at the NEXT launch, moved by the Settings card. This
   * changes no wall and reopens nothing: a browser has already been asked for this session, so the
   * switch is a choice about the next start, and the card says so. `null` when it worked; a mode
   * this build does not offer answers the reason, in the same shape as every other control route's
   * refusal. */
  const setLaunchMode = (mode: LaunchMode): string | null => {
    if (mode === launchMode) return null;
    launchMode = mode;
    log.info(`Open pages: the app will ask this machine's browser for ${modeWords(mode)} at the next launch.`);
    return null;
  };

  /** The palette the wall paints with, moved by the control page (ask: select the colours from
   * a card). The document is the player's own words — a hex code or an rgb value per named slot —
   * and this is the only place that parses them, so the card's pre-filled values and the wall's
   * colours are the same numbers. Nothing is half-applied: a list with one bad colour changes
   * nothing and answers the reason, in the same shape as every other control route's refusal.
   * The wall is recomposed here rather than waiting for the next frame, because the colours are
   * something the player is looking at while they set them. */
  const setThemeColors = (document: unknown): string | null => {
    const merged = mergeTheme(theme, document);
    if (merged.problem !== null) return merged.problem;
    if (themeIsDefault(merged.theme) && themeIsDefault(theme)) return null;
    theme = merged.theme;
    wall = composeWall(layout, panels, catalogue, model, snapshot, currentWallOptions());
    log.info(themeIsDefault(theme)
      ? 'Theme: the stock colours again — the wall paints the shipped palette.'
      : 'Theme: the wall paints colours the player set; `PUT /api/theme` with {"reset": true} returns the stock ones.');
    return null;
  };

  /** The look's three numbers, moved by the Look card. The document is the player's own words —
   * `corner-radius=4; edge-size=2; accent-strength=140` — and this is the only place that parses
   * them, so the card's native sliders and the wall's edges read the same numbers. Nothing is
   * half-applied: one out-of-range value changes nothing and answers the reason. The bounds live
   * with the code, never in the page. The wall is recomposed here rather than waiting for the
   * next frame, because the look is something the player is looking at while they set it. */
  const setLookValues = (document: unknown): string | null => {
    const read = typeof document === 'string' ? parseLookText(document) : lookEditFrom(document);
    if (read.problem !== null) return read.problem;
    const merged = mergeLookEdit(look, read.edit);
    if (lookIsDefault(merged) && lookIsDefault(look)) return null;
    look = merged;
    wall = composeWall(layout, panels, catalogue, model, snapshot, currentWallOptions());
    log.info(lookIsDefault(look)
      ? 'Look: the stock look again — square-tight edges and stock glow.'
      : 'Look: the wall paints a look the player set; `PUT /api/look` with {"reset": true} returns the stock one.');
    return null;
  };

  /** The connection card, in the shape the console and `GET /api/telemetry-status` both read. */
  const connectionDetail = (): ConnectionDetail => {
    if (bridge !== null) return bridge.getState();
    if (mockEnabled && mock !== null) return mock.getState();
    // Split mode: this machine never touches the game, so the only honest signal is whether the
    // game PC's bridge is still pushing. A quiet push channel is `Stale`, not a lost connection.
    const now = Date.now();
    const last = arrivals.length > 0 ? arrivals[arrivals.length - 1] : null;
    const span = arrivals.length > 1 ? (now - arrivals[0]) / 1000 : 0;
    const stale = last === null || now - last > STALE_MS;
    return {
      state: stale ? 'unavailable' : 'connected',
      advice: stale
        ? `Nothing has arrived from the bridge in the last ${STALE_MS / 1000} s: the bridge on the game PC is not running, has not been consented to, or cannot reach ${config.bridgeTargetUrl}.`
        : 'Connected: the bridge on the game PC is pushing here.',
      lastSeq: snapshot.seq,
      lastFrameAt: last,
      framesPerSecond: span > 0 ? (arrivals.length - 1) / span : 0,
      code: null,
    };
  };

  /** The mock card, in the shape the console reads. */
  const mockDetail = (): MockDetail => {
    if (mock === null) {
      return { enabled: false, fixture: null, note: 'this app has no mock replay' } as MockDetail;
    }
    if (!mockEnabled) {
      return {
        enabled: false,
        fixture: null,
        note: 'The game is the source. Press replay to show the wall without the game.',
      } as MockDetail;
    }
    const conflict = bridge !== null
      ? ' The local bridge is also connected: turn the mock off when the game starts.'
      : '';
    return {
      enabled: true,
      fixture: mock.getFixture(),
      note: `Replaying test/fixtures captures, not the game — one capture frame every ${config.mockFrameMs} ms (MOCK_FRAME_MS) at a 30 fps wall.${conflict}`,
    } as MockDetail;
  };

  /* Read once, beside the boot log: the published-release file is part of the build, so a
     session's answer is fixed at boot. It is a fact, not an error — a missing `version.txt`
     turns the check off, and the card says so. */
  const updateInfo: UpdateDetail = readUpdate();

  const buildStatus = (): StatusPayload => {
    const cls = typeof snapshot.values['veh_class'] === 'string' ? snapshot.values['veh_class'] : null;
    return {
      connection: connectionDetail(),
      consent: {
        agreed: consent.agreed,
        target: config.bridgeMode === 'split' && consent.agreed ? config.bridgeTargetUrl : null,
        at: consent.at,
      },
      coverage: coverage(layout, undefined, undefined, coverageCapPct / 100),
      unplaced: wall.unplaced,
      noData: wall.noData,
      mode: snapshot.mode,
      // What the game's own log says happened — the card and the wall's marks read the same
      // object, so the console can never quote a different state than the picture.
      log: gameLog.info,
      mock: mockDetail(),
      onFoot: { hideShip: hideShipOnFoot, alwaysShowHolo },
      update: updateInfo,
      // The launch the app made (or refused) at boot, and the choice that decided it: the card reads
      // the same answer the boot log printed, so a player cannot see a browser open and be told it
      // did not, and cannot see one option above another page's result.
      launch: {mode: launchMode, answer: launchAnswer},
      db: db !== null ? db.detail : {
        enabled: false,
        driver: config.dbDriver,
        ok: false,
        missing: [],
        migrate: null,
        rowsWritten: 0,
        schemaVersion: null,
        logRowsWritten: 0,
        logError: null,
        note: config.dbDriver === 'sqlite'
          ? 'database off — DB_ENABLED=false (SQLite is the fresh default driver)'
          : 'database off — DB_ENABLED=false (legacy MariaDB configuration)',
      } as DbDetail,
      models: (() => {
        const drawing = wall.panels.find((panel) => panel.ship !== undefined);
        const shown = drawing === undefined ? 'none' : drawing.ship?.source ?? 'none';
        const label = drawing === undefined ? '' : drawing.text;
        return {
          cached: Object.keys(hulls).sort(),
          current: cls,
          hasModel: cls !== null && hulls[classKey(cls)] !== undefined,
          ageMs: cacheAge,
          files: Object.keys(hulls)
            .map((key) => ({ cls: key, capture: hullFiles[key]?.capture ?? 'no capture recorded' }))
            .sort((a, b) => a.cls < b.cls ? -1 : 1),
          drawing: { source: shown, label },
        } as ModelDetail;
      })(),
      userCfg: [...USER_CFG],
      look: lookBounds(),
    };
  };

  const hub = new WsHub({
    overlayToken: config.overlayToken,
    controlToken: config.controlToken,
    getSnapshot: () => snapshot,
    getStatus: buildStatus,
    getWall: () => wall,
    // A pinned colour or look is the one the URL asked for, not the app's current state: the hub
    // has already resolved both, and falling back to the live palette here would paint the wrong
    // wall — which is what the browser proof of a copied `wallrgb` address caught.
    getWallForLayout: (chosen: Layout, pinnedTheme: Theme | null, pinnedLook: Look | null) =>
      composeWall(chosen, panels, catalogue, model, snapshot, pinnedWallOptions(currentWallOptions(), pinnedTheme, pinnedLook)),
    resolveLayout: (name: string) => {
      try {
        const saved = loadLayoutNamed(layoutDir, name).layout;
        const problem = layoutProblem(saved, panels, coverageCapPct / 100);
        if (problem !== null) return { ok: false as const, error: `the saved wall ${name} no longer fits: ${problem}` };
        return { ok: true as const, layout: saved };
      } catch (error) {
        return { ok: false as const, error: messageOf(error) };
      }
    },
    // The page's own current layout, so a client that pinned only colours or a look can be
    // composed against what this app is painting now rather than a default wall.
    currentLayout: () => layout,
    // A pinned palette or look resolves through the same parsers the cards' words go through —
    // the hub has already refused anything unreadable, so here they only land the player's slots
    // onto this app's current state.
    resolveTheme: (text: string) => {
      const parsed = parseThemeText(text);
      if (parsed === null) {
        return {
          ok: false as const,
          error: 'the wallrgb pin is not a palette — it reads like fill:8-10-14-0.82;ink:232-242-248-1, one named slot per colour',
        };
      }
      const merged = mergeTheme(theme, parsed);
      if (merged.problem !== null) return { ok: false as const, error: merged.problem };
      return { ok: true as const, theme: merged.theme };
    },
    resolveLook: (text: string) => {
      const merged = mergeLookText(look, text);
      if (merged.problem !== null) return { ok: false as const, error: merged.problem };
      return { ok: true as const, look: merged.look };
    },
    logger: log.child('ws'),
  } as WsHubOptions);

  mock = new MockTelemetry({
    fixtures: mockFixtures(`${root}/test/fixtures`),
    reader,
    schema,
    publish,
    intervalMs: TICK_MS,
    frameMs: config.mockFrameMs,
    logger: log.child('mock'),
  } as MockOptions);
  if (!config.mockTelemetry && config.bridgeMode === 'local') {
    bridge = new Bridge({
      host: config.telemetryHost,
      port: config.telemetryPort,
      passphrase: config.telemetryPassphrase,
      protoDir,
      targetUrl: '',
      bridgeToken: config.bridgeToken,
      publish,
      logger: log.child('bridge'),
    } as BridgeOptions, reader);
  }

  const app = createApp({
    config,
    catalogue,
    panels,
    // A getter: `setLayout` reassigns `layout`, and the server must see the reassignment.
    getLayout: () => layout,
    // Under a mock replay there is no bridge to submit a passphrase to, and under split mode the
    // bridge is on the game PC, not here. Both answer the console's passphrase form with a reason.
    bridge,
    setLayout: (next: Layout) => {
      layout = next;
      writeLayout(layoutFile, layout);
      wall = composeWall(layout, panels, catalogue, model, snapshot, currentWallOptions());
    },
    // The coverage cap as it runs now, and the only writer of it (ask 4): the console's slider
    // lands here, and every measurement in this file reads the same variable.
    getCoverageCap: () => coverageCapPct,
    setCoverageCap: (percent: number) => {
      coverageCapPct = percent;
      // The running cap changes whether the current wall fits, so the console is told on the next
      // status frame rather than at this call — `buildStatus` measures through the same variable.
      const cov = coverage(layout, undefined, undefined, coverageCapPct / 100);
      if (!cov.withinCap) log.warn('hard percentage coverage limit reached - raise coverage or slot max in settings');
    },
    // The console's live-folder field lands here (ask: on a non-Windows machine the folder is
    // only ever the player's typing). Answers the refusal back to the console; the tailer's own
    // `info` is what the next status frame carries.
    setLogRoot: (root: string) => gameLog.setRoot(root),
    // The mock switch (ask 1): the player's press moves it for the rest of the session.
    setMockEnabled: setMockEnabled,
    // The on-foot display switch: hide ship-only panels while the player is on foot.
    setHideShipOnFoot: setHideShipOnFoot,
    // Keep the 2x2 ship/pilot hologram on the on-foot wall even when ship panels hide.
    setAlwaysShowHolo: setAlwaysShowHolo,
    // Which pages this app opens in a browser at the NEXT launch (`OPEN_PAGES`, moved by the
    // Settings card). Nothing is reopened here — a browser was already asked for this session.
    setLaunchPages: setLaunchMode,
    // The wall's colours (ask: the stylesheet, selectable from the control page). The getter is
    // what the card reads so its boxes and pre-filled values are the wall's own; the writer is
    // where the player's swatch clicks and typed colours land.
    getTheme: () => theme,
    setTheme: setThemeColors,
    // The wall's look — corner radius, border thickness, and how loud the accents glow — is the
    // same kind of run-time state as the colours: the getter answers the card's current values,
    // the writer lands the player's, and both compose the wall again.
    getLook: () => look,
    setLook: setLookValues,
    getStatus: buildStatus,
    receiveSnapshot: publish,
    getEvents: () => events.slice(-EVENT_KEEP).reverse(),
    getLogHistory: (session?: string) => logArchive.history(session),
    // §7-1 save-as: named walls under `data/layouts/`, gitignored and `0600` like every other
    // file here. The name is checked in `layoutNameOf`, the only place a name becomes a path.
    saveLayoutNamed: (name: string, next: Layout, appearance?: SavedWallAppearance) => saveLayoutNamed(layoutDir, name, next, appearance),
    listLayoutNamed: () => listLayoutNamed(layoutDir),
    loadLayoutNamed: (name: string) => loadLayoutNamed(layoutDir, name),
    db,
    // The boot logger, so the routes that refuse work can say why in the log the player tails.
    log: log.child('http'),
  });

  const server = http.createServer(app);
  hub.attach(server);

  let tickTimer: NodeJS.Timeout | null = null;
  let flushTimer: NodeJS.Timeout | null = null;
  let shuttingDown = false;

  server.on('error', (error) => {
    log.error('HTTP server error:', error);
  });

  const startedAt = Date.now();

  server.listen(config.port, config.host, async () => {
    const base = `http://${config.host === '0.0.0.0' || config.host === '::' ? '127.0.0.1' : config.host}:${config.port}`;
    log.info(`Telemetry overlay listening on ${base}`);
    // Tokens come from .env and are never logged. Open these paths with ?token=<CONTROL_TOKEN>
    // or ?token=<OVERLAY_TOKEN>; the control page also shows ready-to-copy OBS URLs.
    log.info(`Console:  ${base}/control  (append ?token=<CONTROL_TOKEN>)`);
    log.info(`Overlay:  ${base}/overlay  (append ?token=<OVERLAY_TOKEN>)`);
    /* Then ask this machine's browser, so a player who has just started the app is looking at the
       wall rather than at a terminal. The addresses carry no token — the pages answer a token-less
       request with the address that does — so nothing the player typed into `.env` reaches a
       process list. A page with no token in `.env` is not opened at all: the app would be asking a
       browser for an address that page cannot answer, so the refusal names the file to fix first,
       in the same words the console card prints. */
    /* Then ask this machine's browser, so a player who has just started the app is looking at the
       wall rather than at a terminal. Which pages are asked for is the player's choice (`OPEN_PAGES`,
       moved at run time by the Settings card), and the address a browser is given is the one that
       carries that page's own token from `.env` — the only address a browser can reach on its own,
       and the same one the console's card hands over. A page with no token in `.env` has no address
       and is never asked for: the app would be asking a browser for an address that page cannot
       answer, so the refusal names the key to add first, in the same words the card prints. */
    const wanted = askedFor(launchMode, base, {control: config.controlToken, overlay: config.overlayToken});
    if (wanted.targets.length === 0 && launchMode !== 'none') {
      /* A mode that names pages but has no token to put in them: the app would be asking a browser
         for an address that page cannot answer, so nothing is asked and the refusal names the keys
         to add — the same sentence the card prints. */
      launchAnswer = notLaunched(
        `no page token is in .env (${wanted.missing.join(' and ')} are empty). Add them to .env first to proceed — only then does a page have an address to answer with.`
      );
      log.warn(`Not opening a browser: ${launchAnswer.note}`);
    } else if (wanted.targets.length === 0) {
      /* The player's choice asked for nothing, so there is nothing to refuse about. */
      launchAnswer = notLaunched(
        'the launch opens no page, so the app never asked. The console lists both addresses, and the player opens whichever one they want.'
      );
      log.info(`Not opening a browser: ${launchAnswer.note}`);
    } else {
      if (wanted.missing.length > 0) {
        log.warn(`Not opening ${wanted.missing.join(' and ')}: no token is set for it in .env. The console lists that address, and the player opens it by hand.`);
      }
      launchAnswer = await launchBrowser(wanted.targets, {opener: config.browserOpener});
      if (launchAnswer.started && launchAnswer.opened.length === wanted.targets.length) {
        log.info(`Opened the pages in this machine's browser: ${launchAnswer.note}`);
      } else if (launchAnswer.started) {
        log.warn(`Only some pages opened in this machine's browser: ${launchAnswer.note}`);
      } else {
        log.warn(`No browser opened: ${launchAnswer.note}`);
      }
    }
    if (db !== null) {
      try {
        const drift: DbDrift = await db.open();
        if (!drift.ok) {
          log.warn(`DB drift: ${drift.note} Writes are disabled; the overlay still works. ${db.detail.migrate ?? 'Run `npm run db-init` or apply the numbered migration.'}`);
        } else {
          /* The archive is the source of truth; project what it already holds, then follow new
             records. A projection failure is recorded on the DB card and never blocks the log. */
          await db.backfillArchive(logArchive);
          logArchive.subscribe((change) => db?.projectArchiveChange(change));
        }
        await db.openSession(startedAt);
      } catch (error) {
        log.warn(`Database (${config.dbDriver}) could not be opened: ${messageOf(error)} Writes are disabled; the overlay still works.`);
      }
    }

    // The boot default from .env decides only which source is running now; the player can move the
    // switch later from the control page, which lands in `setMockEnabled`.
    if (mockEnabled) mock?.start();
    bridge?.connect();

    let statusElapsed = 0;
    tickTimer = setInterval(() => {
      try {
        // One tail step per tick: the log is read before the wall is pushed, so the card and the
        // wall's marks always describe the same moment. The wall runs at 30 fps; status keeps its
        // 4 Hz cadence so a faster overlay does not multiply console work.
        gameLog.step();
        hub.broadcast(snapshot);
        statusElapsed += TICK_MS;
        if (statusElapsed >= STATUS_MS) {
          statusElapsed -= STATUS_MS;
          hub.broadcastStatus(buildStatus());
        }
      } catch (error) {
        log.error('Tick loop error:', error);
      }
    }, TICK_MS);

    flushTimer = setInterval(() => {
      try {
        db?.flush().catch((error) => log.warn(`Database write failed: ${messageOf(error)}`));
      } catch (error) {
        log.error('Flush loop error:', error);
      }
    }, FLUSH_MS);

    const cov = coverage(layout, undefined, undefined, coverageCapPct / 100);
    log.info(`Layout: ${coverageText(cov)} — ${layout.preset} at ${layout.cell} px, ${layout.slots.length} panels`);
    if (!cov.withinCap) log.warn('hard percentage coverage limit reached - raise coverage or slot max in settings');
    if (config.mockTelemetry) log.info('Mode: MOCK TELEMETRY — the fixtures in test/fixtures are replayed, the game is not the source.');
    else if (config.bridgeMode === 'split') log.info(`Mode: SPLIT — the bridge runs on the game PC and pushes to ${config.bridgeTargetUrl}; this machine only receives.`);
    else log.info(`Mode: LOCAL — this machine reads the game's telemetry port at ${config.telemetryHost}:${config.telemetryPort}.`);
    if (updateInfo.needed) log.info(`Update: version ${updateInfo.latest} is published beside the code, newer than this build (${updateInfo.current}).`);
  });

  const shutdown = (signal: string): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info(`Shutting down (${signal})...`);
    if (tickTimer) clearInterval(tickTimer);
    if (flushTimer) clearInterval(flushTimer);
    hub.close();
    mock?.stop();
    bridge?.stop();
    const finish = async (): Promise<void> => {
      if (db === null) return;
      try {
        await db.flush();
        await db.closeSession(Date.now());
      } catch (error) {
        log.warn(`Database could not close the session: ${messageOf(error)}`);
      }
      await db.close();
    };
    const exit = async (): Promise<void> => {
      await finish();
      process.exit(0);
    };
    void exit().catch((error) => log.warn(`Shutdown failed: ${messageOf(error)}`));
    setTimeout(() => {
      log.warn('Shutdown did not finish within 3 s');
      process.exit(0);
    }, 3_000).unref();
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

/** Where the layout lives, and the shape it must be in before it is trusted. */
function readLayout(file: string, panels: PanelDef[], cell: number, preset: string): Layout {
  try {
    const layout = parseLayout(readFileSync(file, 'utf8'));
    const problems = layoutErrors(layout, createGrid(layout.cell), panelById(panels));
    if (problems.length > 0) {
      log.warn(`Ignoring the persisted layout: ${problems.join('; ')}`);
    } else {
      return layout;
    }
  } catch {
    // No layout file yet: the shipped default, which is what a fresh checkout shows.
  }
  try {
    return layoutForPreset(panels, cell, preset);
  } catch (error) {
    log.warn(`Unknown LAYOUT=${preset}: ${messageOf(error)} Falling back to the shipped default.`);
    return layoutForPreset(panels, cell, 'L-top-right');
  }
}

function writeLayout(file: string, layout: Layout): void {
  try {
    mkdirSync(file.slice(0, file.lastIndexOf('/')), { mode: 0o700, recursive: true });
    writeFileSync(file, layoutJson(layout), { mode: 0o600 });
  } catch (error) {
    log.warn(`The layout could not be persisted to ${file}: ${messageOf(error)}`);
  }
}

/**
 * A saved wall's name (§7-1 save-as). The name is the player's typing and it becomes a path, so
 * it is checked here, in the code that owns the files: letters, digits and the three punctuation
 * marks that cannot mean another directory. A name is never a path, and `..` cannot appear
 * because a name starts with a letter or a digit and a bare dot name fails the same test.
 */
function layoutNameOf(name: string): string {
  const base = name.toLowerCase().endsWith('.json') ? name.slice(0, -5) : name;
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(base)) {
    throw new Error(`wall name ${name} cannot be a file: use 1-64 letters, digits, dot, dash or underscore, and start with a letter or a digit`);
  }
  return base;
}

function saveLayoutNamed(dir: string, name: string, layout: Layout, appearance?: SavedWallAppearance): string {
  const base = layoutNameOf(name);
  mkdirSync(dir, { mode: 0o700, recursive: true });
  writeFileSync(`${dir}/${base}.json`, savedWallJson(layout, appearance), { mode: 0o600 });
  return base;
}

function listLayoutNamed(dir: string): string[] {
  try {
    return readdirSync(dir)
      .filter((entry) => entry.length > 5 && entry.toLowerCase().endsWith('.json'))
      .map((entry) => entry.slice(0, -5))
      .sort();
  } catch {
    // No saved walls yet: the directory is created on the first save, so an absent one is empty.
    return [];
  }
}

function loadLayoutNamed(dir: string, name: string): SavedWall {
  const base = layoutNameOf(name);
  try {
    return parseSavedWall(readFileSync(`${dir}/${base}.json`, 'utf8'));
  } catch (error) {
    if (typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'ENOENT') {
      throw new Error(`no saved wall named ${base}: the names on disk are listed in the layout card's Saved row`);
    }
    throw new Error(`the saved wall ${base} could not be read: ${messageOf(error)}`);
  }
}

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

process.on('unhandledRejection', (reason) => {
  log.error('Unhandled rejection:', reason);
});
process.on('uncaughtException', (error) => {
  log.error('Uncaught exception:', error);
});

main();
