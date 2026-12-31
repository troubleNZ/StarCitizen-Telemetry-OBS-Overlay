# Decisions the player needs to know

The full contract is `PLAN.md` (kept outside the repo). This file records the parts of it that
change what a player sees or does, plus the places where live data disagreed with the plan.

---

## Licensing and what may not be copied

- CIG's `.proto` files and `fields.toml` are **vendored unchanged** under `vendor/`, with CIG's
  dev-tooling terms attached. They are byte-identical to upstream: sha256 verified against the
  downloaded copies. Nothing here claims a change to them, and `LICENSES.md` says so plainly.
- **Never vendor CIG's art, icons, ship geometry, or anything under an `assets/` tree.** The ship
  panel is a wireframe derived from a mesh, and the fonts are OFL (Rajdhani and JetBrains Mono,
  self-hosted woff2 in `public/assets/fonts/` with the OFL text beside them). No CDN, no remote
  font, no remote script: the browser source works with the network off.
- The Draco decoder is the official WASM build, pulled in **only** when a `.glb` declares
  `KHR_DRACO_MESH_COMPRESSION`. Our own GLB parser reads the rest. `gltf-pipeline` and
  `draco3dgltf` are `devDependencies` only — they exist to make the test fixture, never at
  runtime.
- The plan named `mysql-alias` and `draco34` as npm packages. **Neither exists** (the registry
  404s both), and Node 26 has no `node:mysql`. The MariaDB client here is `mysql2` (MIT). That
  substitution is recorded rather than hidden.

## The cross-device hop is opt-in

