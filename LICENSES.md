# Licences

This repository ships three kinds of content, licensed separately.

## 1. This project's own code — MIT

Everything in `src/`, `public/`, `test/`, `scripts/`, `deploy/`, `docs/` and the
repo's root files, except where a file's own header says otherwise and except
for the vendored material in §2 and §3 below.

    MIT License

    Copyright (c) 2026 trbl

    Permission is hereby granted, free of charge, to any person obtaining a copy
    of this software and associated documentation files (the "Software"), to deal
    in the Software without restriction, including without limitation the rights
    to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
    copies of the Software, and to permit persons to whom the Software is
    furnished to do so, subject to the following conditions:

    The above copyright notice and this permission notice shall be included in all
    copies or substantial portions of the Software.

    THE SOFTWARE IS PROVIDED "THE AUTHOR", WITHOUT WARRANTY OF ANY KIND,
    ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR
    OTHER DEALINGS IN THE SOFTWARE.

## 2. Vendored Star Citizen SDK material — Cloud Imperium Games

These files are not this project's authorship. They are copied verbatim from
the official open-source Star Citizen telemetry SDK and are governed by
Cloud Imperium Games' developer terms, not by the MIT licence above.

| Path | Upstream path | Tag |
| --- | --- | --- |
| `vendor/protos/sc/game/telemetry/v1/api.proto` | `crates/sc-telemetry-proto/proto/sc/game/telemetry/v1/api.proto` | `sc-5.0.4` |
| `vendor/protos/sc/game/telemetry/v1/types.proto` | `crates/sc-telemetry-proto/proto/sc/game/telemetry/v1/types.proto` | `sc-5.0.4` |
| `vendor/field-catalog/fields.toml` | `crates/sc-field-catalog/fields.toml` | `sc-5.0.4` |
| `vendor/LICENSE` | `LICENSE` | `sc-5.0.4` |
| `vendor/NOTICE` | `NOTICE` | `sc-5.0.4` |
| `vendor/THIRD_PARTY_LICENSES.md` | `THIRD_PARTY_LICENSES.md` | `sc-5.0.4` |
| `vendor/REUSE.toml` | `REUSE.toml` | `sc-5.0.4` |

Upstream: <https://github.com/cig-oss/starcitizen-sdk> at tag `sc-5.0.4`, cloned
`--depth 1 --branch sc-5.0.4` on 2026-12-24. **All of it is copied verbatim: no
file was changed, and `vendor/protos/README.md` records the sha256 check that
proves it.** The licence obliges us to identify changes, and the honest answer
here is that there are none.

`vendor/LICENSE` is the Star Citizen Developer Terms and Licence itself, and
`vendor/NOTICE` plus `vendor/THIRD_PARTY_LICENSES.md` are the notices that must
ship with every copy (§12-3). They are kept next to the vendored data rather
than at the repo root so the licence stays scoped to `vendor/`: our own code in
§1 is separately MIT-licensed and is **not** covered by the dev terms.

Scope of the dev terms is `vendor/` only. It is not an open-source licence: it
permits free, non-commercial use and adaptation **for Star Citizen projects only**,
and forbids commercial use, use in another title (including Squadron 42), and
use as a general-purpose product without RSI's written permission. A Twitch
stream overlay is non-commercial and Star Citizen-specific, so it is in scope —
but this project must not be presented as general-purpose, and it is not: it is
named `telemetry-overlay`, it is independent of and not endorsed by RSI or
Cloud Imperium Games, and it ships no CIG artwork, icons or `assets/**` (§5).

Read the licence at
<https://github.com/cig-oss/starcitizen-sdk/blob/sc-5.0.4/LICENSE>
(`vendor/LICENSE` is the same text) before shipping anything built on these files.

## 3. Fonts — Open Font License

| Font | Path | Licence |
| --- | --- | --- |
| Rajdhani (500 / 600 / 700) | `public/assets/fonts/rajdhani-w500.woff2`, `rajdhani-w600.woff2`, `rajdhani-w700.woff2` | OFL 1.1 |
| JetBrains Mono (variable latin subset, declared `font-weight: 400 600`) | `public/assets/fonts/jetbrains-mono-latin.woff2` | OFL 1.1 |

Those five files — 80 KB in total — are the only font files this repository ships, and they
are the only ones the stylesheets name: `overlay.css`, `console.css` and `hotas.css` each
declare `@font-face` rules pointing at those same paths, so the browser source makes no
request to any font service. `public/assets/fonts/OFL.txt` holds both OFL texts, the
JetBrains Mono project's own copyright line first.

