# AGENTS.md — Telemetry Overlay build & session notes

Conventions, invariants, and the distilled log of the session that produced the current build.
`PLAN.md` (outside the repo) is the authoritative product contract: where this file and `PLAN.md`
disagree about **behaviour**, `PLAN.md` wins; where they disagree about **current implementation
state**, this file wins. `docs/decisions.md` holds the player-facing decisions.

---

## 1. Commands

```sh
npm run dev          # this machine's server, mock telemetry, node --watch
npm start            # same, one replay pass
npm test             # node:test over test/*.test.ts — no network, no MariaDB
npm run typecheck    # tsc --noEmit
node --env-file-if-exists=.env src/bridge-entry.ts   # the game PC's launcher
```

On a Windows box a player has no shell, so `deploy/windows/start.cmd` types the app's half of
those commands and `deploy/windows/bridge.cmd` the bridge's. Neither is run from this machine
(§4) — they are instructions, checked only by their own structure.

Node ≥ 24 is required. This machine has 26.13.1 from mise; rustc 1.100.1, protoc 36.1 and
`/usr/bin/chromium` (159.0.8154.58) are also installed and used by the verification steps.

`npm test` must stay network-free and DB-free. Anything that would need a live MariaDB goes in a
script under `scripts/`, not a test.

## 2. Architecture

One process on this machine (`src/index.ts`) serves the overlay, the console, the WebSocket
hubs and the DB stats. Split mode runs a second, tiny process on the game PC
(`src/bridge-entry.ts`) that reads the game's own `127.0.0.1:2942` and pushes frames here.

Data flow: gRPC frame → `src/ingest.ts` (protobuf codec) → `src/snapshot.ts` (normalize) →
`src/extract.ts` (catalogue paths) → `src/format.ts` (sentinel → transform → deadband →
summarize → precision → unit) → `src/panels.ts` → `src/layout.ts` (grid) → `src/wall.ts`
(SVG geometry) → `public/overlay/overlay.js` paints it.

The browser source never talks to the game. The wall is composed server-side and painted
client-side; the page only draws what the server sent.

### Invariants that must not break

- **DOM is built with `createElement` and `textContent` only.** `innerHTML`,
  `insertAdjacentHTML` and `document.write` must stay absent from every page. Grep for them
  before committing.
- **No external assets.** No CDN, no remote font, no remote script. Fonts are self-hosted woff2.
- **Secrets never appear in logs, argv, or commits.** `src/logger.ts` funnels every level through
  one writer that scrubs `registerSecret` values as `[redacted]`. Tokens and the passphrase are
  registered there; nothing prints them.
- **`data/` is gitignored and `0600` on POSIX** — consent record, hull JSONs, DB credentials,
  Twitch auth, and named layouts under `data/layouts/`, whose names `layoutNameOf` validates in
  the module that owns those files. `config.dataDir` resolves from `src/config.ts` to the repo
  root's `data/`, never the server's cwd, so a verify directory outside the repo still reads and
  writes the runtime `data/layout.json` there. Windows has no POSIX mode bits: `src/consent.ts`
  centralizes the platform seam (`writeConsent(file, record, platform)` requests `0600` at
  creation and treats `chmodSync` as best-effort on `win32`; `consentIsPrivate` trusts the user
  data folder on `win32` and checks `(mode & 0o077) === 0` on POSIX), so Windows readers never
  warn on mode bits or print `0600`, and POSIX still warns on a loosened record.
- **Committed text files are LF.** `src/config.ts` refuses to boot on a CRLF `.env` and names
  CRLF as the cause, because a trailing `\r` silently corrupts the passphrase and the tokens.
- **The DB layer never creates or changes a table.** `src/db.ts` writes rows only; the column
  block is generated into `deploy/db-init.sql` and checked for drift.
- **Coverage cap is `COVERAGE_CAP` percent of 1920×1080, whole `10`…`50` (default 10 %)** and
  the refusal is reported, not swallowed; `src/config.ts` refuses to boot outside that range,
  `PUT /api/coverage-cap` refuses anything else, and `Coverage` carries `cap`, `minPercent`,
  `maxPercent` and `defaultPercent` so the console's shared native slider renders from server
  bounds rather than hard-coding them. With an explicit `layout.maxSlots` the slot count is the
  judge and the over-area case is accepted with the area named in the message
  (`refusalOfLayout` in `src/layout.ts`). Moving the cap flags an over-cap wall and never resizes
  it.
- **HOTAS size is a layout field, not CSS zoom.** `Layout.hotasScale` is an integer percent
  `100`…`200` step `5` (default `100`, omitted from serialized layout at 100); `hotasSlotSide`
  reserves `ceil(2 × scale / 100)` cells per side for a `sticks` slot and `layoutErrors` rejects a
  mismatched span. `resizeHotasSlots` changes every `sticks` slot atomically at its current
  top-left through the same collision/coverage validation, refuses the whole change without
  mutation and names the blocker, persists through `setLayout`/`data/layout.json`, and is reached
  by `PUT /api/hotas-scale`. `src/wall.ts` sends both the reserved slot and a centred
  `PanelRender.display` rectangle (`2 × cell × scale`); `overlay.js` paints the display rect and
  never infers size from slot span alone. The slider lives inside the Settings **Stick inputs**
  card; `/hotas` is unaffected.
- **`/hotas` reads the browser's Gamepad API, never the server's data** — raw sticks are not in
  the stream. `public/hotas/hotas.js` polls on its own tick; `?demo=1` is the only synthetic
  state and its card says so.
- **One role table, three readers.** `public/shared/axis-map.js` is the only source of which raw
  index answers to which role; `hotas.js`, `overlay.js` and the console's embed URL all read it, so
  no page may re-derive a mapping from the numbers. It assigns to `window.TelemetryOverlayAxisMap`,
  which is why it is browser-proven only — no Node test can import it. The same table owns the
  two extensions of it — `zero: 'mid' | 'end'` and `invert` per role through
  `mappingFor(axes, map, invert)`, and the control-panel button items through `parseButtonItems`
  (`b5=fire[+grip]`, role names resolved through the current mapping, labels capped at
  `LABEL_MAX = 12` with `truncated`/`gripUnknown` saying so). Every reader decodes the query
  before parsing (`decodeQuery`), and the wall's box pool is keyed `panel.id + '@' + x + ',' + y`
  so several `buttons` panels can coexist — `data-id` still carries the panel id alone.
  The player's typed order is the wall's order; nothing grip-sorts it.
- **A device is part of the same truth, not a second table.** Mapping words accept a device
  prefix `2/5` and `2/b4` (`/^(\d+)\s*\/\s*/`, 1-based like the card titles, no prefix means
  the first device) in `parseNamed`, `parseStick` and `parseButtonItems`, and entries carry
  `device`. `sticksFor(map, pads, extra)` in the same table is the only place that decides
  which stick pairs get drawn — role and named pairs travel with their halves' devices, a
  device no role points at gets at most two raw auto-pairs 0/1 and 2/3, and a pair with a
  half the browser never reported is dropped, not drawn at centre. The wall assigns each
  `sticks` cell a device ordinal by grid order (`STICK_ORDER`) and returns `null` for a
  device the browser does not see; captions are `axis N · xA yB` plus ` · y on M` when the
  vertical half answers another device, with the role names from `axisOwnerNames` — never
  invented by the page. Wall captions and role lines are measured into the cell's
  `width / pairs.length` column: shrink, then short role keys, then an `…` cut — never
  over the neighbour stick.
- **The mock is a run-time answer, not a boot-only flag.** `src/index.ts` owns `let mockEnabled`
  seeded from `config.mockTelemetry`; `MockTelemetry` is always constructed so a later "on" has
  something to start, and `PUT /mock` goes through the `setMockEnabled` seam in `ControlDeps` —
  a 400 with the reason when the app has no switch. `mockDetail()` says which capture is playing;
  a local bridge alongside the mock is named in `note`, not hidden.
- **One palette table, `src/theme.ts`, and the wall always carries colours.** `THEME_SLOTS` is the
  fourteen colour names `overlay.css` draws (`fill edge line ink ink-dim ink-faint glow-halo nav
  warn danger quantum life foot dim`) and `Theme = Record<string, ThemeColor>` with `{r, g, b, a}`
  numbers, alpha 0…1. `Wall.theme` is always present — `WallOptions.theme?` is optional and
  `composeWall` reads `options.theme ?? DEFAULT_THEME` — so a page always has a palette to set, and
  there is no `.env` key for a colour: the stock palette *is* that module. Alpha travels inside
  each colour value, which is why a typed hex keeps the slot's current alpha and `rgba(…)` is how
  the alpha itself gets set. `overlay.css` defines two variables per slot — `--x-rgb` channels and
  `--x: rgba(var(--x-rgb), a)` — and `overlay.js` sets both from `wall.theme`'s own keys; the
  part-specific alphas (`rgba(var(--nav-rgb), 0.3)`) stay in the stylesheet because they belong to
  the look's shape, not to a colour. The console's `Wall colours` card and the wall read one map
  through the `getTheme`/`setTheme` pair in `ControlDeps` and `GET`/`PUT /api/theme`
  (`{"reset": true}` restores stock), so a colour cannot differ between the two. The card's
  colour rows are flex items, so the 22 px colour box and the field keep `flex: none` (a bare
  `flex: 0 0` zeroes the basis and collapses the box to its 2 px of borders); pressing anywhere
  in a row — its box, label or field — arms that colour and only one box carries `armed`, and a
  swatch pressed with nothing armed says so in `.theme-armed-note` rather than doing nothing.
- **The corner chip is a mock reading.** `Wall.mock` is always present (`WallOptions.mock?`
  optional, `composeWall` reads `options.mock === true`), and `public/overlay/index.html` starts
  `#corner` as `corner corner-hidden`; `overlay.js` shows it only when `wall.mock === true ||
  layoutError !== ''`, so live telemetry hides the `SHIP`/`FOOT` + `NORMAL` box while the mock
  replay keeps it, and a layout error or dead/reconnecting socket (which sets `corner` back to
  `corner`) still shows a fact the player must see. `overlay.css` needs `.corner.corner-hidden`
  rather than bare `.corner-hidden` to beat `.corner { display: flex }`.
- **The on-foot display switch hides ship-only panels only on foot.** `WallOptions.hideShipOnFoot?`
  is off by default; when `snapshot.mode === 'foot'` and it is true, `composeWall` skips a slot
  whose chosen panel's `modes` lacks `'foot'` before `renderPanel`/`noData`, so hidden panels are
  absent from `Wall.panels` (the page pool hides them) while the layout keeps its cells and
  `noData` never lists them. `src/index.ts` owns runtime `let hideShipOnFoot = false`, reads it
  (with `mockEnabled`, `theme` and `gameLog.info`) in every `currentWallOptions()` call, reports it
  as `StatusPayload.onFoot.hideShip`, and moves it through `setHideShipOnFoot` in
  `ControlDeps`/`AppDeps` and `PUT /api/on-foot` (`{"hideShip": boolean}`; anything else is a 400
  naming the body). The Settings tab's new `On foot` card is the toggle.
- **The split-mode snapshot validator accepts real snapshots.** `snapshotFromWire` (exported from
  `src/server.ts`) recursively checks `values` as JSON `RawValue` — scalars, `null`, nested message
  objects such as `{enabled, active}` and `{current, max}`, and arrays — requires `events` to be an
  array of `{type, at}` objects, and refuses `null`/non-object bodies instead of throwing on them.
  `test/server.test.ts` round-trips the committed ship/foot/menu snapshots through it.
- **The mission records are one vocabulary, shared by the reader and the page.** `FEED_KINDS`
  (exported from `src/game-log.ts`) and `FEED_WORDS` (in `public/control/console.js`) are the same
  fourteen codes — `contract`, `contract-changed`, `mission-start`, `mission-ended`, `objective-new`,
  `objective-upserted`, `objective-complete`, `objective-failed`, `objective-updated`, `phase-notice`,
  `notice-zone`, `notice-channel`, `notice-reward`, `medical` — so a row cannot be named one thing
  by the reader and another by the card. `feedFor(event)` runs on **every** parsed line inside
  `step()`'s per-line loop, independent of `note()` and `TAG_KEEP`, and returns `null` for a shape
  it does not recognise — an unknown tag is never folded into a vague notice. Only the shapes a real
  log was seen to write are extracted (the census with its counts lives in `docs/event-feed.md`):
  SHUD `Contract Accepted:` with its `<EM4>[…]</EM4>` reward, `MissionEnded`/`<EndMission>` and the
  state it reached, `CSCPlayerMissionLog::MissionStartCommsNotification`, `ObjectiveUpserted`
  (`created 0` restates an objective, its state is not claimed), `CMissionLogEntry::UpdateActiveObjective`
  (the `phase_` prefix of its id is kept), zone/channel notices read from the SHUD text only, and
  medical as an `<Inventory Token Flow>` naming a `_Medical` compartment. A record is
  `{at, kind, label, text, source, mission, contract, objective}` — `at` is UTC ms, `0` when the
  line has no time, and `clockOf` draws that as `no time`, never as an epoch date. The feed is a
  field of `GameLogInfo` (so every `GameLogInfo` literal carries `feed: []`) and travels in
  `LogStatus`; `FEED_CAP = 400` bounds it, chronological. The Dashboard card merges `log.feed` with
  `data.events` by time and prints which source each row came from; there is no `/api/feed` route.
- **`CELL` is 50…120 px** (`CELL_MIN`/`CELL_MAX` in `src/layout.ts`; `readInt('CELL', 70, 50, 120)`
  in `src/config.ts`). Out of range throws at layout time and refuses at boot.
- **`Layout.anchor` is optional** (`anchor?: Anchor`) so existing test literals typecheck;
  `layoutGrid` defaults it to `top-right`.
- **A card belongs to one tab, by its key alone.** `TAB_CARDS` is the placement table, `CARD_TABS`
  and `CARD_ORDER` are derived from it, and `cardHost(key)` answers the live box that holds a
  card — its `.console-row` parent when it has one, the shared pair for `PAIR_CARDS`, else
  `grids[CARD_TABS[key]]` — so a rebuilt or re-pointed card cannot drift into another group. A
  tab switch is the `hidden` attribute on a `console-grid` and nothing else: no card is rebuilt,
  so orders, dismissals and typed values survive by construction, and `cardAt` answers only from
  the open grid — a grip cannot reach a hidden group.
- **The flat `cardOrder` is the one reading order; a row is geometry, not a second list.**
  `beside[key] = true` means one thing — "continues the row of the card before it" — and
  `reflowCards` wraps a run of two or more such same-tab cards in a `.console-row` while a lone
  card stays a direct grid child. `toggleCard` no longer does `cardOrder.unshift(key)`: EXPAND
  opens a card in the place the player left it, and `reflowCards` still lifts it out of the
  dismissed run. A card's width is page-local (`cardWidth` + `applyWidth`, an inline
  `style.width` with `flex: none`), re-stamped on every rebuilt box, because the look the player
  made must not be undone by a refresh — `CARD_MIN_WIDTH = 220`…`CARD_MAX_WIDTH = 2000` keeps a
  card readable and lets a row be wider than the page on purpose, which is the page's own
  horizontal scrollbar, never a card's. A grip drop is committed on release and named by the
  direction the pointer travelled: `updateCardDrop` takes side over stacking when
  `Math.abs(dx) > Math.abs(dy)` and stamps `data-drop="left"|"right"|"before"|"after"`; a side
  drop sets `beside[]` (joining a target already in a row extends that row), a reading-order
  drop clears it. `CARD_EDGE = 9` px of a card's left, right or bottom edge is a width grab
  instead of a grip, committed through `clampWidth` on release.
- **A closed group has no boxes**, so its cards' scroll offsets read 0: `keepScroll` refuses to
  record from a hidden box, and `showTab` records the offsets of the group it is closing **while
  that group is still open**, then restores them into whatever box holds each card after the next
  group is shown — record → close → open → restore, in that order. `swapCard`'s own `carryScroll`
  still covers a rebuild inside an open group, and a card the status tick or a keystroke rebuilds
  in a closed group would otherwise start at the top, which is why the memory is load-bearing.
- **The Layout map and the panel list are one pair, and the pair is a host, not a tab.** `index.html`
  wraps `layout` and `picker` in `.console-pair` (`id="overlay-pair"`) as direct children, and
  `cardHost(key)` returns that host for the keys in `PAIR_CARDS` and `grids[CARD_TABS[key]]` for
  every other card — so `TAB_CARDS` still decides the tab and a paired card cannot drift out of
  the pair or into another group. The Overlay grid's own children are `pair`, `coverage`,
  cards are counted as `.console-card[data-card]` (the Trends card's inner boxes are classed
  `console-card` without that attribute), and with the theme, on-foot and update cards Settings
  is eight — **4 / 8 / 8**. The Dashboard tab's arrival moved that truth: `log` and `events` left
  the Data tab and are hosted by the Dashboard grid with the new `feed` card, so the tabs are now
  **4 / 8 / 6 / 3**. The pages card moved once more: `openpages` belongs to `TAB_CARDS.settings`
  between the mock and theme cards, so the truth is **4 / 9 / 6 / 3** — the placement table still
  decides it, the Overlay grid's first child is the pair, and the pair's host is unaffected.
  Below 980 px the pair stacks back into one column and nothing else changes. What the player
  pairs is one `let highlightId = ''`, carried in **both** `editorSignatures` keys so a row and
  the map boxes repaint together; `pickerList` stamps `data-highlight` and appends the `remove`
  word only in the Used column, and `bindPointer` answers `isRemoveWord` before any drag so a
  press cannot grab a panel. Removal is one edit for both the word and the off-map release:
  `removePanelFrom(before, id)` no-ops when nothing dropped and clears `highlightId` only inside
  the accepted-`saveLayout` branch, so a refused edit keeps the pairing. A held drag always keeps
  one `.console-drag-ghost` pinned to `clientX`/`clientY` on `document.body` (`position: fixed`,
  `pointer-events: none`, made in `beginDrag`, removed first thing in `pointerup`) — it takes no
  hit test and no part of any card's box.
- **The console reads once at launch and only on refresh.** There is no console WebSocket or
  timer — `index.html` no longer loads `shared/ws-client.js`, `connect()` and `STATUS_PAINT_MS`
  are gone, and `#refresh` runs a full `refresh()` while keeping the open tab, card order,
  dismissals, scroll offsets and typed fields. Actions that change server state re-read what
  they changed themselves (`refreshStatus()` for mock/log, a state fetch for the coverage cap)
  so no card waits for a tick; `paintButtonsCard()` no longer exists and has no callers.
- **The version numbers live with the code, never in `.env`.** `.env` is the one file a player
  keeps across an update, so a version number in it would keep the old number on the new build and
  the check would lie. `src/version.ts` reads this build's version from `package.json`'s own
  `version` field and the newest published release from `version.txt` at the repo root
  (`version = 1.1.0`, optional `url = …`, `#` comments) through the `VersionFs` seam, so a test
  hands the two files instead of reading a real repo. A missing or unreadable `version.txt` turns
  the check off with the reason — never a guess — and nothing anywhere fetches the address.
  `updateFor` answers `UpdateDetail` (`current`/`latest`/`url`/`needed`/`note`), `StatusPayload.update`
  carries it to the Settings tab's **Update Now** card, so the page and the check read one answer.
  `versionOrder` compares dotted parts numerically — `0.10.0` beats `0.9.0` — and calls a trailing
  `.0` part the same version. `version.txt` and `package.json` both name **1.1.0**, the release
  this build is published beside at `github.com/troubleNZ/StarCitizen-Telemetry-OBS-Overlay` whose
  releases page is the address the card hands over; whoever publishes a build raises both together,
  and the app's own test says so if they drift. The top-of-page warning reads the same answer.
  `showAlert(data.status)` paints `#alert` from `status.update.needed` and nothing else,
  `alertBody()` builds its words with `createElement`/`textContent` only, and a press answers
  `showTab('settings')` then `scrollToCard('update')`, which scrolls the page to that card
  without rebuilding anything. The fade is CSS (`@keyframes console-alert-fade`), so no
  timer is involved.
