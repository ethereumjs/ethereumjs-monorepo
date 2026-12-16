# @ethereumjs/beacon-light `v10`

[![NPM Package][beacon-light-npm-badge]][beacon-light-npm-link]

| Ethereum consensus light-client sync committee and SSZ Merkle verifier (experimental). |
| -------------------------------------------------------------------------------------- |

> **Experimental:** `@ethereumjs/beacon-light` is currently experimental. Its API and functionality are not yet stable and may change across releases; production usage should be evaluated with care depending on the use case.

Verifies Altair+ **sync committee BLS12-381** signatures and **SHA-256 generalized-index Merkle branches** against `@ethereumjs/common` Beacon metadata, with optional live Beacon REST transport (`BeaconLightTransport`), polling runner (`LightClientRunner`), file-backed snapshot store (`BeaconLightStore`, Node.js >= 22.3), and standalone `beacon-light` CLI.

## Installation

```shell
npm i @ethereumjs/beacon-light
```

## Usage

```ts
// ./examples/verifyUpdate.ts

import { Common, Mainnet } from '@ethereumjs/common'

import { createBeaconLightClient } from '../src/index.ts'
import { buildBootstrap } from '../test/fixtures/syntheticCommittee.ts'

const common = new Common({ chain: Mainnet })
const client = createBeaconLightClient({ common })
const bootstrap = buildBootstrap(6_500_000, Mainnet)
client.bootstrap(bootstrap)
const head = client.getHeadExecution()
console.log(
  `Verified execution block hash (demo): 0x${Buffer.from(head?.blockHash ?? new Uint8Array(32)).toString('hex')}`,
)
```

## EthereumJS

See the [monorepo README](../../README.md) for package map and release policy.

## License

MIT

[beacon-light-npm-badge]: https://img.shields.io/npm/v/@ethereumjs/beacon-light.svg
[beacon-light-npm-link]: https://www.npmjs.com/package/@ethereumjs/beacon-light
