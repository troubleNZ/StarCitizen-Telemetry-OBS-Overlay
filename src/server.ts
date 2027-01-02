import path from 'node:path';
import express, { Router, type Express, type NextFunction, type Request, type Response } from 'express';
import type { Bridge } from './bridge.ts';
import type { AppConfig } from './config.ts';
import type { DbWriter } from './db.ts';
import type { Catalogue } from './catalogue.ts';
import type { Anchor, Layout } from './layout.ts';
import { panelLabel, type PanelDef } from './panels.ts';
import { DEFAULT_THEME, colorText, themeIsDefault, themePin, THEME_SLOTS, type Theme, type ThemeColor } from './theme.ts';
import { defaultLook, lookBounds, lookIsDefault, lookPin, type Look, type LookBounds } from './look.ts';
import { LAUNCH_MODES, modeWords, type LaunchMode } from './browser.ts';
import type { GameEvent, RawValue, Snapshot } from './snapshot.ts';
import type { StatusPayload } from './status.ts';
import { safeTokenEqual } from './ws-hub.ts';
import type { Logger } from './logger.ts';
import type { LogHistoryPayload } from './log-archive.ts';
import type { SavedWall, SavedWallAppearance } from './saved-layout.ts';
import { COVERAGE_MAX, COVERAGE_MIN, coverage as measureCoverage, DEFAULT_CELL, gridForLayoutJson, HOTAS_SCALE_MAX, HOTAS_SCALE_MIN, HOTAS_SCALE_STEP, hotasSlotSide, layoutGrid, layoutJson, layoutForPreset, layoutProblem, parseLayout, resizeHotasSlots } from './layout.ts';

/** The tag the vendored schemas were taken at, so `/healthz` can name the catalogue it speaks. */
export const SDK_VERSION = 'sc-5.0.4';

/**
 * The app factory. Every response gets the same headers, so the security block is one place and a
 * new route cannot forget it.
 *
 * CSP is same-origin plus the WS connection: the page talks to its own server and to the hub, and
 * nothing else. There is no remote font, script or image to allow, and if one ever appears the
 * header is what says so.
 */
export interface AppDeps {
  config: AppConfig;
  catalogue: Catalogue;
  panels: PanelDef[];
  /** The live layout. A getter, never a value: `PUT /api/layout` replaces it, and a snapshot taken
      here would keep answering the boot layout forever — the "I picked a shape and it snapped back"
      the player saw. */
  getLayout: () => Layout;
  /** The live bridge, or `null` under a mock replay, where there is no passphrase to submit. */
  bridge: Bridge | null;
  /** Persisted layout JSON, so `PUT /api/layout` can replace what `GET` returned. */
  setLayout: (layout: Layout) => void;
  /** The console's own status card, in the same shape the WS `status` frame carries. */
  getStatus: () => StatusPayload;
  /** Split-mode ingest lands here. */
  receiveSnapshot: (snapshot: Snapshot) => void;
  /** Recent telemetry events, newest first, for the console's event card. */
  getEvents: () => unknown[];
  /** Bounded persisted game-log history, read on demand by the Dashboard's session selector. */
  getLogHistory?: (session?: string) => LogHistoryPayload;
  /** Named walls under `data/layouts/`: the console saves the look it has and pulls one back.
       The name is the player's typing and it becomes a path, so the code that opens the file is
       the code that checks the name — these three are the only place a name is ever used. A saved
       profile may carry optional wall colours and Look numbers alongside its layout. */
  saveLayoutNamed: (name: string, layout: Layout, appearance?: SavedWallAppearance) => string;
  listLayoutNamed: () => string[];
  loadLayoutNamed: (name: string) => SavedWall;
  /** The database writer (SQLite default or MariaDB), or `null` when `DB_ENABLED=false` or its open failed. */
  db: DbWriter | null;
  /**
   * The coverage cap in percent, as it runs now rather than as `.env` said at boot (ask 4: the
   * console moves it). Both are optional — a caller with no cap state keeps `config.coverageCap`,
   * which is what every test does — and `setCoverageCap` is the only writer of the running value.
   */
  getCoverageCap?: () => number;
  setCoverageCap?: (percent: number) => void;
  /** Point the game-log layer at a live game folder at run time; optional, as the cap seams are. */
  setLogRoot?: (root: string) => string | null;
  /**
   * Move the mock-telemetry switch at run time. `.env` seeds the default (off: the game is the
   * source), but the player may want the wall before the game runs or may want the live wall back
   * without restarting the app. Optional like the other seams — a caller with no replay to switch
   * keeps answering the route with the reason. Answers `null` when it worked, the player's reason
   * when it did not.
   */
  setMockEnabled?: (on: boolean) => string | null;
  /** Move the on-foot display switch: whether ship-only panels are hidden on foot. Answers `null`
   * when it moved, or the player's reason; optional like the mock seam. */
  setHideShipOnFoot?: (on: boolean) => string | null;
  /** Move the always-show-hologram checkbox: whether the 2x2 ship/pilot hologram stays on foot. */
  setAlwaysShowHolo?: (on: boolean) => string | null;
  /**
   * Which pages this app asks its browser for at the NEXT launch. `.env` seeds the choice
   * (`OPEN_PAGES`), and the Settings card moves it for the sessions that follow — a browser has
   * already been asked for this one. Answers `null` when the choice moved, or the player's reason;
   * optional like the mock and on-foot seams, so a caller whose choice is fixed at boot says
   * which rather than pretending a press changed nothing.
   */
  setLaunchPages?: (mode: LaunchMode) => string | null;
  /**
   * The palette the wall is painted in, and the one writer of it. Optional like the cap, log and
   * mock seams: a caller with no theme state paints `DEFAULT_THEME`, which is the very palette its
   * stylesheet already declares, so `GET /api/theme` still answers truthfully about a wall that
   * cannot be re-coloured and `PUT /api/theme` refuses with the reason. The document is the
   * player's own words (a named slot beside a hex or rgb value), because only the layer that owns
   * the running palette can say which colour it did not understand.
   */
  getTheme?: () => Theme;
  setTheme?: (document: unknown) => string | null;
  /**
   * The look numbers beside the colours — corner radius, edge thickness, accent strength. Same
   * shape as the palette: optional, read live, and only the app that owns the running values can
   * move them, so an app without the seam refuses rather than painting an invented corner.
   */
  getLook?: () => Look;
  setLook?: (document: unknown) => string | null;
  /** The boot logger, so a refused push can be named in the log the player tails. */
  log?: Logger;
  publicDir?: string;
}