- **Consent is one record, one question, and the console only reports it.** `CONSENT_QUESTION`
  in `src/consent.ts` is the only wording — the boot log, `scripts/consent-reset.ts`, the game PC's
  own bridge log (`Not enabled — nothing is leaving the game PC.` then a return before any
  connection) and the console's read-only **First run** card all read that one string or the record
  it writes. `src/index.ts` never writes it (`writeConsent` is the script's only), so there is no
  second way to agree and no button to press: the card answers `Cross-device push` agreed/not agreed,
  `Pushes to` the agreed address or `nothing leaves the game PC`, `Agreed` the date, and adds
  `The bridge will not push until you agree the game PC may reach this machine.` while declined.
  `StatusPayload.consent.target` is the address only under `bridgeMode === 'split' && agreed`, so a
  local or unagreed app cannot report a hop it does not make. Reaching a new
  `BRIDGE_TARGET_URL` after agreeing never re-prompts silently — the push still happens and names
  both addresses with the fix — and the record stays `data/consent.json` at `0600`, restored
  byte-exact after any run of the reset script.
- **The game log's folder is descended by listing, never guessed by name alone.** `resolveGameLog`
  in `src/game-log.ts` takes whatever the player typed — the live folder itself or the library root —
  and *lists* folders through the `LogFs.list` seam to find `Logs/game.log` under an install branch,
  matching branch directories case-insensitively as `live`/`legacy` only (`BRANCH_NAMES`), so a
  `PTU` branch is never assumed and a folder that is not there is refused with the reason. A registry
  install root is never treated as the log folder. The found `liveFolders` travel in `GameLogInfo` so
  the card names where it looked, and auto-detection is gated twice: only on Windows **and** only
  when the app's own host is `127.0.0.1` — `src/index.ts` passes `appHost: config.host` — because a
  machine reached across a LAN is the streaming box, whose registry knows nothing about the game.
  `note` carries which of those cases applies, in the card's words.
- **What the app did with a browser is an answer the page can read.** `src/browser.ts` picks
  `browserProgram(opener, platform)` — `cmd /c start "" /d` on Windows, `xdg-open` on Linux,
  `open` on macOS, or the program a player named in `BROWSER_OPENER` — and `askedFor(mode, base,
  tokens)` decides which pages that launch asks for: `LaunchMode = 'both' | 'control' | 'overlay'
  | 'none'`, one table `LAUNCH_MODES` and one `modeWords` for its words, so the card's rows, the
  server's refusal and the card's buttons cannot name a choice the app would read as something else.
  Each opened page carries that page's own token inside its address — `?token=` with the real
  `.env` value — so a token travels inside the address, never as a second argument, and no page
  needs a redirect to find itself; `launchBrowser` spawns it detached through the
  `BrowserOptions.spawn?` seam, stops at the first spawn failure naming that page and program,
  and `pageRow` answers a page's own URL and whether it was opened. A page with no token in
  `.env` is never opened — `askedFor` reports it in `missing`, and the refusal names the key to
  add first, in the same words the card prints. `src/config.ts` reads `OPEN_PAGES`
  through `readLaunchPages`, which falls back to the legacy `OPEN_BROWSER` boolean only when
  `OPEN_PAGES` is blank. `src/index.ts` owns `let launchMode` and `let launchAnswer`, runs the
  launch in the `server.listen` callback, and moves the choice through `setLaunchMode` — a
  runtime switch like the mock and the on-foot ones, because this session's browser was already
  asked for: the answer it returns says the *next* launch is what changes and leaves the session's
  pages alone. `PUT /api/open-pages` (`{"pages": …}`, one of the four words, anything else refused
  naming the shape rather than echoing the player's word) and `AppDeps.setLaunchPages` are that
  seam; `StatusPayload.launch` is `{mode, answer}` aliased as `LaunchDetail`, so the card reads
  both the choice and what this session's launch did. The card itself is `openpages` on the
  **Settings** tab — the launch choice is a behaviour switch, where the mock and on-foot cards
  are, not part of reading the wall.
- **No address that carries a token is printed sharp on any page.** `printedAddress(label, url)`
  in `console.js` draws every printed address as a sharp `<b>` label naming the row, a blurred
  `span.censor[data-address]`, and a field `input.censor[data-copy="url"]` holding the real
  characters; the pages card's rows use the same rule with an `<a class="censor">` instead of the
  span, and the card is classed `console-card pages` — never the `openpages` data-card key — so
  its row CSS selects `.console-card.pages`, never `.console-card .pages`. A press on a field
  POSTs the `/url` route inside `createControlRouter`, which answers `{ok:true,url}` only for an
  address belonging to this app (`addressBelongsToApp`/`baseOf`) and the browser puts it on the
  clipboard; the note names the character count but never the characters themselves, so a viewer
  who catches the console on screen cannot read an address off it, while the words naming each
  row stay sharp. With no token set the row says `no address — the token is not set` and no field
  is appended. The browser's own address bar is the one address this cannot blur, and the card
  says so rather than pretending otherwise.

## 3. Conventions

- `tsconfig.json` is ES2024 / NodeNext / `strict` / `noEmit` / `erasableSyntaxOnly` /
  `verbatimModuleSyntax` / `allowImportingTsExtensions` / `skipLibCheck`. No decorators, no
  `enum`, no `namespace`, no runtime `eval`. Import types with `import type`.
- Modules are pure where they can be. The seams that exist for testing are explicit types, not
  monkey-patching: `DbOptions.connection?: Connect` in `src/db.ts`, `BridgeOptions.transport`
  in `src/bridge.ts`, `WallOptions` in `src/wall.ts`. `src/server.ts` reaches the saved-wall
  files only through the `saveLayoutNamed`/`listLayoutNamed`/`loadLayoutNamed` trio in
  `ControlDeps`, so the router never touches the filesystem and can be tested against stubs.
- Errors are thrown with the message the player will read, e.g.
  `band <base> needs a cell count, as in band-top(6)`. `presetSlots` throws a `RangeError`
  listing every legal preset name.
- Absent keys, not nulls, cross the API boundary: `/api/panels` omits `extract` and `threshold`
  when a panel has none, so the console guards with truthiness (`if (panel.path)`), never
  `!== null`.
- Naming: `snake_case` functions, `PascalCase` types, `UPPER_SNAKE` constants, `camelCase` values.
  Panel ids come from `fields.toml` and are never renamed locally.

## 4. Verification status

Green as of the last run: `npm run typecheck` clean across 29 `src/*.ts` files (10,166 lines),
`npm test` **211/211** in about 16.5 s — `test/game-log.test.ts` is now 37 tests, its new feed
fixtures driving `parseLogLine` on verbatim sample lines, and `test/ship.test.ts` carries the
`feed: []` a `GameLogInfo` literal needs. The run also includes `test/mock.test.ts`, which is the
mock layer's only unit test and covers the switch, not the frames, `test/browser.test.ts` — the
opener layer's only unit test — for the per-platform program, the token never in argv, a spawn
failure naming its reason and stopping at the first one, and an honest answer when the app has
nothing to open; `test/server.test.ts` for the branch-D snapshot shape check, the token-less
`/control` and `/overlay` redirects, and that `/api/state` links always carry a token;
`test/game-log.test.ts` for the live-branch descent, and `test/version.test.ts`
for the version check.

Proven, with artifacts:

- **Coverage bounds, native sliders, HOTAS scale and consent platform wording.** `npm run
  typecheck` is clean and `npm test` is **228/228**, including new cases in `test/config.test.ts`
  (COVERAGE_CAP only 10–50), `test/layout.test.ts` (hotasScale round-trip/omission, atomic resize
  and refusals without mutation, mismatched sticks span), `test/wall.test.ts` (display rectangle
  at 100/120/150/200 centred in the reserved slot) and `test/consent.test.ts` (injected-win32
  loosened record still private/no warning/no `0600` wording; POSIX loosened record detected and
  warned; Windows write round-trip). `/tmp/opencode/verify-features.mjs` on a live mock app
  (`:4217`, Playwright/Chromium, **34/34**) proves: the console stays four tabs at **4 / 9 / 6 /
  3** with the HOTAS slider inside the existing `sticks` card; the coverage native range is
  10–50 step 1, shows `% · cells at 70 px`, updates its readout while dragging but sends one PUT
  on release, commits End→50 / Home→10, and restores the previous value and readout with the
  server reason on refusal; the HOTAS range 100–200 step 5 commits one PUT on release, refuses an
  out-of-room change naming `overlap speed at cell (2,0)` while leaving the saved layout
  untouched, reaches 200 (4×4) and 100 (omitted from the document, 2×2); the wall at
  100/120/150/200 reserves 2×2/3×3/3×3/4×4 and paints a centred 140/168/210/280 px sticks box
  with no page errors; a named wall with `hotasScale: 150` saves, loads and restores the slider;
  100 omits the field on disk; an editor-added `sticks` panel adopts the current 150 % 3×3
  footprint; lowering the cap flags an over-cap wall without changing it. `COVERAGE_CAP=9` and
  `COVERAGE_CAP=51` both refuse boot naming `COVERAGE_CAP must be a whole percentage between 10
  and 50`. `node --check` is clean on the public scripts and the DOM invariant grep is 0.

- **The launch choice, the Settings-tab card, and the token inside the address, on four real boots** (`/tmp/opencode/pptest/verify-open-pages.mjs`, puppeteer, **113/113 checks** in `/tmp/opencode/pptest/verify-open-pages.log`, no screenshots — the card is text): the four boots are the same app four ways — `:4131` with `OPEN_PAGES=both`, `:4132` with `OPEN_PAGES=control`, `:4133` with `OPEN_PAGES=none`, and a fourth whose `.env` carries only the legacy `OPEN_BROWSER=false` — all four with `BROWSER_OPENER=/tmp/opencode/pptest/fake-open.sh` (a script that writes its own arguments and exits) and real page tokens. **On every boot:** four tab groups in DOM order, exactly one open, the tabs holding **4 / 9 / 6 / 3** with the card on Settings between the on-foot and wall-colours cards (`sticks,buttons,mock,onfoot,openpages,theme,models,cfg,update`), titled `Open in browser`, classed `console-card pages`, fitting its column, with **no token sharp** anywhere on it and no page errors. The card offers all four modes as `At launch — both pages | the console only | the wall only | neither page`: the chosen one reads `what the next launch does now`, the other three `press its button`, and a button exists for every *other* mode and none for the chosen one; its paragraph names the token-inside-the-address rule and that a press changes only the next launch. **`both`:** both pages were opened as their own tokened addresses (`…/control?token=abcdef1234ghijkl5678`, `…/overlay?token=zxcvbn4321hgfds87654`), the opener was handed exactly the two addresses as its only arguments — the token inside the address, never a second one — neither token appears in the boot log sharp, and the card reads `Opened at start · 2 page(s)` (tone `ok`), `Through · /tmp/opencode/pptest/fake-open.sh`, the app's own note verbatim (which proves the card draws `LaunchDetail` rather than answering again), no joined asked-for pair row, and every printed address has its copy field and both halves blurred. A real press on the tab bar opens Settings, a real press on the console-only button moves the choice, **this session's pages stay** (still 2), the card repaints to the new mode, the other three offer buttons again, and the actions block quotes `the next launch asks this machine's browser for the console only. This session's pages stay as they are — nothing is opened or closed by this press.` **`control`:** only the console was opened, the app's note counts `Opened 1 of 1 page(s)`, and so does the card. **`none` and the legacy `OPEN_BROWSER=false` boot:** nothing was opened — `{started:false,opened:[],program:"",note:"the launch opens no page, so the app never asked. …"}` — the card is `dim`, the refusal is its own words, the card still offers the other three modes' buttons, and **both hand-open rows are still there**, so a player can open either page by hand. **`PUT /api/open-pages`** accepts all four words with that note and refuses an unknown word and an empty body with the reason, naming the shape rather than echoing the submitted word. No page errors on any boot. Re-run green against this build after the version raise, at the same **113/113**. The older launch bullet above this one, which read the card as the Overlay tab's first card and the opener's arguments as token-less, describes the superseded build.

- **The blurred addresses and their copy fields, on two boots** (`/tmp/opencode/pptest/verify-tokens-censored.mjs`, puppeteer, **24/24 checks** in `/tmp/opencode/pptest/verify-tokens-censored.log`, screenshots `00-links-censored.png` … `02-pages-censored.png` in `/tmp/opencode/verify-tokens`): a tokens-set app on `:4111` and one whose page tokens are blank on `:4112`. On the tokens-set boot every one of the **10** addresses the page prints — the links card's, the pages card's, the save note's — reads through `filter: blur(2.2px)` with **0** unblurred, **0** clipped and **0** tokens in the page's sharp text, while each blurred row carries exactly one `input.censor[data-copy="url"]` field holding the real 56-character address, token and all, and no card has a printed address without its field or the reverse. A real pointer press on the links card's `Browser source` row answers in the actions block — `Browser source copied to the clipboard — 56 characters, and they are not on this page sharp.` — and a real press on the pages card's own row copies that row's address and names that row: the routes to it are the tab bar first, so that press also proves the page **moved to Settings**, and the tab-count check names whichever grid this boot's presses left open (Settings here, the boot's own Overlay on the no-token boot, which never moved). Every shot is the page's own screenshot with a clip — an element screenshot grows the viewport, which would misaim a press measured after it — and all three are distinct by md5. The clipboard read-back is `NotAllowedError … Read permission denied` in headless Chromium, so the note, the character count and the field's own value are the evidence rather than the clipboard's content. `/url` (the route inside `createControlRouter`, not `/api/url`) refuses an empty body and a foreign address with the reason and answers this app's own `{ok:true,url}`; blurring the print did not unlock the API — `/api/state` with no token is still **401**, with it **200**. That app's info-level boot wrote **3** log lines and neither token appears in them. The tab groups stay four at **4 / 9 / 6 / 3** with `openpages` on Settings between the on-foot and wall-colours cards. On the blank-token boot the console reads **0** cards in all four groups and prints **0** addresses, no browser was opened, and its log's one relevant line is the app's own refusal naming `.env` and both keys; the page reports no errors there either. Three screenshots, distinct md5s. No page errors on either boot. Re-run green against this build after the version raise, at the same **24/24**. (An earlier round of this harness read **21/24**: a stale app was still listening on its `:4112`, so `boot()` found the port already answering and returned before its own child had logged anything — a port the harness did not own. With the ports free it reads 24/24, which is what is claimed here.)

- **The mission records and the Dashboard tab, both sources, with and without the stream**
  (`/tmp/opencode/pptest/verify-dashboard.mjs`, puppeteer on two real boots — mock on `:3597`,
  mock off `:3598` — **26/26 checks** in `/tmp/opencode/pptest/verify-dashboard.log`, screenshots
  `00-dashboard-tab.png` / `01-dashboard-no-stream.png` in `/tmp/opencode/verify-dashboard`):
  `status.log` answers `{source:player, linesRead:7}` with a **7**-record feed in chronological
  order (`notice-zone, notice-channel, mission-start, contract, objective-upserted, objective-new,
  mission-ended`, `at` 1798406987467…1798407762696), the accepted contract carries
  `label:"Cease and Desist"` and `text:"reputation reward: 50 Rep"`, the ending says `completed`
  and keeps the mission id, and `/api/feed` and `/api/log/feed` both answer **404** — the records
  travel inside the status the console already reads. `/api/events` is the **40** stream marks the
  card merges with them. The page holds **four** `console-grid` groups in DOM order
  `cards-overlay,cards-settings,cards-data,cards-dashboard` with exactly one open, and a real mouse
  press on the fourth bar button opens it. Card counts are **4 / 8 / 6 / 3** with
  `cards-dashboard = Mission records | Game log | Events`. The card draws **47** rows = **40 stream
  + 7 log**, correctly ordered (every stream time is older than the log's), each row's parts exactly
  `feed-when/feed-source/feed-what` plus `feed-text` **only** on the two rows the game left words
  for, and the row words equal the page's own `FEED_WORDS` (`contract accepted · Cease and Desist`,
  `mission ended · completed`). Its claims read `Rows shown 47 of 47`, `From the game log 7`,
  `From the stream 40`, `Missions named 3`, `Rewards named 0`. Measured colours equal the page's
  own `--ink-faint/--ink-dim/--ink/--life/--danger` exactly — `dashboard.css` invented no colour —
  and `cardX/cardY/pageX = 0`. On the mock-off app the tab still opens and the card keeps only the
  log's own **7** rows with `From the stream 0`; the two screenshots differ by md5
  (`19ab71f6…` / `1040ff45…`). No page errors.

- **The version layer, both numbers and the real repo state** (`test/version.test.ts`, run by
  `npm test`, no browser and no network): `parseVersionText` answers `version` and `url` and
  ignores `#` comments and blank lines, an empty `url` keeps the version and drops the address,
  and an empty file parses to nothing; `packageVersionText` takes the manifest's `version` field
  and answers `''` for a manifest that has none; `versionOrder` puts `0.10.0` above `0.9.0` and
  calls `0.2.0` and `0.2` the same version; `updateFor` names the newer published release, says
  which build is the published one, and turns itself off with the reason when nothing is published.
  The last test reads the real files through the default fs and asserts `needed === false` —
  `version.txt` and `package.json` name the same version (that run read `1.0.0`; this build names
  `1.1.0` in both, raised together), so a fresh checkout cannot claim an update, and the test fails
  if the two files drift. The **Update Now** card and the top-of-page warning
  that print this answer are browser-proven as well — see the version-proof bullet below.

- **The version check and the warning, driven in a browser** (`/tmp/opencode/pptest/verify-alert.mjs`
  on an app whose `version.txt` names `1.0.1` while the build is `1.0.0`, puppeteer, **10/10 checks**
  in `/tmp/opencode/pptest/verify-alert.log`): `/api/state` answers
  `{current:"1.0.0", latest:"1.0.1", needed:true}` with the reason in words; the top-of-page warning
  is un-hidden (`display:flex`, `animationName:"console-alert-fade"`, `opacity:1`) and names both
  builds in the app's own words; a real press on it switches the page to Settings (exactly one
  group open) and scrolls so the **Update Now** card sits in view (`scrollTop=3085`, `cardTop=615`
  inside the viewport), and the card it lands on answers the newer release with both numbers and the
  `Get it from` address; the warning's opacity reads mid-fade (`0.581`) rather than staying lit;
  no page errors. The counterpart on the stock app (`verify-console5.mjs`, `:3595`) is the
  **needed === false** half: the Version card titles itself `Version`, quotes `1.0.0`/`1.0.0` with
  "the running build (1.0.0) is the published one", says `This build is the newest version
  published beside the code. Nothing to update.`, and the warning stays `hidden` — the card and the
  warning read one answer, never two.

- **Consent, both records, end to end** (`/tmp/opencode/pptest/consent-flow.sh`, full transcript
  `/tmp/opencode/pptest/consent-flow3.log`: two real app boots on `:3598`/`:3599` against the two
  records on disk, plus the real `scripts/consent-reset.ts` run answering `y`): with the declined
  record the app's boot warns **once** (`BOOTA_WARN 1`) and its status answers `{agreed:false,
  target:null, at:null}` exactly as the file says — the **First run** card on the Connections tab
  reads `not agreed` / `nothing leaves the game PC` / `-` and adds the one sentence from
  `CONSENT_QUESTION` verbatim (**4/4**). `scripts/consent-reset.ts` prints the same question and
  records `Enabled: … at http://192.168.1.68:3500` in `data/consent.json` at `0600`; the agreed
  boot warns **zero** times and its status answers `{agreed:true, target:…, at:…}`, which the card
  repeats as `agreed` / the address / the ISO date (**3/3**). `/api/state` matched the disk both
  times, and the script's record was restored **byte-exact** at `0600` (84 bytes) afterwards.
  Nothing here is a test the app could run — `npm test` stays network- and DB-free; this proof is
  a script by design, since it needs a live boot.

- **Rows, EXPAND in place, and the border width grab, in one column** (`/tmp/opencode/pptest/verify-console5.mjs`
  on the stock app `:3595`, puppeteer, real pointer events, **19/19 checks** in
  `/tmp/opencode/pptest/console5-rerun2.log`, screenshots `/tmp/opencode/verify-console5/`): the
  version half above; then a beside drag on the Settings tab makes one `.console-row` of two cards
  at one `top=1484` with a **14 px** gap kept and no card squeezed below `CARD_MIN` (`1485`/`567`
  px of natural content), a third card joins **that same row** rather than starting a second one
  (`buttons,mock,onfoot`), and the row that no longer fits paints past the page border
  (`rowLastRight=3254` at a 1400 px window) while `#root` grows the horizontal scrollbar
  (`rootScrollX=1854`, `pageScrollX=0`) — no card got its own scrollbar. Collapsing a middle card
  sorts it to its own group's bottom, and expanding it restores the original order
  (`sticks,buttons,mock,onfoot,…`) — the card opens **where the player left it**, not at the top;
  the press had to reach the collapsed card at its group bottom, so the window is as tall as the
  group before the collapse. A press on the update card's right border (`right-3`, a full-width
  column card whose right edge is on screen) takes the width the pointer travelled
  (**1360 → 1140**) and the look is page-local — an inline `style.width: "1140px"` with
  `flex:"0 0 auto"` and nothing else touched — while a press inside the card is not a resize
  (width unchanged). Refresh puts all three tabs back to one column at **4 / 8 / 8** cards with
  0 px of page overflow (the Overlay tab's `layout`/`picker` pair legitimately shares a `top`),
  and a 700 px window keeps one column with only the page's own scrollbars. No page errors.
  Older §4 entries that counted Settings as **seven** cards predate the Version card; the three-
  tab **4 / 8 / 8** this run read is the truth of the build that round built, not of this one —
  which is why `verify-theme.mjs` (**20/20**) and `verify-console4.mjs` (**36/36**) were re-run
  against `:3595` expecting eight. The current truth is four tabs at **4 / 9 / 6 / 3**, so if
  `verify-console5.mjs` or `verify-dashboard.mjs` (whose count checks expect eight Settings
  cards and `4,8,6,3`) are re-run against this build, those count expectations are stale and
  must be updated to nine and **4 / 9 / 6 / 3** before the rest of their claims are read.

- **The live corner chip and the on-foot switch** (`/tmp/opencode/pptest/verify-onfoot.mjs` on
  `:3591`, puppeteer, **13/13 checks**): with the mock on the overlay's `#corner` reads
  `display:flex`, class `corner`, mode `SHIP`, state `NORMAL`; turning the mock off makes it
  `display:none`, class `corner corner-hidden`. A real foot snapshot posted to `/api/bridge/state`
  with the bridge token answers `{ok:true,accepted:true}` and paints a 33-panel foot wall (speed
  and hull present). Settings holds **seven** cards (`sticks | buttons | mock | onfoot | theme |
  models | cfg`) and the new `On foot` card at rest reads `Hide ship panels on foot: off — every
  panel stays on the wall` and `Right now: on foot — every panel is still painted`, button
  `hide ship panels on foot`; a real pointer press flips the card's button to `show ship panels on
  foot`, the row to `ON — ship-only panels leave the wall on foot`, and status
  `onFoot.hideShip:true`. On that foot wall the overlay drops from **33 to 21** panels — the 12
  ship-only panels (`speed`, `hull`, `shields`, `qt_eta`, `qt_dist`, `pwr_*`, `ann_*`) disappear
  while `health`, `oxygen`, `helmet` and the suit/player panels stay. A real ship snapshot then
  paints all **33** panels with `speed` present, proving the switch does not touch ship mode;
  posting the foot snapshot again and pressing the toggle back off restores all **33** on foot.
  `PUT /api/on-foot` with `{"hideShip":"yes"}` and with `{}` both answer 400 naming the body, and
  turning the mock on brings the corner chip back (`display:flex`). No console or overlay page
  errors. The existing harnesses were updated to the 7-card Settings count and re-run green:
  `verify-theme.mjs` **20/20**, `verify-console3.mjs` **12/12**, `verify-console4.mjs` **36/36**
  (now **4 / 7 / 8** cards); `data/layout.json` was restored to the shipped **34** slots (`0600`).
- **The wall's colours, card and wall, from the card** (`/tmp/opencode/pptest/verify-theme.mjs` on
  the live mock app `:3590`, puppeteer, **20/20 checks**; screenshots `00-theme-card-rest.png` …
  `06-theme-card-dismissed.png` in `/tmp/opencode/verify-theme`): Settings holds **seven** cards
  and `Wall colours` is one of them (`sticks | buttons | mock | onfoot | theme | models | cfg`);
  the card draws
  **14** rows each with one **22×22** box and one **210** px field, grouped `The panels themselves |
  The words and the glow | The state colours`, plus a **256**-swatch grid (16 columns × 16 rows,
  14 px swatches) that fits inside the card and the page at 1600 and at 700 wide
  (`cardScrollX=0, pageScrollX=0`). Every field arrives prefilled with what the wall paints now
  (`fill rgba(8, 10, 14, 0.82)`, `ink #e8f2f8`, `glow-halo rgba(232, 242, 248, 0.5)`, …), every
  box is painted in its own colour and named by the label the app sends (`Panel background · fill`
  … `Accent — on foot · foot`). Pressing the field beside a name arms that row the same as its box
  (`Armed: Panel background · fill — press a swatch to set it, or type in its box.`); a swatch
  pressed with nothing armed changes nothing and says `Pick a colour first: press the colour box
  or the field beside a name, then a swatch.` in the card; arming one box and pressing a swatch
  moves **only** that colour — the app answers `rgba(148, 230, 230, 0.82)`, keeping the slot's
  alpha, and the chosen colour shows in that field's placeholder — and a typed hex `#22ff88` moves
  `danger` to `rgb(34, 255, 136)` at full alpha; an unparseable value is refused with the reason
  (`ink needs a colour: a hex code (#ff9a3c), …`) and changes nothing. The overlay page then reads
  back the same channels (`--danger-rgb: 34, 255, 136`, boxes painted `rgba(148, 230, 230, 0.82)`),
  and `{reset:true}` restores the shipped palette, which the card says. Pressing **refresh** keeps
  the tab, the card order and both typed field values; the card belongs to Settings only (the other
  two grids still carry exactly their own cards); collapsing it shrinks it to **41 px** at its own
  group's bottom with the 14 fields gone.
- **The paired Layout and Panels cards, one gesture surface** (`/tmp/opencode/pptest/verify-console4.mjs`
  on `:3590`, puppeteer, real pointer events, **36/36 checks**; screenshots `100-overlay-pair.png` …
  `111-overlay-row-removed-by-word.png` in `/tmp/opencode/verify4`): the console boots with **0**
  timers and **0** sockets (12 fetches). Layout (**20.0…715.7**) and Panels (**729.7…1580.0**) sit
  side by side at the same top with a **14 px** gap inside `#overlay-pair`, whose children are
  `layout,picker` while the Overlay grid's are `overlay-pair,coverage,links`; the card's own split
  into **Available 744.7…1149.8** and **Used 1159.8…1565.0** is equal-width. All **142** rows
  (108 + 34) carry name, size, telemetry group and kind in that order with distinct faces, weights
  and colours, fit their column, and the four filters (`name`, `size`, `telemetry`, `type`) sit
  above both columns with distinct accents; each filter narrows both columns (name → 0+1, size
  2x1 → 8+5, weapons → 12+0, `Enum` → 40+3) and **0** fetches plus an unchanged layout document
  prove the filters never left the browser. An Available→Used add lands on the clockwise spiral
  cell the server answered — `(13,7)`, `(14,7)`, `(14,8)` — and the card names that cell in its
  actions block; the fourth 1×1 is refused naming the cap (`painted 210,700 px² = 10.16 % of the
  frame, over the 10 % cap`) and stays in Available. A Used→Available removal returns the row, and
  **undo/redo** put it back and take it again. Pressing a Used row lights that row **and** its own
  boxes on the map (`cells=1 owners=radar_alt`) and shows the `remove` word (`data-panel=radar_alt`
  `text=remove`) inside the row; a second press takes the pairing and the word away. Pressing the
  word removes the panel — `Removed Radar Altitude from the wall — it is back under Available.
  Undo puts it back.` — and undo puts it back. A held drag rides exactly **one** `.console-drag-ghost`
  at the cursor (`position: fixed`, `pointer-events: none`, centred on `clientX=1376.4, y=605`, its
  own box ends at 1438.8 px with `pageX=rootX=0`), the ghost takes no hit test so a press through
  it still grabbed its row, and the release removes it (`ghostsAfter=0`). All three tabs fit —
  **4 / 7 / 8** cards, 0 px card or page overflow, the map inside its own card — and at 700 px
  wide Layout stacks above Panels with the filters still inside. The earlier entries' Settings
  counts of 4/5/6 cards predate this card; **4 / 7 / 8** is the current truth.
- **The static console, concise cards and worked HOTAS examples** (`/tmp/opencode/pptest/verify-console3.mjs` on `:3582`, puppeteer, **12/12 checks**; screenshots `90-console-overlay.png` … `94-console-settings-700.png` in `/tmp/opencode/verify-console3`): the console opens with **0** `setInterval` calls and **0** WebSockets (12 fetches at launch); Settings holds the exact same card nodes for 3.2 s with no new fetch, timer or socket; all three tabs stay one flex column with 14 px gaps, no overlaps, no card overflow, no page horizontal overflow and the `refresh` button inside the console box at 1600×1200 (and Settings at 700×1000). The Control panel buttons card carries `b5=fire`, `12=landing gear`, `dpadUp=cart`, `2/b4=lights` with the old essay gone; Stick inputs prints `throttle · 2/7+end`, `rotZ · 2/0+rev`, `dpadUp · b12`, `LS-Y · +rev`, `2/6,2/7` and `press refresh`. Real typing strips the old button list to `b5=fire+left stick` and the throttle box to `2/7+end`: the item row reads `1. left stick` / `fire — answers button 5`, the framed reader and copied links carry `map=throttle%3D2%2F7%2Bend` and `buttons=b5%3Dfire%2Bleft%20stick`, and the summary quotes `throttle=2/7+end`. Collapsing Game PC then pressing **refresh** issues **12** fresh fetches, rebuilds every Settings card, stays on Settings, keeps `cfg` dismissed at the group's bottom, and keeps both typed fields. The mock switch flips off and back on its card without a manual refresh, and all three tabs report **0** page errors. `/hotas?demo=1&map=throttle%3D2%2F7%2Bend` (`check-hotas.mjs`) renders the same syntax/examples above the mapping and answers `throttle → 2/axis 7 reads from one end (set by you)`.
- The console's one-column cards, auto-expanded text and drop-above/below grip (`/tmp/opencode/pptest/verify-console2.mjs` on `:3580`, puppeteer, real pointer events, **21/21 checks**): all three tabs report one flex column (4 / 5 / 8 cards, titles `Layout | Panels | Coverage | OBS`, `Stick inputs | Control panel buttons | Mock replay | Ship model | Game PC`, `Telemetry | Attitude | First run | Database | Game log | Trends | Sessions | Events`), every card full width at the same left/right, **14 px** between consecutive cards, no overlaps, **0** outside the console box, **0** vertical overflow (`scrollHeight === clientHeight`, `max-height: none`), and **0** horizontal page overflow (`root.scrollWidth - clientWidth = 0`, `documentElement.scrollWidth - innerWidth = 0`) on all three tabs at 1600×1200 and on the Overlay tab at 700×1000; the Overlay page scrolls vertically by **4318 px** because the Panels card shows all of its rows (and **4495 px** at 700 wide). Real pointer drag defers the reorder until release: while dragging OBS over Coverage the old DOM order holds, `.dragging` is on the grip's card and `data-drop="coverage:before"` draws the landing edge; release gives `layout,picker,links,coverage`; then dragging it onto the bottom half of Coverage flips `data-drop="coverage:after"` and release restores `layout,picker,coverage,links` with no stale drag/drop state. Collapsing Coverage collapses it to **40.5 px** at its group's bottom with **14 px** above (`[layout,picker,links,coverage]`), expanding returns it to the top; drag order survives two tab switches. Screenshots `console-col-overlay.png` … `console-col-data.png` (1600×1200), `console-col-700.png` (700×1000), `console-col-drag-mid.png` / `console-col-drag-after.png` (1600×1200), distinct md5s.

- The tab group, on a live console (`/tmp/opencode/verify8`, `:3571`, puppeteer, `console-tabs-verify.mjs` and `card-offset.mjs`): three `console-grid` containers toggled with `hidden`, one open at a time, and the bar names itself `Overlay` / `Settings` / `Connections & logs`. Real clicks on the bar report the page's own counts every time — **4 / 5 / 8 cards** and their titles (`Layout | Panels | Coverage | OBS`, `Stick inputs | Control panel buttons | Mock replay | Ship model | Game PC`, `Telemetry | Attitude | First run | Database | Game log | Trends | Sessions | Events`), and exactly one grid open (`hidden=false` beside two `display=none`). A dismissal survives the switch and sorts to **its own group's bottom** (`Telemetry … Trends | Sessions | Events` with `telemetry(collapsed)` last) on the visit and unchanged after a two-tab detour; a list typed into the Settings tab's button field (`fire = b2`) keeps its value across three switches and the **OBS** card on the Overlay tab still quotes it (`buttons=` present). A grip drag on the Layout card swaps it with the Panels card inside the open group only — after the grip the counts are still 4/5/8 and the other two grids still carry exactly their own cards, because `cardAt` reads the open grid alone. Screenshots `80-console-tabs-overlay`/`81-console-tabs-settings`/`82-console-tabs-data` (1600×1500), distinct md5s. The card offset across a closed group was proven before the one-column change, when cards still had an inner vertical scroll: the Control panel buttons card on the Settings tab overflows its own box by **213 px** of real content, scrolled to **120**; the status tick and a real keystroke rebuild that card inside the closed group and it reads **`top=0`** there — the fresh box does lose it, so the memory is load-bearing, not decorative — and returning to the tab restores **120** with the room unchanged at 213. The data group's cards were measured with the tab open and none of them overflows (**0 px** everywhere), so the case there is vacuous rather than assumed. Under the new one-column auto-expanded layout, there is no inner vertical overflow to park an offset in; the first entry above proves the auto-expanded layout and tab order at 4/5/8 cards.

- The device dimension end to end, all three pages, two stubbed devices (`sticks-two-verify.mjs`,
  `hotas-two-verify.mjs`, `console-picker-verify.mjs` on `:3561`, puppeteer + stubbed
  `getGamepads`: eight axes/sixteen buttons and six/twelve). **The wall:** the shipped L plus a
  second 2×2 `sticks` slot answers two cells — default mapping `axis 1 · x0 y1`/`axis 1 · x2 y3`
  subs `LS-X LS-Y`, second device's cell `axis 2 · x0 y1`… `nothing mapped`; with
  `&stick=2/4,2/5&map=LS-X=1+rev` the left knob moves `cx 54.074 → 43.976` — centre plus
  inverted 0.4·radius, `cy` unchanged — and cell 2 gains the named pair. **`/hotas`:** two cards
  titled `Controller 1`/`Controller 2` with `Stub grip · browser slot 1` kinds, captions
  `axis 1 · x0 y1`…`axis 2 · x2 y3`, axis rows `AX 0 · Left stick X`… on device 1 versus
  `AX n — unmapped` on the device the defaults do not know, the lever-scaled strip counted
  `1` only on the owning card; knobs are arithmetic against the stubs (centre 95, reach 62:
  `0.85 → cx 147.7`, `−0.6 → cx 57.8`, cross-pair `0.1 → 101.2`, y half `0.00 → 95` exactly
  centred). The remap URL `map=throttle=2/5+end&stick=1/4,2/5` moves the role across devices —
  device 2's row reads `AX 5 · Throttle · from one end`, device 1's `AX 7 — unmapped`, the
  mapping block prints `throttle → 2/axis 5  reads from one end  (set by you)`, and the
  cross-device pair is drawn once, on the card owning its x-half, captioned
  `axis 1 · x4 y5 · y on 2` with the sub reading *both* pads. **The console card:** at rest it
  lists both devices (`Controller 1 · browser slot 0 · 8 axes · 16 buttons · Stub base`), one
  `axis n · owners` line each with `unmapped — name it in the box below…` on the unmapped
  device, summary `none — the standard layout` and `none — the pairs the role table knows`,
  twelve per-role boxes untyped; **real keystrokes** (`page.focus` + `keyboard.type`) into the
  throttle box and the pair box rebuild the card — its axis lines flip to `axis 5 · Throttle` /
  `axis 7 · unmapped`, `Controls moved` reads `throttle=2/5+end` and `Sticks named by hand`
  reads `1/4,2/5`, and its reader
  address, the framed `iframe src` and all seven copied links carry exactly
  `…&map=throttle%3D2%2F5%2Bend&stick=1%2F4%2C2%2F5`; the framed document reached through
  `page.frames()` answers `data-embed="1"` with the same `axis 1 · x4 y5 · y on 2` caption —
  one typed mapping, four places. **Caption fit:** the ink oracle (`sticks-ink-check.mjs` over
  both wall URLs) reports **0 OVERLAP / 0 OVERFLOWS** text lines against the columns, with only
  honest `TRUNCATED` flags (`nothing mapp…`) where text had to be cut. Screenshots
  `60-wall-two-sticks`/`61-wall-two-sticks-remapped` (1920×1080), `70-hotas-two-cards`/
  `71-hotas-two-remapped` (1400×1800) and `72-console-picker-rest`/`73-console-picker-typed`
  (1600×1500) in `/tmp/opencode/verify7`, each pair a distinct md5.

- The capture fixtures decode through the real protobuf codec: `readCapture` +
  `TelemetryStream.responseSerialize/responseDeserialize` + `createSnapshotReader` +
  `formatReading` produce sane readings (`veh_name=325A Super Short Hauler`,
  `qt_state=OFF/ALIGNING/TRAVELING/IDLE`, `speed=47.7k` + unit `km/h`, `ann_shld=MAJOR_FLASHING`,
  `pwr_all=ON`, `oxygen=98%`).
- The GLB pair: `test/fixtures/box.glb` (1032 B, glTF 2.0, 8 positions, 36 indices) and
  `box_draco.glb` (1088 B, declares `KHR_draco_mesh_compression`) both yield 18 unique edges,
  6 coplanar diagonals rejected, **12 kept**.
- A grpc-js `Server` serving `TelemetryStream` read by the real `Bridge` produced 100 snapshots
  and `stream.metadata.get('authorization')` → `[ 'Bearer test-passphrase' ]`.
- Screenshots in `/tmp/opencode/`, 1920×1080, distinct md5s: the three ship-panel states
  (cached hull, actor silhouette, generic hull — a state the runtime no longer paints: an
  uncached class now draws nothing, `hullFor` → `null` → `source: 'none'`), four wall shapes
  (default L, `row-10`, `rows-2x5`, 10-rows-tall-last) and the console mid-drag.
- Save-as over HTTP and through the console: `GET /layout/saved` lists what is on disk,
  `PUT /layout/save?name=` refuses a bad name or a bad wall with the reason, `POST /layout/load?name=`
  returns the document; `verify-wide` round-trips to 32 slots `preset L-top-right`, and the file
  lands at `0600` under a `0700` `data/layouts/`.
- The fit proof: `/tmp/opencode/console-verify/fit-probe3.mjs` on a live SHIP frame reports
  `CLIPPED 0 of 74` value-and-label probes by `scrollWidth > clientWidth`, and
  `wall-fit2.mjs` says every panel fits. `Range.getClientRects()` is a dead end here — those rects
  come back zero-width for this page's text, which is why the `fit-probe*.mjs` ink column reads 0.
- Title sizes: `probe-labels.mjs` on live SHIP and FOOT frames at cell 70 reads 1×1 labels at
  15–16 px for names that fit (10–12 px where the width cap binds), up from 8 px before, with
  values unchanged at 38–39 px and `ovfY=false` on every panel.
- The stick panel end to end: `sticks-http.mjs` reports the catalogue carries `sticks` (2×2,
  `group=player`, `derived=true`, no path/unit/threshold), the shipped preset's 2×2 `ship_model`
  slot swaps to it at identical coverage (42 cells / 205,800 px both ways), and the overlay hub
  delivers exactly one `sticks` cell as `text='—' unit='' state='none'` with a 140×140 box.
  `sticks-wall.mjs` on the overlay page: no device ⇒ the box is `panel-hidden` and carries no
  value, no SVG, no demo; a stubbed `navigator.getGamepads` (axes 0.85/−0.4/−0.2/0.95, buttons
  2 and 6 pressed) ⇒ one 140×140 SVG, 2 reach rings at 23.8 with dead-zones inside, 2 knobs
  pushed off centre by exactly those axis values, 16 chips with exactly 2 marked
  `data-pressed`. `sticks-embed.mjs`: `/hotas?demo=1&embed=1` sets `html[data-embed="1"]`,
  hides header/axis strips/subs, paints 120 px sticks with rings, knobs and 32 trail dots, and
  the console's `Stick inputs` card frames exactly that URL with the reload message. Screenshots
  `40-overlay-sticks-silent/41-overlay-sticks-painted` (1920×1080, distinct md5s) and
  `42-hotas-embed-compact/43-console-sticks-card` in `/tmp/opencode/verify2`.
- The game-log layer end to end: `test/game-log.test.ts` parses the sample's lines and tag
  vocabulary, tails by byte offset, holds a part-line back until it completes, and shows that
  clearing the field ends the reading — a newly named folder starts at byte 0 with the old marks
  gone. Against a live mock app (`/tmp/opencode/verify4`, `:3516/3517`) with a sample log under
  `live/Star Citizen/Live/Logs/`: `log-verify.mjs` reports boot `source=none`, refuses a bad
  folder with the reason at 400 (`no game.log under …/nope`), accepts the live one at 200, and
  moves the status to `source=player` with `linesRead 4` and one ship plus one suit damage line;
  `wall-mark2.mjs` on the restored shipped L sees a ship frame's `ship_model` panel at
  `bands=5 damaged=1` and a foot frame at `on-foot=true damaged=1`; `wall-none.mjs` sees
  `damaged=0` right after clearing. `console-log.mjs` drives the console in the browser: no
  folder ⇒ the card asks and carries the typed field plus the `set folder` button; real typing
  plus a real click ⇒ the card names the folder, its origin (`typed by you`), the log file, the
  line count, and quotes both damage lines verbatim; cleared ⇒ asks again, nothing carried over.
  Screenshots `60-console-log-card-filled`/`61-console-log-card-empty` (1280×1400) and
  `62-overlay-log-mark` (1920×1080) in `/tmp/opencode/verify4`.

- The mock switch end to end: `test/mock.test.ts` (4 tests) replays the committed captures through
  the real reader and proves re-enabling resumes the same replay rather than restarting it, that an
  unreadable capture is skipped while the rest plays, and that a mock with no readable capture stays
  silent — the third test found a real gap: `load()`'s catch left the fixture absent, so `start()`
  crashed reading `this.frames[f].length`; the catch now sets `[]`. Against live apps:
  `mock-verify.mjs` on `:3521` boots `mock.enabled=false`, `{}` → 400 with the reason,
  `{on:true}` → 200 `mode=ship fixture=ship.capture`, `{on:false}` → 200 `fixture=null`,
  `{on:"yes"}` → 400; `mock-ws-verify.mjs` on the overlay hub `:3522` shows distinct seqs 1–5,
  one in-flight 6, then 7,8,9 after re-enabling — the replay continued.
- The axis table, both pages, one truth: `axis-verify.mjs` on `:3523` reads the page itself —
  the default mapping prints 12 roles + the syntax, 8 axis strips labelled by raw index and
  owning roles, 4 dpad chips, 2 stick cards; `?map=throttle%3D6,dpadUp%3Db4` (and the
  hand-typed literal-`=` form) marks both roles `set by you`, axis 6 answers to
  `Z-rotation / rudder + Throttle`, axis 7 reads `unmapped`, the throttle strip draws as a
  lever, the hat chip moves to B4; `?axes=2,3,0,1,…` swaps the stick cards' caps
  (`Left stick · X2 Y3`). `wall-remap-verify.mjs` on `:3524` saves a `sticks-look` wall (the
  shipped L's two `ship_model` slots rewritten to the `sticks` panel) and draws a stubbed device
  twice: default mapping `cx=60.83 cy=65.52`, with `&axes=2,3,0,1` `cx=35.84 cy=33.39` —
  the wall followed the swapped axes. Screenshots `50…54` in `/tmp/opencode`, distinct md5s.
- One scrollbar per card, not one per entry: measured on the live console (`:3531`, puppeteer),
  the Panels card reports **0 of 141** `li`/`dd` entries whose content overflows its own box and
  260 px of horizontal scroll belonging to the card itself; after scrolling it to the right edge
  all 141 text rects sit inside the card, and the widest line's tail (`…\"critical\":40}`) ends
  259 px past the inner edge before scrolling — readable by dragging, never ellipsised. The other
  cards' entries fit, so they report 0 px of horizontal scroll and show no thumb. A pixel crop of
  the card's bottom edge (`/tmp/opencode/thumb-strip.png`, rows 752…776 of the scrolled shot)
  shows the drawn thumb at the right; `70-console-card-scrolled.png`/`71-console-card-left-edge.png`
  (789×776 clips, distinct md5s) show the scrolled and at-rest states. `node --check` passes on
  all five `public/*/*.js`, and no page uses `innerHTML`/`insertAdjacentHTML`/`document.write`.
- The control-panel buttons end to end (`buttons-verify.mjs` on `:3541`, puppeteer, one app):
  the catalogue carries `buttons` (`group=player span=1x1 derived=true`, no path/unit/threshold);
  mock on; the shipped L's first four 1×1 slots re-pointed at `buttons` is accepted at unchanged
  coverage (42 cells / 205,800 px). The wall page with a stubbed device (buttons 2 and 12 pressed)
  paints exactly 4 cells in the typed order — `fire` B2 lit, `thrust` B5 dark, `landing` via
  `dpadUp` → B12 lit, `boosterswitch` truncated to `boosterswitc` and dark — with `data-pressed`
  on both the frame and the box, and the word inside the box on every chip. The same wall with no
  device: 4 boxes hidden, 0 frames, 0 lit. `/hotas?demo=1&buttons=` paints 4 named chips with
  keys `B2 · left stick` … `B9 · hat` and demo lighting; the console's `Control panel buttons`
  card at rest asks, after real typing reads `ok :: 1. left stick → fire — answers button 2` plus
  the `word shortened to 12 letters` warning on the 4th, refuses a `bogus line` with the reason,
  and the links card's copied browser source carries `&buttons=` with the same list — typing
  rebuilds both cards, so the copied address cannot go stale. Two real bugs found by this proof:
  `hotas.js` parsed `queryFlag('buttons')` undecoded, so the card saw `%3D` and drew 0 chips —
  it now decodes like `overlay.js` does; and the links card was not rebuilt on typing, so the
  copied URL carried the list from before the typing. Screenshots `80-overlay-buttons-lit`/
  `81-overlay-buttons-silent` (1920×1080), `82-hotas-named-buttons` (1000×1400),
  `83-console-buttons-card` (1600×1500), distinct md5s.

Not proven here, and never claimed:

- **No real-game capture during an agent session.** The game PC's GPU is contended and its
  `:2942` port is closed while this machine is busy. Every capture in the repo is the mock's own
  output. Real-game verification is scheduled for a player session.
- **Live MariaDB writes.** `mariadb -u root` answers ERROR 1698 here, so `deploy/db-init.sql`
  has never been run and the app never creates tables. DB tests use an injected sink.
- `deploy/windows/bridge.cmd`, `deploy/windows/start.cmd`, pm2 and NSSM cannot be exercised
  from this machine — there is no Windows kernel here and no `cmd.exe` to run them in. What
  was checked of `start.cmd` is its own structure: every `goto` names a label that exists
  (20 gotos, 11 labels, none unmatched and none unreachable), and besides its own `cd`,
  `echo` and `pause` it runs only `node --version`, `npm install` and the npm scripts
  `dev`/`start`/`test` — no token, no passphrase, nothing of the player's in argv —
  and it is LF like `bridge.cmd`, which is what `.gitattributes` (`* text=auto eol=lf`) hands
  a Windows checkout. The double-click path, the pause, and whether `cmd.exe` is the one a
  player's Windows finds belong to a player session.
- FleetYards' legal page is a JS app that returned no quotable text; `LICENSES.md` records that
  check as unverified rather than inventing terms.
- **The fit proof covers the shipped L at cell 70 against the mock's own values.** The font cap
  shrinks type instead of clipping at that cell and those readings; other cells and a real game's
  longer strings have not been measured.
- **A real Gamepad device has never been polled.** Headless Chromium reports none, so the wall's
  stick panel was exercised only through its no-device path and a stubbed `getGamepads`, and the
  console card only through its auto-demo fallback. The real-device path on all three pages is a
  player session.
- **No real device has ever answered for the mapping, and the table has no unit test.** Every
  remap proof read a synthetic pad or a stubbed `getGamepads`, so what raw indices a real HOTAS
  reports is a player session; `public/shared/axis-map.js` assigns to `window.TelemetryOverlayAxisMap`
  inside an IIFE and cannot be imported from Node, so its parsing is proven through the pages only.
- **The Windows folder detection has never seen Windows.** `findWindowsGameRoot` reads
  `HKCU:\System\GameConfigStore\Children` through the injected `RegRunner` seam, so the tests and
  the live proof stand in the answer rather than query a registry; there is no exe path here
  either. The typed-field path is what is proven; auto-detection belongs to a player session on a
  game PC.
- **The sample log says nothing about damage.** The real 7,855-line sample has no hull or suit
  damage lines at all — only VFX errors that happen to spell `Damage_Hit` — so a normal session
  against it honestly reports zero marks. The marks proven end to end come from fixture lines
  carrying one ship and one suit line, flagged as hypothetical in the test, not from the sample.
- **No real hand has coloured a wall or dragged across the pair.** A scripted pointer armed a
  swatch, pressed a `remove` word and held a ghost; a player's mouse over two side-by-side cards,
  and any judgement of a colour picked from the grid, belong to a player session. Both proofs run
  against the mock's own wall.

## 5. Session log

Format: `YYYY-MM-DD — what changed, why, and how it was checked.` Newest first.

**2026-12-31 — three planned features landed: server-bounded native coverage slider, Windows consent platform seam, and the layout-backed HOTAS scale.**
     **Why:** the player's plan asked for #2 (coverage 10–50 % with a native shared slider), #6
     (Windows consent permission handling) and #1 (larger HOTAS sticks via a 100–200 % layout
     scale) before reviewing #3–#5. Each carries an acceptance rule: bounds refused outside
     10–50, atomic scale changes that never overwrite neighbours, and Windows tests with no
     privacy warning or `0600` wording while POSIX still warns on a loosened record.
     **What changed (#2):** `src/layout.ts` exports `COVERAGE_MIN=10`, `COVERAGE_MAX=50`,
     `COVERAGE_DEFAULT=10` and `Coverage` carries `minPercent`/`maxPercent`/`defaultPercent`.
     `src/config.ts` reads `COVERAGE_CAP` only as a whole 10–50 and refuses boot otherwise;
     `PUT /api/coverage-cap` validates the same bounds; `console.js` replaced the custom pointer
     slider with a shared native `rangeControl()`/`.console-range` style used by both coverage
     and HOTAS sliders, renders coverage bounds from the server payload, commits on change/release
     (not per pointer move), and on refusal restores the previous value/readout and prints the
     server reason. Moving the cap flags over-cap walls without resizing them.
     **What changed (#6):** `src/consent.ts` now has a platform parameter on `writeConsent`
     (requests `0600` at creation, best-effort chmod on Windows), `consentIsPrivate` (POSIX checks
     `0o077`; Windows trusts the user data folder), `consentPrivacyWarning`, `consentFileNote`
     and `consentRecordedText` so `src/index.ts`, `src/bridge-entry.ts` and
     `scripts/consent-reset.ts` share the words; Windows never warns on mode bits or prints
     `0600`, POSIX still does.
     **What changed (#1):** `Layout.hotasScale` (`100`…`200` step `5`, omitted at 100) flows
     through `parseLayout`/`layoutJson` and named walls. `hotasSlotSide(scale)` reserves
     `ceil(2×scale/100)` cells; `layoutErrors` rejects a sticks slot whose span disagrees;
     `resizeHotasSlots` resizes every sticks slot atomically at its top-left through the existing
     validation/collision/cap rules and refuses all-or-nothing naming the blocker;
     `PUT /api/hotas-scale` persists through `setLayout` to `data/layout.json`. `src/wall.ts`
     sends both reserved slot and a centred `display` rect (`2 × cell × scale`) and `overlay.js`
     paints that rect. The Settings **Stick inputs** card gained the slider (requested % and
     reserved grid size); editor-added sticks panels adopt the current footprint; `/hotas` is
     unchanged.
     **Checked:** `npm run typecheck` clean; `npm test` **228/228**; `node --check` clean on the
     public scripts; DOM-invariant grep 0. Browser proof `/tmp/opencode/verify-features.mjs`
     **34/34** on `:4217` with Playwright/Chromium (details in §4); boot refusal verified with
     `COVERAGE_CAP=9` and `51`; `data/layout.json` restored to its original bytes and `0600`.
     **Still not claimed:** no real Gamepad device or Windows box was used; the Windows consent
     flow is proven with the injected `win32` seam and unit tests only, and the HOTAS wall proof
     used a stubbed `getGamepads` as before.

**2026-12-28 — the two version numbers were raised to v1.1.0 together, and every document was read back against this build.**
     **Why:** the player's words were "continue with next moves, updating the readme etc. this
     will be the last update before we will publish v1.1.0 tomorrow" — the repo is about to *be*
     that release, and this app's own identity is read from the repo, not handed to it: `src/version.ts`
     takes this build's number from `package.json` and the newest published one from `version.txt`,
     and `test/version.test.ts`'s last case reads those two real files and asserts `needed === false`.
     So a half-raise is not a cosmetic miss — it turns the suite red and makes the card claim an
     update against a build that is already the published one. The raise is one act, in both files,
     before the tag.
     **What moved:** `version.txt`'s `version = 1.1.0` and `package.json`'s `"version": "1.1.0"`,
     with `package-lock.json`'s two copies so npm's own banner reads `telemetry-overlay@1.1.0`;
     README's download line now names **v1.1.0**, and its *Versions and updates* section gained the
     paragraph naming the one act whoever publishes takes — the `version =` line, the `version` field,
     the tag and the release note all name the same number, and the app never writes either file and
     never fetches the address, so a release outside those two lines is the one kind of news that
     stays quiet on purpose. `docs/decisions.md`'s published-identity bullet and its description of
     `version.txt` say the same thing; AGENTS.md's §2 version invariant names 1.1.0, and §4's version
     bullet keeps that run's numbers as that run's state while naming this build's raise. The older
     §4 and §5 entries that read `1.0.0` are history and were left as such.
     **The same pass read the documents back against the code**, because a README that names counts,
     paths and refusals is the file a player follows: the **142** readings still reconcile as the
     catalogue's 138 `[[…]]` fields plus the four this tool derives in `src/panels.ts`; the four-tab
     paragraph names the launch choice where the Settings cards are listed, beside the mock and the
     on-foot switches; the launch and the blurred-address paragraphs quote the app's own refusals and
     the real `PUT /api/open-pages` shapes; the script rows still take npm's `--` form. `anchor-check.mjs`
     answers **ANCHORS AND FILE LINKS OK** for the three READMEs — the new paragraph added no link
     and broke none — and a grep for `OPEN_BROWSER`, "three tabs" and the superseded **5 / 8 / 6 / 3**
     finds them only where they belong: `.env.example`, `docs/decisions.md`, `src/config.ts` (the
     legacy fallback the code still reads) and this file's §4 and §5 history.
     **Checked:** `npm run typecheck` clean across 29 `src/*.ts` (10,166 lines) and `npm test`
     **211/211** — including that version case, which now reads the two raised files and still asserts
     `needed === false`, which is what makes the paired raise load-bearing rather than a housekeeping
     habit. `node --check` clean on all five `public/*/*.js`; the DOM grep (`innerHTML`/`insertAdjacentHTML`/
     `document.write`) is still **0**, and no page gained a remote asset.
     **Still not claimed:** the release itself is not up — GitHub still lists v1.0.0, and tomorrow's
     tag is the act that makes README's line true. `git fetch origin` answers nothing here (no gh
     auth, no `.git-credentials`), so nothing was pushed and nothing in the repo knows the address.

**2026-12-28 — the launch became a four-mode run-time choice, the card moved to Settings, and each page opens with its own token inside its address.** *(This entry supersedes the one below, which built the launch as a boot-only on/off with the card on the Overlay tab and token-less addresses.)*
     **Why:** the player's words were "please move the Open in browser to the settings tab, and
     there could be options to open browser on launch. if should automatically open the control
     panel page in the browser include the token in the url from the .env" — three asks in one
     sentence. The launch had been boot-only (`OPEN_BROWSER` on or off) and token-less, because
     `src/server.ts`'s `tokenlessPage` 300-redirected a bare `/control` to the tokened address.
     A player who wants the console page on screen at start would have been restarting the app to
     change it, and the redirect was one hop the opener could not see. The card belongs to
     Settings because it is a behaviour switch — where the mock and the on-foot cards are — not
     part of reading the wall.
     **The vocabulary:** `src/browser.ts` owns it: `LaunchMode = 'both' | 'control' | 'overlay' |
     'none'`, one `LAUNCH_MODES` table and one `modeWords` for its words ('both pages' / 'the
     console only' / 'the wall only' / 'neither page'), so the card's rows, the route's refusal
     and the buttons cannot name a choice the app would read as something else. `askedFor(mode,
     base, tokens)` answers `{targets, missing}` — each target is `${base}/<page>?token=` with the
     **page's own** `.env` token encoded inside the address, and a page with no token is reported
     in `missing` naming `CONTROL_TOKEN`/`OVERLAY_TOKEN`, so it is never opened and the refusal
     names the key to add first. `launchBrowser` hands the opener exactly those addresses as its
     only arguments — a token travels inside the address, never as a second one — and a failed
     spawn names the page by `label` in the note and by address in `opened`. `LaunchDetail` is
     `{mode, answer}`, carried in `StatusPayload.launch`, so the card draws the app's answer.
     `tokenlessPage` stays only for a player's typed or bookmarked bare address.
     **The switch:** `src/config.ts` reads `OPEN_PAGES` through `readLaunchPages` — `both|on`,
     `control|console`, `overlay|wall`, `none|off|nothing`, and a blank key falls back to the
     legacy `OPEN_BROWSER` boolean, so an old `.env` still boots the same way it did; any other
     value throws with the reason. At runtime it is the same seam as the mock and the on-foot
     switches: `src/index.ts` owns `let launchMode` and `let launchAnswer`, `setLaunchMode`
     returns `null` or the refusal, `AppDeps`/`ControlDeps` carry `setLaunchPages?`, and
     `PUT /api/open-pages` (`{"pages": …}`) answers the note `the next launch asks this machine's
     browser for <words>. This session's pages stay as they are — nothing is opened or closed by
     this press.` — an unknown or missing word is refused naming the shape rather than echoing the
     submitted word, and an app with no seam is refused with `this app has no launch choice to
     move — OPEN_PAGES in .env is fixed for it`. The session's own pages are left alone: the
     choice moves the *next* launch only, because this session's browser was already asked for
     before any card existed.
     **The card:** still `openpages` titled `Open in browser`, class `console-card pages` (CSS
     selects `.console-card.pages`, never `.console-card .pages`), now inside
     `TAB_CARDS.settings` between the on-foot and wall-colours cards — Settings is nine cards,
     `sticks,buttons,mock,onfoot,openpages,theme,models,cfg,update`, and the tabs are **4 / 9 /
     6 / 3**. It offers all four modes as rows (`At launch — both pages` …): the chosen one reads
     `what the next launch does now` and has no button; the other three read `press its button`
     and each has one, so the card cannot offer a press that changes nothing. Its page rows stay
     the hand-open rows a player clicks by hand, each drawn through the shared address rule —
     sharp label, blurred `<a class="censor">` link, blurred copy field — and the card's accent
     is `nav` for any choice that opens something, `dim` for `none`.
     **Checked:** `/tmp/opencode/pptest/verify-open-pages.mjs` — **113/113** over four real boots
     (`:4131` both, `:4132` control, `:4133` none, `:4134` legacy `OPEN_BROWSER=false`), the
     numbers in §4's first bullet; and `/tmp/opencode/pptest/verify-tokens-censored.mjs` re-run
     green at **24/24** with the moved card, which forced two harness truths up: a real press or
     shot against the pages row must open the Settings tab through the **tab bar** first (a press
     against a hidden grid answers for whatever card sits at those pixels), and every shot is now
     the page's own screenshot with a clip — an element screenshot grows the viewport, which
     misaims any press measured afterwards, and a card in a closed grid has no box at all, which
     is why a zero-box clip is refused rather than taken. `npm run typecheck` is clean across 29
     `src/*.ts` files (10,166 lines) and `npm test` is **211/211** — `test/browser.test.ts`
     covers the per-platform program, the token never outside the address, and the stop-at-first
     spawn failure. README, `.env.example`, `deploy/windows/README.md`, `docs/decisions.md` and
     the §2 invariants name the four modes, the tokened addresses and the 4 / 9 / 6 / 3 truth.
     **Still not claimed:** no real browser was opened — the opener was `fake-open.sh`, which
     writes its own arguments — and the Windows form of the opener has never parsed by
     `cmd.exe`; the clipboard's own content is still never read back (headless denies `readText`);
     and whether a player's browser shows a 56-character tokened address sharply in its own
     address bar is a player session — the card says so rather than pretending otherwise.

**2026-12-28 — the app opens its own pages at launch, and every address the console prints is blurred with a copy field beside it.** *(Superseded by the entry above: the launch became a four-mode run-time choice and the card moved to the Settings tab, so its "first card of the Overlay tab", its `OPEN_BROWSER` wording and its 5/8/6/3 counts describe the build that round built, not the current one.)*
     **Why:** two asks in one pass. "open the console/overlay pages at launch, and show the URLs in the console page, not only in the terminal" — the player's own `.env` had `LOG_LEVEL=error`, so the two addresses the boot prints were invisible and the first thing a new player does is hunt for a URL that was never on the page they opened. Then "on the control page, whereever the tokens and urls are printed, can we censor them with a nice pixelation styling and have a copy to clipboard function tied to each url, so that the user doesnt accidentally leak urls through the stream. we cant stop the browser bar url being leaked but oh well." — the console is a page a streamer's camera can find, and it had been printing the player's actual token-bearing addresses sharp on it. The follow-up on the launch was the refusal shape: "if the user hasnt added a token for the overlay and control page in their `.env`, then it should not launch the browser" and "it should just tell the user to update that file first to proceed".
     **The launch:** `src/browser.ts` is the whole layer — `browserProgram(opener, platform)` answers `cmd /c start "" /d` on Windows, `xdg-open` on Linux, `open` on macOS, or the program a player named in `BROWSER_OPENER`; `launchBrowser` spawns it detached through the `BrowserOptions.spawn?` seam with only the **token-less** `/control` and `/overlay` addresses, so a token is never in argv, and it stops at the first spawn failure naming that program and its reason. `LaunchAnswer` is what the console prints and nothing else: `{started, opened, program, note}`, exported beside `notLaunched(reason)` for the two refusals. `src/config.ts` gained `OPEN_BROWSER` (default **on**) and `BROWSER_OPENER` beside `GAME_LOG_ROOT`; `src/index.ts` runs the launch inside the `server.listen` callback and owns `let launch`, because there is nothing to ask for until a socket is answering. `src/server.ts`'s `tokenlessPage` answers those two paths with a 300 to the address that carries that page's own token, so the one address shape the opener may hold is the one the browser can follow. `StatusPayload.launch` is that answer aliased like `LogStatus = GameLogInfo`, and the console's new **Open in browser** card — `openpages`, first in `TAB_CARDS.overlay`, which makes the tabs **5 / 8 / 6 / 3** — draws it: `Opened at start · 2 of 2 pages`, `Through · <the program>`, `A browser was asked for · <the token-less pair>`, the app's own note verbatim, and the two real `<a>` rows a player clicks by hand. Both refusals name the cause in the card's and the log's own words, and the missing-token one names `.env` and the two keys, "Add them to .env first to proceed", because a page with no token has no address to answer with.
     **The blur:** one rule for every printed address — `printedAddress(label, url)` in `console.js` draws a sharp `<b>` label naming the row, a `span.censor[data-address]` that holds the shape of the address and not its characters, and one `input.censor[data-copy="url"]` field whose `value` holds the real characters. `.censor` is the shared mark: `filter: blur(2.2px)` on both halves — the printed address and the field that copies it — with a hair of letter-spacing so the pixels read as "an address", never as a token; a hover brings them back to `blur(0.9px)`, which is what says *which* address a press is about to hold, and a field whose page has no token is `:disabled` — dashed border, no press — rather than pretending an empty press copied nothing. It replaces the old per-card hand-drawing in the links card, the pages card and the save note, so an address cannot appear on the page without its field, or the reverse. A press on a field POSTs `{url}` to `router.post('/url')` inside `createControlRouter`, which answers only for an address belonging to this app (`addressBelongsToApp`/`baseOf`) — an empty body and a foreign address are both refused with the reason — and the note in `#actions` names the row, the character count, and that the characters are not on the page sharp. The pages card's own rows keep their clickable `<a>` links; the blur is only on what is *printed*, so a player can still open either page.
     **The README:** the ask was "a new copy of the readme.md from github.com/troublenz/starcitizen-telemetry-obs-overlay … use that if you have any changes to make … check the commit logs if you need to", so the file was rebased on the upstream copy rather than rewritten beside it. `git fetch origin` answers nothing here (no gh auth, no `.git-credentials`), and the underscore repo name 404s, so the upstream text came from the hyphenated repo by webfetch and the commit list was read the same way — every commit after the v1.0.0 one (`bc10b1aa`) is docs and screenshots, so there is no upstream code change to fold in. `README.md` is now that text verbatim plus the four local-only additions this session made true: the auto-open paragraph, the blurred-address/copy-field paragraph, the **Mission records** bullet, and the "Four tabs … **Dashboard**" paragraph — `diff -u` against the fetched upstream shows only those blocks. The stray `EOF` line that exists only in the upstream file is gone, along with the local duplicate line and the extra blank line before the closing joke. The repo's own address is hyphenated where a file states current truth (`version.txt`, `package.json`, `docs/decisions.md`); the player's historical quote in AGENTS.md keeps its original spelling.
     **Checked:** the launch and the card are `/tmp/opencode/pptest/verify-pages-card.mjs` — **42/42** over three real boots, §4's first bullet; the blur and the copy fields are `/tmp/opencode/pptest/verify-tokens-censored.mjs` — **24/24** over two boots, §4's second; the opener layer's own unit test `test/browser.test.ts` runs in `npm test`. `npm run typecheck` is clean across 28 `src/*.ts` files (9,662 lines) and `npm test` is **206/206** in about 16.8 s, unchanged by the pages card and the blur — both are browser-layer, and `node --check` is clean on all five `public/*/*.js`. The DOM invariant still holds: the new card and the new field are `createElement`/`textContent`, and the grep for `innerHTML`/`insertAdjacentHTML`/`document.write` is still 0. The README's internal anchors resolve (0 dead), and `README.md`, `docs/decisions.md`, `deploy/windows/README.md` and AGENTS.md name the same counts, the same two refusals, and the same address.
     **Still not claimed:** the clipboard's own content was never read back — headless Chromium denies `readText`, so a note, a count and a field value stand in for it, and whether a real browser puts the address on the player's clipboard is a player session. `xdg-open` was reached, never flown: no real browser was opened on this machine, and the Windows form of the opener has never been parsed by `cmd.exe`. The blur's own judgement — whether `blur(2.2px)` is unreadable *enough* against a streamer's camera — is a human's, not a script's. The README rebase read the upstream file and its commit list through the web, not through a push: nothing here has been committed or pushed.

**2026-12-28 — an app whose game is off stopped repeating the same warning, in the bridge's own words.**
     **Why:** the player's words were "why do I get this warning? It repeats constantly: WARN main.bridge telemetry stream: 14 UNAVAILABLE: No connection established. last error: null. Resolution note:". That sentence is grpc-js's own text for "nobody answered that port", and the bridge re-opens the call on every backoff — 250 ms growing to an 8 s cap — so a player between flights got the same line every few seconds, forever, from an app that was working exactly as configured. The first one IS a fact the terminal should have; a repeat of it is not.
     **The key is the status name, not the state:** `lastStreamError` holds the last stream error by `CODE_NAMES` name and is cleared when a frame arrives, so the next failure is a new fact. It cannot key on `ConnectionState` — `connect()` optimistically reports `connected` the moment it opens a call, before the wire can answer, so a dead game is `connected → unavailable` on every retry and the state itself can never say "this is the same failure again". Only `unavailable` ever reaches `ADVICE` through `report(state, name)`, which is unchanged — the console's Game PC card still answers `unavailable` with the words to fix it. `UNAVAILABLE` is never logged verbatim even the first time, because grpc's own sentence carries no fact ("Resolution note:" is empty); it is said as `telemetry stream: nothing is answering on <peer>. The game has to be running with telemetry on.` A new status, or one after frames stopped arriving, is logged as it came.
     **Checked:** `npm run typecheck` clean across 27 `src/*.ts`, `npm test` **202/202** unchanged — `test/bridge.test.ts` uses a quiet logger and asserts state/code reporting, so no test pinned log lines and none moved. `/tmp/opencode/pptest/dead-game.mts` (the real `Bridge` against nothing on `127.0.0.1:2942`, 40 s) answers **warn-lines=1** across eleven `unavailable` reports, with the final `ConnectionDetail` still `state:"unavailable"` plus `ADVICE` — the truth still travels, only once per failure. A live no-game boot (`src/index.ts`, port 3578) logs **1** `WARN` line total, and its `/api/state` still answers `connection.state = "unavailable"` with its advice. The one `CANCELLED: Cancelled on client` at shutdown is `bridge.stop()` cancelling the call, not a backoff.
     **Still not claimed:** a real game that turns telemetry off mid-session, or a real token rejection, has never been seen; the same-name rule means a *second* genuine UNAVAILABLE after frames did arrive is logged again — which is the fact it is. `LOG_LEVEL=error` remains the way to silence even the one line.

**2026-12-28 — the game log's own mission records became a page: a census of what it writes, and a fourth tab that lists them in order.**
     **Why:** the player's words were "can you check the game log for what it actually records
     about missions/quests? then add a tab to the control page that lists those events in
     order". The first half is the honest question: `test/Game.log` is a stand-in sample, so
     what it does *not* write is not proof that the game does not write it. So the census was
     run against the real file — 1,840,326 B / 8,265 lines, one session 21:20:18 → 22:06:20 —
     and counted by tag before anything was modelled: SHUD `Contract Accepted:` ×23,
     `UpdateNotificationItem` ×69, `ObjectiveUpserted` ×9, `CMissionLogEntry::UpdateActiveObjective`
     ×8, `MissionEnded`/`<EndMission>`/`MissionStartCommsNotification` ×1 each, `<Inventory Token
     Flow>` ×73 of which 8 name a `_Medical` compartment. Damage is a real zero, not a missed
     match: 448 case-insensitive hits are all VFX `Damage_Hit` noise. One mission
     `bbe2641c-…` was started, contracted, ended `completed` — that is the whole shape the reader
     may claim.
     **One vocabulary, not two:** `FEED_KINDS` in `src/game-log.ts` and `FEED_WORDS` in
     `public/control/console.js` are the same fourteen codes, so a row cannot be named one thing
     by the reader and another by the card (the name `FeedRecord` avoids the existing `GameLogEvent`
     export). `feedFor(event)` runs on **every** parsed line inside `step()`'s loop — independent
     of `note()` and `TAG_KEEP`, which keep their own meaning — and returns `null` for a shape it
     does not recognise, so an unknown tag is never folded into a vague notice. Only the shapes the
     census saw are extracted; `docs/event-feed.md` carries the census with its counts, including
     what the sample does *not* record.
     **The page:** a fourth tab `dashboard` behind the `TAB_CARDS` table (`feed`, `log`, `events`)
     — `log` and `events` left the Data tab with it, so the tabs are **4 / 8 / 6 / 3**. The
     `Mission records` card merges `log.feed` with `data.events` by time and names the source of
     every row; there is **no** new route, since the records travel inside `GameLogInfo`, which
     `LogStatus` already carries — and every `GameLogInfo` literal now carries `feed: []`, which
     is what `test/ship.test.ts` needed. A row is time · source · the page's own words, plus the
     game's own words only where the line had any; `clockOf` draws a `0` time as `no time`, never
     as 1970. Only `public/control/dashboard.css` is a new sheet — eight rules for the four row
     parts and their two `--life`/`--danger` tones, no literal hex, since `console.css` already
     owns the card, the list, the mono and the scrollbar.
     **Checked:** `test/game-log.test.ts` grew the feed fixtures, driving `parseLogLine` on
     verbatim sample lines rather than hand-made objects — it found two real reader bugs, not
     designed gaps: an ending's state is named in mixed case (`MISSION_STATE_COMPLETED`,
     `CompletionType[Completed]`) and the label match read it at the wrong case, so a completed
     mission drew an empty label, and `phase_6f2e6df6`'s `phase_` prefix was being dropped from
     the id the record reports. Both fixed where the line is read. `docs/event-feed.md`'s reward
     wording was then corrected against the finished `feedFor`: the 50 Rep belongs to the accepted
     contract's own row, so a separate `notice-reward` row needs a *non*-contract notice carrying
     an `<EM4>[…]</EM4>`, and this sample has none — the card's `Rewards named` reads 0, as the
     proof says. The proof is `/tmp/opencode/pptest/verify-dashboard.mjs` over **two real boots**
     — mock on `:3597`, mock off `:3598` — **26/26** in `/tmp/opencode/pptest/verify-dashboard.log`
     (§4 carries the numbers). `git diff HEAD -- src/server.ts` is empty and grepping for
     `/api/feed` and `/api/log/feed` finds nothing: the tab added no route.
     **Still not claimed:** the census is one session's log, so a tag it did not write may still
     exist in another mode — `docs/event-feed.md` says so rather than listing a vocabulary the
     game never offered. The fixture log behind the proof is seven lines of the shapes the census
     saw, not a real session; and the card's own claim that damage is *not* in the records is
     said, never inferred, because a mission record says nothing about the hull or the suit.

**2026-12-28 — the one machine became the shipped default: the app reads the game's own port, and every doc says so.**
     **Why:** the player's words were "the svg has too much text as well. make it more concise
     where there are long sentences" and "we still have this reversed everywhere, so that the
     one-machine install is not the default" — the flowchart's own sentences were the symptom.
     A new checkout is what a new player sees, and a new player is the average Windows player:
     `start.cmd` plus one `.env` boots, and with `BRIDGE_MODE=split` they would have been sent
     through the consent step and started a second process on a box that runs Node for no reason.
     Option A was always the shortest path here — no second process, no consent, no LAN — and the
     repo said the opposite.
     **The default:** `src/config.ts` reads `readString('BRIDGE_MODE', 'split')` → `'local'`, so
     an unedited `.env` boots as one machine; the comment names Option A and README branch A as
     what the repo ships, because that read *is* the shipped default. `src/index.ts`'s,
     `src/consent.ts`'s, `src/bridge-entry.ts`'s and `src/db.ts`'s own headers were re-read the
     same way — `bridge-entry.ts` starts "This is not the shipped default", `consent.ts` says
     nothing crosses and nothing is asked under `BRIDGE_MODE=local`, `db.ts` names the local
     path first — and `GAME_LOG_SOURCE`'s comment says the default `here` matches that branch.
     Verified at the level the claim is made: `readConfig({})` answers `bridgeMode: 'local'` and
     `gameLogSource: 'here'`, so a config with nothing in it is a one-machine app. No test pins
     the default, so the check is a script's answer, not an assertion.
     **The docs, as the default now reads everywhere:** `.env.example`'s header is one
     `.env` — the one machine is what ships — with the split block labelled branch D, the only
     branch that needs a second file and the consent record, and `BRIDGE_MODE=local` in place
     with the keys marked branch-D-only. The README's branches are A → B → C → D in reading
     order, A titled "the shipped default" and stated to need no `BRIDGE_MODE` line at all, D
     titled "the split branch — not the default"; its decision list names `BRIDGE_MODE` as
     `local` by default and "The default is branch A", and its `GAME_LOG_SOURCE` row says the
     default `here` is right because the app and the game are one machine under it — that is
     branch A, not "Option A", because this file's letters are branches and the code's and
     `.env.example`'s are the two frame-crossing options; the naming note now names branch A as
     what is shipped. The Windows README opens "Under the shipped default there is nothing to
     set up on the game PC" and puts the whole setup under "If the game PC runs the bridge",
     because under branch A a Windows game PC runs only the app's launcher; `deploy/`'s
     systemd unit says the bridge is never a unit on this machine under either setting.
     `docs/decisions.md`'s consent section says the default crosses nothing and asks the
     question for the split branch, and the flowchart's yes-edge reads "the shipped default".
     **The SVG, in the same pass:** it was regenerated rather than patched, and its long
     sentences were trimmed — a full question and its answer now live in one sentence each
     ("the app reads the game's own telemetry port — nothing else runs on this PC"), the leaf
     bodies are the setup's own lines, and the leaf titles carry the truth ("A · One machine —
     the shipped default", "D · Split — the bridge agent on the game PC"). `svg-fit.mjs` says
     **72 LABEL FIT OK** lines at 7.4–12 px, `rsvg-convert` renders and `xml.dom.minidom`
     parses, and the accent and box colours are the same as before.
     **Checked:** `npm run typecheck` clean across 27 `src/*.ts`, `npm test` **189/189**,
     `node --check` clean on `public/*/*.js`, the DOM invariant and the no-external-asset grep
     unchanged, and `anchor-check.mjs` answers **ANCHORS AND FILE LINKS OK** for the three
     READMEs — the rewrite added no links, and none broke. `readConfig({})` answers
     `bridgeMode: 'local'`.
     **Still not claimed:** the default is read from config, not flown: this machine has no game
     on its own `127.0.0.1:2942`, so the branch-A boot the docs describe has never been the
     game's own frames — and no `cmd.exe` has parsed the launcher either, which is why that
     bullet in §4 stands unchanged.

**2026-12-28 — a launcher for a Windows player, so the first thing they do is a double-click.**
     **Why:** the player's ask was "a Windows launcher (.cmd/batch) so a player can start the
     tool without a shell". Every command in the README is one a player would type, and an
     average Windows player has nothing to type them in. `bridge.cmd` already covers the game
     PC's half; the app's half had no equivalent, so a Windows player reading "npm run dev"
     was reading something they cannot do.
     **The launcher:** `deploy/windows/start.cmd`, beside `bridge.cmd` and in its shape — a
     `cd` line at the top edited once, then straight lines with `goto`, no conditional a
     player has to read. It refuses with the reason when the folder it cd-ed into has no
     `src\index.ts` — the repo is elsewhere, and the cd line is what to fix — when nothing
     named `node` is on this box's PATH, and when that node's own `--version` answer is
     below 24, the same refusal of a bad `.env` that `src/config.ts` makes: name the cause,
     do not start wrong. `npm install` runs only when `node_modules` is absent, because it
     is the slowest thing a double-click would otherwise do every time; a missing `.env` is
     **not** a refusal, since `readConfig` has defaults for every key the app can start
     without — the layout, `HOST`, `PORT`, blank tokens, `DB_ENABLED=false` — so the
     launcher only names that it will reach no game. Then `npm run dev`; from a terminal it
     also takes the words `run` for one pass and `test` for the suite. It never starts the
     bridge agent — that half is `bridge.cmd` reading `src\bridge-entry.ts`, and in split
     mode the app's own process never connects to the game — and nothing it runs carries a
     secret: its commands are `node --version`, `npm install` and the npm scripts.
     **Documented where a player would look:** its own section in `deploy/windows/README.md`
     ("The app's other launcher"), a paragraph in README's quick-start block above the two
     command forms and its `deploy/` row, and §1's Commands block names both launchers and
     says they are checked by structure only.
     **Checked:** by structure, which is all there is to check here — no Windows kernel, no
     `cmd.exe` (§4's bullet for `bridge.cmd`, pm2 and NSSM says the same). A script read the
     finished file: 20 gotos against 11 labels, none unmatched and none unreachable; the file
     is LF like `bridge.cmd`, which is what `.gitattributes`'s `* text=auto eol=lf` hands a
     Windows checkout, and both READMEs already say keep LF even on Windows. No `.ts` was
     touched, so `npm run typecheck` and `npm test` stay at 189/189 — a `.cmd` is not
     typechecked by anything on this machine.
     **Still not claimed:** no double-click has happened and no `cmd.exe` has parsed these
     lines; whether a player's Windows resolves `node` to the Node they installed, and whether
     the pause reads as they expect, belongs to a player session on their box.

**2026-12-28 — rows beside a card, EXPAND in place, a width grab on the border, and the version warning that goes to the card.**
     **Why:** four asks at once, in the player's words: "dragging a card beside another with the
     move button makes both auto-fit side by side", a third card "will go under the smallest size
     of the minimum readable width and that causes a horizontal scrollbar — that is fine, we want
     the overflow to be visible beyond the border", "EXPAND on a collapsed card expands in its
     current location, not at the top", "a card can be moved and also resized by a nice grab on
     its borders", and "a version control: settings-page check for a newer downloadable version,
     with a small fading update-available warning at the top of the control panel that switches to
     Settings and scrolls to an Update Now card".
     **One list, geometry for the row:** the flat `cardOrder` stays the only reading order, and
     `beside[key] = true` means one thing — continues the row of the card before it. `reflowCards`
     wraps a run of two or more such same-tab cards in a `.console-row`; a lone card stays a direct
     grid child, and `PAIR_CARDS` never join a row (the Layout/Panels pair keeps its own host).
     A row wider than the page is on purpose: the row grows, `#root` grows the page's own
     horizontal scrollbar, and no card is squeezed under `CARD_MIN_WIDTH = 220` or given its own
     scrollbar. `toggleCard` no longer does `cardOrder.unshift(key)` — EXPAND opens a card in the
     place the player left it — while `reflowCards` still lifts it out of a dismissed run. The
     border grab: `CARD_EDGE = 9` px of a card's left, right or bottom edge is a width instead of
     a grip (`beginResize` refuses cards under 60 px so a short card's edge stays a grip), the
     width travels with the pointer through `clampWidth` between `CARD_MIN_WIDTH` and
     `CARD_MAX_WIDTH = 2000`, and `updateCardDrop` takes side over stacking when the pointer
     travelled horizontally more than vertically. The look is page-local: `cardWidth[key]` and an
     inline `style.width` with `flex: none`, re-stamped on every rebuilt box, so a refresh cannot
     undo the look the player made. The version half is the `src/version.ts` answer above this
     entry — `cardUpdate` renders it, and `showAlert` + `scrollToCard` are the warning's half:
     the fade is `@keyframes console-alert-fade`, so no timer is involved.
     **Checked:** `/tmp/opencode/pptest/verify-console5.mjs` on the live stock app `:3595` —
     **19/19** with real pointer events (§4's third proof bullet carries the numbers): one row at
     one top with the 14 px gap kept, a third card joining the same row, the row painting past the
     page border with the page's own scrollbar and no card scrollbar, collapse-to-group-bottom
     followed by EXPAND restoring the original order, the border grab moving 1360 → 1140 px of
     inline width while a press inside the card is not a resize, and all three tabs back to one
     column at **4 / 8 / 8** cards at 1400 and 700 px wide with 0 px of page overflow. The
     `needed === false` half of the version card is in the same run; the `needed === true` half is
     `verify-alert.mjs` **10/10** on an app whose `version.txt` names `1.0.1`. `verify-theme.mjs`
     (**20/20**) and `verify-console4.mjs` (**36/36**) re-ran green against the same app with the
     new eight-card Settings, and `data/layout.json` was restored to the shipped **34** slots at
     `0600` afterwards (the preset generator answers 32 for `L-top-right` at cell 70 — the shipped
     document on disk is the reference, not a regenerated preset). `npm run typecheck` clean across
     27 `src/*.ts`, `npm test` **189/189**, `node --check` clean on all `public/*/*.js`, and the
     DOM invariant (`createElement`/`textContent` only) still holds.
     **Still not claimed:** every one of these gestures is a scripted pointer. A real hand dragging
     a card beside another, grabbing a border, or judging whether a fading banner is right, belongs
     to a player session; the row's `min-width` arithmetic has never been measured against a real
     game's longer card content.

**2026-12-28 — the README's claims brought back to code truth, and the log folder made to descend to the live branch.**
     **Why:** the README had been written from the plan, so its counts, paths and command forms
     disagreed with what the code does; and the game-log layer's folder question answered the
     library root when a player's real shape is a library root holding a branch spelled however
     they spelled it — the ask was the concrete one: the library at `Q:\games\StarCitizen`, the
     live folder at `Q:\games\StarCitizen\LIVE`, and the log at `Logs\game.log` inside it.
     **The descent:** `resolveGameLog` in `src/game-log.ts` takes whatever the player typed — the
     live folder itself or the library root — and *lists* what is there through the `LogFs` seam
     instead of joining a guessed spelling. A directory whose name is `live` or `legacy`
     case-insensitively (`BRANCH_NAMES`) is a branch; a `PTU` folder is never assumed to be one
     and is refused with the reason. The branch's own spelling is carried in `GameLogInfo.branch`
     and its `liveFolders` are the found paths spelled as the disk spells them, so the card can
     name where it looked and offer the branch to open. A registry install root is never treated
     as the log folder — the log is one level deeper. Auto-detection is gated twice: only on
     Windows **and** only when the app's own host is `127.0.0.1` (`src/index.ts` passes
     `appHost: config.host`), because a machine reached across a LAN is the streaming box, whose
     registry knows nothing about the game's install; `note` says which of those two cases applies,
     in the card's words.
     **The README:** every claim was checked against the code and rewritten to it — the panel count
     is **142** readings (the game's own 138 fields plus the four this tool derives), the catalogue
     is named by its real path `vendor/field-catalog/fields.toml`, the dependency and script
     sections list what exists rather than what the plan hoped for (`npm run db-columns -- --check`
     and the other positional forms are how the scripts actually take their flags), the Windows-first
     prose lost its `chmod` examples — a player following it has no shell — and the `.env` table
     gained the `version.txt` row with the `## Versions and updates` section beside it. Consent is
     only described where the record is actually used: there is no `/api/consent` route, nothing in
     `src/index.ts` writes the record, and only the reset script does. The internal anchor links
     resolve, and the honest-status section was rewritten against the current run — **189/189**, the
     game-log layer's own test file, the version check's, the split snapshot shape check, and the
     browser proofs — rather than the earlier partial state.
     **Checked:** `test/game-log.test.ts` grew the descent cases with it — a library root reaches a
     `LIVE` branch by listing and reports it spelled as the disk spells it, a typed path that
     already names the live folder needs no listing above it, a branch with no `Logs/game.log` in
     it names the branch rather than guessing another, and a `PTU` folder is never treated as live
     (`npm test` **189/189** across the whole run, `npm run typecheck` clean across 27 `src/*.ts`).
     The consent question is proven end to end, both records, against real boots — see §4's consent
     entry (`consent-flow.sh`, **4/4** declined and **3/3** agreed, the record restored byte-exact
     at `0600`): the declined boot warns once with `CONSENT_QUESTION` and the **First run** card
     says nothing leaves the game PC; the agreed boot warns not at all and repeats the record.
     **Two claims the audit found wrong in the code's own words:** five script headers documented
     `npm run <script> --flag`, and npm keeps a bare flag for itself — `npm run db-columns --check`
     answers `npm warn Unknown cli config "--check"` and runs the generator without the flag, while
     `npm run db-columns -- --check` answers `deploy/db-init.sql matches the generator`. Every usage
     line in `scripts/` now shows the `--` form, the one the README and the Windows notes already
     used; `consent-reset.ts` also stopped claiming the app writes the record on first run, which
     it never does. And `.console-row > .console-card` carried `min-width: 220` with no unit, so
     the row's readable-width guard was dropped by the parser — it is `220px` now, the same bound
     as `CARD_MIN_WIDTH`, and `verify-console5.mjs` still answers **19/19** with it in place.
     **Still not claimed:** the descent has never seen Windows and no real player's library — the
     `LIVE` in the proof is a fixture tree — and the registry half is still the injected stand-in,
     so the real finding on a game PC remains a player session.

**2026-12-27 — the published identity: v1.0.0 at its repository, and the version check that reads it.**
     **Why:** the player's words were "the repository where we will upload this project is
     github.com/troubleNZ/StarCitizen-Telemetry-OBS_Overlay , as version v1.0.0 — please update
     the relevant files for this", on top of the earlier ask that the number must not be a
     `.env` key: "the user is likely to keep the same .env from previous versions … keep that
     versioning elsewhere - a version.txt or whatever is best practice".
     **The two numbers, both beside the code:** `src/version.ts` is the whole layer. This build is
     `package.json`'s own `version` field, now `1.0.0` (`homepage` names the repository, and
     `package-lock.json` carries the same version so npm's own banner reads
     `telemetry-overlay@1.0.0`); the newest published release is `version.txt` at the repo root,
     `version = 1.0.0` and `url = …/releases`, whose comments say who edits it and why the app
     never does. `versionPaths()` resolves both from the module, so a run from anywhere reads the
     repo's own files, and `VersionFs` is the seam a test reads through. `versionOrder` compares
     dotted parts numerically — `0.10.0` beats `0.9.0` — and calls a trailing `.0` the same
     version, so the notice only ever means a genuinely newer release. `updateFor` answers
     `UpdateDetail` with the reason in words the card prints, and a missing or unreadable
     `version.txt` turns the check off with that reason rather than inventing a number. Nothing
     here fetches the address, in this file or anywhere else.
     **The reading, one answer:** `src/index.ts` reads `readUpdate()` once at boot and logs only
     when `needed`; `src/status.ts` carries it as `StatusPayload.update`; `console.js`'s `cardUpdate`
     is the Settings tab's **Update Now** card — this build, newest published, `Why`, `Get it from`
     and a button that copies the address, or the plain statement that the running build is the
     published one. `TAB_CARDS.settings` is eight keys now, which makes the tabs **4 / 8 / 8**;
     `public/control/index.html` carries the update warning as markup (`#alert`, `hidden`) and
     `console.js` paints it from `status.update.needed` through `showAlert`, whose words are built
     with `createElement`/`textContent` only — a press answers `showTab('settings')` then
     `scrollToCard('update')`, and the fade is the CSS `@keyframes console-alert-fade`, so no
     timer is involved.
     **Checked:** `test/version.test.ts` (10 tests, all in the `npm test` run — 189/189 — and the
     numbers are §4's first bullet); the last of those tests reads the real files through the
     default fs and insists `needed === false`, so a fresh checkout cannot claim an update and the
     test fails the moment `version.txt` and `package.json` drift apart. `npm run typecheck` is
     clean across 27 `src/*.ts` files. `grep` over the repo finds no stale `0.1.0` outside
     `vendor/THIRD_PARTY_LICENSES.md`'s unrelated third-party rows and the version test's own
     synthetic fixtures. README, `docs/decisions.md` and this file name the same version and the
     same address, and the README's own [Versions and updates] section carries the two numbers and
     why neither is a `.env` key.
     **Both halves are browser-proven now** (`verify-alert.mjs` **10/10** on a `1.0.1`-published
     app, and the version half of `verify-console5.mjs` on the stock `:3595` app — §4's first
     bullets): the warning names both builds and a real press lands the page on the card that
     answers the newer release, and with `needed === false` the card titles itself `Version`,
     quotes the running and the published number side by side, and the warning stays `hidden`.
     **Still not claimed:** the repository has never been pushed to — the address is what the
     player opens, never something the app asks — and no real browser hand has judged whether
     a fading banner at the top of the console is the right amount of attention.

**2026-12-27 — the `/overlay/full` alias and every link to it were removed.**
     **Why:** the player's words were "one artifact that came across from the very start of the
     project was the /overlay and /overlay/full, but there is no difference between the two in our
     project. can you remove the 'full' page and references to it".
     **Removed:** the `/overlay/full` and `/overlay/full/` route aliases in `src/server.ts`, the
     `full` parameter on `overlayUrlFor`, the `overlayFull` field from `/api/state`'s links, the
     `overlayFull` field from `/api/layout/saved`'s urls, the `overlayFullUrl` field from
     `/api/layout/save`'s answer, the console OBS card's `Full-frame variant` row, and the
     `Overlay full:` boot log line in `src/index.ts`. `/overlay` is the one wall address.
     **Checked:** `grep` over the repo finds no `overlay/full`, `overlayFull`, `overlayFullUrl`,
     `Full-frame` or `Overlay full`; against a live app on `:3592`, `/overlay` and `/overlay/`
     answer 200 while `/overlay/full` and `/overlay/full/` answer 404, `/api/state` links list
     only `overlay`, `hotas` and `console`, and `/api/layout/saved` urls carry only `name` and
     `overlay`. `node --check` clean on all `public/*/*.js`, no `innerHTML`/
     `insertAdjacentHTML`/`document.write`, `npm run typecheck` clean, `npm test` **175/175**.

**2026-12-27 — the live wall lost its corner status box, and on foot can lose the ship's panels too.**
     **Why:** the player's words were "can we remove the 'on foot' 'normal' box in the bottom right
     corner of the overlay when it is using telemetry and not set to mock data ?" and "can we also
     have a toggle somewhere on settings to automatically hide ship related items from the overlay
     when 'on foot'".
     **Corner:** `Wall.mock` (always present, `WallOptions.mock?`) carries whether the source is
     the mock replay; `src/index.ts` builds every composition through `currentWallOptions()`, so
     boot, the mock switch, the on-foot switch, theme edits, layout edits and pinned layouts all
     read the same run-time `mockEnabled`/`hideShipOnFoot`/`theme`. `public/overlay/index.html`
     starts `#corner` as `corner corner-hidden`, `overlay.js` shows it only when `wall.mock ===
     true || layoutError !== ''`, and a dead/reconnecting socket brings it back so a stale live
     wall can say so; the next message recomposes it. `overlay.css` needed
     `.corner.corner-hidden` to outrank `.corner { display: flex }`.
     **On foot:** `hideShipOnFoot` is a run-time switch (off at boot, session state like the mock).
     `composeWall` skips a slot whose chosen panel's `modes` lacks `'foot'` when `mode === 'foot'`
     and the switch is on, before `renderPanel` and before `noData`, keeping the layout's cells
     untouched; suit, helmet, on-foot figure and browser panels have both modes and stay.
     `PUT /api/on-foot` takes `{"hideShip": boolean}` (a non-boolean is 400 with the reason),
     `StatusPayload.onFoot.hideShip` reports it, and the Settings tab's new `On foot` card (seventh
     card — **4 / 7 / 8**) is the toggle; its card repaints after the press through
     `refreshStatus()` + `paint(['onfoot'])`.
     **A found bug in the split-mode receiver:** while posting real foot and ship fixture snapshots
     to `/api/bridge/state` the route answered 400 `snapshot must be a snapshot object` every time.
     `snapshotFromWire` required `record.events` to be a non-array object (the exact opposite of the
     `GameEvent[]` the bridge sends), accepted only scalar or `{current,max}` values (rejecting real
     `{enabled,active}` availability pairs and arrays/nested messages), and threw on `null` bodies
     or null event entries. Fixed to require `events` as an array of `{type, at}` objects, validate
     `values` recursively as JSON `RawValue` with a depth bound, and guard nulls;
     `test/server.test.ts` round-trips the ship/foot/menu fixtures and refuses malformed bodies.
     **Checked:** `/tmp/opencode/pptest/verify-onfoot.mjs` on `:3591`, **13/13** (numbers in §4's
     first bullet); `verify-theme.mjs` **20/20**, `verify-console3.mjs` **12/12**,
     `verify-console4.mjs` **36/36** after updating their expected Settings count to seven;
     `node --check` clean on all five `public/*/*.js`, no `innerHTML`/`insertAdjacentHTML`/
     `document.write`, `npm run typecheck` clean across 26 files, `npm test` **175/175** (two new
     wall tests plus `test/server.test.ts`). `data/layout.json` restored to the shipped **34**
     slots at `0600`. README, `docs/decisions.md` and §2 invariants updated.
     **Still not claimed:** the corner and toggle proof is headless Chromium against the mock's own
     captures plus fixture snapshots posted as a live split push; a real game session and a
     player's own mouse remain the player's check, and the on-foot hiding has not seen a real
     game's on-foot stream.

**2026-12-27 — the swatch boxes were 2 px slivers, and selecting a field did not arm its colour.**
     **Why:** the player's words were "the implementation of the swatch for the color picker doesnt
     work. i click on a color cell and nothing happens. i assume its meant to copy its details into
     the item box i previously selected, but that doesnt happen".
     **Three causes, found by measuring the live card:** `.theme-box` and `.theme-row input` both
     carried a bare `flex: 0 0` inside the flex row — the shorthand sets `flex-basis: 0`, which
     overrides `width`, so the 22 px colour box that arms a slot was a **2×22 sliver** (two borders
     and no content) that nobody could press, and the field lost its 210 px width too. Arming only
     listened for `.theme-box`, so pressing the field the player had just selected armed nothing.
     And a swatch pressed with `themeArmed === ''` returned silently with no feedback, so the whole
     gesture looked dead. The old harness missed it because it never measured the box and used
     element `.click()` instead of a real pointer.
     **The fix:** `flex: none` on both, with the armed state drawn as an outline so arming never
     shifts the row; the whole `.theme-row` (box, label or field) arms its slot on a click, and a
     `focusin` on a colour field arms it too for keyboard tabbing; `armThemeSlot` keeps the
     one-armed rule and updates a persistent `.theme-armed-note` line under the grid, which names
     the armed colour or — when a swatch is pressed with nothing armed — says `Pick a colour first:
     press the colour box or the field beside a name, then a swatch.` and sends nothing. After a
     swatch the chosen colour appears in that row's field placeholder, so the colour really lands
     in the box the player selected.
     **Checked:** `verify-theme.mjs` extended to **20/20** — the 22×22 box and 210 px field sizes,
     unarmed swatch warning with nothing sent, pressing the field arming `fill` (`Armed: Panel
     background · fill …`), then swatch 200 applying `rgba(148, 230, 230, 0.82)` with the field
     placeholder updated; a real-mouse `repro-swatch.mjs` drove the same path through `page.mouse`
     (box `22x22`, field `210x24`, hit test on the box and swatch, `PUT` 200, error note reset
     afterwards). `verify-console4.mjs` **36/36** and `verify-console3.mjs` **12/12** re-ran green
     after `restore-layout.mjs` put the 34-slot wall back (a prior pair run had left 37 slots, so
     the fourth add was refused by the cap; not a regression). `node --check` clean on all five
     `public/*/*.js`, no `innerHTML`/`insertAdjacentHTML`/`document.write`, `npm run typecheck`
     clean, `npm test` **171/171**. README and `docs/decisions.md` now say a field arms its colour
     and that the line under the grid speaks when nothing is armed.
     **Still not claimed:** the proof is still headless Chromium against the mock's own wall; a
     real hand picking a swatch by eye remains the player's check.

**2026-12-27 — the wall's colours became a card, and the layout map and the panel list became one surface.**
     **Why:** two asks. "1 more enhancement, lets add a card to the settings page for customization
     of the stylesheet through the control page. i would like the colors used in the overlay to be
     selectable by clicking on a colored box next to its label, and selecting a new color from a
     256 color swatch, also allow them to enter a hex code or rgb value next or below it.
     automatically fill in these fields with the current values being used. that should include the
     background tint, the alpha, the color of the text glow, color of the panel label and
     measurement." and, on the Overlay tab: "in the control page Panels Card, can we have the
     available and used entries, if you click on one of the used entries, that it highlights the
     line, and also highlights the box in the layout card so we can see them associated. when an
     item is highlighted in the list, put a 'remove' in text next to it … keep the existing
     functionality for dragging items to. if dragged, they should have some shadow of the item being
     dragged to the next card, pinned to the mouse".
     **Colours:** `src/theme.ts` is now the one palette — `THEME_SLOTS` names the fourteen colours
     `overlay.css` actually draws, including the two it had referenced but never given a value
     (a button chip's border and the glow behind pressed text, which painted nothing until now).
     A colour is `{r, g, b, a}` and `Wall.theme` is always present, `WallOptions.theme?` optional
     with `composeWall` reading `options.theme ?? DEFAULT_THEME`, so the page has a palette to set
     even for an app that was never given one — and there is deliberately **no** `.env` key for a
     colour, because the stock palette *is* the module. The alpha travels inside each colour value,
     which is what makes the ask's "the background tint" and "the alpha" one field: a hex keeps the
     slot's current alpha and `rgba(…)` is how the alpha itself is set. `overlay.css` now defines
     `--x-rgb` channels beside `--x: rgba(var(--x-rgb), a)` for every slot and `overlay.js` sets
     both from `wall.theme`, so re-colouring an accent moves its border and glow with it while the
     part-specific alphas stay in the sheet — they belong to the look's shape, not to a colour.
     `GET`/`PUT /api/theme` answer the palette and the one writer of it, `{"reset": true}` restores
     stock, and a bad value refuses naming the slot and what it was given.
     **The card:** one persistent row per colour (`themeRowFor`) — a box painted in that colour, the
     name the app sends, and an `<input>` whose *placeholder* holds the current value, so the player
     edits what the wall paints instead of retyping it from memory; the group headings are what each
     colour paints, and the 256-swatch grid (`swatchHsl`, 16 greys + 15 hue bands × 16 lightness
     steps) is built client-side from the same palette. Only one box carries `armed` at a time, so
     the card shows which colour the next swatch answers for, and a swatch sets the colour, not the
     alpha — the card says so rather than quietly flattening a translucent panel.
     **The pair:** the ask is one gesture with two halves — a panel is chosen by name in the list and
     placed by cell on the map — so the two cards now share a row through `.console-pair` inside the
     Overlay grid, with `cardHost` answering that host for `PAIR_CARDS` only. `TAB_CARDS` still
     decides the tab, so the pair cannot leak into another group and a card grip still sees each
     card by its own box; below 980 px it stacks back. The list is split Available/Used the way the
     wall is, each row now carries name · size · telemetry group · kind, and the four filters stay
     client-side. The pairing is one `highlightId`, in **both** `editorSignatures` keys so a row and
     the map boxes repaint together — a press of a Used row lights both halves, and a press of a
     placed panel on the map pairs it the same way, so the two halves cannot disagree. The `remove`
     word is the same removal the player already had by dragging a row back to Available, reached by
     a press: `removePanelFrom` is shared with `removeDrag`, no-ops when nothing dropped, and clears
     the pairing only when the server accepted the edit. `bindPointer` answers `isRemoveWord`
     **before** any drag, so a press on the word cannot grab a panel. The drag ghost is a
     `.console-drag-ghost` pinned to the pointer with `pointer-events: none`, made in `beginDrag`
     and removed first thing in `pointerup`, so a release between the columns can be seen before it
     happens — and it takes no hit test, so the press under it still grabbed its row.
     **Checked:** `/tmp/opencode/pptest/verify-theme.mjs` on the live mock app `:3590` — **17/17** —
     and `/tmp/opencode/pptest/verify-console4.mjs` — **36/36** with real pointer events; the numbers
     are §4's first two entries. `verify-console3.mjs` was re-run against the same app and still
     answers **12/12** with the theme card present. `node --check` clean on all five `public/*/*.js`,
     `grep innerHTML|insertAdjacentHTML|document.write` = **0**, `npm run typecheck`
     clean across 26 files, `npm test` unchanged at **171/171** — the theme layer is one new `src/`
     module plus wiring no wall test pins, and the pair is browser-layer CSS and pointer handling.
     `data/layout.json` was restored to the shipped 34 slots. README, `docs/decisions.md` and the
     §2 invariants were updated to the new truth (fourteen colours, alpha-in-value, the pair and
     4/6/8).
     **Still not claimed:** both proofs are headless Chromium against the mock, so a real mouse over
     a real wall is the player's check; a colour chosen from a swatch by eye has never been judged by
     anything but its own arithmetic; and the theme card has no unit test, since parsing is proven
     through `PUT /api/theme` and the page, which is where the parse is used.

**2026-12-27 — the console stopped refreshing itself, got a refresh button, and lost its walls of text (with worked HOTAS examples kept).**
     **Why:** the player's words were "Control Panel Buttons has a lot of text. none of it is
     useful. summarize down to one line each", the same for the other long paragraphs except
     "the hotas stick explanation stuff ... we need more examples because right now its very
     trial-and-error for the user setting up maps for binds", and "the settings page refreshes
     every second. we do not need it to refresh at all after first launch. just have a refresh
     button if its needed".
     **Quiet page:** `index.html` dropped `/shared/ws-client.js`; `connect()`, `STATUS_PAINT_MS`,
     `lastStatusPaint` and the 15-second `setInterval` in `boot()` are gone, along with the
     stale `paintButtonsCard()` call that would have thrown after a status frame. A `refresh`
     button beside the tabs calls the full `refresh()` — which now returns whether state was
     read — and keeps the open tab, card order, dismissals, per-card scroll offsets and typed
     fields because `paint(cardOrder)` rebuilds through `swapCard` and `reflowCards`. User
     actions keep their own repaints: `setMock` and `setLogFolder` await `refreshStatus()` (a
     fresh `/api/state` read) before repainting, `applyCoverageCap` now calls `renderActions()`
     on refusal, and typing still goes through `paintTypedCards` after its 300 ms pause.
     `mockDetail()` and the log-folder reply in `src/index.ts`/`src/server.ts` lost their old
     "next status frame" wording.
     **Concise cards:** every long paragraph in `console.js` was cut to its operative sentence
     (coverage slider label, consent, model commands, attitude meanings, saved-wall note, link
     card, mock warning, log ask, device notes, error rows); **Control panel buttons** is one
     syntax paragraph with the four examples, the dynamic item rows, the field and one short
     wall-URL block. **Stick inputs** gained a worked example block using the real parser's
     words (`throttle · 2/7+end`, `rotZ · 2/0+rev`, `dpadUp · b12`, `LS-Y · +rev`, `4,5`,
     `2/6,2/7`) and a shorter closing note that names the refresh button for a later device;
     `/hotas` now prints the same syntax and examples in place of its one long paragraph.
     **Checked:** `/tmp/opencode/pptest/verify-console3.mjs` on `:3582`, **12/12** — numbers and
     screenshots in §4's first entry; `check-hotas.mjs` on `/hotas?demo=1&map=throttle%3D2%2F7%2Bend`
     confirms the mapping answer and examples; `node --check` clean on all five `public/*/*.js`,
     no `innerHTML`/`insertAdjacentHTML`/`document.write`, `npm run typecheck` clean across 25
     files, `npm test` unchanged at **171/171**. README, `docs/decisions.md` and the §2 invariant
     were updated.
     **Still not claimed:** the refresh button and no-timer behavior are proven in headless
     Chromium only; a real controller plugged in after load still needs a player to press refresh
     and confirm, and `/hotas`'s real Gamepad path remains unproven as before.

**2026-12-27 — the console cards became one vertical stack with auto-expanded text and drop-above/below grips.**
     **Why:** the player's words were "on our control panel page, lets allow the users to MOVE
     panels below other panels, and autoexpand panels to fit the text without overflowing the
     page. it doesnt look good to have all the panels side by side with lots of empty space
     below." The grid of 280 px tracks plus `max-height: 460px` / `760px` / `1100px` windows did
     exactly that: short cards sat beside tall ones with a hole underneath, and the long cards
     scrolled internally instead of showing their text.
     **Layout:** `.console-grid` is now one flex column (`flex-direction: column; gap: 14px`), so
     every card spans the page width and each card's height is its own content — `max-height` is
     gone from every variant and the `.console-card-wide` / `.console-card-stick` grid-column
     spans are gone with it. The page (`#console` fixed, `overflow: auto`) is the only vertical
     scroller; wide lines still keep the card as their own horizontal scroller, and
     `min-width: 0` on the card keeps that from overflowing the page. A quick masonry attempt
     (auto-fill columns with a measured `grid-row-end` span) was rejected because two-column
     wide cards still left a 207 px hole under the Game PC card in Settings, and because cards
     side by side was the look the player objected to.
     **Move below:** the grip drag no longer reorders live under the pointer. `updateCardDrop`
     names the card under the pointer (skipping the dragged card itself through `cardAt(x, y,
     skip)`); the pointer's top half of that card marks `data-drop="before"`, the bottom half
     `data-drop="after"`, drawn as an inset shadow that cannot change any card's measured height.
     On `pointerup`, `finishCardDrag` splices the dragged key immediately before or after the
     target's position in `cardOrder` and reflows once; `pointercancel`/`dragend` drop the drag
     without reordering. Collapse/expand and the tab-group order semantics are unchanged.
     **Checked:** `/tmp/opencode/pptest/verify-console2.mjs` on the live mock app `:3580` —
     **21/21** checks with puppeteer and real mouse events (numbers in §4's first entry):
     single column, 14 px gaps, no overlap, no vertical overflow on every card, no horizontal
     page overflow on all three tabs at 1600 and the Overlay tab at 700 px; drag-before and
     drag-after release order; collapse to 40.5 px at its group's bottom and expand to top;
     order surviving tab switches. Screenshots `console-col-overlay.png` … `console-col-data.png`,
     `console-col-700.png`, `console-col-drag-mid.png`, `console-col-drag-after.png` in
     `/tmp/opencode`, distinct md5s.
     `node --check` clean on all five `public/*/*.js`, no `innerHTML` / `insertAdjacentHTML` /
     `document.write`, `npm run typecheck` clean, `npm test` unchanged at **171/171** — the
     feature is browser-layer. README, `docs/decisions.md` and the §2 invariant were updated to
     the new truth (no fixed reading window; drop above/below; cards stack and the page scrolls).
     **Still not claimed:** no new server or unit surface — the change is CSS plus the console's
     pointer handling, proven in headless Chromium; a real mouse drag across a long autoexpanded
     card (including scrolling mid-drag) is still the player's check.

**2026-12-26 — the console's cards went behind three tabs, and nothing the cards do came with them.**
     **Why:** the player's words were "put all cards in a tab group that spans the page width
     and make it three tabs: Overlay, Settings, Connections & logs". The ask is a reading aid —
     a player who is looking at the wall should not scroll past a dozen cards to reach the
     editor — so the one thing it must not break is everything the cards already do: dismissal,
     the grip order, the card scroll offsets, the typed fields, the editor drag.
     **Visibility, not a rebuild:** the seventeen cards live in three `console-grid` containers and
     a switch toggles the `hidden` attribute, so a switch cannot lose a card, an order, a
     dismissal or a typed value by construction. `.console-grid[hidden] { display: none }` is
     written explicitly because `.console-grid { display: grid }` outranks the UA rule. `TAB_CARDS`
     is the one placement table; `CARD_TABS` and `CARD_ORDER` (each group's order is a slice of
     the flat one) are derived from it, and a card's grid is decided by its key alone in
     `swapCard`/`reflowCards` — so a rebuilt card cannot drift into another tab, and `cardAt`,
     which reads only the open grid, cannot answer a grip with a hidden card. The tab names live
     in the markup as `Connections &amp; logs`, which is why the page's own text reads `&`.
     **What a closed group cannot report:** it has no layout box, so its cards' scroll offsets
     read 0, and a card the status tick rebuilds there — or one the typing rebuilds, which is the
     case the tab detour makes real — starts at the top. The proof found it live: a card scrolled
     to 120 read `top=0` inside the closed group. So `showTab` records the offsets of the group
     it is closing *while that group is still open*, and restores them into whatever box holds
     each card after the next group is shown; `keepScroll` refuses to record from a hidden box,
     which is why the order is record → close → open → restore. `swapCard`'s existing `carryScroll`
     is untouched and still covers the case where the group is open.
     **Checked:** §4's first entry — the counts **4 / 5 / 8** and every title named on every
     visit, exactly one grid open, a dismissal surviving with its own group's bottom, the typed
     button list surviving three switches and still quoted by the OBS card, the grip confined to
     the open group with the counts unchanged after it, and the card offset kept **120 → 120**
     across a closed group and a rebuild inside it, with the rebuild's own `top=0` named as the
     reason the memory exists. The data group's cards were measured with the tab open and none of
     them overflows (0 px), so that case is reported as vacuous rather than assumed. Screenshots
     `80…82` (1600×1500) in distinct md5s. `node --check` clean on all five `public/*/*.js`, no
     `innerHTML`/`insertAdjacentHTML`/`document.write`, `typecheck` clean across 25 files,
     `npm test` unchanged at **171/171** — the whole feature is browser-layer, no test file moves.
     **Still not claimed:** nothing new for the tabs — they were proven against a live app. As
     before, no real Gamepad, no real game capture, and no live MariaDB has answered any of it.

**2026-12-26 — the second controller went through all three pages: device-numbered captions, cross-device sticks, and the console's picker.**
     **Why:** the player's ask went past one controller — "every device I have should show on
     the wall, with words saying which axis is which, and the console should let me pick the
     device and the axis". joyviz (`/home/trbl/shared/joyviz`) supplied the shape again — a
     per-device axis list and a per-control Joysticks dialog — ported into this project's
     language.
     **Device truth, not a second table:** the device went into the one mapping. `parseNamed`,
     `parseStick` and `parseButtonItems` accept a `2/5` / `2/b4` prefix (`/^(\d+)\s*\/\s*/`,
     1-based like the card titles), entries carry `device`, and every default is device 0 —
     what a one-controller player types never changes. `sticksFor(map, pads, extra)` is now the
     only place that answers which pairs get drawn: role and named pairs travel with their
     halves' devices, an unmapped device gets its axes two at a time (at most two raw auto-pairs),
     and a pair with a half the browser never reported is dropped rather than drawn at centre —
     `hotas.js`'s and `overlay.js`'s own pairing went away with that. `axisOwnerNames` supplies
     the caption names so the wall and the reader quote the same owners.
     **The wall:** the page assigns each `sticks` cell a device ordinal by grid order
     (`STICK_ORDER`) and returns `null` for a device the browser does not see — the silent-cell
     rule extended per device. Captions read `axis N · xA yB`, plus ` · y on M` when the vertical
     half answers another device. The first proof of two devices found a real layout bug: the
     in-cell captions drew over the neighbouring stick, so each stick's caption and role line are
     now measured into its own `width / pairs.length` column — shrink, then short role keys
     (through the exported `roles`), then an `…` cut. Font sizes stayed SVG attributes, so
     `overlay.css` never had to set `font-size`.
     **`/hotas`** answers every device with a card titled `Controller N · browser slot n` and
     its own sticks, axis rows and button chips; the mapping block prints the device for every
     role, moved or default, so the cards and the table cannot be counted differently. The
     console card became the picker: the read-only device/axis list labelled by what is moved
     (`unmapped — name it in the box below…`), one `<input>` per role holding the same words
     the address takes (`2/5`, `b4`, `+rev`, `+end`, placeholder = the role's default), the
     summary of what was moved, and the framed reader's address plus the copied links built from
     the same typed boxes — `paintTypedCards` rebuilds both cards on the player's keystrokes,
     which is why the copied address cannot go stale. `&axes=` left the console: per-role boxes
     replaced a positional line, and one form cannot drift from the other.
     **Checked:** the numbers are §4's first entry — the same two stubbed devices through all
     three pages on `:3561`, with the knob arithmetic exact (centre 95, reach 62), the cross-device
     caption `axis 1 · x4 y5 · y on 2` reached on `/hotas` **and** in the framed document from a
     real keystroke path, the ink oracle at 0 OVERLAP / 0 OVERFLOWS, and six screenshots in
     distinct pairs. One card gap and two harness bugs found along the way: the summary block
     named only the roles the player moved, so a typed stick pair drew a stick the card said
     nothing about and a card could read `none — the standard layout` above a wall that had one
     more stick — it gained a `Sticks named by hand` line beside `Controls moved`, the reason in
     the card's own comment — and, in the scripts, an accidentally double-encoded `map=` value
     (the reader answered with the page's own truth either way, and the fixed URL is what the
     entry above quotes) and a wrong knob selector.
     `node --check` clean on all five `public/*/*.js`, no `innerHTML`, `typecheck` clean across
     25 files, `npm test` unchanged at **171/171** — the whole feature is browser-layer.
     **Still not claimed:** as before, no real device has answered any of it — every proof ran
     against stubbed `getGamepads`, and what a real two-device HOTAS reports remains a player
     session.

**2026-12-26 — the joyviz ask: inverted axes, axis zeros, and named buttons on the wall.**
     **Why:** the player's words were "invert any axis, set if zero is halfway or at one end,
     and a panel showing individual HOTAS buttons, one per item, that light when pressed, with
     my own labels, configured from a control-panel card". joyviz (`/home/trbl/shared/joyviz`)
     supplied the schema — `diapason`/`invert` per axis, button `label`/`but` plus a joystick
     number per button — ported into this project's language.
     **Axis truth:** ROLES carry `zero: 'mid' | 'end'` (throttle `end`, everything else `mid`)
     and `parseNamed` takes `+rev`/`+invert`/`+mid`/`+end` joined with `+`, plus a role-only
     list `?invert=rotY,LS-Y`; a pair with no index keeps its default. All three readers now
     build the mapping through `mappingFor(axes, map, invert)`, which decodes once —
     `overlay.js`'s duplicated `wallAxisMap()` and `hotas.js`'s inline assembly went away with
     it. This is display truth: the Gamepad API always answers −1…1, so `zero` moves where the
     strip's fill starts and what the page prints, never what the device said.
     **Buttons:** `src/panels.ts` gained a `buttons` derived panel (1×1, `group: 'player'`,
     `derive.kind='gamepad'` — `src/wall.ts` needed no change, the generic gamepad sentinel and
     `hasData` exemption cover it). The item model is `{index | role, label, grip}` from
     `parseButtonItems` (`b5=fire+left stick`, one per line or comma-separated, role names
     resolve through the current mapping, labels capped at `LABEL_MAX = 12` with `truncated`
     and `gripUnknown` flagged honestly, an empty key skipped rather than read as button 0).
     Grip is a grouping word for the console card only — joyviz's joystick number — and the
     wall keeps the typed order, so the grip sort in `hotas.js` was removed. The wall pool is
     re-keyed `panel.id + '@' + x + ',' + y` so four `buttons` cells can coexist; each cell
     answers the next item by its own grid ordinal (`BUTTON_ORDER`). `drawButtons` clears
     `data-pressed` on the frame AND the box before anything else, because a stale box
     attribute from a previous wall kept a word bright. The console card holds a textarea
     (`data-field="button-items"`) and repaints on the player's own keystrokes via a `keyup`
     listener with a 300 ms debounce — the truth there is the typing, not a server payload;
     it refuses non-button lines with the reason and names truncation on the line that got
     shortened. The names travel in the wall's address (`&buttons=`), and `paintButtonsCard`
     rebuilds the links card too so the copied browser source carries the same list.
     **Checked:** `buttons-verify.mjs` on `:3541`, A–H (see §4 for the numbers) — it found two
     real bugs, not designed gaps: the /hotas card parsed the percent-encoded list undecoded
     (0 chips, because `mappingFor` decodes but `parseButtonItems` is not a mapping), and the
     copied links still carried the pre-typing URL. Both fixed at the call sites, with the
     reason in the code comments. Screenshots `80…83`, distinct md5s. `node --check` clean on
     all five `public/*/*.js`, no `innerHTML`, `typecheck` clean across 25 files, `npm test`
     unchanged at **171/171** — the feature is browser-layer plus one `panels.ts` entry that
     no wall test pins, so no test count moves.
     **Still not claimed:** a real device has never answered for buttons or inversion either —
     the wall path is proven with a stubbed `getGamepads`, the reader page with its own demo.

**2026-12-26 — the console lost 14 cards, and one sentence left the page.**
     **The cause:** `cardSticks` read `wanted` and `named` in its rows while those names existed
     only inside `mappingQuery` — a `ReferenceError` thrown mid-`paint` after the `layout` and
     `picker` cards, which the async `boot()` swallows as an unhandled rejection. `node --check`
     cannot see it because it is a scope bug, not a syntax one. `cardSticks` now reads the two
     field values itself. The stray "This page's clock is the only accurate one" div in
     `public/control/index.html` was removed: the attitude card already carries its own §7-13
     explanation, nothing referenced the `.console-head-note` class, and the note was unstyled
     text. **Checked:** `cards-missing.mjs` on `:3541` before the fix reported 2 cards; after it
     the page reports `#cards children: 16` — all 16 titles (Layout … Sessions, Events) — and 0
     head-notes. `node --check` clean on `console.js`, `npm test` unchanged at 171/171.

**2026-12-26 — the console card got one scrollbar, not one per entry.**
     **Why:** the player's words were "i dont want every single entry in the panels card to be
     given its own scrollbar - no, i want the scrollbar on the card itself!". The per-entry intent
     lived in four rules in `public/control/console.css` — the generic `.console-card dd` and
     `.console-card li`, and the more specific `.console-card.picker li` and
     `.console-card.layout li`, which kept re-adding the intent after the generic rules lost it.
     All four lost the rule and kept
     `white-space: nowrap`. The one addition that makes the CARD the scroller is `min-width:
     max-content` on `.console-card ul`: the list keeps its widest line as its own box, so the
     overflow is the card's and its existing `overflow: auto` grows a thumb across the bottom.
     Cards whose content fits never grow and never show the bar; vertical scrolling is untouched.
     **Checked:** `card-scroll.mjs` on `:3531` measures every card on the page — the Panels card
     reports **0 of 141** entries whose content overflows its own box, 260 px of horizontal scroll
     owned by the card, the widest picker line ending 259 px past the inner edge before any scroll,
     and after `scrollLeft` to the right edge all 141 text rects sit inside the card; the Layout
     card reports 0 px, so a fitting card shows nothing. The thumb itself is pixel-proven: a
     789×24 crop of the scrolled screenshot's bottom edge (`thumb-strip.png`) shows the drawn
     bar. `70-console-card-scrolled.png`/`71-console-card-left-edge.png` (clips around the card,
     distinct md5s) are the scrolled and at-rest states. `node --check` clean on all five
     `public/*/*.js`, the DOM invariants still hold, `typecheck` clean, `npm test` unchanged at
     **171/171** — the change is CSS-only in the browser layer, no test file moves.

**2026-12-26 — the mock switch made runtime, and the stick mapping made per-role.**
     **Why the switch:** `MOCK_TELEMETRY` decided the app at boot only, so looking at the wall
     without flying meant restarting. `src/index.ts` keeps `let mockEnabled` seeded from the
     config, and `MockTelemetry` is always constructed so a later "on" has something to start;
     the bridge is still built only when the config says so, because the mock alongside a local
     bridge is a state to report, not a state to forbid — `mockDetail().note` says it.
     `PUT /mock` follows the `POST /log/root` shape: `{ok:true,on,note}` or a 400 with the
     reason, and a body that is not a real boolean is refused (`{on:"yes"}` → 400), which is
     what the player-readable message is for. `src/mock.ts` grew the `loaded` guard and resumed
     at the previous `playing`/`index`: turning the switch back on continues the flight, it does
     not rewind it, and the reason is in the file's own comment.
     **Why the table:** the wall assumed two stick pairs at 0/1 and 2/3 forever, which is wrong
     for every HOTAS — the throttle is a role nothing owned, and a real device's raw indices
     differ per hardware. `public/shared/axis-map.js` is one data table of roles → raw indices
     (LS-X/Y 0/1, RS-X/Y 2/3, rotX/Y/Z 4/5/6, throttle 7, the hat as buttons 12–15), read by
     `hotas.js`, `overlay.js` and the console's embed URL; `?axes=` is positional (`-` keeps a
     default), `?map=role=idx` names roles, `b` points a role at a button, `?stick=4,5` draws
     extra sticks, and `decodeQuery` exists so both readers decode a typed query identically.
     `rolesFor` replaced `roleFor` in the strip drawing: after a move two roles can share an
     index — the rudder that was there and the throttle put there — and a drawing keyed on
     "the first owner" would lose the throttle's lever. The owner list is the truth.
     **Checked:** `test/mock.test.ts` (4 tests, the mock layer's first unit test) replays the
     committed captures through the real `readCapture`/`createSnapshotReader` path, runs a double
     `start()` as one replay, skips a capture the mock cannot read while the rest plays, and
     stays silent with none readable. The third test found a real gap, not a designed one:
     `load()`'s catch never set `this.frames[file] = []`, so `start()` threw
     `Cannot read properties of undefined (reading 'length')` on an unreadable fixture — fixed in
     the catch, one warning, the app still boots. Against live apps: `mock-verify.mjs` (`:3521`)
     boots `mock.enabled=false`, `{}` → 400 with the reason, `{on:true}` → 200 naming
     `fixture=ship.capture`, `{on:false}` → 200, `{on:"yes"}` → 400, repeat → 200;
     `mock-ws-verify.mjs` on the overlay hub (`:3522`) counts distinct seqs 1–5, one in-flight 6,
     then 7,8,9 after re-enabling — the replay continued across the switch.
     `axis-verify.mjs` (`:3523`, puppeteer in `/tmp/opencode/pptest` where `puppeteer-core` is
     installed) reads the page itself: 13 mapping lines (12 roles + the syntax), 8 axis strips
     labelled `AX 0 · Left stick X` … `AX 5 · Y-rotation`, the four hat chips, two stick cards;
     the percent-encoded `map=throttle%3D6,dpadUp%3Db4` and the hand-typed literal-`=` form both
     mark the roles `set by you`, axis 6 answers `Z-rotation / rudder + Throttle`, axis 7 reads
     `unmapped`, one strip is lever-scaled, the hat chip is at B4; `axes=2,3,0,1,…` moves the
     caps — `Left stick · X2 Y3 / Right stick · X0 Y1`. `wall-remap-verify.mjs` (`:3524`) is the
     pair proof: mock on, the shipped L's two `ship_model` slots rewritten to `sticks` and saved
     as `sticks-look`, then one stubbed device drawn twice — the left knob reads `cx=60.83
     cy=65.52` on the default mapping and `cx=35.84 cy=33.39` with `&axes=2,3,0,1`, so the wall
     followed the swapped axes and the two pages cannot disagree. Screenshots `50…54` in
     `/tmp/opencode`, distinct md5s. `npm run typecheck` clean across 25 files, `npm test`
     **171/171** — `test/mock.test.ts` is the only new test file; the axis table is not
     unit-testable as it stands (it assigns to `window.TelemetryOverlayAxisMap` inside an
     IIFE), and it is claimed browser-proven only.

**2026-12-26 — game-log layer wired end to end: the marks come from `game.log`, never from telemetry.**
     **Why this exists:** telemetry has no event for "the hull buckled" — the game writes its
     session into `Logs\game.log` inside the live install branch (`Live`/`PTU`), and those lines
     are the only source that marks the two holograms. `GameLogInfo` carries the damage lines
     verbatim (`shipDamageLines`/`suitDamageLines`) beside the kept notices, because the wording
     and times are the game's own.
     **Finding the folder:** Windows only, and only by the game's own registry entry —
     `HKCU:\System\GameConfigStore\Children`, the child whose `MatchedExeFullPath` names
     `StarCitizen.exe`, install root three components up (`gameRootFromExe`), the same rule
     SC-VRse uses. On this Linux machine nothing is guessed: `GAME_LOG_ROOT` or the console's
     live-folder field is the player's typing, and a refusal names what the folder must contain.
     **Tailing** is a byte-offset reader that holds a part-line back until it completes;
     `GAME_LOG_SOURCE=here|bridge` decides which process opens it — `here` for one PC,
     `bridge` for split, where only the agent on the game PC can see the log.
     **The wall reads, not the stream:** `segmentDamage` in `src/wall.ts` keys on
     `options.log`, so a mark is one extra band `path[data-part="damage"]` painted heavier in
     `--danger`, appended last by `projectHull(…, damaged)`; off-power draws zero, and
     `test/ship.test.ts` was rewritten to that log truth.
     **The field is a run-time answer:** `POST /api/log/root` goes through `setRoot`, which
     starts a fresh reading — cleared events, lines and marks, offset back to 0, and `quit`
     cleared too. That last half was a found bug, not a designed gap: the live probe
     (`wall-none.mjs`) still reported `damaged=1` after clearing and, before it, a past
     `SystemQuit` silently blocked all later reading. `src/status.ts` exports
     `LogStatus = GameLogInfo` inside `StatusPayload`, and all four `composeWall` calls pass
     `log: gameLog.info`.
     **Checked:** `test/game-log.test.ts` parses real sample lines and the tag vocabulary,
     rejects a VFX error that only spells `Damage_Hit`, tails with a part-line held back, and
     proves clearing ends the reading and a newly named folder is read from its start (its
     damage fixtures are flagged as the shape the sample *would* carry — the sample has none).
     Against a live mock app in `/tmp/opencode/verify4` (`:3516`/`:3517`, a sample log under
     `live/Star Citizen/Live/Logs/`): `log-verify.mjs` boots `source=none`, refuses `no game.log
     under …/nope` at 400, accepts the live folder at 200, reports `source=player`, `linesRead 4`
     and one ship plus one suit line, and accepts clearing; `wall-mark2.mjs` on the restored
     shipped L sees the ship frame's `ship_model` panel at `bands=5 damaged=1` and the foot frame
     at `on-foot=true damaged=1`; `wall-none.mjs` sees `damaged=0` right after clearing.
     `console-log.mjs` drives the console in the browser: no folder ⇒ the card asks and carries
     the typed field plus `set folder`; real typing plus a real click ⇒ the card names the
     folder, `Found by typed by you`, the log file, the line count, and quotes both lines
     verbatim; cleared ⇒ asks again with nothing carried. Screenshots
     `60-console-log-card-filled`/`61-console-log-card-empty` (1280×1400) and
     `62-overlay-log-mark` (1920×1080), distinct md5s. `typecheck` clean across 25 files,
     `npm test` 167/167. The README's mid-integration warnings were rewritten against this, and
     `docs/decisions.md` keeps the player-facing half.
     **Still not claimed:** the registry path never saw Windows (injected `RegRunner` only), and
     a normal session against the real 7,855-line sample reports zero marks — the sample has no
     damage lines, which is the honest answer, not a dropped one.

**2026-12-26 — README rewritten: installation-options flowchart, no-machine opening.** The
README now assumes nothing about which machine runs what: the opening frames the tool as the
read-only half of CIG's StarDeck plugin and says nothing is sent to the game, and the decision
is a flowchart `docs/install-options.svg` (1360×1080, `overlay.css` palette, checked by
`rsvg-convert` to a PNG and a label-fit text extraction) with four leaves — **A** one PC,
loopback only; **B** project on the game PC, app port 3500 open on the LAN via one PowerShell
line `New-NetFirewallRule … -LocalPort 3500 -Profile Private,Public`; **C** project on the
streaming PC reading the game's `:2942` across the LAN, which needs the in-game `External`
Local Services Access plus the firewall; **D** split, the shipped default, agent on the game
PC, no port opened to the network but the app's port LAN-bound for the push. `.env` blocks
per branch follow the prose, all `PORT=3500` examples, generic `<game-pc>` addresses. Claims
were fixed to code truth: `COVERAGE_CAP` a 1–100 percent (default 10), `MAX_SLOTS=0` means
the area cap decides, the `config.ts` refusals named exactly, no module/test counts quoted,
the Star Citizen link verified 200 at `starcitizen.com` (old `www.cig.fr` 404'd), a `/hotas`
row added to the browser-source table. `README.md` and the SVG are LF, the SVG parses, and
the internal anchor links resolve. **Found mid-integration, not built by this session:** an
untracked `src/game-log.ts` grew between reads (a parallel session was editing it), `status.ts`
now requires a `log` field, `test/game-log.test.ts` exists and fails, and `tsc` has four
errors in the unfinished wiring. The README describes that layer as present and flagged, not
verified.

**2026-12-26 — the stick panel on the wall and the console's embed of the reader.**
     **The panel:** `id: 'sticks'`, `group: 'player'` (a new `Group` member, after the
     diagnostics, because it reads the browser rather than the stream), 2×2, `derive` kind
     widened to `'gamepad'` with empty `inputs` so `panelResolvable` needs no special case.
     `src/wall.ts` hands the cell the empty sentinel (`text=NO_DATA`, no unit, `state:'none'`,
     `derived:true`) and `hasData` exempts gamepad panels, so the console never reports it dead.
     **The wall page** (`overlay.js`/`overlay.css`): detects it by `panel.id === 'sticks'`,
     sets `data-kind=gamepad`, drops value/unit/ratio/lamp, and paints two stick drawings
     (reach ring, dead-zone ring, cross, knob offset by the axis value, ≤20 button chips with
     pressed ones `data-pressed`) sized to the server's own box. `drawPanel` returns `null`
     when `readGamepads()` finds nothing, so the pool hides the box — a silent cell, no demo,
     no error; one poll per wall message, shared by every stick cell. **The embed:** the
     console frames `/hotas?demo=1&embed=1` in an `<iframe>` rather than drawing a second copy;
     `embed=1` stamps `html[data-embed="1"]` and `hotas.css` swaps the compact look (no header,
     axis strips or subs; 120 px sticks, 20 px chips). `src/server.ts` sets
     `X-Frame-Options: SAMEORIGIN` on the `/hotas` route only — every other page still refuses
     framing, which the same script re-checks. **The console card** (`console.js`, `CARD_ORDER`
     after `picker`): shows a real device when this browser has one and auto-applies the demo
     when it does not, with a block saying a controller connected after load is invisible until
     you reload, and pointing at the wall panel, which stays silent and never demos. `hotas.js`
     grew the real-else-synthetic fallback (`syntheticPad()`, per-card `demo` marks) plus the
     `embedRequested` marker.
     **Verified** against the fresh mock app on `:3512` with three scripts: `sticks-http.mjs`
     (catalogue truth: `group=player span=2x2 derived=true`, null-valued path/kind/unit/threshold;
     the shipped `L-top-right` preset's 2×2 `ship_model` slot swapped to `sticks` is accepted at
     unchanged coverage 42 cells / 205,800 px; the overlay hub's first snapshot carries exactly
     one `sticks` panel as `text='—' unit='' state='none'` in a 140×140 box titled `STICKS`);
     `sticks-wall.mjs` (headless no-device: the box is `panel-hidden`, no value box, no SVG,
     nothing synthetic; stubbed `getGamepads` axes 0.85/−0.4/−0.2/0.95 with buttons 2 and 6
     pressed: one 140×140 SVG, 2 reach rings 23.8 with dead-zones inside, knobs offset by
     exactly those values, 16 chips with exactly 2 marked); `sticks-embed.mjs` (embed marker set,
     header/axis/subs display:none, 120 px sticks with 2 rings/2 knobs/32 trail dots, the
     console card titled `Stick inputs` framing exactly `/hotas?demo=1&embed=1` with the
     reload message). Screenshots `40-overlay-sticks-silent.png`/`41-overlay-sticks-painted.png`
     at 1920×1080 with distinct md5s, `42-hotas-embed-compact.png`, `43-console-sticks-card.png`
     in `/tmp/opencode/verify2`. `npm run typecheck` clean, `npm test` unchanged at 147/147 —
     the stick panel is not in the shipped preset, so no wall test count moves. A real Gamepad
     has still never been polled: only the no-device, stubbed-device and demo paths are proven.

**2026-12-26 — `/hotas` page, and the verification that finished the four-part ask.**
     **The stick reader:** `public/hotas/{index.html,hotas.css,hotas.js}`, served by the new
     `app.get(['/hotas','/hotas/'])` in `src/server.ts` — no token route guard, because the page
     reads the controllers *the browser* sees through the Gamepad API (raw sticks are not in the
     telemetry stream); `links.hotas` on `/api/state` and a `Stick inputs (this browser)` line
     plus copy button in `console.js` `cardLinks`. Joyviz (`/home/trbl/shared/joyviz`) supplies
     the shapes — dual-axis stick panels with a dead-zone ring and knob trail, one labelled
     strip per axis, a button grid — reskinned to this palette and rebuilt in this project's
     language: `createElement`/`createElementNS`/`textContent` only, SVG parts classed and styled
     in `hotas.css` (the one inline style is the measured axis-fill width), self-hosted fonts
     only. `?demo=1` animates a synthetic controller and its card says synthetic; with no device
     the notice says the API is quiet and how to wake it.
     **Verified** against a fresh mock app (`/tmp/opencode/verify2`, `:3512`) and headless
     chromium via puppeteer-core 26.3.0 (`protocolTimeout: 180000`, which is what the earlier
     `Runtime.callFunctionOn timed out` was): no-gamepad page shows the notice, not a blank
     wall; the demo card paints 2 stick SVGs (38 circles incl. 2 dead-zone rings and trails),
     6 strips labelled `AX 0..5`, 16 button chips with the pressed ones carrying `data-pressed`;
     the console lists the link and its copy button. Screenshots `30-hotas-empty.png`,
     `31-hotas-demo.png`, `32-console-links-card.png` in `/tmp/opencode/verify2`, distinct md5s.
     **Finished the earlier pending checks:** `PUT /api/layout` with `maxSlots: 10` on the 32-slot
     shipped wall refuses with exactly `layout has 32 slots, over its 10-slot limit`, and
     `maxSlots: 52` accepts the same document (`limit-verify.mjs`, all ok). A real Gamepad
     device has still never been polled — headless reports none, so only the demo path and the
     empty-state path are proven here.

**2026-12-25 — titles nearly twice the size.** Every 1×1 title was 8 px: the label started at
     `short * 0.6 * 0.22`, and that base was already below the width cap for short names, so every
     panel read at a size picked for the longest ones. In `overlay.js`/`overlay.css`: the label now
     starts at `short * 0.6 * 0.42` (1.9×; the name+unit width cap `(inner - 6) / (labelAdvance +
     unitAdvance)` still shrinks long names), the label sets first with an explicit `line-height: 1`
     so its line box is exactly `--label-size`, and the value takes only the height the label left —
     `valueSize = min(short * 0.6, (contentH - labelSize) / 1.05)` — so a taller title cannot push a
     value under the bottom edge. To give both parts room the panel pad drops from `short * 0.1` to
     `short * 0.06` (7 px → 4 px on a cell-70 1×1), which keeps values at 38–39 px. Verified against
     a fresh mock server on :3511 with `probe-labels.mjs` on live SHIP and FOOT frames: 1×1 titles
     are now 10–16 px (most 15–16 px; width-capped names: `ARM ZONE` 10, `PWRPLNT` 11, `BODYTMP°`
     10), values stay 38–39 px wherever they were 39 px, `ovfY=false` on every row, and 3× crops
     show full caps (label `scrollHeight` reads 18 against a 16 px `clientHeight` because Rajdhani's
     line box exceeds `line-height: 1`, but the caps sit inside it). `fit-probe3.mjs` reports
     `CLIPPED 0 of 74` and `wall-fit2.mjs` every row `fits`. Screenshots `28-overlay-labels-ship.png`
     and `29-overlay-labels-foot.png`, with `26-overlay-label-before.png` / `27-overlay-labels-after.png`
     in `/tmp/opencode`, distinct md5s.

**2026-12-25 — the real cause of the cut-off values, and a size control.** Two more editor/wall
     follow-ups. **The `%` cutting values out:** the truncation was never on the reading. It was
     the flex-row label — the row (name + `0.4em` gap + unit chip with its own padding) had no
     `min-width: 0` so it could shrink and ellipsise itself, and the page's label probe measured
     only the text and ignored the chip's share of the row. `.panel-label` gets `min-width: 0`
     (the value keeps its own `overflow: hidden` ellipsis), and the probe budget adds
     `0.4em + 0.6em * 2` at the label's own size before choosing the label size. `probe.mjs`
     proved the diagnosis: `.panel-label` client/scroll `30/60` painting the ellipsis glyph at
     `29.8px` advance, while the hull value itself reported `53/53` unclipped. **Size control:**
     the picker card's controls row gained a `size` control — a press on a picker line is a
     move, a press on a placed panel's map cells drags it, and a press on its own size control resizes it (`resizeDrag`). Sizes are clamped
     1…4 cells per side, commit through the same validation and undo stack as every other edit
     (`commitSlot`), and paint like any other change. A resize that collides or breaks the grid
     refuses with the reason and never applies — `layoutErrors` judges, not the console. Verified
     with a live driver: the size control previewed `alt` at 2×3, a 2×3 move that hit `location`
     refused `overlap: alt and location overlap` with the editor unchanged, and after a legal
     apply the live server revalidated the applied document with 0 errors. Tests cover both halves
     (preview 2×3, refusal of a bad resize).

**2026-12-25 — save-as, wider boxes, and the fit that finally held.** Five follow-ups on the
     editor and wall, all verified against the running server. **Save-as:** a save box in the
     console takes a typed name, and the flow is the console submitting documents over three new
     control routes — `GET /layout/saved` lists what is on disk, `PUT /layout/save?name=` refuses
     a bad name or a bad wall with the reason, `POST /layout/load?name=` returns the document.
     `src/index.ts` owns the files: `layoutNameOf` validates a name where it becomes a path, and
     named layouts land at `0600` under a `0700` `data/layouts/`, gitignored. `src/server.ts`
     reaches them only through the `saveLayoutNamed`/`listLayoutNamed`/`loadLayoutNamed` trio in
     `ControlDeps`. **Units beside names:** the server already sent `label`, `text` and `unit`
     separately, so this was `overlay.js` and `overlay.css` alone — `.panel-label` is a flex row
     of `.panel-name` and `.panel-unit` spans, built with `createElement`/`textContent`.
     **No more clipped values:** the page measures the actual advance of each reading offscreen
     (`advanceOf` at `MEASURE_AT = 100` on a canvas, the same font strings the CSS uses) and caps
     `--value-size` so the text fits instead of ellipsising; the inner width subtracts borders,
     `panel.width - gap * 2 - pad * 2 - 2`, and sizes clamp at `Math.max(6, Math.floor(size))`.
     **Wider boxes:** `location` to 3×1 and `alt` to 2×1 in `src/panels.ts` — panel metadata is
     the span truth, not the vendored catalogue. The honest trade-off: the shipped L is now 32
     slots, and `ann_shld` and `ann_hit` move off the shipped wall; `test/wall.test.ts` was
     updated to that new truth. Verified end to end with `save-verify.mjs` driving puppeteer:
     typed name, saved row, named file at `0600`, load restores the layout; `fit-probe3.mjs`
     reports `CLIPPED 0 of 63` and `wall-fit2.mjs` says every panel fits. Screenshots
     `20-console-save-box` … `25-overlay-foot-fit` in `/tmp/opencode`, distinct md5s.

**2026-12-25 — map drag and delete.** The editor could only grab a picker line; a press on the
     map did nothing and a placed slot could not be removed. `cardLayout` now stamps every painted
     cell with `data-panel` (the owner in the current mode, the same identity the picker line
     carries), so `beginDrag` fires from the map too and `beginDrag` records `placed` and `off`.
     `moveDrag` sets `off` when a placed drag leaves the grid — the slot stays clamped at the edge
     and paints `drop` (a new pale-dashed `console.css` rule, distinct from the solid `bad` of a
     collision). Releasing with `placed && off` runs `removeDrag`: the slot is dropped from
     `editor.layout.slots`, `preset` becomes `custom`, and the reduced document goes through the
     same `PUT /api/layout` validation and the same undo stack as any other edit. `paintEditorCards`
     keys on `off` so the drop state repaints. Verified with puppeteer-core 26.3.0 driving real
     `pointerdown`/`move`/`up` against the running server: map drag moved `alt` to (0,0) with
     `preset=custom`; a collision left `radar_alt` at (25,0); an off-map release removed
     `ifcs_stability` (14 slots left); undo brought it back at (26,2). Screenshots
     `09-console-map-drag-mid` … `12-console-after-remove` in `/tmp/opencode`, distinct md5s.

**2025-12-25 — console editor made real.** The layout card's map was an invisible sliver:
`.console-card { max-height: 460px; overflow: hidden }` flex-shrank the map to 2 px tall. Fixed
by giving the map its own `aspectRatio = cols / rows`, adding a `console-card-wide` variant that
spans two columns and 760 px, and switching the card to `overflow: auto`. The drag model also
had to stop assuming the pointer starts over the map (a picker card is not in the grid), so
`editor.drag.slot` may be `null` until the first move lands inside. Verified with puppeteer-core
26.3.0 driving a real `pointerdown`/`move`/`up` sequence: `editor row: dragging speed`,
`map: 2 drag cell(s)`, and `08-console-editor-mid-drag.png` at 1920×1080 with a 90-colour crop
mean of 0.2204. The hand-rolled CDP driver was abandoned — `/json/list` only ever returned
`service_worker` extension targets, never a `page` target.

**2025-12-25 — anchors and parametric presets.** `src/layout.ts` grew `Anchor`
(`top-right|top-left|bottom-right|bottom-left`), `createGrid(cell, width, height, anchor)`,
`slotOrigin` offsetting by the gutter on the anchor side, and `presetSlots` normalizing its
input to lowercase with the `(n)` count split off, so `L-TOP-RIGHT`, `L-top-right(2)` and
`band-top(6)` all match one branch. `layoutJson` omits `anchor` when it is `top-right`.
`layoutErrors` only reads `grid.cols`/`grid.rows`, so `index.ts` keeping `createGrid(layout.cell)`
stays correct. Screenshots 04–07 confirm four distinct shapes with distinct md5s.

**2025-12-25 — real hull import landed.** `scripts/models-fetch.ts orig_325a` pulled 1,041,204 B
with an ETag sidecar at 0600; `scripts/models-import.ts` reported `skipped 7875 zero-area faces`
and `ORIG_325A: 720 of 720 segments`. `extractEdges` now returns `{segments, degenerate}` and
takes `creaseDeg` so the env knob reaches extraction. `readHulls` was keying by the raw class
where `hullFor` looked up `classKey(cls)` — fixed, and `/api/state` now reports
`models: {cached:["orig_325a"], current:"ORIG_325A", hasModel:true}`. Fixture `class_name` moved
to `ORIG_325A` so the cached hull resolves instead of falling back.

**2025-12-25 — ship panel painted.** `origin` in `src/wall.ts` was page px where the SVG's own
`viewBox` is the panel; it is panel-local now (`{ x: pad, y: strip }`, lamps `at[i] + pad`).
The page was setting `data-kind` and leaving value/unit children on ship panels, so the CSS
flex-column rule fought the SVG. `overlay.js` now drops `panel-value`/`panel-unit`/`panel-ratio`/
`panel-lamp` for ship panels and rebuilds `ship-foot` each frame; `overlay.css` positions the
parts absolutely. The earlier `PAINT TypeError: Cannot read properties of null (reading
'appendChild')` was the page's own script running in `<head>` before `#wallOn` existed — the
script moved before `</body>`, the shared WS client stayed in `<head>`.

**2025-12-25 — server routes finished.** `createControlRouter` answers `GET /api/state` with
`{status, layout, grid, links}` (mode, coverage and models live inside `status`), `PUT /api/layout`
validates through `layoutErrors` plus the 10 % cap and returns `{ok:false,error}` or
`{ok:true,layout,grid,coverage}`, and `GET /layout/preset` takes `name`, `cell` and `anchor`.
`/api/panels` returns 140 panels keyed `id group modes span accent derived inputs path kind unit
precision` — `extract` and `threshold` absent, not null.

**2025-12-25 — fonts self-hosted.** Rajdhani's TTF and the GitHub-tree URLs 404'd, so the Google
Fonts CSS2 API with a Chrome UA gave the latin woff2 subsets: three weights of Rajdhani (15,084
/ 15,732 / 15,688 B) and one variable JetBrains Mono file (31,432 B) serving 400 and 600. The
two OFL texts were fetched from `raw.githubusercontent.com/google/fonts/main/ofl/...` and
combined into `public/assets/fonts/OFL.txt`. 80 KB of fonts total, no remote request.

**2025-12-25 — DB layer and tooling.** `src/db.ts` writes 31 `snapshot` columns through an
injected `Connect` seam; `scripts/db-columns.ts` generated `deploy/db-init.sql` (114 lines, LF,
`__DB_PASSWORD__` placeholder) and `--check` agreed with it. `scripts/db-init.sh` is `chmod 700`
and holds no secret. `db-probe.ts`, `db-prune.ts` (`--dry-run`, positional days, `0` = retention
off) and `consent-reset.ts` (`--clear` writes the declined record) all run clean. The plan's
`mysql-alias` and `draco34` packages do not exist and Node 26 has no `node:mysql`, so `mysql2`
(MIT) is the client — recorded in `LICENSES.md`, not papered over.

**2025-12-25 — bridge hardened.** `resolvePushTarget(targetUrl)` at module level makes a
malformed `BRIDGE_TARGET_URL` a boot error rather than a late socket failure. `shuttingDown`
cancels pending retries and guards the stream `'end'` handler. `FROZEN_MS = 5_000`,
`RECONNECT_MS = 20_000`, `RATE_LIMIT_MS = 1_200`, backoff 250 → 8,000 ms, watch 1,000 ms.
`test/bridge.test.ts` is 19/19 against a fake transport.

**2025-12-25 — panel and format layers settled.** `summarizeTable` now ignores
`rule.precision` (only `alt` carries a generic `summarize` table, and its `compact` comment
demands `170k`, not `170.0k`); callers pass `plainPrecision` and `rulePrecision` separately, and
`numberText`/`summarizeTable` return `{text, unit}`. Seven fields carry thresholds
(`h2_fuel`, `qt_fuel`, `health`, `oxygen`, `body_temp`, `ext_temp` at −20/40,
`ambient_radiation`), reshaped as `{low: {warning,danger,critical}, high: {…}}`. `pwr_all` is a
real catalogue field, so there is no synthesised power panel; the only synthesised panels are
`helmet` and `ship_model`.

**2025-12-25 — schema model added.** `src/schema.ts` parses the two vendored `.proto` texts into
a message/enum model because the catalogue's `kind = "Enum"` covers proto enums, proto strings and
`Availability` tri-states, and the formatter must strip the enum-name prefix
(`QUANTUM_TRAVEL_STATE_TRAVELING` → `TRAVELING`). The proto loader gives no field metadata, so
repeated-ness comes from `resolveChain` and `validateCataloguePaths` returns a `Record` where an
absent key means the schema does not know that path.

**2025-12-25 — fixtures and capture format proven.** A scratch Rust `dump-capture.rs` against the
SDK produced `/tmp/opencode/rust-sample.capture` (500 B / 50 frames), decoded in Node through
`TelemetryStream.responseDeserialize` after varint-length framing. `scripts/fixtures-generate.ts`
regenerates all four captures and both cubes end to end. The cube's index list was corrected
(faces now consistently wound: `0,1,5, 0,5,4` and `4,5,6, 4,6,7`) — the extractor was right, the
fixture's winding was not.

**2025-12-25 — repo scaffold and vendoring.** `package.json`, `tsconfig.json`, `.gitignore`,
`.gitattributes`, `.env.example`, `LICENSES.md` written; `npm install` clean with the
`protobufjs` install script approved. `vendor/` holds `api.proto`, `types.proto` and `fields.toml`
(1501 lines) plus CIG's `LICENSE`, `NOTICE`, `REUSE.toml` and `THIRD_PARTY_LICENSES.md`, each
sha256-verified byte-identical to upstream. The protos mirror the SDK's directory layout because
`api.proto` imports `sc/game/telemetry/v1/types.proto`, so `loadSync` takes
`includeDirs: ["./vendor/protos"]`.