The shipped default is one machine (`BRIDGE_MODE=local`): the game and this app share it, nothing
leaves it, and nothing is asked at boot. The hop is only a question when the player moves to the
two-PC shape — reading the game's telemetry is permitted, sending it to another machine is not
something the dev-tooling terms address, so `BRIDGE_MODE=split` requires the consent record before
its first push (the exact question is `src/consent.ts`'s `CONSENT_QUESTION`, quoted in the README).
For the player:

- Under the shipped default nothing crosses, so consent never applies and no prompt exists. The
  **First run** card says `not agreed` and `nothing leaves the game PC`, which is the truth.
- Under `BRIDGE_MODE=split`, until the record exists the bridge logs "Not enabled — nothing is
  leaving the game PC" and pushes nothing; there is no silent default and no way to get one. The
  console's read-only **First run** card names the blocked hop and the address it would go to,
  but offers no button: the choice is recorded only by `npm run consent-reset` (answer `y`),
  which writes `data/consent.json` — at `0600` on POSIX, and under the user data folder on
  Windows, where the permission model is not POSIX mode bits — the same record the app reads.
- Changing `BRIDGE_TARGET_URL` after the agreement does not silently re-ask. The bridge still
  pushes under the old record but warns at boot, naming both addresses ("the consent was made
  against …") and saying the record must be re-made with `npm run consent-reset`; a silent
  re-prompt on every address change is worse UX than an explicit reset.

## Gaps in the data (§13)

- **`helmet`** — the on-foot HUD has no helmet-integrity field. The panel is synthesised from
  vitals and marked as derived, so the console can say which panels are the SDK's and which are
  ours. The other three synthesised panels (`ship_model`, `sticks`, `buttons`) carry a `derive`
  kind too — `ship_model`'s reads the real class fields to decide what to draw, and reports the
  actual model it drew, by the `.glb` capture it came from, drawing nothing when nothing was
  fetched (below).
- **Ship model** — telemetry gives a class name, not a mesh. Hence the FleetYards import and the
  crease-edge extractor. What the panel says is decided below, in "The ship panel never lies",
  because the old generic fallback hull was a lie in every case where it was drawn.
- **`pwr_all` is a real catalogue field** (`Bool`, `access = { Toggle = "v_power_toggle" }`).
  There is no synthesised power panel; the nine `VehiclePowerState` booleans behind it are read
  as "all on".
- **`BRIDGE_TARGET_URL` is a fact, not a guess.** A malformed address is a boot error
  (`bridge: <url> is not an http:// or https:// address`), not a silent fallback.

## Where live data disagreed with the plan

These are recorded so nobody re-derives them:

- **`scIdentifier` is not literally telemetry's `veh_class`.** Telemetry says `ORIG_325A`;
  FleetYards' `scIdentifier` values are slugs like `orig_325a`, and its `inGame` flag is a
  boolean rather than a class name. The case-insensitive key match holds; the identity claim
  only holds up to case and maker code.
- **A real hologram capture is not clean geometry.** The 325A's body mesh has 221,840 faces, of
  which 7,875 are zero-area. The extractor skips them; without that skip the wireframe is
  covered in dots.
- **The 720-segment budget is hit, not approached.** The 325A lands exactly at 720 segments, so
  the thinning step is doing real work on real hulls rather than being a safety margin.

## MariaDB (§14)

- One writer, on this machine. The bridge never touches MariaDB.
- The promoted-column list is **generated from `fields.toml`** and pinned at `sc-5.0.4`:
  `scripts/db-columns.ts` writes `deploy/db-init.sql`, and `--check` refuses drift. Adding a
  field to the catalogue does not silently change the DB.
- Retention is 90 days, enforced by `scripts/db-prune.ts` (explicit, `--dry-run` available).
  MariaDB does not prune on its own.
- **The connection is unencrypted.** MariaDB listens `0.0.0.0:3306` on this machine. The
  mitigation is grants: the app's user has permission on this table only, and `DB_HOST` should
  be `127.0.0.1`. Anyone who changes that to a public address has to solve the encryption
  problem before shipping rows.
- `deploy/db-init.sql` holds `__DB_PASSWORD__`, never a password. `scripts/db-init.sh`
  substitutes a generated one and prints the `.env` lines to paste once.

## Things the console shows that are easy to misread

- **Coverage is a percentage of the frame**, capped at 10 % by default — the default L is 9.92 %,
  deliberately close to the cap, so a bigger `CELL` or one more panel can be refused. The cap is
  configurable two ways and they are the same number: `COVERAGE_CAP` in `.env` seeds it at boot,
  and the **Coverage** card's native slider moves it at run time (whole percent, `10`…`50`; the
  boot reader refuses to start and the route refuses a change outside that range, and the bounds
  travel from the server so the page does not hard-code them). One percent is 20,736 px² — at
  `CELL=70` that is about four cells a percent buys, so 10 % ≈ 42 cells, the shipped L. What the cap limits is the **area** the wall may
  paint; with an explicit slot limit the slot count judges instead (see "Walls you size and walls
  you keep"). Moving the slider moves only the limit — it never changes the wall you are looking at
  — and the card shows the cap beside the painted figure so you can see which one the wall measured
  itself against. `COVERAGE_CAP` documented in `.env.example`, and the card's own control explains
  the default and the arithmetic. Either way the refusal is shown, not swallowed.
- **`CELL` is clamped to 50…120 px** (`CELL_MIN`/`CELL_MAX` in `src/layout.ts`; `readInt` in
  `src/config.ts` refuses an out-of-range `.env` value at boot). Outside that, `src/layout.ts`
  throws rather than drawing a
  wall nobody can read.
- **The pitch between panels is derived and subtle.** Two adjacent 70 px cells read as one block;
  the gutter is 1 px. That is what makes the wall look continuous, and it is why the console's map
  keeps the wall's own aspect ratio.
- **The hull bbox is in metres, the panel is in pixels.** `projectHull` fits the bbox to the panel
  each frame; the numbers in a hull JSON (`bbox: [[-8.03, -1.34, -13.06], …]`) are metres and
  mean nothing to OBS.

---

## Walls you size and walls you keep

- **There is no separate preset list.** The presets live on the layout card itself, as clickable
  shapes; the one the wall is using is marked on its shape, not echoed in a list beside it. A
  list beside the shapes could disagree with the shapes, and when it did, the player trusted the
  wrong half.
- **A wall is accepted against one limit at a time.** With the slot limit set to `auto` (default),
  that limit is the built-in preset's own slot count and the area cap decides. Set an explicit
  number in the console's **Layout slot limit** row and slot count becomes the judge: a wall under
  the limit is accepted even if it is over the area cap — the console says so in the same
  message, with both numbers, because an over-area wall you did not ask about is still a wall you
  might regret. A preset the limit cannot hold is **refused with the reason**, never silently
  truncated.
- **Named walls live in `data/layouts/<name>.json`** (gitignored, `0600` under a `0700`
  directory), written by the console's save-as box when you name the look you have. Names are
  validated where they become paths.
- **Every named wall has its own overlay URL** — `…/overlay?token=…&layout=<name>` — printed
  ready to copy in the console. That URL pins the browser source to that wall: it keeps painting
  the saved one while the console edits something else. A pinned name the page cannot find
  paints the active wall and says `LAYOUT ERROR` in its corner state rather than going blank,
  because a blank browser source in OBS reads as "the game stopped talking to me", not "that
  wall was never saved".

---

## The stick reader (`/hotas`)

- **Raw stick axes are not in the telemetry stream** — the game has consumed them by the time a
  frame arrives (see the gaps in §13). So this page reads the controllers the *browser* sees,
  through the Gamepad API. It needs nothing from the server and is deliberately not an OBS
  source: a browser source has no controller in reach of it.
- **It shows what the API reports, not what it assumes**: one card per connected device, a
  dual-axis stick panel per pair the role table says is a stick (by default axes 0–1 and 2–3),
  one labelled strip per axis, a grid of the buttons with the pressed ones lit, and the hat drawn
  as a cross. Joyviz's shapes — dead-zone ring and all — in this project's palette; the dead zone
  is 0.08 and a stick inside it parks at centre.
- **`?demo=1` animates a synthetic controller** and its card says so; there is no unlabeled demo
  state that could pass for a real device. With no device, the page says the Gamepad API is
  quiet and tells you pressing any button once wakes it — that is how the browser works, and
  hiding it would read as a broken page.

## The stick panel on the wall, and the console's embed of the reader

- **The wall can carry a `sticks` panel** (2×2, in the picker under the new **Player** group).
  It is the only panel whose source is not the telemetry stream: the overlay page polls the
  browser's Gamepad API when it paints it, and the server deliberately hands the cell an empty
  reading with no unit.
- **With no device the wall cell renders nothing at all** — not a dash, not a demo, not an
  error. A browser source in OBS has no controller in reach of it most of the time, and a silent
  cell is honest; a synthetic one would be a lie you could mistake for your own hands. The
  console never lists it as a dead panel either, because nothing in the stream is missing.
- **The console frames the reader instead of drawing its own copy.** One implementation, one
  truth: the card is an `<iframe>` of `/hotas?demo=1&embed=1` from the same origin. `embed=1`
  switches the page to a compact look (no header, no axis strips, 120 px sticks, 20 px chips)
  and only `/hotas` allows same-origin framing — every other page still refuses to be framed.
- **In the console the fallback is the demo, on the wall it is silence** — the deliberate split.
  The card shows a real device when this browser has one, and if it doesn't it auto-applies the
  synthetic controller with a message telling you that a controller connected after the page
  loaded is invisible until you press **refresh**, which rebuilds the card and lets the real
  device take it. The wall keeps the silent rule because its audience is OBS, where a demo
  would be a lie.

---

## The sticks are yours to re-assign

- **A device's raw axis numbers are not the game's roles.** The default table (left stick 0/1,
  right stick 2/3, rudder/rotations 4/5/6, throttle 7, hat as buttons 12–15) is a starting point
  for the common gamepad — never an answer about your hardware. Every role can point anywhere:
  a HOTAS throttle reported at index 1, a hat that is really two axes, a twist stick nobody
  mapped at all.
- **One table, three pages.** `/hotas`, the wall's own stick panel, and the console's embedded
  card all read the same role table, so none of them can disagree about what index 6 means. The
  table lives in the shipped pages (`public/shared/axis-map.js`); its parsing is proven through
  the pages, not through a test file — a Node test cannot import a browser table.
- **The address is the control.** Add to the page's URL: `?axes=` takes one number per role in
  the printed order (`-` keeps a default), `?map=rotY=5,throttle=b6` names the ones you want to
  move (`b` points a role at a button index), and `?stick=4,5` draws a stick on any two axes.
  The page prints the mapping it is using, marks what you set beside the defaults it kept, and
  labels every axis strip with the roles that answer to that index — after a move, two roles can
  share one index, and the strip says both.
- **The console keeps it declarative:** the per-control boxes described below, whose values it
  puts into the framed reader's URL and into the wall's own links. Typing nothing keeps the
  defaults; nothing is remembered behind your back. The positional `?axes=` line belongs to the
  pages' addresses only — the console spells every control by name, so one form cannot drift
  from the other.
- **The syntax is shown with worked examples, not a manual.** The console's **Stick inputs**
  card and the `/hotas` mapping block both print the words and what a box turns into:
  `throttle · 2/7+end → throttle → 2/axis 7 reads from one end (set by you)`,
  `rotZ · 2/0+rev`, `dpadUp · b12`, `LS-Y · +rev`, plus `4,5` and `2/6,2/7` for a stick pair
  the role table does not know. The examples use the same parser the pages run, so a copied
  line is a valid input rather than a sketch.

## Reversed axes and where an axis's zero sits

- **Any role can read reversed:** `?map=rotY=5+rev` (join modifiers with `+`) or
  `?invert=rotY,LS-Y` names them by role. A pair with no index (`LS-Y=+rev`) keeps its default
  index and only turns around.
- **`+mid` and `+end` say where an axis's zero sits** — halfway or at one end — and the strips
  and stick cards draw from that end. This is a display truth: the browser's Gamepad API always
  answers `−1…1`, so a throttle whose real zero is at its end still reads from the middle of
  the numbers, and only what is drawn changes. By default the throttle reads from one end,
  everything else from the middle.

## The control-panel buttons, in the player's words

- **One button per wall cell, one word per button.** The picker's `buttons` panel is 1×1 and
  answers the *next* name in the player's list, in the order typed — the wall's grid order is
  the truth, and nothing guesses which button a word belongs to. A word lights in the theme's
  accent when its button is pressed; a button that is not pressed, or not on the device, stays
  dark, which is the honest answer.
- **The list is typed in the console's control-panel card, one per line:**
  `b5=fire`, `12=landing gear`, or a role name (`dpadUp=cart` — a hat that answers an axis is
  pressed on that axis, through the current mapping). A grip word after a `+`
  (`b5=fire+left stick`) only groups the list in that card; the wall ignores it and keeps the
  typed order.
- **The card answers about what you typed, not about a server payload** — your own keystrokes
  repaint it. A word longer than twelve letters keeps its first twelve and the line says so
  (the panel is one cell wide); a grip word nothing recognises says the grip stayed `other`
  rather than inventing a handle; a line that names no button is refused with the reason, not
  dropped quietly.
- **The names travel in the wall's address** (`&buttons=`), the same list the reader page and
  the copied browser source carry — typing new words rebuilds the copied link, so one OBS source
  cannot feed the wall a list the card no longer shows. With no device the wall paints no cells
  at all: no dark words, no demo.

## Every controller the browser sees, not just the first

- **A device is a thing the words can name.** In a mapping, `throttle=2/5` or `dpadUp=2/b4`
  means the **second** card's axis 5 or button 4 — the device number is the card's title, so
  the number in "the axis under my thumb is on the second controller" is the number the page
  accepts. A number with no card in front stays on the first device, which is all a
  one-controller player ever types.
- **`/hotas` answers every detected device**: one card each, titled `Controller N` with the
  browser slot beside it, and the mapping block prints the device for every control, moved or
  default, so the cards and the table cannot be counted differently.
- **The wall draws sticks for every device it can see**, not just the one the defaults know.
  Each is captioned in readback words — `axis 2 · x0 y1` is the second device's axes 0 and 1 —
  and when the stick's halves belong to two different devices the caption says which one answers
  the vertical (`· y on 2`). Caption and role line are fitted to their own share of the cell:
  they shrink before they are cut, and a truncated line ends with `…` rather than painting over
  the neighbour stick.
- **Any two axes can be asked for as a stick** — `?stick=4,5+1/6,2/7`, device numbers as the
  cards title them — which is how a throttle becomes a stick's vertical and a hat the driver
  reports as two axes finally gets a shape. A device nobody has mapped still gets its axes two
  at a time, captioned the same way, until the words say otherwise.

## The console's controller picker

- **The card lists what this browser reports, read-only**: every device with its axis and
  button counts and the name the API gave it, then one line per axis labelled with the control
  that moves it — `unmapped` when the defaults do not know it. That is the page where
  "which number is my throttle" can be answered, next to the card that changes it.
- **Re-pointing is one small box per control**, each holding exactly the words the address
  takes — `2/5`, `b4`, `+rev`, `+end` — and an empty box or `-` keeps that control's default.
  The card repaints on your own keystrokes, and nothing is remembered between loads.
- **One mapping, four places**: the read-only axis list, the framed reader's address, the
  summary of what you moved — both the controls and any stick you named by hand — and the
  copied browser source are all built from the same typed
  boxes, so the copied OBS link cannot carry a mapping the card above has stopped showing.


## The mock replay is a switch, not a boot option

- **`.env`'s `MOCK_TELEMETRY` is a boot default, not a commitment.** `false` starts the app on
  the game; the console's **Mock replay** card turns the scripted flight on or off while the app
  runs, because watching the wall without flying is something a player does mid-session, and
  restarting the app is something that makes OBS blink.
- **On means the capture files are the source, and the card says so.** The card names which
  capture is playing and states plainly that every reading — wall, console, DB rows alike — comes
  from `test/fixtures`, replayed in order. A mock run is a way to look at the wall before flying;
  its rows are not a flight record, and the card will not let you read them as one.
- **Re-running the switch resumes, it does not rewind.** Turning it off stops the feed; turning it
  on again continues from the frame it stopped at. A player who stopped the replay to look at
  something and started it again gets the flight where it left off, not the same minute twice.
- **When a local bridge is connected at the same time, the card says so.** The conflict is stated
  in the card's own note rather than hidden — with the mock on, the frames the wall sees are the
  capture files' regardless.

---

## The corner chip is a mock reading

- **The box in the bottom-right corner is shown for the mock replay, not on live telemetry.** Its
  `SHIP`/`FOOT` mode and worst panel state (`NORMAL`, `WARNING`, …) are useful while looking at
  the scripted flight; on the game's live telemetry the wall is meant to be clean, so the corner
  stays hidden instead of sitting over the scene as `FOOT` / `NORMAL`.
- **Two facts still show there.** A layout error is the player's to see, and a socket that has
  died keeps the corner so the stale wall can say so. Turning the mock on or off changes the
  corner with the first frame after the switch, without a page reload.

---

## On foot: ship panels can leave the wall

- **The Settings tab's On foot card is one switch, off by default.** Turning **hide ship panels on
  foot** on leaves out panels whose telemetry fields are only meaningful in a ship — the vehicle,
  weapon and turret groups: flight, shields, hull, power, weapons and annunciators — whenever the
  frame says the player is on foot. Suit vitals, the helmet, the on-foot figure and browser
  panels stay.
- **The layout is not edited.** The hidden panels keep their slots and cells, so boarding a ship
  brings every panel back automatically, and turning the switch off brings them back on foot too.
  The card says whether the switch is on and whether the current frame is being hidden.
- **The switch is runtime state like the mock.** `PUT /api/on-foot` takes `{"hideShip": true}` or
  `{"hideShip": false}` and answers `{ok, hideShip, note}`; anything else is refused with the
  reason. The status payload reports `onFoot.hideShip`, and the card and the wall read the same
  value.

---

## The ship panel never lies

- **There is no generic hull any more.** Drawing a slab-built hull under a real class name
  claimed "this is what that ship looks like" when all it claimed was "I don't know". So
  `hullFor` answers `null` when the cache has nothing for the class the game sent: the panel
  draws nothing, and the card says why — "no model was ever fetched", or the class it asked for
  when the cache holds other ships. The blank panel is the honest state.
- **When a model is drawn, it is named.** The card shows the actual model in use by the
  `.glb` it came from (`ORIG_325A · 720 edges — from data/models/glb/orig-325a.glb`), because
  `data/models/` records the capture path beside every edge list. Two facts have to line up for
  that name to appear: the game's stream has to have said this class, and the edge list has to
  sit in `data/models/` under it. `scripts/model-check.ts` is the player-run check that says
  which of the two failed, against a real capture — a mock can never stand in for either claim.
- **A real FleetYards mesh may be Meshopt-compressed** (`KHR_MESH_COMPRESSION`, quantised
  positions); `src/glb.ts` decodes it with the MIT `meshoptimizer` WASM, pulled in lazily and
  never at runtime, like Draco. The Drake Clipper (class `DRAK_CLIPPER`, `drak-clipper.glb`)
  exercises exactly that path; `scripts/fixtures-recast.ts` rewrites a capture's `veh_class`/
  `veh_name` in place so a player can point the wall at a ship they own without waiting for a
  new capture. Neither script is run from this machine — the capture recast belongs to the game
  PC.
- **On foot, the figure is the pilot, not a ship.** The stream's on-foot frame is a person, and
  drawing a hull for it would be another lie; `PILOT_CLASS` routes that mode to the game's own
  pilot hologram imported through the same pipeline (`data/models/PILOT.json`). The wall's
  `source` is reported as `figure` rather than `model` exactly there, so the card says which
  drawing is whose.
- **Damage is one marked band over the hull you can see, not a second model.** What marks it is
  the game's own log — a line that reported the ship hurt marks the ship, one that reported the
  suit injured marks the figure — and `projectHull` appends one pass of exactly those segments,
  which the wall paints heavier in the same red the lamps and shield arcs already mean "bad".
  A mark is never inferred from telemetry's damage readings: subsystems reporting damage is not
  a record of what was hurt, so a log that says nothing draws no band. A power group off still
  dims its edges above; that is a state, not a mark. Two overlapping wireframes would read as
  double-vision, not as damage.

## The cards are yours to arrange

- **The cards are one vertical stack, and each card expands to fit its own text.** There is
  no side-by-side grid and no fixed reading window: a short card no longer sits beside a long
  one with empty space under it, and a long card shows all of its rows and lets the page scroll
  rather than hiding them behind an inner vertical scrollbar. A line wider than a card standing
  alone still makes that **card** scroll sideways, so a single card never widens the page.
- **Every card has a grip in its title bar and a button beside it.** Dragging the grip moves
  that card to wherever the pointer is over another card: the top half puts it above that card
  and the bottom half puts it below it, and a mostly-sideeways drag puts it **beside** it —
  either way with the landing edge drawn on the target, and the move is committed on release so
  the target cannot jump away under the pointer. Pressing the button dismisses it. Both controls
  live in the bar rather than under it on purpose: a dismissed card is the bar and nothing else,
  so the control that brings a card back cannot be hidden with the body it belongs to.
- **Cards dropped beside each other are read as a row** — side by side at one top, sharing the
  row's room so each one takes its own text and a long line is read across it rather than
  behind that card's own thumb. A row is the player's look, never the reading order: the page
  still reads the cards in one order, and a row only draws them side by side. When a third
  card cannot fit at a readable width, the row runs past the page's border and the **page**
  grows its own horizontal bar under the row; the cards are never squeezed until their text is
  unreadable. On a narrow window a row stacks back into one column.
- **A card's border is a grab for its width.** Pressing within a hand's width of a card's
  left, right or bottom edge and dragging takes that card's width; it is clamped to a
  readable range and stays page-local, never sent anywhere, and a card you sized is still
  sized after a refresh. Inside a row your width wins over the row's own share.
- **A dismissed card shrinks to its title bar** — the grip and the expand button are still in
  it — **and sorts below every card still showing**. Expanding a card opens it **where you left
  it**, not at the top: the card you are looking at stays where you were reading it, and
  moving it is the grip's own gesture. This is the reading order of this page only, never
  sent to the server, and a card rebuilt by a refresh keeps its place because the box itself
  is moved, never copied.
- **The long logs start dismissed** (trends, sessions, events): a player opening the console
  wants the wall, not a chart to scroll past it. One press opens any card, and nothing is
  hidden that the console cannot show.
- **No entry has its own scrollbar — the card carries it.** A picker row, value or list item
  longer than a card keeps its whole length and makes the **card** scroll sideways: one thumb
  across the bottom of the card, not a sliver under every row. The list box is as wide as its
  widest line, which is what lets the card be the scroller. A card whose content fits never
  grows and shows no thumb. Vertically, the board expands and the page scrolls. The old
  `text-overflow: ellipsis` was cutting IP addresses and slot counts off the ends of lines the
  player had to read, so those rules were replaced, not restyled. The one `overflow: hidden`
  that remains is the editor map's, which is geometry clipping — a cell painted off-grid —
  not text.
- **The Layout map and the panel list are the one pair that shares a row**, because they are two
  halves of one drag surface — see [The map and the panel list are one surface](#the-map-and-the-panel-list-are-one-surface).
  Every other card keeps the single-column reading order, and on a narrow window even that pair
  stacks back into one column.

## The cards come in four groups

- **Four tabs across the top: Overlay, Settings, Connections & logs, Dashboard.** The first is the
  wall — its editor, the panel list, the coverage cap, the OBS links. The second changes how the
  overlay behaves — the launch choice, the mock replay, the on-foot switch, the ship model, the
  stick and control-panel-button cards, the wall's colours, the game PC. The
  third is what the page reads — the bridge, the clock, consent, the DB stats, trends, sessions.
  The fourth, **Dashboard**, is one chronological list of what the game says it did and what its
  own log recorded. Which group is on the page is the only difference between the tabs; no card is
  hidden because the page cannot show it.
- **A tab switch changes nothing else.** A card you had dismissed stays dismissed, the order of
  cards inside a group stays as you left it, and a field you had typed keeps its value and
  still rebuilds the card that quotes it in another group. Coming back to a tab finds it
  exactly as you left it.
- **A card's grip moves it within the group you are reading** — a grip cannot reach a card on
  another tab, so the tabs are the page's division and the order inside one is yours. Dropping
  on the upper half of the card under the pointer puts the dragged card above it; dropping on
  the lower half puts it below it.
- **Nothing about the groups is sent to the server.** They exist so a player looking at the wall
  does not scroll past a dozen cards to reach the editor; the division is a reading aid, not a
  claim about the data.

## The wall's colours are yours

- **Every colour the wall paints can be re-chosen from the console while the app is running** —
  the card lists the fourteen the stylesheet draws (the panel's background tint and edge, a
  button chip's edge, the measurements, the panel labels, the dark text, the text glow and the
  seven state accents), each with a box painted in that colour beside its name. The field under a
  box arrives **prefilled with what the wall uses now**, so "make the amber warmer" is an edit of
  a value the player can read, not a re-type from memory. Typing a hex code, an `rgb(…)` or an
  `rgba(…)` and stopping is what sends it; the card never parses a colour itself, so the value it
  prints is the value the wall paints.
- **A hex keeps the see-through a colour already had, and `rgba(…)` is how you change it.** The
  ask's "the background tint" and the ask's "the alpha" are one field that way, and re-colouring
  never silently turns a translucent panel opaque.
- **The 256-swatch grid is the no-typing half of the same ask**: press the colour box or the field
  beside a name to arm that row, then a swatch. Only one box is armed at a time, the line under
  the grid names the armed colour, and a swatch pressed before anything is armed says so there
  rather than doing nothing. A swatch sets the colour, not the alpha — the card says so rather
  than quietly flattening a panel — and the chosen colour then shows in that row's field.
- **The shipped colours are the stock**, and the card says which rows differ from them and puts a
  "back to stock" button under them; its own state line says whether the wall is painted in
  shipped colours or in ones you set. Nothing is guessed about "stock" — the card reads it from
  the same table the wall paints.
- **Only the colours the wall actually draws are offered**, and the two the sheet referenced but
  never gave a value — a button chip's border and the glow behind pressed text — are now owned,
  so the look they were written for exists rather than painting nothing. What belongs to the
  shape rather than to a colour (an accent border at 30 % of its accent, a glow at half its text)
  stays in the stylesheet, which is why re-colouring an accent moves its border and its glow
  together.

## The map and the panel list are one surface

- **The Layout card's map and the Panels card's list share a row on the Overlay tab**, because
  they are the two halves of one gesture: a panel is chosen by name in the list and placed by cell
  on the map. The list is split the same way the wall is — **Available** on one side, **Used** on
  the other — and on a narrow window the two cards stack back into one column with nothing else
  changed. A card grip still sees each card by its own box.
- **A Used row and the boxes it owns on the map are the same panel**: pressing the row lights
  both, so the two halves cannot disagree about which square a name refers to. One panel is
  paired at a time, and the pairing is a look — nothing about it is sent to the server, and the
  only documents that travel are the ones the editor has always sent. Pressing a panel that is
  already on the wall pairs it whether the press was on its row or on its box, and a second press
  of the same panel turns the pairing off rather than re-lighting it.
- **A `remove` word appears beside a paired row** — the same removal the player would get by
  dragging the row back to Available, reached by a press instead of a drag, with undo putting it
  back. It appears only beside a paired row, because a panel that is not on the wall has nothing
  to remove.
- **The drags are unchanged.** Pull an Available row onto the map, grab a box already on the wall
  to move it, release a placed panel off the map or drag a Used row to Available to remove it.
  A drag started on a Used row leaves that row paired, so the player can watch the box that is
  about to be moved.
- **While a drag is held, a pale ghost of the panel rides the cursor**, so a release that happens
  between the columns can be seen before it is made. The ghost takes no hit test and no part of
  any card's box, so it never answers for what is under the pointer.

## The game's own log (`game.log`)

- **The log is the only source for what the game said it did.** Its notices come through with
  their times and tags verbatim, and the lines that report damage to the ship or to the suit are
  quoted as the game wrote them, newest last — they are the marks on the holograms, and they are
  never invented from telemetry readings. A session whose log says nothing about damage shows no
  marks, and the card says so rather than filling one in.
- **Auto-detection is Windows only, and only the game's own registry entry** — the child whose
  `MatchedExeFullPath` names `StarCitizen.exe`, install root three levels up, the same rule
  SC-VRse uses. Anywhere else nothing is guessed: the folder is either `GAME_LOG_ROOT` or the
  console's live-folder field, asked for in the game's own wording (`Select the 'Star Citizen'
  folder containing 'Live'`). A folder is accepted only when the game has actually written into
  it; a refusal comes back with the reason.
- **The field is live, and clearing is honest.** Clearing ends the reading — marks from a folder
  that is no longer open are not carried over — and naming another folder starts a fresh one,
  read from its start. What the wall marks follows the file that is open now.
- **The registry knows the library, not the log.** Its install root is where the game was
  installed, while `game.log` sits in a `Logs\` folder inside the *live branch* under it, which
  the launcher renames per patch. A named path is therefore descended by listing what is on the
  disk, never by assuming a name: the field takes the live folder itself (`Q:\games\StarCitizen\LIVE`)
  or the library root above it (`Q:\games\StarCitizen`), and both work. Branches are matched only
  as the game spells them — `live` and `legacy`, case-insensitive — so a `PTU` branch or any other
  guess is never invented; the live-branch folders that *were* found are named in the card, with
  a button per folder, so a player can point at one. Auto-detection also needs the app opened at
  `127.0.0.1`: any other address is not the game's own machine, and the registry there knows
  nothing about the install, which is what the card says instead of guessing.

## The mission records (Dashboard)

- **The Dashboard is one chronological list, oldest first, of two sources — and every row says
  which one it came from.** The game's own `game.log` records (contracts accepted, missions
  started and ended, objectives created and completed, zone and channel notices) and the
  timestamped marks the telemetry stream carries. They interleave by time, so the wall and the
  log tell one story rather than two.
- **A row is time, source, and what happened** — in one vocabulary the reader and the page
  share, so a record cannot be called one thing by the reader and another by the card. The game's
  own words are printed only where the log line actually had any, and a line with no time is
  drawn as `no time`, never as an epoch date. `docs/event-feed.md` records which shapes were seen
  in a real log, and a tag the reader has not seen is never folded into a vague notice.
- **Destroyed ships and respawns are rows because a real log wrote them.** The only shapes added
  to this list since are the three a census of **18 real logs** proved the game writes and the
  sample never did: a ship destroyed (`<Vehicle Destroyed>`, with the game's own reason and, when
  it named one, its own `killer '…'`), a respawn scheduled (`CRespawnScheduler::ScheduleRespawn`,
  which names the player and a reason) and a respawn performed (`CRespawnExecutor::PerformRespawn`).
  Nothing else from that census became a row — the state machine beside a respawn names no player,
  `ReviveAllPlayers` only ever says a game is starting, and an `<Inventory Token Flow>` naming a
  Medical compartment is a player taking an item out of a ship, not an injury.
- **A player's death is never claimed, because the game never wrote one.** No log has a "player
  died" line: what a death looks like is the consequence — the schedule and its performance. Those
  rows are named `respawn scheduled` and `respawn done` for exactly that reason, so a player cannot
  read a certificate of death off a row the game did not write. A player who logged out, was
  revived in a medbay, or respawned with no schedule at all has no row, and none is invented.
- **Kills are a credit, never a count.** The only kill truth any real log carries is the
  `killer '…'` inside a destroyed-ship row, so the card prints it inside that row and counts no
  kills; there is no scoreboard to read. The card's claim rows say what it counted: `Ships
  destroyed` counts destroyed-ship rows, `Respawns performed` counts the ones the game *performed*
  — a schedule whose performance never came is a record, not a respawn that happened.
- **Damage is not in the list.** The log's mission records say nothing about the hull or the suit,
  and a normal session against a real log honestly shows zero of them — the ship panel's marks
  come from damage lines, which are a different thing. The card says what it counted rather than
  letting a player infer a claim from an empty list.
- **The tab exists whether or not the log is on.** Without the game's log the card keeps the
  stream's own rows and names the other source as not read, so opening the tab is never an error
  a player has to work around.

## Versions and updates

- **The version check never reads `.env`.** `.env` is the one file a player keeps when they
  update — the same tokens, the same port, the same layout — so a version number there would
  carry the old number onto the new build and the check would lie. Both numbers live with the
  code instead, which is the thing that replaces them.
- **This build's version is `package.json`'s own `version` field** — npm's place for a package's
  version, and the only copy that cannot disagree with the code it ships beside. The newest
  published release is `version.txt` at the repo root, two lines whoever publishes a build edits
  (a `version =` line and an optional `url = …`; `#` comments are allowed).
- **Nothing reaches the network.** The app never writes `version.txt` and never fetches the address
  in it; the card only hands the address to the player. A missing or unreadable `version.txt` is
  not an error — the card says the check is off rather than inventing a number.
- **The Settings tab's **Update Now** card** prints both numbers, what the check decided in the
  app's own words, and the release address with a button that copies it — or says plainly that
  this build is the published one. Versions compare by their dotted parts, so `0.10.0` is newer
  than `0.9.0` and a trailing `.0` is the same version; the notice only means a genuinely newer
  release.
- **A newer published release also says so at the top of the page** — a small warning that
  fades itself rather than blinking, naming both versions and what to do. Pressing it opens the
  Settings tab and brings its **Update Now** card into view, so the warning and the card are
  one answer. The warning is only ever drawn from the app's own check: while this build is the
  published one, there is no warning on the page at all.
- **The published identity is v1.1.0 at
  [github.com/troubleNZ/StarCitizen-Telemetry-OBS-Overlay](https://github.com/troubleNZ/StarCitizen-Telemetry-OBS-Overlay)**,
  whose releases page is the address the card hands over. `package.json` and `version.txt` name
  the same `1.1.0`, so a fresh checkout honestly reports nothing to update; whoever publishes the
  next build raises both together, and the app's own test says so if they drift. The v1.1.0 tag
  names the release itself, so the number the card quotes and the number the player downloads are
  never two different things.

## Console page header

- The page calls itself **Trouble's Telemetry Overlay Control Panel** in its title and its
  heading. A console titled "Control" could be any control panel; this one belongs to whoever
  runs the wall.
- **The console is still after launch.** It reads the server once when it opens and never on a
  timer or a live socket; the **refresh** button beside the tabs re-reads everything. A refresh
  rebuilds the cards in their current order and keeps the open tab, dismissals, scroll offsets
  and typed fields. Actions that change server state (mock switch, on-foot switch, log folder,
  coverage slider) re-read what they changed themselves, so their cards still answer immediately.
- **Cards stay short.** Each card says what it does and what to type in a sentence or two, with
  the operator's own error text kept verbatim when something is refused. The **Control panel
  buttons** card lists one line per item and puts the syntax and examples in one short block;
  the **Stick inputs** card keeps the longer worked examples because setting up a HOTAS mapping
  is the one place a player needs to see the words turned into an answer.

## The app opens the pages for you

- **Starting the app sends the console and the wall to your browser.** A player who double-clicks
  a launcher has no terminal, and the two addresses the boot log printed were the first thing they
  had to copy by hand. The app asks the operating system to open them instead: `start` on Windows,
  `xdg-open` on Linux, `open` on macOS, or whatever program you name in `BROWSER_OPENER`.
- **It opens the addresses with the tokens in them.** The console and the wall are opened as the
  same URLs the card hands out — each with that page's own token from `.env` inside the address —
  so a browser that was started for the page can reach it on its own, and nothing has to be
  redirected to find itself. A token travels inside the address, never beside it, and a page with no
  token in `.env` is never opened: there is no address to ask for until the file gives the page one.
- **Which pages open is a choice, not a switch.** `OPEN_PAGES` in `.env` seeds it — `both`, the
  console only, the wall only, or none — and the **Open in browser** card on the Settings tab
  offers the same four. Because the browser was already asked for when the app started, pressing a
  choice changes what the **next** launch does; this session's pages stay as they are, and nothing
  is opened or closed by the press. The old one-line `OPEN_BROWSER` form is still read, as its
  `false` meaning none.
- **No tokens means no browser, and the reason names the keys.** If you have not set the tokens
  for the wall and the console, nothing opens and the app says which key to add to `.env` first to
  proceed — so a player who sees no browser knows what to edit before they look for a setting.

## Addresses on the page are blurred, and every one has a copy field

- **The console runs behind OBS, and a token-bearing address on screen is a token on stream.**
  Every address printed on the page is drawn blurred — you can see its shape and length, not
  read it — with the words naming it left sharp, so a row is still findable. The browser's own
  address bar is the one thing this cannot blur, and the card says so.
- **A blurred row has a copy field beside it.** Pressing it puts the real characters on the
  clipboard, so you can paste the wall's address into OBS without ever reading it on camera, and
  the line that answers names how many characters it copied rather than what they were.
- **The addresses you need at launch are a card, not terminal scrollback.** The **Open in browser**
  card sits on the Settings tab beside the switches it matches, and lists the console and the wall,
  what the app already opened, and what to do when it did not. Its links are the ones you can open
  by hand, and its four rows are the launch choices.
- **The dead-game warning stopped repeating itself.** With the game off, the bridge retried every
  few seconds and printed grpc-js's own `14 UNAVAILABLE: No connection…` each time, so a player
  between flights saw the same line over and over. The first one is a fact the terminal should
  print — in this app's words, naming the address nothing answered — and a repeat of the same
  failure is not. The console still answers the connection as `unavailable` with what to do about
  it; only the noise went away.
