# StarCitizen-Telemetry-OBS-Overlay
A typescript driven webpage service for loading as a browsersource in OBS Studio either on the gaming machine, OR on a streaming PC - delivering live game telemetry directly to twitch or youtube

Following the release of [Star Citizen](https://starcitizen.com/) own telemetry API — i found that
if you play in VR, or just want the visor off, and use a streamdeck or xeneon edge for telemetry,
and you also broadcast, you need something else.

I present to you an OBS overlay that provides ship and suit instruments, positions, vitals, power,
quantum-travel state, hull condition — drawn as a band of glowing square panels in a 1920×1080 OBS
browser source, for broadcasting to Twitch, Youtube, etc.

A console page chooses which panels are on the wall, where they sit, and how big they are; 142 telemetry readings are catalogued, and the ones
you choose are painted onto the transparent wall grid.

This is a read only tool! - Nothing is ever sent back into the game — the game's "Game Telemetry Actions"
stays off — and while inspired by the elgato plugin, it needs no Stream Deck. It is not a CIG product and CIG does not authorize it.
The default configuration is not hooked into live chat, but future iterations may include those features.

Download it from [https://github.com/troubleNZ/StarCitizen-Telemetry-OBS-Overlay/releases/](https://github.com/troubleNZ/StarCitizen-Telemetry-OBS-Overlay/releases/);
the published release is **v1.2.0**. The console names the build you are running and tells you
when a newer one is published — see [Versions and updates](#versions-and-updates).

---

## Screenshots

![](https://raw.githubusercontent.com/troubleNZ/StarCitizen-Telemetry-OBS-Overlay/refs/heads/main/screenshots/1.overlay.layout.png)
![](https://raw.githubusercontent.com/troubleNZ/StarCitizen-Telemetry-OBS-Overlay/refs/heads/main/screenshots/2.overlay.settings.collapsed.png)
![](https://raw.githubusercontent.com/troubleNZ/StarCitizen-Telemetry-OBS-Overlay/refs/heads/main/screenshots/3.overlay.settings.expanded.png)
![](https://raw.githubusercontent.com/troubleNZ/StarCitizen-Telemetry-OBS-Overlay/refs/heads/main/screenshots/4.overlay.settings.connections.png)
![](https://raw.githubusercontent.com/troubleNZ/StarCitizen-Telemetry-OBS-Overlay/refs/heads/main/screenshots/5.overlay.layout.inbrowser.png)

---

## Install

Node **24 or newer** on every PC that runs part of the project, including a game PC that only
runs the bridge agent. In the game's own settings: `Game Telemetry = On` (the data still flows to
its port `:2942`), `Game Telemetry Actions = Off`, and a `Telemetry Passphrase` you set once and
leave alone. Only the branch that reads the game's port from another PC also needs the game's
`Local Services Access` set to `External`. The port and its `50 ms` interval have no other values.

Copy `.env.example` to `.env` beside `src/index.ts`, **keeping LF line endings even on Windows** —
a trailing `\r` silently corrupts the passphrase and the tokens, and boot refuses to start and
names CRLF as the cause. Keep the file somewhere only you can read: the tokens and the passphrase
are in it, and it is gitignored. Tokens must be at least 16 characters; a shorter one is refused.

### Windows — double-click, nothing to type

Edit the one `cd` line at the top of `deploy/windows/start.cmd` to name the repo folder, then
double-click it: it checks this box's Node, installs the dependencies the first time only, and
starts the app. `deploy/windows/bridge.cmd` is the other half, for the split branch only. Both
pause and print the reason when something refuses. [Windows notes](deploy/windows/README.md).

### Every other PC

```sh
npm install
npm run dev       # the app, watching the source and re-starting it on change
npm start         # the same app, one pass
npm test          # the suite — no network, no database
npm run typecheck # tsc --noEmit
```

The bridge agent, split branch only, started on the game PC:

```sh
node --env-file-if-exists=.env src/bridge-entry.ts
```

Both launchers read `.env` beside the file they start, so always start from the project's folder.

---

## Installation options

The whole decision is one picture — [docs/install-options.svg](docs/install-options.svg):

![Which PC runs the project, and what each branch needs opened](docs/install-options.svg)

| Branch | Where the project runs | What that needs beyond the tokens |
| --- | --- | --- |
| **A** — one PC (the game, the app, OBS) | this machine | nothing — **this is what the repo ships as the default**, so a new player sees the wall with the project as it came |
| **B** — two PCs, the app beside the game | game PC | the app's `PORT` opened across the LAN; OBS loads the page from the other PC |
| **C** — two PCs, the app with OBS | streaming PC | the game's `:2942` opened across the LAN, and the game set to `External` |
| **D** — two PCs, a tiny agent on the game PC | streaming PC | `BRIDGE_MODE=split`, the agent, and the consent step below |

Branch **A** needs no `BRIDGE_MODE` line at all: `src/config.ts` defaults it to `local`.

```ini
# .env — branch A, the shipped default
TELEMETRY_HOST=127.0.0.1
TELEMETRY_PORT=2942
TELEMETRY_PASSPHRASE=<the game's own passphrase>
HOST=127.0.0.1
PORT=3500
```

The other branches change only a few keys — branch B runs the app on the game PC with
`HOST=0.0.0.0`, branch C reads the game across the LAN with `TELEMETRY_HOST=<the game PC's
LAN address>`, and branch D adds a second `.env` on the game PC holding
`BRIDGE_MODE=split`, `BRIDGE_TARGET_URL=http://<this PC>:3500` and `BRIDGE_TOKEN`. In B and C
the LAN hop is one Windows filters, so the app's or the game's port gets opened with one
`New-NetFirewallRule` line on the game PC; branch D opens no port to the network at all.
[Windows notes](deploy/windows/README.md) and `.env.example` carry the exact blocks.

---

## Show it in OBS

| URL | What it is |
| --- | --- |
| `http://127.0.0.1:3500/overlay?token=<OVERLAY_TOKEN>` | the browser source |
| `http://127.0.0.1:3500/control?token=<CONTROL_TOKEN>` | the console: status, coverage, the wall editor |
| `http://127.0.0.1:3500/hotas` | the stick reader: the gamepads **this browser** sees |
| `http://127.0.0.1:3500/healthz` | 200 when the server is answering |

`OVERLAY_TOKEN` is the only token that belongs in an OBS URL; the console's and the bridge's never
appear in a stream. The page is transparent by design, so OBS' own background stays behind it and
the wall floats over whatever is underneath. The band runs along the top and right edges, leaving
the middle of the frame clear. Every example here uses `PORT=3500`; the app's own default is
`3000`, so substitute whatever `PORT=` says. In branch B the overlay URL is
`http://<game-pc>:3500/…` instead, because the page lives on the game PC.

The wall's shape comes from `LAYOUT=` in `.env` or from the console editor, which wins once it
has saved. `L-top-right` at `CELL=70` is the shipped 42-cell band; `row-10`, `rows-2x5`,
`band-top(6)`, `grid-3x3` and the other anchors are named in `presetSlots` in `src/layout.ts`.
Coverage is capped at 10 % of the frame by default (`COVERAGE_CAP` is a whole percent, `10`…`50`;
the app refuses to boot outside that range and the **Coverage** slider is bounded the same way by
the limits the server sends the page); the console shows the percentage, the cap it judged against
and the headroom, and reports a refusal rather than swallowing it. It does not repeat the list of
panels already shown in the panel picker. An over-cap wall is reported with the
concise warning `hard percentage coverage limit reached - raise coverage or slot max in settings`
(or `hard slot limit reached - raise coverage or slot max in settings` when a slot limit is the
rule).

The browser-source address can carry the wall's appearance as well as its layout: `&wallrgb=`
pins colours and `&look=` pins the look numbers (corner radius, edge width and accent strength).
The console's addresses and every saved wall's copied URL include both pins whenever the app has
something to carry, so pasting that address into OBS replays that wall in those colours and that
look without changing the app's own palette or any other wall. A colour pin is
`name:r-g-b-a;…` — `fill:8-33-33-0.82;ink:48-207-207-1` for example — with each slot's alpha kept
inside its colour; a look pin is `corner-radius=6;edge-size=3;accent-strength=175`. In the query
the separators are percent-encoded (`%3A`, `%3B`, `%3D`). Only the colours and numbers moved from
stock need to travel, and the address is the whole record: nothing is stored in the browser and
nothing survives a restart. A malformed pin is refused visibly on the wall — `PIN REFUSED` with
the reason naming the format — and the wall keeps the app's current colours rather than guessing.

When the app starts it also opens the console and the wall in this PC's browser, so the first
thing a player does is look at the wall, not type an address. Each page is opened as its own
tokened address — the same URL the console hands out, with that page's token from `.env` inside
it — so the browser that was started for the page can reach it on its own, and a token travels
inside the address rather than beside it. If a page's token is not in `.env`, that page is not
opened and the app names the key to add first, because only a page with a token has an address
to ask for. Which pages open is a choice — `OPEN_PAGES=both`, `control`, `overlay` or `none` in
`.env`, or the **Open in browser** card on the Settings tab, which is what a player moves: the
browser was already asked for at start-up, so a press changes what the *next* launch does and
leaves this session's pages as they are. `BROWSER_OPENER=` names another program to open;
either way the console still lists both addresses. On Windows the app uses
`cmd.exe /c start "" /b` with the address quoted, so the registered browser receives the URL
instead of `start` swallowing it as a directory; on Linux it uses `xdg-open` and on macOS `open`.
The app reports a launch as opened only after the opener exits cleanly (or stays running as a real
browser does); a failure names the program, the page and the reason instead of claiming pages
opened.

---

## The console

Five tabs across the top: **Overlay** is the wall (its editor, the panel list, the coverage cap,
the OBS links, then the wall's colours and the **Look** card for corner radius, edge width and
accent strength), **Settings** changes how the overlay behaves — the launch choice, the mock
replay, the on-foot switch and the ship model — **HOTAS** holds the stick reader link, the
**Stick inputs** card, the **Stick panels** card and the **Control panel buttons** card,
**Connections & logs** is what the
page reads (including the **Game PC** card's `user.cfg` lines, with a note above them that
telemetry must first be enabled in the game's FOIP menu or with `server.game.telemetry.enabled =
1` in `user.cfg`, and that the other lines are all `#optional`), and **Dashboard** is one
chronological list of the game's own
records — accepted contracts, started missions, objectives, phases, completions and rewards, a
ship destroyed and why, a player's respawn scheduled and performed — oldest first. Cards
stack one per row and expand to fit their own text, so the page scrolls
instead of a card hiding a list. The Layout map and the panel list share a row, because choosing a
panel by name and placing it by cell is one gesture: pressing a row on the list lights the box it
owns on the map, and the `remove` word beside it takes the panel off the wall.

Every address that carries a token is printed blurred wherever the page shows it — the OBS links,
the two launch addresses, the saved walls. A sharp field labelled **[Copy to Clipboard]** sits
beside each blurred line: pressing it puts the real address on the clipboard, and the page says
so with the character count but never prints the characters themselves. The point is the stream:
a viewer who catches the console on screen cannot read an address off it. What stays sharp are
the words naming each line and the copy field, so the player knows which blurred row is which
and exactly where to press. The browser's own address bar is the one address this cannot blur,
so do not leave the console open in a broadcast frame.

Two gestures belong to a card, and where you press decides which one you made: the title bar moves
it (dropping it beside another card puts the two side by side), and pressing within 9 px of a
card's left, right or bottom edge resizes it, the width following your pointer. A row wider than
the page is the point of that look — the page gains a horizontal scrollbar, no card is squeezed.

The page reads the server once when it opens and never on its own: press **refresh** beside the
tabs to re-read everything. A card changes without that press only when you act on it. Expanding a
collapsed card puts it back where you left it, not at the top.

The sticks are re-assignable per role, because a device's raw axis numbers are not the game's roles.
With no mapping typed, the pages detect the controllers the browser reports: a dual-device HOTAS
(hands on throttle and stick, such as a throttle quadrant on the first device and a flight stick
on the second) gets one stick panel per physical device, the stick on the second device rather than
a second gamepad stick on the first; two unnamed flight devices fall back to the same
throttle-then-stick convention, and the detector reads only generic device words (`throttle`,
`quadrant`, `stick`, `joystick`, `gamepad`, …) so it is not tied to one brand. If a gamepad is also
connected, its left/right stick layout is a separate option: `?padmode=gamepad` on the reader or
the wall address, or the **Stick layout** select in the console's **Stick inputs** card
(`padmode=auto|hotas|gamepad`). The reader page prints the mapping it is using, and its own
address is the control: `?map=rotY=5,throttle=b6` moves roles, `?stick=4,5` draws a stick on any
two axes, and a device number in front — `throttle=2/5`, `2/b4` — reaches the second controller. The console's **HOTAS** tab has a **HOTAS
reader** card with links to open `/hotas`, its `?demo=1` synthetic controller, its compact
`?embed=1` view and the embedded demo, each carrying the mapping and button list typed in the
cards below. The **Stick inputs** card holds one small box per control, taking exactly those words, and prints worked examples
(`throttle · 2/7+end`, `dpadUp · b12`) so a mapping can be copied rather than guessed. Each stick
pair also has a **combined x/y** / **split x/y** radio pair (combined by default): split turns the
hotas stick graph into two reactive axis bars, each with its own **horizontal** / **vertical**
radio and **reverse (+rev)** / **from one end (+end)** checkboxes. Those controls write
`+split`, `+h`/`+v`, `+rev` and `+end` into the role's `map` box, so the framed reader, the summary
and every copied browser source carry the same `?map=` string. The same card carries the **HOTAS
size** slider, 100 % to 200 % in steps of 5: the wall's **Sticks 1** and **Sticks 2** panels are
drawn at `2 × cell × scale` and the layout reserves the smallest square of cells that fits it
(100 % → 2×2, up to 150 % → 3×3, above 150 % → 4×4). A scale change resizes every combined stick
slot atomically at its current top-left through the same validation, collision and coverage checks
as any other edit — if a slot has no room the change is refused whole, nothing moves, and the card
names what blocked it. The scale travels in the layout document (omitted at 100 %) and with
saved walls; `/hotas` itself is unchanged.

The wall's two combined stick panels are separate selectable 2×2 panels, each answering one stick
pair, so both can be placed and moved independently on the Layout map instead of being drawn
together automatically. Their wall words default to the device name the browser reports (the
throttle or stick controller); the HOTAS tab's **Stick panels** card lets you rename either panel
or tick **hide** to leave it off the wall, and the names/hide flags travel in the copied wall
address (`stickname1`, `stickname2`, `hidestick1`, `hidestick2`). The split-axis panels — **LS-X**,
**LS-Y**, **RS-X**, **RS-Y** plus the rotation panels **ROT-X**, **ROT-Y** and **ROT-Z** for the
`rotX`/`rotY`/`rotZ` roles — are also selectable panels; each is 2×1 or 1×2 as laid out and the
stick pairs' orientation radio resizes a placed panel through the same validated save. **Control panel buttons** (on the **HOTAS** tab) is now a row per physical button with a free-typed action
field and a **pin** checkbox: pinned buttons travel in `&buttons=`, and each gets its own 3×2
**Control panel buttons** panel (`buttons`, `buttons_2`, …) showing the button number and the
player's text, lighting when that physical button is pressed. Pinning adds a free panel cell when
room allows; unpinning removes the button from the list.

The **Layout slot limit** row bounds how big a wall may be. The Layout card's **save** and
**load** controls open a small dialog for the wall name, a visible clickable list of saved walls
(pressing a name fills the box) and an optional **Include colours and style** checkmark. Ticked on save, it writes the current wall colours and **Look** numbers (corner
radius, edge width, accent strength) into `data/layouts/<name>.json` beside the layout; ticked on
load, it restores those colours and Look with the layout. Unticked, saving writes the layout alone
and loading leaves the current style alone; a layout-only file still loads cleanly when the load
box is ticked, and says it had no saved style. Each named wall has a copy-ready `…&layout=<name>`
URL that pins the browser source to that wall whatever the console edits next.

---

## Optional features

- **Mock replay** (Settings) — plays the scripted flights in `test/fixtures` through the wall, the
  console and the DB exactly as a real flight would, for checking the look without flying. It
  resumes where it stopped, and says plainly which capture is playing. Its demo ship is the
  **Drake Clipper** (`DRAK_CLIPPER`, `Drake Interplanetary`), so the 2×2 ship panel draws the
  cached `DRAK_CLIPPER.json` wireframe without needing the game. While the mock replay is on, the
  wall's visible HOTAS stick/split-axis/pinned-button panels show live demo content from the same
  synthetic controller `/hotas?demo=1` uses whenever no real gamepad is in reach, and the
  **Stick inputs (this browser)** link opens `/hotas?demo=1` for the same demo. The overlay wall is
  pushed at **30 fps** (console status stays at 4 Hz); each mock capture frame stays on screen for
  `MOCK_FRAME_MS` real milliseconds (default **500**, half the capture's original 250 ms pace;
  set `250` for the old speed), with smoothed sub-frames in between, so slowing the replay never
  lowers the wall's frame rate.
- **On foot** (Settings) — two checkboxes share one row. **Show ship panels on foot** (on by
  default) controls whether the six ship-only telemetry categories (**flight**, **nav**, **ship**,
  **power**, **annunciators**, **weapons**) stay on the wall while the player is on foot;
  location, suit vitals, environment, helmet, diagnostics and player/browser panels always stay,
  and boarding a ship brings everything back. **always show ship/pilot holo** keeps the 2×2
  hologram on screen even when the other ship panels are hidden, swapping between the ship model
  in flight and the pilot hologram on foot. Neither checkbox edits the layout.
- **Wall colours** (Overlay) — every colour the wall paints, each row prefilled with what it uses
  now: type a hex or an `rgb`/`rgba` value, or arm a row and pick a swatch from the 256-colour
  grid. There is no `.env` key for a colour; the stock palette is `src/theme.ts`. Copy the
  browser-source address after a change and its `wallrgb` pin carries the colours with it; a
  malformed pin makes the wall show `PIN REFUSED` and say what the pin format should look like.
- **Look** (Overlay) — the three shape numbers beside the colours, each a native slider bounded
  by the server: **corner-radius** 0–16 px, **edge-size** 1–6 px and **accent-strength** 0–250 %
  in steps of 5. A drag updates the readout and sends its value on release, never per pixel; a
  refused value is put back with the reason. **look back to stock** returns the shipped look
  (2 px corners, 1 px edges and 100 % accent strength). Lifting a slider adds the matching
  `&look=corner-radius=…;edge-size=…;accent-strength=…` pin to the browser source — the same
  copied address carries `wallrgb` and `look`, and a malformed pin shows `PIN REFUSED` with the
  format instead of half-painting a wall. Accent strength scales each accent's own edge and glow
  while keeping its colour.
- **Game log** (Connections & logs) — the game's own `game.log` is the only record of hull and
  suit damage, and it is what marks the two holograms. Point the card's field at your game library
  (`Q:\games\StarCitizen`) or its live branch (`…\LIVE`); the app descends to the branch the disk
  actually spells and reads `Logs\game.log`. On Windows the library is found from the game's own
  registry entry, but only on the machine the game runs on. HUD medical notices such as `Minor
  Injury Detected - Left arm - Tier 2 Treatment Required` (and `Head trauma - Tier 1`) are parsed
  into body-part, severity and tier records; on foot the pilot hologram draws a pulsing marker on
  the injured head, torso, left/right arm or left/right leg, coloured orange for minor/moderate
  and red for severe/critical/tier 1.
- **Game log history** (Dashboard) — parsed mission notices and structured damage marks are kept
  in an append-only, private JSONL archive under the app's `data/` directory
  (`game-log-history.jsonl` plus a small `game-log-history.state.json` cursor), so they survive a
  restart and the game replacing `game.log` on its next launch. Nothing raw is stored: only lines
  the reader classified get a record, and no telemetry-stream event is archived. The Dashboard's
  **Session** selector reads the live reading or any archived session; its history payload is
  bounded (50 session summaries and the newest 400 records per selected session) and fetched on
  demand, never by a timer. Clearing the Game log field ends the live reading and closes its
  archive session but leaves the history file alone; deleting the JSONL file is the player's own
  way to clear it, so back up `data/` if you want to keep it across a move.
- **Mission records** (Dashboard) — the same reading lists what the game log says your session
  did: contracts accepted, missions started, objectives created or completed, phase notices,
  endings, the reputation a contract offered, **ships the game destroyed** (with its own reason
  and, when it named one, the killer) **and a player's respawn scheduled and performed**. The
  card is one list in time order, merged by time with anything the game's own telemetry stream
  marked, and each row says which of the two it came from. What the game never wrote it never
  claims: a player's *death* has no line of its own in the log, so the respawn rows are what a
  death reads as, and they are named for what the game wrote — `respawn scheduled`, `respawn
  done`, never `player died`. There is no kill count or score anywhere in the log, so the card
  counts none; the killer is a fact inside a destroyed-ship row, not a tally. What a mission did
  to your hull is still only in the log's damage marks, so the list cannot name a mission's
  damage — and when the database is switched on, the archived contracts, rewards, objectives and
  damage marks are also projected into the `log_session`, `log_record` and `log_damage` tables,
  with the JSONL archive remaining the source of truth.
- **Ship models** (Settings) — a full-model wireframe hologram of your hull in the 2×2 **Ship**
  panel, fitted to its square with the ship name and maker line sized to fit. The import applies
  the `.glb`'s node transforms, measures surface exposure, folds crease seams at ≥ 28°, joins and
  thins the lines (7000-line budget) into three detail levels, and records a 128-direction
  visibility mask per line so the wall hides the far side and brings in finer lines as the panel
  grows. Fetch a FleetYards GLB with `npm run models:fetch -- <class>`, then build its JSON hull
  with `npm run models:import -- data/models/glb/<file>.glb <VEH_CLASS>` (`--all` imports every
  cached GLB; class matching is case-normalised). The model follows heading telemetry as a compass
  bearing: 0° points the nose forward away from you, 90° to the right, 180° toward you and 270° to
  the left; the mock replay sweeps one full turn. The square has no shield-arc frame around the
  hull (shield faces remain their own panels). On foot the same square shows the pilot figure
  scaled to fill the box, with its SHIP caption and ship-name placeholder removed; the pilot is
  imported with a denser 6° fold pass (all three detail levels drawn in its small cell) so its
  body and skeleton read as a proper 3D mesh, and its named body meshes record injury anchors.
  Re-import `pilot.glb` with `npm run models:import -- data/models/glb/pilot.glb PILOT` to get the
  denser mesh and anchors. A class with no imported hull draws nothing and the card names the
  missing file, never an invented shape.
- **Database** (Connections & logs) — optional session stats and archive projection, off by
  default (`DB_ENABLED=false`); the overlay, wall and Dashboard still work without it. Fresh
  configurations use **SQLite** at `data/telemetry.db` (`DB_DRIVER=sqlite`, the default: no
  service, account or password, private file and WAL sidecars under `data/`). Existing MariaDB
  configurations keep MariaDB by naming `DB_DRIVER=mariadb` (or by leaving the legacy `DB_HOST` /
  `DB_PORT` / `DB_NAME` / `DB_USER` / `DB_PASSWORD` keys non-empty) and use `mysql2`. Run
  `npm run db-init` once to create/repair the SQLite file or initialize MariaDB — on Windows,
  MariaDB init refuses with manual SQL instructions and points at SQLite instead. The app only
  writes rows and never creates or alters a table. Schema version 2 is defined in
  `src/db-schema.ts`; `scripts/db-columns.ts` generates `deploy/db-init.sqlite.sql` and
  `deploy/db-migrate-2.sqlite.sql` for SQLite, and `deploy/db-init.sql` and
  `deploy/db-migrate-2.sql` for MariaDB; `node scripts/db-columns.ts --check` refuses drift. At
  boot the app checks the live table shapes and disables writes with a fix hint on drift, leaving
  the overlay running. The tables are `snapshot`, `session`, `event` and `meta`, plus the archive
  projection tables `log_session`, `log_record` and `log_damage`; the projection is idempotent and
  a failure is reported on the Database card without touching the archive file. Retention is 90
  days by default (`DB_PRUNE_DAYS`), applied at boot and explicitly with
  `npm run db-prune -- --dry-run 90` (the `--` passes the flag to the script rather than npm).
  MariaDB's connection is unencrypted: keep `DB_HOST=127.0.0.1` and grant the app's user only its
  own database.
- **Twitch** — `npm run auth` starts the local Twitch sign-in for the overlay's stream state.

---

## Versions and updates

The console checks two numbers that live **beside the code**, never in `.env`: this build's version
is `package.json`'s own `version` field, and the newest published release is `version.txt` at the
repo root (its `url` is the address the card hands you). Keeping your own `.env` across an update
is therefore safe — the same tokens, port and layout carry over, and no version number does with
them.

When a newer release is published, a bordered line appears at the top of the console naming both
builds; pressing it opens the **Update Now** card, which gives the release address with a button
that copies it. Nothing is fetched from the network and nothing is installed for you: open that
address, take the new build, put your `.env` in its place, and the wall keeps its settings.

Publishing a build is one deliberate act, and it is the same in both places the console reads: the
`version` field in `package.json` and the `version =` line in `version.txt` are raised to the same
number together, the tag and the release note name it the same way, and the address in `version.txt`
is where the player gets it. The app never writes either file and never fetches that address, so a
release that is not in those two lines is a release the console cannot know about — the one kind of
news that stays quiet on purpose.

---

## Credits

- **Star Citizen telemetry** — the `.proto` files and the field catalogue under `vendor/` are
  Cloud Imperium Games', copied verbatim from the open-source
  [starcitizen-sdk](https://github.com/cig-oss/starcitizen-sdk) at tag `sc-5.0.4` under its
  developer terms, which cover a Star Citizen project like this one and forbid commercial use.
  Star Citizen itself is [starcitizen.com](https://starcitizen.com/). The live-instrument half of
  CIG's [StarDeck](https://github.com/cig-oss/sc-stardeck-plugin) is what this tool replaces.
- **Fonts** — [Rajdhani](https://fonts.google.com/specimen/Rajdhani) and
  [JetBrains Mono](https://fonts.google.com/specimen/JetBrains+Mono), both Open Font License,
  self-hosted as woff2 under `public/assets/fonts/` (`OFL.txt` carries both texts). The pages
  make no request to any font service or other remote asset.
- **Dependencies** — `express` and `ws` serve the pages and their sockets, `@grpc/grpc-js` and
  `@grpc/proto-loader` read the game's protobuf, `mysql2` is the optional MariaDB client (SQLite
  uses Node's built-in `node:sqlite`), and `draco3dgltf` (Apache-2.0) and `meshoptimizer` (MIT)
  decode compressed hull meshes in the import script only.
- **Ship geometry** comes from [FleetYards](https://fleetyards.net), a third-party site whose terms
  of use are an open question — read them before fetching, and never while you are in game. The
  repo ships no geometry from it; it stays on your machine under gitignored `data/`.
- **This project's own code** is MIT-licensed (see [`LICENSES.md`](LICENSES.md)), which also records
  what deliberately is *not* here: no CIG artwork, icons or model data.

### Shamelessly AI created. zero tokens used. eat the rich.