## 4. Draco decoder — Google's official decoder, as a dependency, not a download

Some FleetYards `.glb` files declare `KHR_DRACO_MESH_COMPRESSION`. Decoding them
uses Google's official Draco decoder, taken as the `draco3dgltf` npm package
(Google, Apache-2.0, version 1.5.9), which bundles the same WebAssembly module
the upstream project ships. It is a `devDependencies` entry: it is used by the
player-run import script (`scripts/models-import.ts`) and by the Node test that
decodes `test/fixtures/box_draco.glb`.

It is **not** used by the overlay runtime, and nothing in `public/` fetches
anything: the import script writes plain JSON edge lists into `data/models/`,
and the wall reads those. There is no CDN, no remote asset, and no runtime
download anywhere in the browser source.

## 4b. meshoptimizer — the Meshopt decoder, as a dependency, not a download

Some FleetYards `.glb` files declare `KHR_MESH_COMPRESSION` (Meshopt: indexed
attributes with quantised positions, normals and tangents). Decoding those uses
Tobias Kehmo's official Meshopt decoder, taken as the `meshoptimizer` npm
package (Tomastick / Mesho, MIT, version 1.3.0), which bundles the same
`decodeGltfBuffer` WASM glue the upstream project ships. Like Draco it is a
`devDependencies` entry: `src/glb.ts` reaches it through a lazy
`createRequire` only when a mesh actually declares the extension, so the
player-run import script (`scripts/models-import.ts`) and the diagnostic that
checks a live capture (`scripts/model-check.ts`) are the only code that pulls
it in.

It is **not** used by the overlay runtime either, and nothing in `public/`
fetches anything: the wall draws JSON edge lists written by
`scripts/models-import.ts`, never a live `.glb`. No CDN, no remote asset, and
no runtime download anywhere in the browser source.

## 4c. Hologram line pass — adapted from StarScreen (MIT)

`src/holo.ts` adapts the ship-hologram line pipeline from StarScreen's
[`bridge/src/hololines.rs`](https://github.com/jade-on-mesh/StarScreen/blob/main/bridge/src/hololines.rs)
and the exposure pass in
[`bridge/src/holo.rs`](https://github.com/jade-on-mesh/StarScreen/blob/main/bridge/src/holo.rs).
Only the algorithm was ported to TypeScript; no StarScreen assets or model data ship here. The
upstream project is MIT-licensed:

    MIT License

    Copyright (c) 2026 JadeStarwatcher and StarScreen contributors

    Permission is hereby granted, free of charge, to any person obtaining a copy
    of this software and associated documentation files (the "Software"), to deal
    in the Software without restriction, including without limitation the rights
    to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
    copies of the Software, and to permit persons to whom the Software is
    furnished to do so, subject to the following conditions:

    The above copyright notice and this permission notice shall be included in all
    copies or substantial portions of the Software.

    THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
    IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
    FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
    AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
    LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
    OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
    SOFTWARE.

## 5. What is deliberately absent

No Star Citizen artwork, icons, HUD textures, UI elements, ship geometry, model
data or sounds are vendored, traced or re-hosted here. The SDK's `assets/**`
carries a **separate** non-commercial licence whose own terms say to keep icons
out of repositories, forks, community builds and hardware bundles — so it is
kept out of this one entirely.

Ship geometry is not shipped at all. `data/models/` is gitignored and populated
only by a script the player runs on demand (`scripts/models-fetch.ts`), which
downloads FleetYards' own `.glb` files to the player's machine; nothing is
re-hosted in this repo. The generic fallback hull is built from slabs in code,
so it is our own line art by construction.

The only model file in the repo is `test/fixtures/box.glb` (plus its Draco
variant), a plain cube written by our own import script to check the crease-edge
extractor against. It contains no CIG data.

## 6. FleetYards.net — a deliberate, unverified check

`scripts/models-fetch.ts` downloads ship geometry from
[api.fleetyards.net](https://api.fleetyards.net), which is not covered by the
licence above. Its terms of use are at <https://fleetyards.net/legal>, which is
a JavaScript application and returned no quotable text when this file was
written. **That is an open question for the player, not an oversight:** read
that page before running the fetch step, and do not run it while the game is
playing (which ship the player flies would otherwise be inferable). The project
ships no geometry from that site, caches it only on the player's own machine,
and the extractor is verified offline against our own test cube instead.
