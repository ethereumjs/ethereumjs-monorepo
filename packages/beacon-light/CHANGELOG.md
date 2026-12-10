# Changelog

All notable changes to this project will be documented in this file.

## Unreleased

### `@ethereumjs/beacon-light`

- Weak-subjectivity expiry checks, multi-endpoint bootstrap quorum, unknown CL fork guards (`proofLayout`, REST `version` / `Eth-Consensus-Version`), and bounded multi-period catch-up in `LightClientRunner`.
- The package entry no longer imports `node:fs` / `node:os` / `node:path` at load time, so it imports cleanly in browsers. `BeaconLightStore` and `defaultLightClientPath` resolve Node builtins on call via `process.getBuiltinModule` (Node.js >= 22.3) and stay Node-only; the browser test run excludes `test/store.spec.ts`.
- `BeaconLightTransport` uses `readResponseBytesWithLimit` from `@ethereumjs/util` for bounded JSON bodies.
- Initial release: SSZ Merkle helpers, sync committee BLS12-381 verification, and offline `BeaconLightClient` state machine (bootstrap, update, finality, optimistic). Live REST transport and CLI ship in WP-05b.
