# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](http://keepachangelog.com/en/1.0.0/)
(modification: no type change headlines) and this project adheres to
[Semantic Versioning](http://semver.org/spec/v2.0.0.html).

## 10.2.0 - 2026-12-17

Part of the [EthereumJS v10.2.0](https://github.com/ethereumjs/ethereumjs-monorepo/releases/tag/v10.2.0) release round.

### Initial npm release *(Experimental)*

> **Experimental:** `@ethereumjs/beacon-light` is an experimental consensus light client. Its API, snapshot persistence format, and proof layouts may evolve across releases.

`@ethereumjs/beacon-light` verifies canonical execution `blockHash` and `stateRoot` values from untrusted Beacon REST endpoints using BLS12-381 sync committee signatures (`@noble/curves`) and SSZ Merkle proofs. It ships in three adoptable layers: a browser-safe pure verifier (`createBeaconLightClient`), a Node live runner (`LightClientRunner`, `BeaconLightTransport`, `BeaconLightStore`), and the `npx beacon-light` CLI.

```ts
import {
  createBeaconLightClient,
  parseLightClientBootstrapJson,
  parseLightClientOptimisticUpdateJson,
} from '@ethereumjs/beacon-light'
import { Common, Mainnet } from '@ethereumjs/common'

const common = new Common({ chain: Mainnet })
const client = createBeaconLightClient({ common })

client.bootstrap(parseLightClientBootstrapJson(bootstrapJson), expectedBlockRoot)
client.applyOptimisticUpdate(parseLightClientOptimisticUpdateJson(optimisticJson))
const head = client.getHeadExecution() // verified slot, blockHash, stateRoot
```

### Changes

- Initial release: offline `BeaconLightClient` state machine (`bootstrap`, `applyUpdate`, `applyFinalityUpdate`, `applyOptimisticUpdate`), SSZ Merkle helpers, BLS12-381 sync committee verification, live REST `BeaconLightTransport`, `LightClientRunner`, `BeaconLightStore`, and `beacon-light` CLI, see PR [#4431](https://github.com/ethereumjs/ethereumjs-monorepo/pull/4431)
- Add weak-subjectivity expiry checks, multi-endpoint bootstrap quorum, unknown CL fork guards (`UnsupportedConsensusForkError`, REST `version` / `Eth-Consensus-Version`), and bounded multi-period catch-up in `LightClientRunner`, see PR [#4487](https://github.com/ethereumjs/ethereumjs-monorepo/pull/4487)
- Make the package entry browser-safe (lazy Node builtin resolution via `process.getBuiltinModule` in `BeaconLightStore` and `defaultLightClientPath`, Node.js ≥ 22.3), see PR [#4489](https://github.com/ethereumjs/ethereumjs-monorepo/pull/4489)
- Bound JSON response sizes in `BeaconLightTransport` via `readResponseBytesWithLimit` from `@ethereumjs/util`, see PR [#4481](https://github.com/ethereumjs/ethereumjs-monorepo/pull/4481)
- Require Node.js ≥ 22 and clean package `exports` / tarball packaging, see PR [#4388](https://github.com/ethereumjs/ethereumjs-monorepo/pull/4388), [#4519](https://github.com/ethereumjs/ethereumjs-monorepo/pull/4519)
