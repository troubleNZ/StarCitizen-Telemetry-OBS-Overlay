# Vendored protobuf schemas

```
vendor/protos/sc/game/telemetry/v1/api.proto     81 lines
vendor/protos/sc/game/telemetry/v1/types.proto   701 lines
```

## Provenance

| | |
|---|---|
| Upstream | <https://github.com/cig-oss/starcitizen-sdk> |
| Tag | `sc-5.0.4` |
| Upstream path | `crates/sc-telemetry-proto/proto/sc/game/telemetry/v1/` |
| Fetched | 2026-12-24, `git clone --depth 1 --branch sc-5.0.4` |
| Changes | **none.** Both files are byte-identical to upstream |
| Licence | Star Citizen Developer Terms and Licence — see `vendor/LICENSE` and `LICENSES.md` §2 |

Byte-identical is asserted, not remembered. At fetch time both files were hashed against the
upstream copies:

```
sha256sum vendor/protos/sc/game/telemetry/v1/*.proto
```

The directory layout mirrors upstream (`sc/game/telemetry/v1/`) on purpose: `api.proto` imports
`sc/game/telemetry/v1/types.proto`, and `@grpc/proto-loader` resolves that import by path, so
`loadSync("sc/game/telemetry/v1/api.proto", { includeDirs: ["./vendor/protos"] })` works with no
rewriting of either file.

## Why the schema is pinned, not fetched

The protobuf package name carries the version — `sc.game.telemetry.v1`. Within one version a game
patch may add, deprecate or reserve field numbers; a new package version (`v2`) breaks clients
outright (`SCHEMAS.md`, upstream). So the schema is vendored at one tag and never downloaded at
runtime:

- `vendor/protos/README.md` and `/healthz` record the tag (`sc-5.0.4`) the shipped schemas were
  taken at.
- `meta.proto_tag` in the DB records which tag the committed table shape was generated at (§14.7).
- A new upstream tag is a deliberate re-vendor plus a numbered `deploy/db-migrate-<n>.sql`, never a
  silent regeneration.

Expect breaking changes. Do not assume stability across game patches.
