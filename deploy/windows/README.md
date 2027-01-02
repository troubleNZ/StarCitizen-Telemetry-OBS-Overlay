# The game PC (Windows)

**On the shipped default this page asks for nothing.** One machine (branch A) runs the app on
the game's own PC — double-click `deploy/windows/start.cmd`, and the main README's
[Installation options](../../README.md#installation-options) gives the one `.env` it needs.
Nothing else of this project runs here, and the game's telemetry port stays on this box's own
loopback.

What this page covers is the **two-PC split branch** (the README's branch D,
`BRIDGE_MODE=split`): the only shape in which the game PC runs anything of this project besides
the app — a bridge that reads the game's telemetry port on its own loopback and POSTs JSON
snapshots to the machine running OBS. There is no web server, no overlay and **no database
client here** — one writer, one machine, and the DB password never goes to this box. The app's
own database is SQLite under `data/` by default, so Windows needs no MariaDB service either.

`deploy/sc-telemetry-overlay.service` is the systemd unit for the *other* machine.
Do not install one here; there is no systemd on Windows.

## What has to be true before the bridge runs

1. **Node ≥ 24 installed.** The bridge is plain Node (`@grpc/grpc-js` +
   `@grpc/proto-loader`, both pure JS, both Windows-clean) and CPU-only — it needs no
   GPU and no Rust toolchain. Install from <https://nodejs.org> (a `.zip` of the current
   LTS is enough) and make sure `node --version` on this box reports 24 or newer.
   `bridge.cmd` calls plain `node`, so whatever `PATH` resolves to must be that Node.
2. **The whole repo is here**, not just the entry point: the bridge loads the vendored
   schemas in `vendor/protos/` and the vendored field catalogue in
   `vendor/field-catalog/`. Its two packages are in `node_modules`, so a copied repo gets
   one `npm install` in a terminal before the first double-click — `bridge.cmd` installs
   nothing and checks nothing on purpose, so a missing package is the bridge's own boot
   saying `Cannot find module '@grpc/grpc-js'`. Copy it with LF endings (git with
   `core.autocrlf=false`, or a `.zip`) — `* text=auto eol=lf` in `.gitattributes`
   keeps a checked-out copy LF.
3. **`.env` sits next to the bridge**, in the repo root — the same directory `bridge.cmd`
   `cd`s into, because `--env-file-if-exists=.env` reads the current directory.

## What goes in this machine's `.env`

Only these. Everything else belongs to the machine running OBS:

```ini
TELEMETRY_HOST=127.0.0.1        # the game's telemetry port stays on this box's own loopback
TELEMETRY_PORT=2942
TELEMETRY_PASSPHRASE=           # the game shows it in Comms settings once telemetry is enabled
TELEMETRY_INTERVAL_MS=50
BRIDGE_MODE=split               # this branch only; the default is local, and then there is no bridge
BRIDGE_TARGET_URL=http://<obs-machine>:3000   # the machine running OBS
BRIDGE_TOKEN=                   # >= 16 chars, the SAME value as in the other .env
LOG_LEVEL=info
```

**Never put `DB_PASSWORD`, `DB_USER`, `DB_NAME` or the overlay/control tokens in this
file.** They are the other machine's, and a leak of the DB password to a Windows box
that has no business writing to the DB is exactly the mistake this layout prevents.

### Save it with LF, not CRLF