export function createApp(deps: AppDeps): Express {
  const app = express();
  const publicDir = deps.publicDir ?? path.resolve(import.meta.dirname, '..', 'public');
  const baseHost = deps.config.host === '0.0.0.0' || deps.config.host === '::' ? '127.0.0.1' : deps.config.host;
  const baseUrl = `http://${baseHost}:${deps.config.port}`;

  app.disable('x-powered-by');

  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self' ws: wss:; base-uri 'none'; form-action 'self'",
    );
    next();
  });

  app.use(express.json({ limit: '64kb' }));

  app.get('/', (_req, res) => {
    res.redirect('/control');
  });

  const overlayFile = path.join(publicDir, 'overlay', 'index.html');
  const controlFile = path.join(publicDir, 'control', 'index.html');
  const hotasFile = path.join(publicDir, 'hotas', 'index.html');

  /** The wall and the console change with the layout, so neither may be cached. */
  const sendNoCache = (res: Response, file: string): void => {
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(file);
  };

  /**
   * A page request that carries no token is answered with the address that does. The pages read the
   * wall and the status over the API, so their own script needs the token in the address it was
   * opened with (§4.4) — and a player who typed or bookmarked a bare address gets the one that
   * works. The app's own launch never needs this: `src/browser.ts` asks for the tokened address
   * directly. A request that already has a token is served as it is, so this cannot loop. The
   * redirect is relative, so a player who reached the app across the LAN stays on that host rather
   * than being sent back to loopback.
   */
  const tokenlessPage = (req: Request, res: Response, page: string, file: string, token: string): void => {
    if (typeof req.query.token === 'string' || token === '') {
      sendNoCache(res, file);
      return;
    }
    res.status(300).setHeader('Location', `${page}?token=${encodeURIComponent(token)}`).end();
  };

  app.get(['/overlay', '/overlay/'], (req, res) => {
    tokenlessPage(req, res, '/overlay', overlayFile, deps.config.overlayToken);
  });

  app.get(['/control', '/control/'], (req, res) => {
    tokenlessPage(req, res, '/control', controlFile, deps.config.controlToken);
  });

  /** The stick reader needs no token: it reads the controllers the *browser*
   * sees, not the server's data, so there is nothing on this route to guard.
   * It is where the console links it. */
  app.get(['/hotas', '/hotas/'], (_req, res) => {
    /* One page, two hosts of it: the console embeds this one, so same-origin framing is
     * allowed here while every other page keeps the blanket DENY. */
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    sendNoCache(res, hotasFile);
  });

  /** The coverage cap as it runs now: `config.coverageCap` is the boot value, the console moves
      this one (ask 4), so every measurement in this file reads it through the seam. */
  const capPercent = (): number => deps.getCoverageCap === undefined ? deps.config.coverageCap : deps.getCoverageCap();

  app.get('/healthz', (_req, res) => {
    const status = deps.getStatus();
    const layout = deps.getLayout();
    const cov = measureCoverage(layout, undefined, undefined, capPercent() / 100);
    res.json({
      ok: true,
      telemetryStatus: status.connection.state,
      panels: layout.slots.length,
      layout: layout.preset,
      coveragePct: Math.round(cov.fraction * 10_000) / 100,
      sdkVersion: SDK_VERSION,
      uptime: Math.round(process.uptime()),
    });
  });

  // Split-mode ingest. Its own token, because this is the route the game PC can reach across the
  // LAN: a leaked `BRIDGE_TOKEN` lets someone post snapshots, not read or rewrite the layout.
  let rejectedPushes = 0;
  app.post('/api/bridge/state', (req: Request, res: Response) => {
    const header = req.headers.authorization ?? '';
    let token = '';
    if (header.startsWith('Bearer ')) token = header.slice(7).trim();
    if (!token && typeof req.query.token === 'string') token = req.query.token;
    if (!token || !safeTokenEqual(token, deps.config.bridgeToken)) {
      /* The token never goes near a log; the count and the reason do. A blank `BRIDGE_TOKEN` sends
         every push here, and the player's first question is always "is the game even talking to me"
         — the answer is in the log the player tails, not in the token they pasted. */
      rejectedPushes += 1;
      if (rejectedPushes === 1 || rejectedPushes % 20 === 0) {
        deps.log?.warn(
          `Rejected ${rejectedPushes} push(es) at /api/bridge/state: the Bearer token did not match BRIDGE_TOKEN. A blank BRIDGE_TOKEN here refuses every push; the game PC's .env needs the same one as this machine.`
        );
      }
      res.status(401).json({ error: 'unauthorized' });
      return;
    }
    const snapshot = snapshotFromWire(req.body);
    if (snapshot === null) {
      res.status(400).json({ error: 'snapshot must be a snapshot object' });
      return;
    }
    deps.receiveSnapshot(snapshot);
    res.json({ ok: true, accepted: true });
  });

  const controlRouter = createControlRouter({
    config: deps.config,
    // §7-6: the cap is the app's running state, not a copy of the boot config, so the console's
    // slider and the wall's own measurement cannot disagree.
    getCoverageCap: deps.getCoverageCap,
    setCoverageCap: deps.setCoverageCap,
    setLogRoot: deps.setLogRoot,
    setMockEnabled: deps.setMockEnabled,
    setHideShipOnFoot: deps.setHideShipOnFoot,
    setAlwaysShowHolo: deps.setAlwaysShowHolo,
    // The launch choice is the app's running state too, so the route moves that same value and
    // the Settings card reads it back from the status it already reads.
    setLaunchPages: deps.setLaunchPages,
    // The palette is the app's running state too, so the routes read and move that same value.
    getTheme: deps.getTheme,
    setTheme: deps.setTheme,
    /* The look numbers ride with the palette, so the routes and the card move one set of values. */
    getLook: deps.getLook,
    setLook: deps.setLook,
    catalogueFields: deps.catalogue.fields.map((field) => ({
      id: field.id,
      label: field.label,
      kind: field.kind,
      unit: field.unit,
    })),
    panels: deps.panels,
    bridge: deps.bridge,
    baseUrl,
    getLayout: deps.getLayout,
    getLayoutJson: () => JSON.parse(layoutJson(deps.getLayout())),
    setLayout: deps.setLayout,
    getStatus: deps.getStatus,
    getEvents: deps.getEvents,
    getLogHistory: deps.getLogHistory,
    db: deps.db,
    saveLayoutNamed: deps.saveLayoutNamed,
    listLayoutNamed: deps.listLayoutNamed,
    loadLayoutNamed: deps.loadLayoutNamed,
  });
  app.use('/api', controlRouter);

  app.use(
    express.static(publicDir, {
      index: false,
      redirect: false,
      dotfiles: 'deny',
      fallthrough: true,
      setHeaders: (res) => {
        res.setHeader('Cache-Control', 'no-cache');
      },
    }),
  );

  app.use((req, res) => {
    if (req.path.startsWith('/api/')) {
      res.status(404).json({ error: 'not_found' });
    } else {
      res.status(404).type('text/plain').send('Not found');
    }
  });

  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const status =
      typeof error === 'object' && error !== null && 'status' in error
        ? Number((error as { status?: unknown }).status) || 500
        : 500;
    const message = error instanceof Error ? error.message : 'internal error';
    if (status >= 500) console.error('Request error:', message);
    res.status(status >= 400 && status < 600 ? status : 500).json({
      error: status === 400 ? 'invalid request body' : message,
    });
  });

  return app;
}

