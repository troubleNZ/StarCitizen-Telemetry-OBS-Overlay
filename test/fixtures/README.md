# test/fixtures — provenance

Everything in this directory is generated, never hand-written. Regenerate it with

```
node scripts/fixtures-generate.ts [--sdk <clone dir>] [--out <dir>]
```

which needs the `starcitizen-sdk` clone at the `sc-5.0.4` tag (default
`/tmp/opencode/starcitizen-sdk`) and Rust on `PATH`. The clone is left byte-clean:
`gen-fixtures.rs` is dropped into `crates/sc-telemetry-mock/examples/` only for the
duration of the `cargo run` and removed afterwards.

## Captures — CIG's own mock, never the game

`ship.capture`, `foot.capture`, `menu.capture`, `demo.capture` are capture files in the
format `sc-telemetry-mock` writes and replays: a sequence of length-delimited
`TelemetryStreamResponse` messages. They come out of CIG's own mock crate, built from the
`sc-5.0.4` tag, by `test/fixtures/capture-gen/gen-fixtures.rs` — our generator, reviewed in
the open, that only calls the mock's own builders and `capture::write_file`. Nothing here
was captured from the running game, and nothing here is hand-written JSON.

| file | frames | what it exercises |
| --- | --- | --- |
| `ship.capture` | 100 | seated ship flight: power, shields, quantum travel, annunciators, weapons |
| `foot.capture` | 60 | on-foot vitals, hazardous atmosphere, body temperature, radiation |
| `menu.capture` | 20 | front-end / loading state: no `actor`, no `vehicle`, menus open |
| `demo.capture` | 160 | the whole scripted demo flight, ship → quantum → combat → land → foot |

The 100 ship frames carry a full clockwise compass heading sweep (3.6° per frame, from 0° up to
356.4°; the zero value of the first frame is omitted by proto3 encoding, so the first frame reads
as no heading and the panel defaults it to 0°).

The mock's failure modes (`end_stream`, `abort`, `hang`, `freeze`, `corrupt_frames`,
`passphrase`) are replayed by a Node `grpc-js` stand-in in `test/`, not by capture files: a
capture file is a healthy stream by construction.

## GLB pair — Cesium's own gltf-pipeline

`box.glb` and `box_draco.glb` are the crease-edge extractor's test pair, produced by
`gltf-pipeline` (CesiumJS, Apache-2.0) from one unit cube: 8 positions, 36 indices, every
square face split along one diagonal. So the extractor has 6 coplanar diagonals to drop and
exactly 12 sharp edges to keep — a known cube must yield exactly its 12 border edges and no
creases (§11). `box_draco.glb` is the same cube through the official Draco encoder
(`compressionLevel: 7`), so it declares `KHR_DRACO_MESH_COMPRESSION` and decodes to 8 points
whose quantised grid happens to land exactly on ±1: the extractor must agree with `box.glb`
after welding. Draco splits faces along its own diagonals, so the two files do not carry the
same triangulation — only the same 12 sharp edges.

These are our own geometry, not CIG art and not any shipped model. Real hull geometry is
fetched only by the player-run `scripts/models-fetch.ts` into the gitignored `data/models/`
cache (§12.2).
