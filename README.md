# StarCitizen-Telemetry-OBS-Overlay
A typescript driven webpage service for loading as a browsersource in OBS Studio either on the gaming machine, OR on a streaming PC - delivering live game telemetry directly to twitch or youtube

<<<<<<< Updated upstream
Following the release of [Star Citizen](https://starcitizen.com/) own telemetry API — i found that if you play in VR, or just want the visor off, and use a streamdeck or xeneon edge for telemetry, and you also broadcast, you need something else.

I present to you an OBS overlay that provides ship and suit instruments, positions, vitals, power, quantum-travel state, hull condition — drawn as a band
of glowing square panels in a 1920×1080 OBS browser source, for broadcasting to Twitch, Youtube, etc.
=======
Following the release of [Star Citizen](https://starcitizen.com/) own telemetry API — i found that
if you play in VR, or just want the visor off, and use a streamdeck or xeneon edge for telemetry,
and you also broadcast, you need something else.

I present to you an OBS overlay that provides ship and suit instruments, positions, vitals, power,
quantum-travel state, hull condition — drawn as a band of glowing square panels in a 1920×1080 OBS
browser source, for broadcasting to Twitch, Youtube, etc.
>>>>>>> Stashed changes

A console page chooses which panels are on the wall, where they sit, and how big they are; 142 telemetry readings are catalogued, and the ones
you choose are painted onto the transparent wall grid.

This is a read only tool! - Nothing is ever sent back into the game — the game's "Game Telemetry Actions"
stays off — and while inspired by the elgato plugin, it needs no Stream Deck. It is not a CIG product and CIG does not authorize it.
The default configuration is not hooked into live chat, but future iterations may include those features.

Download it from [https://github.com/troubleNZ/StarCitizen-Telemetry-OBS-Overlay/releases/](https://github.com/troubleNZ/StarCitizen-Telemetry-OBS-Overlay/releases/);
<<<<<<< Updated upstream
the published release is **v1.0.0**. The console names the build you are running and tells you
=======
the published release is **v1.1.0**. The console names the build you are running and tells you
>>>>>>> Stashed changes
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
npm test          # the suite — no network, no MariaDB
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
the limits the server sends the page); the console shows the percentage, names the cap it judged
against, and reports a refusal rather than swallowing it.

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
either way the console still lists both addresses.

---

## The console

Four tabs across the top: **Overlay** is the wall (its editor, the panel list, the coverage cap,
the OBS links), **Settings** changes how the overlay behaves — the launch choice, the mock replay,
the on-foot switch, the ship model, the stick and control-panel-button cards, the wall's colours —
**Connections & logs** is what the page reads, and **Dashboard** is one chronological
list of the game's own records — accepted contracts, started missions, objectives, phases,
completions and rewards, a ship destroyed and why, a player's respawn scheduled and performed —
oldest first. Cards
stack one per row and expand to fit their own text, so the page scrolls
instead of a card hiding a list. The Layout map and the panel list share a row, because choosing a
panel by name and placing it by cell is one gesture: pressing a row on the list lights the box it
owns on the map, and the `remove` word beside it takes the panel off the wall.

Every address that carries a token is printed blurred wherever the page shows it — the OBS links,
the two launch addresses, the saved walls. A field beside each blurred line holds the real
address: press it and the address goes to the clipboard, and the page says so with the
character count but never prints the characters themselves. The point is the stream: a viewer
who catches the console on screen cannot read an address off it. What stays sharp are the words
naming each line, so the player still knows which blurred row is which. The browser's own
address bar is the one address this cannot blur, so do not leave the console open in a
broadcast frame.

Two gestures belong to a card, and where you press decides which one you made: the title bar moves
it (dropping it beside another card puts the two side by side), and pressing within 9 px of a
card's left, right or bottom edge resizes it, the width following your pointer. A row wider than
the page is the point of that look — the page gains a horizontal scrollbar, no card is squeezed.

The page reads the server once when it opens and never on its own: press **refresh** beside the
tabs to re-read everything. A card changes without that press only when you act on it. Expanding a
collapsed card puts it back where you left it, not at the top.

The sticks are re-assignable per role, because a device's raw axis numbers are not the game's roles.
The reader page prints the mapping it is using, and its own address is the control: `?map=rotY=5,throttle=b6`
moves roles, `?stick=4,5` draws a stick on any two axes, and a device number in front —
`throttle=2/5`, `2/b4` — reaches the second controller. The console's **Stick inputs** card holds
one small box per control, taking exactly those words, and prints worked examples
(`throttle · 2/7+end`, `dpadUp · b12`) so a mapping can be copied rather than guessed. The same
card carries the **HOTAS size** slider, 100 % to 200 % in steps of 5: the wall's `sticks` panel is
drawn at `2 × cell × scale` and the layout reserves the smallest square of cells that fits it
(100 % → 2×2, up to 150 % → 3×3, above 150 % → 4×4). A scale change resizes every `sticks` slot
atomically at its current top-left through the same validation, collision and coverage checks as
any other edit — if a slot has no room the change is refused whole, nothing moves, and the card
names what blocked it. The scale travels in the layout document (omitted at 100 %) and with
saved walls; `/hotas` itself is unchanged.

The **Layout slot limit** row bounds how big a wall may be, and the save-as box keeps named walls
in `data/layouts/<name>.json` with a copy-ready `…&layout=<name>` URL that pins the browser source
to that wall whatever the console edits next.

---

## Optional features

- **Mock replay** (Settings) — plays the scripted flights in `test/fixtures` through the wall, the
  console and the DB exactly as a real flight would, for checking the look without flying. It
  resumes where it stopped, and says plainly which capture is playing.
- **On foot** (Settings) — one switch leaves ship-only panels (flight, shields, hull, power,
  weapons, annunciators) off the wall while the player is on foot; suit, helmet and browser panels
  stay. Off by default, and boarding a ship brings everything back.
- **Wall colours** (Settings) — every colour the wall paints, each row prefilled with what it uses
  now: type a hex or an `rgb`/`rgba` value, or arm a row and pick a swatch from the 256-colour
  grid. There is no `.env` key for a colour; the stock palette is `src/theme.ts`.
- **Game log** (Connections & logs) — the game's own `game.log` is the only record of hull and
  suit damage, and it is what marks the two holograms. Point the card's field at your game library
  (`Q:\games\StarCitizen`) or its live branch (`…\LIVE`); the app descends to the branch the disk
  actually spells and reads `Logs\game.log`. On Windows the library is found from the game's own
  registry entry, but only on the machine the game runs on.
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
  damage — and contracts, their rewards and named objectives stay in the database once that is
  switched on.
- **Ship models** (Settings) — a crease-edge wireframe of your hull, built from a FleetYards mesh
  you fetch with `npm run models:fetch -- <class>` and `npm run models:import`. No match means a
  blank panel and the reason, never an invented shape.
- **MariaDB** (Connections & logs) — optional session stats. `npm run db-init` generates the
  password and prints the `.env` lines; the app only writes rows, never creates tables, and the
  column block in `deploy/db-init.sql` is generated from the field catalogue. Retention is 90
  days, enforced by `npm run db-prune -- --dry-run 90`. The `--` is how npm hands a flag to the
  script instead of to npm.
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
  `@grpc/proto-loader` read the game's protobuf, `mysql2` is the MariaDB client, and `draco3dgltf`
  (Apache-2.0) and `meshoptimizer` (MIT) decode compressed hull meshes in the import script only.
- **Ship geometry** comes from [FleetYards](https://fleetyards.net), a third-party site whose terms
  of use are an open question — read them before fetching, and never while you are in game. The
  repo ships no geometry from it; it stays on your machine under gitignored `data/`.
- **This project's own code** is MIT-licensed (see [`LICENSES.md`](LICENSES.md)), which also records
  what deliberately is *not* here: no CIG artwork, icons or model data.

### Shamelessly AI created. zero tokens used. eat the rich.
