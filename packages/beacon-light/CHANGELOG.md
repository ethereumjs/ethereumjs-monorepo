# Changelog

All notable changes to this project will be documented in this file.

## Unreleased

### `@ethereumjs/beacon-light`

- `BeaconLightTransport` uses `readResponseBytesWithLimit` from `@ethereumjs/util` for bounded JSON bodies.
- Initial release: SSZ Merkle helpers, sync committee BLS12-381 verification, and offline `BeaconLightClient` state machine (bootstrap, update, finality, optimistic). Live REST transport and CLI ship in WP-05b.