/** The control API, mounted under `/api` so one token check covers every route. */
export function createControlRouter(deps: ControlDeps): Router {
  const router = Router();

  const requireControlAuth = (req: Request, res: Response, next: NextFunction): void => {
    const header = req.headers.authorization ?? '';
    let token = '';
    if (header.startsWith('Bearer ')) token = header.slice(7).trim();
    if (!token && typeof req.query.token === 'string') token = req.query.token;
    if (!token || !safeTokenEqual(token, deps.config.controlToken)) {
      res.status(401).json({ error: 'unauthorized' });
      return;
    }
    next();
  };

  router.use(requireControlAuth);

  const base = deps.baseUrl.replace(/\/$/, '');
  const overlayToken = encodeURIComponent(deps.config.overlayToken);
  const capPercent = (): number => deps.getCoverageCap === undefined ? deps.config.coverageCap : deps.getCoverageCap();
  const capFraction = (): number => capPercent() / 100;
  const measure = (layout: Layout) => measureCoverage(layout, undefined, undefined, capFraction());

  /*
   * The look a copied browser-source address carries with it.
   *
   * A saved wall is pinned by name (`&layout=`); the colours and the look numbers are pinned by
   * value, because there is no name for a player's colours and no file to name. This is the whole
   * half: the address holds the values, the app reads them, nothing is stored in the browser and
   * nothing survives a restart. An app whose look is stock gets an empty string, so an untouched
   * install keeps producing exactly the address it did before — the suffix is added only when there
   * is something to replay, and `&layout=`, `&wallrgb=` and `&look=` stay three pins that compose
   * in either order. Percent-encoded like the layout name, because the codec's own `;` and `:` are
   * query punctuation.
   */
  const lookSuffix = (): string => {
    const parts: string[] = [];
    if (deps.getTheme !== undefined) {
      const pin = themePin(deps.getTheme());
      if (pin !== '') parts.push(`wallrgb=${encodeURIComponent(pin)}`);
    }
    if (deps.getLook !== undefined) {
      const pin = lookPin(deps.getLook());
      if (pin !== '') parts.push(`look=${encodeURIComponent(pin)}`);
    }
    return parts.length === 0 ? '' : `&${parts.join('&')}`;
  };

  const overlayUrlFor = (name: string): string =>
    `${base}/overlay?token=${overlayToken}&layout=${encodeURIComponent(name)}${lookSuffix()}`;

  /* A copied address must be one of this app's own pages — the port alone is not enough. */
  const addressBelongsToApp = (given: string): boolean => {
    if (!given.startsWith(`${base}/`)) return false;
    const path = given.slice(base.length + 1).split('?')[0];
    return path === 'overlay' || path === 'control' || path === 'hotas';
  };
  const baseOf = (given: string): string => {
    const withoutQuery = given.split('?')[0];
    const schemeEnd = withoutQuery.indexOf('://');
    const pathStart = withoutQuery.indexOf('/', schemeEnd + 3);
    return pathStart === -1 ? withoutQuery : withoutQuery.slice(0, pathStart);
  };

  router.get('/state', (_req, res) => {
    const layout = deps.getLayoutJson();
    res.json({
      status: deps.getStatus(),
      layout,
      grid: gridForLayoutJson(layout),
      links: {
        // The links carry the look the app paints now, so a copied browser source replays it.
        overlay: `${base}/overlay?token=${overlayToken}${lookSuffix()}`,
        hotas: `${base}/hotas${deps.getStatus().mock?.enabled === true ? '?demo=1' : ''}`,
        // The console link carries the control token, the same way the overlay links carry theirs:
        // a player pasting it back into a browser has to land on the page, not on a refusal.
        console: `${base}/control?token=${encodeURIComponent(deps.config.controlToken)}`,
      },
    });
  });

  router.get('/layout', (_req, res) => {
    res.json(deps.getLayoutJson());
  });

  // §7-3: the parametric shapes are generated here rather than in the page, so the console's preview
  // and the wall are built by one implementation and cannot drift apart. The console then only moves
  // and assigns the slots the shape produced.
  router.get('/layout/preset', (req: Request, res: Response) => {
    const name = typeof req.query.name === 'string' ? req.query.name : '';
    const rawCell = typeof req.query.cell === 'string' ? Number(req.query.cell) : DEFAULT_CELL;
    const cell = Number.isInteger(rawCell) ? rawCell : DEFAULT_CELL;
    const anchor = typeof req.query.anchor === 'string' ? req.query.anchor : 'top-right';
    try {
      const layout = layoutForPreset(deps.panels, cell, name, anchor as Anchor);
      if (layout.maxSlots === undefined && deps.config.maxSlots > 0) layout.maxSlots = deps.config.maxSlots;
      res.json({ ok: true, layout: JSON.parse(layoutJson(layout)), grid: layoutGrid(layout), coverage: measure(layout) });
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  // §7-1: the console sends the whole document back after every drag, so this is the one place a
  // placement is accepted. It validates against the real panel definitions and the grid the layout
  // implies, and it recomputes the limit; a browser cannot post a layout that overlaps itself, hangs
  // off the frame, names a panel that does not exist, or exceeds the area cap and any slot limit.
  const layoutProblems = (layout: Layout): string | null => layoutProblem(layout, deps.panels, capFraction());

  router.put('/layout', (req: Request, res: Response) => {
    const body = req.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      res.status(400).json({ ok: false, error: 'layout must be an object' });
      return;
    }
    try {
      const layout = parseLayout(JSON.stringify(body));
      const problem = layoutProblems(layout);
      if (problem !== null) {
        res.status(400).json({ ok: false, error: problem });
        return;
      }
      deps.setLayout(layout);
      res.json({ ok: true, layout: deps.getLayoutJson(), grid: layoutGrid(layout), coverage: measure(layout) });
    } catch (error) {
      res.status(400).json({ ok: false, error: error instanceof Error ? error.message : String(error) });
    }
  });

  // §7-6: the coverage cap is a control, not only a boot value (ask 4). The console moves a native
  // range input; this writes the running value, which the wall and the status card then measure
  // against. Bounds live in `src/layout.ts` (10..50, default 10) and travel in the coverage
  // payload, so the page has no numbers of its own. Setting a cap the current wall already breaks
  // is not a refusal: the wall stays as it is and the answer names the area, because "my wall is
  // bigger than the brief" is a fact to report.
  router.put('/coverage-cap', (req: Request, res: Response) => {
    const body = req.body;
    const percent = typeof body === 'object' && body !== null && !Array.isArray(body) && typeof (body as Record<string, unknown>).percent === 'number'
      ? (body as Record<string, unknown>).percent as number
      : Number.NaN;
    if (!Number.isInteger(percent) || percent < COVERAGE_MIN || percent > COVERAGE_MAX) {
      res.status(400).json({ ok: false, error: `coverage cap must be a whole percent between ${COVERAGE_MIN} and ${COVERAGE_MAX}` });
      return;
    }
    if (deps.setCoverageCap === undefined) {
      res.status(400).json({ ok: false, error: 'this app has no coverage cap to set — COVERAGE_CAP in .env is its only cap' });
      return;
    }
    deps.setCoverageCap(percent);
    // The new cap is reported; the wall is not re-measured here, because the status frame the
    // console reads right after this measures through the same variable the app now holds.
    res.json({
      ok: true,
      percent,
      min: COVERAGE_MIN,
      max: COVERAGE_MAX,
      note: `the cap is ${percent} % of 1920x1080 — ${Math.round((percent / 100) * 1920 * 1080)} px², which is what the wall's slots have to fit under`,
    });
  });

  // The large-stick scale: a layout edit like any other, applied atomically. Every `sticks` slot
  // is resized to the footprint the requested percentage needs, anchored at its current top-left,
  // and the whole result goes through the same validation, collision checks and coverage cap as a
  // drag before it is saved. If any slot cannot fit, nothing changes and the answer names the
  // blocking panel or cap; the wall never overwrites a neighbour.
  router.put('/hotas-scale', (req: Request, res: Response) => {
    const body = req.body;
    const scale = typeof body === 'object' && body !== null && !Array.isArray(body) && typeof (body as Record<string, unknown>).scale === 'number'
      ? (body as Record<string, unknown>).scale as number
      : Number.NaN;
    if (!Number.isInteger(scale) || scale < HOTAS_SCALE_MIN || scale > HOTAS_SCALE_MAX || (scale - HOTAS_SCALE_MIN) % HOTAS_SCALE_STEP !== 0) {
      res.status(400).json({ ok: false, error: `HOTAS scale must be a whole percent between ${HOTAS_SCALE_MIN} and ${HOTAS_SCALE_MAX} in steps of ${HOTAS_SCALE_STEP}` });
      return;
    }
    const result = resizeHotasSlots(deps.getLayout(), scale, deps.panels, capFraction());
    if (!result.ok) {
      res.status(400).json({ ok: false, error: result.error });
      return;
    }
    deps.setLayout(result.layout);
    const side = hotasSlotSide(scale);
    res.json({
      ok: true,
      scale,
      side,
      layout: deps.getLayoutJson(),
      grid: layoutGrid(result.layout),
      coverage: measure(result.layout),
      note: `the wall's sticks panels now draw at ${scale}% inside a ${side}x${side} reservation`,
    });
  });

  // The live game folder: on Windows the registry answers for it, everywhere else the player names
  // it — the console's field lands here. The folder is only accepted if the game has actually
  // written into it, and the refusal says why, in the player's words.
  router.post('/log/root', (req: Request, res: Response) => {
    const body = req.body;
    const root = typeof body === 'object' && body !== null && !Array.isArray(body) && typeof (body as Record<string, unknown>).root === 'string'
      ? (body as Record<string, unknown>).root as string
      : '';
    if (deps.setLogRoot === undefined) {
      res.status(400).json({ ok: false, error: 'this app has no game-log layer to point at a folder' });
      return;
    }
    const refusal = deps.setLogRoot(root);
    if (refusal !== null) {
      res.status(400).json({ ok: false, error: refusal });
      return;
    }
    res.json({
      ok: true,
      note: root.trim() === ''
        ? 'the live game folder is cleared; the log card says so and the wall keeps its marks unmarked'
        : 'the live game folder is set; the log card reads it now',
    });
  });

  // The mock switch: `.env` seeds the default (off — the game is the source), and this route moves
  // it for the rest of the session, which is what the control page's press lands in. Turning the
  // replay on is the only way to see the wall before the game runs; turning it off is the way back
  // to the live wall without restarting the app. The replay itself resumes where it left off, so
  // the player never sees the flight restart under their hand.
  router.put('/mock', (req: Request, res: Response) => {
    const body = req.body;
    const on = typeof body === 'object' && body !== null && !Array.isArray(body)
      ? (body as Record<string, unknown>).on
      : undefined;
    if (typeof on !== 'boolean') {
      res.status(400).json({ ok: false, error: 'say which way the switch goes: {"on": true} replays the capture files, {"on": false} stops the replay' });
      return;
    }
    if (deps.setMockEnabled === undefined) {
      res.status(400).json({ ok: false, error: 'this app has no mock replay to switch — the capture files under test/fixtures are not part of it' });
      return;
    }
    const refusal = deps.setMockEnabled(on);
    if (refusal !== null) {
      res.status(400).json({ ok: false, error: refusal });
      return;
    }
    res.json({
      ok: true,
      on,
      note: on
        ? 'the mock is on: the capture files under test/fixtures replay into the wall, and the game is not the source'
        : 'the mock is off: the wall is fed by the game, and nothing replays',
    });
  });

  // The launch choice (ask: "there could be options to open browser on launch"). `.env` seeds it
  // (`OPEN_PAGES`), and this route moves it for the sessions that follow — a browser has already
  // been asked for this one, so the answer says what the NEXT launch will do rather than pretending
  // a page was opened under the press. The status payload's `launch.mode` is what the Settings card
  // reads back, so the option rows and the result rows on that card cannot disagree.
  router.put('/open-pages', (req: Request, res: Response) => {
    const body = req.body;
    const asked = typeof body === 'object' && body !== null && !Array.isArray(body)
      ? (body as Record<string, unknown>).pages
      : undefined;
    /* The mode is one of this build's own words or nothing the app can act on; `LAUNCH_MODES.find`
       is what narrows the player's string to that type, so the reason below can name the body. */
    const pages = typeof asked === 'string'
      ? LAUNCH_MODES.find((offer: LaunchMode) => offer === asked)
      : undefined;
    if (pages === undefined) {
      res.status(400).json({ ok: false, error: 'say which pages the app should open at launch: {"pages": "both"}, "control", "overlay" or "none"' });
      return;
    }
    if (deps.setLaunchPages === undefined) {
      res.status(400).json({ ok: false, error: 'this app has no launch choice to move — OPEN_PAGES in .env is fixed for it' });
      return;
    }
    const refusal = deps.setLaunchPages(pages);
    if (refusal !== null) {
      res.status(400).json({ ok: false, error: refusal });
      return;
    }
    res.json({
      ok: true,
      pages,
      note: `the next launch asks this machine's browser for ${modeWords(pages)}. This session's pages stay as they are — nothing is opened or closed by this press.`,
    });
  });

  // The on-foot display switches: `hideShip` leaves ship-only panels off the wall on foot, and
  // the independent `alwaysShowHolo` keeps the 2x2 ship/pilot hologram on screen. Either key may
  // be sent alone; every key sent must be a boolean, and the status payload reports both so the
  // Settings card and the wall agree.
  router.put('/on-foot', (req: Request, res: Response) => {
    const body = req.body;
    const record = typeof body === 'object' && body !== null && !Array.isArray(body)
      ? body as Record<string, unknown>
      : null;
    const hideShip = record?.hideShip;
    const alwaysShowHolo = record?.alwaysShowHolo;
    if (hideShip === undefined && alwaysShowHolo === undefined) {
      res.status(400).json({ ok: false, error: 'say what the on-foot switch should do: {"hideShip": true} hides ship-only panels on foot, {"alwaysShowHolo": true} keeps the 2x2 ship/pilot hologram on screen' });
      return;
    }
    if ((hideShip !== undefined && typeof hideShip !== 'boolean') || (alwaysShowHolo !== undefined && typeof alwaysShowHolo !== 'boolean')) {
      res.status(400).json({ ok: false, error: 'the on-foot switches take booleans: {"hideShip": true|false, "alwaysShowHolo": true|false}' });
      return;
    }
    if (hideShip !== undefined && deps.setHideShipOnFoot === undefined) {
      res.status(400).json({ ok: false, error: 'this app has no on-foot switch — the wall keeps every panel' });
      return;
    }
    if (alwaysShowHolo !== undefined && deps.setAlwaysShowHolo === undefined) {
      res.status(400).json({ ok: false, error: 'this app has no always-show-hologram switch — the hologram follows the ship-panel switch' });
      return;
    }
    if (hideShip !== undefined) {
      const refusal = deps.setHideShipOnFoot?.(hideShip) ?? null;
      if (refusal !== null) {
        res.status(400).json({ ok: false, error: refusal });
        return;
      }
    }
    if (alwaysShowHolo !== undefined) {
      const refusal = deps.setAlwaysShowHolo?.(alwaysShowHolo) ?? null;
      if (refusal !== null) {
        res.status(400).json({ ok: false, error: refusal });
        return;
      }
    }
    const onFoot = deps.getStatus().onFoot;
    const notes: string[] = [];
    if (hideShip !== undefined) notes.push(hideShip ? 'ship-only panels are hidden while the player is on foot' : 'ship-only panels stay on the wall while the player is on foot');
    if (alwaysShowHolo !== undefined) notes.push(alwaysShowHolo ? 'the 2x2 ship/pilot hologram stays on screen while the player is on foot' : 'the 2x2 hologram follows the ship-panel switch on foot');
    res.json({
      ok: true,
      hideShip: onFoot.hideShip,
      alwaysShowHolo: onFoot.alwaysShowHolo,
      note: notes.join('; '),
    });
  });

  // The wall's colours (ask: select them from the control page — a colour box beside each label,
  // a 256-swatch grid, and a typed hex or rgb value). The palette is the app's run-time state
  // like the cap and the mock switch, so this pair of routes only moves it: `GET` says what the
  // wall is painted in and `PUT` accepts the player's own words and answers the reason when one
  // of them is not a colour. Every colour is named here rather than guessed at, so the card's
  // boxes, the copied values and the wall's paint are one table.
  const themePayload = (): { ok: boolean; stock: boolean; slots: { name: string; label: string; group: string; color: ThemeColor; text: string; stockColor: ThemeColor; stockText: string }[]; colors: Theme } => {
    const colors: Theme = deps.getTheme === undefined ? DEFAULT_THEME : deps.getTheme();
    const slots: { name: string; label: string; group: string; color: ThemeColor; text: string; stockColor: ThemeColor; stockText: string }[] = [];
    for (const slot of THEME_SLOTS) {
      const color = colors[slot.name];
      const stockColor = DEFAULT_THEME[slot.name];
      slots.push({
        name: slot.name,
        label: slot.label,
        group: slot.group,
        color,
        text: colorText(color),
        stockColor,
        stockText: colorText(stockColor),
      });
    }
    return { ok: true, stock: themeIsDefault(colors), slots, colors };
  };

  /* The look numbers beside the colours (the corner, the edge, the accent's strength). Bounds and
     current values only — every number is judged here so a card cannot send a 40 px radius and a
     wall cannot invent one. */
  const lookPayload =(): { ok: boolean; stock: boolean; current: Look; values: { [key: string]: string } } & LookBounds => {
    const current: Look = deps.getLook === undefined ? defaultLook() : deps.getLook();
    const bounds = lookBounds();
    const values: Record<string, string> = {};
    for (const key of Object.keys(bounds)) values[key] = String(current[key as keyof Look]);
    return {
      ok: true,
      stock: lookIsDefault(current),
      current,
      values,
      ...bounds,
    };
  };

  router.get('/look', (_req, res) => {
    res.json(lookPayload());
  });

  router.put('/look', (req: Request, res: Response) => {
    if (deps.setLook === undefined) {
      res.status(400).json({ ok: false, error: 'this app has no look to change — it paints the stock stylesheet, and nothing here can re-point it' });
      return;
    }
    const refusal = deps.setLook(req.body);
    if (refusal !== null) {
      res.status(400).json({ ok: false, error: refusal });
      return;
    }
    res.json(lookPayload());
  });

  router.get('/theme', (_req, res) => {
    res.json(themePayload());
  });

  router.put('/theme', (req: Request, res: Response) => {
    if (deps.setTheme === undefined) {
      res.status(400).json({ ok: false, error: 'this app has no colours to change — it paints the stock stylesheet, and nothing here can re-point them' });
      return;
    }
    const refusal = deps.setTheme(req.body);
    if (refusal !== null) {
      res.status(400).json({ ok: false, error: refusal });
      return;
    }
    /* The new palette is answered in the same shape as the getter, so the card repaints from the
       press itself and never waits for a frame. */
    res.json(themePayload());
  });

  // The printed page addresses are blurred on the card, so the real characters reach the
  // clipboard through this call rather than through the screen. The route only hands back what
  // it was given, after checking it belongs to this app — a player's stream never sees it.
  router.post('/url', (req: Request, res: Response) => {
    const given = typeof req.query.url === 'string' ? req.query.url : typeof req.body.url === 'string' ? req.body.url : '';
    if (given === '') {
      res.status(400).json({ ok: false, error: 'the address to copy comes in `url` — an empty body copies nothing' });
      return;
    }
    if (!addressBelongsToApp(given)) {
      res.status(400).json({ ok: false, error: `only addresses of this app can be copied, and ${baseOf(given)} is not one of them` });
      return;
    }
    res.json({ ok: true, url: given });
  });

  // §7-1 save-as: a look the player built gets a name and a file under `data/layouts/`, so a wall
  // can be kept across sessions and pulled back by name. The document is validated by the same
  // rules as a drag before it is written, so a saved file is always a layout the wall could draw;
  // the name is checked where it becomes a path, in the code that owns the files.
  router.get('/layout/saved', (_req, res) => {
    const names = deps.listLayoutNamed();
    res.json({
      names,
      urls: names.map((name) => ({ name, overlay: overlayUrlFor(name) })),
    });
  });

  const wantsAppearance = (req: Request): boolean => req.query.appearance === '1' || req.query.appearance === 'true';

  router.put('/layout/save', (req: Request, res: Response) => {
    const name = typeof req.query.name === 'string' ? req.query.name : '';
    const body = req.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      res.status(400).json({ ok: false, error: 'layout must be an object' });
      return;
    }
    try {
      const layout = parseLayout(JSON.stringify(body));
      const problem = layoutProblems(layout);
      if (problem !== null) {
        res.status(400).json({ ok: false, error: problem });
        return;
      }
      const wantStyle = wantsAppearance(req);
      const appearance: SavedWallAppearance = {};
      if (wantStyle) {
        if (deps.getTheme !== undefined) appearance.theme = deps.getTheme();
        if (deps.getLook !== undefined) appearance.look = deps.getLook();
      }
      const withStyle = wantStyle && (appearance.theme !== undefined || appearance.look !== undefined);
      const saved = deps.saveLayoutNamed(name, layout, withStyle ? appearance : undefined);
      res.json({
        ok: true,
        name: saved,
        names: deps.listLayoutNamed(),
        overlayUrl: overlayUrlFor(saved),
        file: `data/layouts/${saved}.json`,
        style: withStyle,
      });
    } catch (error) {
      res.status(400).json({ ok: false, error: error instanceof Error ? error.message : String(error) });
    }
  });

  // A saved wall is re-validated on load rather than trusted: a file written before a catalogue
  // patch can name a panel that no longer exists, and the wall would half-draw it. Its optional
  // colours and Look numbers are applied only when the player ticked the load-style box and the
  // file carries them; a layout-only file still loads cleanly with the box ticked.
  router.post('/layout/load', (req: Request, res: Response) => {
    const name = typeof req.query.name === 'string' ? req.query.name : '';
    try {
      const saved = deps.loadLayoutNamed(name);
      const layout = saved.layout;
      const problem = layoutProblems(layout);
      if (problem !== null) {
        res.status(400).json({ ok: false, error: `the saved wall ${name} no longer fits: ${problem}` });
        return;
      }
      const wantStyle = wantsAppearance(req);
      const hasStyle = saved.theme !== undefined || saved.look !== undefined;
      if (wantStyle) {
        if (saved.theme !== undefined && deps.setTheme === undefined) {
          res.status(400).json({ ok: false, error: 'this app has no colours to change — the saved wall\'s colours cannot be loaded' });
          return;
        }
        if (saved.look !== undefined && deps.setLook === undefined) {
          res.status(400).json({ ok: false, error: 'this app has no look to change — the saved wall\'s style cannot be loaded' });
          return;
        }
      }
      let applied = false;
      if (wantStyle && saved.theme !== undefined) {
        const refusal = deps.setTheme === undefined ? 'the app has no colours to change' : deps.setTheme(saved.theme);
        if (refusal !== null) {
          res.status(400).json({ ok: false, error: refusal });
          return;
        }
        applied = true;
      }
      if (wantStyle && saved.look !== undefined) {
        const document = {
          'corner-radius': saved.look.cornerRadius,
          'edge-size': saved.look.edgeSize,
          'accent-strength': saved.look.accentStrength,
        };
        const refusal = deps.setLook === undefined ? 'the app has no look to change' : deps.setLook(document);
        if (refusal !== null) {
          res.status(400).json({ ok: false, error: refusal });
          return;
        }
        applied = true;
      }
      deps.setLayout(layout);
      res.json({
        ok: true,
        layout: deps.getLayoutJson(),
        grid: layoutGrid(layout),
        coverage: measure(layout),
        appearance: { requested: wantStyle, hasStyle: hasStyle, applied: applied },
      });
    } catch (error) {
      res.status(400).json({ ok: false, error: error instanceof Error ? error.message : String(error) });
    }
  });

  router.get('/catalogue', (_req, res) => {
    res.json({
      sdkVersion: SDK_VERSION,
      fields: deps.catalogueFields,
    });
  });

  router.get('/telemetry-status', (_req, res) => {
    res.json(deps.getStatus().connection);
  });

  router.get('/events', (_req, res) => {
    res.json(deps.getEvents());
  });

  // Persisted game-log history: parsed mission records and structured damage marks, bounded to
  // the newest sessions and records. `/api/state` stays small; the Dashboard asks for this only
  // when the player selects a session.
  router.get('/log-history', (req: Request, res: Response) => {
    if (deps.getLogHistory === undefined) {
      res.json({
        sessions: [],
        selected: null,
        records: [],
        totalRecords: 0,
        truncated: false,
        note: 'this app has no game-log history archive',
      });
      return;
    }
    const session = typeof req.query.session === 'string' && req.query.session !== '' ? req.query.session : undefined;
    res.json(deps.getLogHistory(session));
  });

  // §7-4: the picker needs more than the catalogue's four columns — the panel's span, accent,
  // group, and the field's own path, formatter kind, and thresholds, so the console shows the
  // same numbers the formatter trips on rather than a paraphrase.
  router.get('/panels', (_req, res) => {
    res.json({
      sdkVersion: SDK_VERSION,
      panels: deps.panels.map((panel) => ({
        id: panel.id,
        label: panelLabel(panel, true),
        group: panel.group,
        modes: panel.modes,
        span: [panel.span[0], panel.span[1]],
        accent: panel.accent,
        derived: panel.derive !== undefined,
        inputs: panel.derive === undefined ? [] : panel.derive.inputs,
        path: panel.field === undefined ? null : panel.field.path,
        extract: panel.field === undefined ? null : panel.field.extract,
        kind: panel.field === undefined ? null : panel.field.kind,
        unit: panel.field === undefined ? null : panel.field.unit,
        precision: panel.field === undefined ? null : panel.field.precision,
        threshold: panel.field === undefined ? null : panel.field.threshold,
      })),
    });
  });

  // §14.4: trends are the archive's own numbers. With the DB off the routes answer empty rather
  // than 404, so the console can say "no trend rows yet" instead of failing the whole render.
  router.get('/stats/series', async (req: Request, res: Response) => {
    const field = typeof req.query.field === 'string' ? req.query.field : '';
    const window = parseDuration(typeof req.query.window === 'string' ? req.query.window : '1h');
    const bucket = parseDuration(typeof req.query.bucket === 'string' ? req.query.bucket : '1m');
    if (field === '' || window === null || bucket === null) {
      res.status(400).json({ error: 'field, window and bucket are required (window=1h&bucket=1m)' });
      return;
    }
    if (deps.db === null) {
      res.json({ points: [], min: null, max: null, avg: null, last: null, samples: 0 });
      return;
    }
    try {
      const series = await deps.db.series(field, window, Math.max(2, Math.min(240, Math.floor(window / bucket))));
      let min: number | null = null;
      let max: number | null = null;
      let sum = 0;
      const points: { ts: number; value: number }[] = [];
      for (let i = 0; i < series.ts.length; i += 1) {
        const value = series.value[i];
        points.push({ ts: series.ts[i], value });
        if (min === null || value < min) min = value;
        if (max === null || value > max) max = value;
        sum += value;
      }
      res.json({
        points,
        min,
        max,
        avg: points.length === 0 ? null : sum / points.length,
        last: points.length === 0 ? null : points[points.length - 1].value,
        samples: points.length,
      });
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  router.get('/stats/sessions', async (req: Request, res: Response) => {
    const raw = typeof req.query.limit === 'string' ? Number(req.query.limit) : 20;
    const limit = Number.isFinite(raw) ? Math.max(1, Math.min(100, Math.floor(raw))) : 20;
    if (deps.db === null) {
      res.json({ sessions: [] });
      return;
    }
    try {
      res.json({ sessions: await deps.db.sessions(limit) });
    } catch (error) {
      res.status(500).json({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  router.get('/stats/summary', async (req: Request, res: Response) => {
    const window = parseDuration(typeof req.query.window === 'string' ? req.query.window : '7d');
    if (window === null) {
      res.status(400).json({ error: 'window must look like 7d, 1h or 30m' });
      return;
    }
    if (deps.db === null) {
      res.json({ summary: null });
      return;
    }
    try {
      res.json({ summary: await deps.db.summary(window) });
    } catch (error) {
      res.status(500).json({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  // The passphrase is the one thing the console sends that must never appear in a log line, so it
  // is taken from the body and handed straight to the bridge.
  router.post('/passphrase', (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const passphrase = typeof body.passphrase === 'string' ? body.passphrase : '';
    if (passphrase === '') {
      res.status(400).json({ error: 'passphrase must be a string' });
      return;
    }
    // §7-11: under a mock replay there is no passphrase to submit, and the console says so rather
    // than pretending the change took effect.
    if (deps.bridge === null) {
      res.json({ ok: false, reason: 'mock' });
      return;
    }
    deps.bridge.submitPassphrase(passphrase);
    res.json({ ok: true, connection: deps.getStatus().connection });
  });

  return router;
}

export interface ControlDeps {
  config: AppConfig;
  catalogueFields: { id: string; label: string; kind: string; unit: string | undefined }[];
  panels: PanelDef[];
  bridge: Bridge | null;
  baseUrl: string;
  getLayout: () => Layout;
  getLayoutJson: () => unknown;
  setLayout: (layout: Layout) => void;
  getStatus: () => StatusPayload;
  getEvents: () => unknown[];
  getLogHistory?: (session?: string) => LogHistoryPayload;
  saveLayoutNamed: (name: string, layout: Layout, appearance?: SavedWallAppearance) => string;
  listLayoutNamed: () => string[];
  loadLayoutNamed: (name: string) => SavedWall;
  /**
   * The coverage cap is mutable at run time (the console drags it), so the state lives with the
   * app that owns the layout and not with the boot config. Both are optional: a caller without
   * cap state keeps the boot `COVERAGE_CAP`, which is what every test does.
   */
  getCoverageCap?: () => number;
  setCoverageCap?: (percent: number) => void;
  /**
   * Point the game-log layer at a live game folder at run time (the console's field takes one,
   * because on a non-Windows machine nothing can be auto-detected). Answers the refusal, if the
   * folder has no `Logs/game.log` in it, or `null` when it did. Optional like the cap seams.
   */
  setLogRoot?: (root: string) => string | null;
  /**
   * Move the mock-telemetry switch at run time (the control page's press takes one, because `.env`
   * only says where the switch starts). Answers the refusal if this app has no replay to switch, or
   * `null` when it moved. Optional like the cap and log seams, so a caller with no mock state keeps
   * its boot `MOCK_TELEMETRY` and the route answers with the reason.
   */
  setMockEnabled?: (on: boolean) => string | null;
  /** Move the on-foot display switch; answers `null` when it moved, or the player's reason. */
  setHideShipOnFoot?: (on: boolean) => string | null;
  /** Move the always-show-hologram checkbox; answers `null` when it moved, or the reason. */
  setAlwaysShowHolo?: (on: boolean) => string | null;
  /**
   * Move the launch choice — which pages this app asks its browser for at the NEXT launch — for
   * `PUT /api/open-pages`. Answers `null` when the choice moved, or the player's reason. Optional
   * like the mock and on-foot seams: an app whose choice is fixed at boot answers with the reason
   * rather than accepting a press that changed nothing.
   */
  setLaunchPages?: (mode: LaunchMode) => string | null;
  /**
   * The palette the wall is painted in, and the one writer of it. Optional like the cap, log and
   * mock seams: an app with no theme state paints `DEFAULT_THEME`, which is the very palette its
   * stylesheet already declares, so `GET /api/theme` still answers truthfully about a wall that
   * cannot be re-coloured and `PUT /api/theme` refuses with the reason. The document is the
   * player's own words (a named slot beside a hex or rgb value), because only the layer that owns
   * the running palette can say which colour it did not understand.
   */
  getTheme?: () => Theme;
  setTheme?: (document: unknown) => string | null;
  /* The look numbers beside the colours, read and moved the same way as the palette. */
  getLook?: () => Look;
  setLook?: (document: unknown) => string | null;
  db: DbWriter | null;
}

/** `1h`, `30m`, `7d`, `500ms` → seconds, or `null` when the word is not a duration. */
function parseDuration(text: string): number | null {
  const match = /^(\d+)(ms|s|m|h|d)$/.exec(text);
  if (match === null) return null;
  const amount = Number(match[1]);
  const unit = match[2] === 'ms' ? 0.001 : match[2] === 's' ? 1 : match[2] === 'm' ? 60 : match[2] === 'h' ? 3600 : 86_400;
  return amount * unit;
}

function isScalar(value: unknown): boolean {
  return typeof value === 'number' || typeof value === 'string' || typeof value === 'boolean';
}

/** Every JSON value a snapshot's `values` can carry: scalars, nulls, nested messages and arrays. */
function isRawValue(value: unknown, depth = 0): boolean {
  if (value === null || isScalar(value)) return true;
  if (depth > 8) return false;
  if (Array.isArray(value)) return value.every((entry) => isRawValue(entry, depth + 1));
  if (typeof value === 'object') {
    return Object.values(value as Record<string, unknown>).every((entry) => isRawValue(entry, depth + 1));
  }
  return false;
}

/**
 * A snapshot off the wire, shape-checked rather than trusted.
 *
 * The bridge is a LAN neighbour, so this is the one place a body could carry anything at all. Every
 * value is JSON-checked recursively — a real snapshot carries `{current, max}` gauges,
 * `{enabled, active}` availability pairs, arrays and nested messages — and the fields the renderer
 * reads are checked; the rest is copied as-is because the renderer only ever looks up ids it
 * already has.
 */
export function snapshotFromWire(body: unknown): Snapshot | null {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return null;
  const record = body as Record<string, unknown>;
  if (record.mode !== 'ship' && record.mode !== 'foot' && record.mode !== 'none') return null;
  if (typeof record.values !== 'object' || record.values === null || Array.isArray(record.values)) return null;
  const values = record.values as Record<string, unknown>;
  for (const [, value] of Object.entries(values)) {
    if (!isRawValue(value)) return null;
  }
  if (!Array.isArray(record.events)) return null;
  const events: GameEvent[] = [];
  for (const event of record.events as unknown[]) {
    if (typeof event !== 'object' || event === null || Array.isArray(event)) return null;
    const entry = event as Record<string, unknown>;
    if (typeof entry.type !== 'string' || typeof entry.at !== 'number') return null;
    events.push({ type: entry.type, at: entry.at });
  }
  const optional = (key: string): number | null => {
    const value = record[key];
    return typeof value === 'number' && Number.isInteger(value) ? value : null;
  };
  const menuOpen = record.menuOpen;
  return {
    seq: optional('seq'),
    gameTimeUnixMs: optional('gameTimeUnixMs'),
    universeTimeMs: typeof record.universeTimeMs === 'number' ? record.universeTimeMs : Date.now(),
    receivedAt: typeof record.receivedAt === 'number' ? record.receivedAt : Date.now(),
    mode: record.mode,
    actorPresent: record.actorPresent === true,
    menuOpen: typeof menuOpen === 'boolean' ? menuOpen : null,
    values: values as Record<string, RawValue>,
    events,
  };
}