A Windows editor can write `.env` with CRLF, and a trailing `\r` silently corrupts the
passphrase and the tokens — the bridge would then connect with a mangled secret and the
game would refuse it. Boot **refuses** instead and names the cause
(`TELEMETRY_PASSPHRASE contains a line break: the file was saved with CRLF endings`),
so a refusal here is a real instruction: re-save the file with LF endings
(PowerShell: `Set-File`-style writes are fine; Notepad's default is not).

## Enabling telemetry in the game

`user.cfg` lives in the **game's install directory on Windows**
(`<install>\Star Citizen\user\.cfg`), not in a home directory. The steps the console
shows are the Windows ones:

1. In-game, open **Comms → Settings → Telemetry** and enable it. The passphrase appears
   there once, so copy it into `.env` at that moment.
2. Keep **trigger actions off**. The telemetry connection is not encrypted: anything on
   the LAN that reaches `:2942` can read the passphrase and the telemetry.
3. If the game refuses to connect because the port is blocked, that is the game's own
   setting, not this bridge's.

## The consent step (§12.1) — one question, on this box, in this branch only

The bridge will not push a single snapshot until the player has agreed that telemetry
leaves the game PC. Run, on this machine, in the repo root:

```
npm run consent-reset
```

It prints the question verbatim and writes the answer into `data\consent.json` under your
user data folder (Windows does not use POSIX `0600` bits; the app relies on that folder's own
protection rather than claiming an ACL it did not set), recording the target address it was
agreed against. `npm run consent-reset -- --clear`
takes the answer back — the `--` is what forwards the flag through npm. Changing
`BRIDGE_TARGET_URL` does **not** silently re-prompt: the bridge still pushes under the old
record but warns at boot, naming both the agreed target and the new one and telling you to
re-run this script — so the record is re-made deliberately, against the new address, at a
moment you choose.

## The app's other launcher (`start.cmd`)

This file's half is the bridge. The **app** — the web server, the overlay, the console, the
one DB writer — is launched on Windows by `deploy/windows/start.cmd`, for the box that runs it:
on the shipped default that is this box, the one machine the game runs on; otherwise the
streaming PC of the split branch. It is the same shape as
`bridge.cmd`: one `cd` line at the top to edit, then it refuses if that folder is not the repo,
refuses if this box's Node is older than 24, installs the app's dependencies the **first time
only**, and runs `npm run dev`. From a terminal it takes the words `run` for one pass without
watching, and `test` for the suite, which opens neither network nor a database. Once it is up the
app **opens the console and the wall in your browser** — Windows asks `start` to do it, and the
browser is handed the same addresses the console hands out, each with its own token inside it,
so nothing has to be copied out of a window you cannot scroll. `OPEN_PAGES=none`, `control` or
`overlay` in `.env` picks which pages that launch opens — or the **Open in browser** card on the
console's Settings tab moves it for the next launch, since this session's browser was already
asked for — and `BROWSER_OPENER=` names a different program. **With no page tokens in `.env`
nothing opens** and the app says to add them there first — so a double-click that shows no
browser is a file to edit, not a browser to find. The browser source points at the wall either
way. Its `.env` keys are the app's, in the main README's Installation option; **never** put
`DB_PASSWORD`, `DB_USER` or `DB_NAME` on a box that only runs the bridge.

## Keeping it running

`bridge.cmd` is a launcher, not a supervisor: closing the terminal stops the bridge.
Two optional supervisors, both cross-platform:

**pm2** — the cross-platform one, and the easier of the two:

```
npm i -g pm2
pm2 start src/bridge-entry.ts --name sc-bridge --interpreter node ^
  --interpreter-args "--env-file-if-exists=.env" --cwd .
pm2 list
pm2 stop sc-bridge
```

`--cwd .` is the repo root, i.e. where `.env` and `src\bridge-entry.ts` are read from.

pm2 on Windows needs a real shell to have started it once; it does not survive a reboot
by itself. Use it while the game session is up, and `bridge.cmd` after a reboot.

**NSSM** — a real Windows service entry, so the bridge survives a reboot:

```
nssm install sc-bridge
  Application:       C:\...\node.exe
  App Parameters:    --env-file-if-exists=.env src\bridge-entry.ts
  App Working Path:  C:\Users\you\Work\projects\telemetry-overlay
nssm start sc-bridge
```

The working path matters: it is where `--env-file-if-exists=.env` and `src\bridge-entry.ts`
are read from, and it must be the repo root.

## What is verified here, and what is not

The bridge itself, its retry policy, its consent gate and its push are covered by `npm test`
against an in-process gRPC mock. **These Windows notes are not**: `bridge.cmd`, `start.cmd`, pm2
and NSSM cannot be exercised from the machine this project was built on, so they are instructions
to follow, not claims of a run. If one of them is wrong on your box, the bridge's own boot
messages are the ground truth — it refuses with a named cause rather than starting wrong.

## If the game PC sleeps

Windows sleep can stop the bridge mid-stream. It stops pushing, and the overlay falls
into the SDK's **Stale** state — the wall dims and the corner chip says so, rather than
freezing at the last values. That is the intended behaviour; a wall that keeps showing a
speed the ship no longer has would be a lie. If the bridge is supervised, it restarts;
if it is not, `bridge.cmd` restarts it.
