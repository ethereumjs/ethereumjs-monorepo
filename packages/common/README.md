# @ethereumjs/common `v10`

[![NPM Package][common-npm-badge]][common-npm-link]
[![GitHub Issues][common-issues-badge]][common-issues-link]
[![Actions Status][common-actions-badge]][common-actions-link]
[![Code Coverage][common-coverage-badge]][common-coverage-link]
[![Discord][discord-badge]][discord-link]

Shared **chain configuration**, **hardfork schedule**, **EIP flags**, **Beacon metadata**, and **cryptography hooks** for the EthereumJS stack. Instantiate one `Common` per network context and pass it to `tx`, `block`, `evm`, `vm`, `statemanager`, `devp2p`, and `beacon-light`.

- **Built-in presets** — `Mainnet`, `Sepolia`, `Holesky`, and `Hoodi`, including full **Osaka** and **Amsterdam** schedules + fork hashes
- **Fork & EIP gating** — pin a hardfork upfront, resolve automatically by block number / timestamp, or toggle individual EIPs
- **Hot-path friendly** — O(1) `hardforkRank()`, cached numeric `paramNumber()`, and `configVersion` cache invalidation
- **Opt-in cryptography** — pure-JS `@noble/*` defaults; swap in `@awasm/noble` or KZG via `customCrypto` across the whole stack

Runnable examples live in [`examples/`](./examples/).

## Installation

```shell
npm install @ethereumjs/common
```

## Quick start

```ts
import { Common, Hardfork, Mainnet } from '@ethereumjs/common'

const common = new Common({ chain: Mainnet, hardfork: Hardfork.Amsterdam })
console.log(common.chainId()) // 1n
console.log(common.hardfork()) // 'amsterdam'
console.log(common.isActivatedEIP(7928)) // true (Block Level Access Lists)
```

Omit `hardfork` to use the chain's `DEFAULT_HARDFORK` (`Hardfork.Prague` today; explicit `Hardfork.Osaka` or `Hardfork.Amsterdam` is recommended for current mainnet and upcoming fork work).

## Built-in chains & hardfork schedule

| Chain preset | Chain ID | Highlights |
| --- | --- | --- |
| `Mainnet` | `1` | Full Frontier → **Osaka** (live) → **Amsterdam** (scheduled Jan 26, 2027), bootnodes, Beacon metadata |
| `Sepolia` | `11155111` | **Amsterdam** active (Oct 6, 2026), Beacon metadata |
| `Hoodi` | `560048` | **Amsterdam** active (Dec 15, 2026), Beacon metadata |
| `Holesky` | `17000` | Full schedule through Osaka, Beacon metadata |

Chain definitions live in [`src/chains.ts`](./src/chains.ts) and Beacon light-client metadata in [`src/beaconLightClientConfigs.ts`](./src/beaconLightClientConfigs.ts). See [`examples/testnetChains.ts`](./examples/testnetChains.ts).

For release ↔ spec tracking and the full 14-EIP Amsterdam bundle, see the [canonical Amsterdam overview](../vm/README.md#amsterdam-hardfork) in `@ethereumjs/vm`.

## Hardfork selection & EIPs

| Pattern | API | Use when |
| --- | --- | --- |
| Pin upfront | `new Common({ chain, hardfork })` | Tests, single-fork tooling, simulations |
| Resolve from headers | `getHardforkBy()` / `setHardforkBy()` | Block replay, syncing, multi-fork runners |
| Toggle individual EIPs | `new Common({ chain, hardfork, eips: [7702] })` | Testing or enabling an EIP outside its default fork |
| Watch changes | `common.events.on('hardforkChanged', fn)` | Invalidating derived state on fork rollover |

Pre-merge forks resolve by **block number**; post-merge forks require **timestamp** (and block number):

```ts
// ./examples/hardforkByBlock.ts

import { Common, Hardfork, Mainnet } from '@ethereumjs/common'

const common = new Common({ chain: Mainnet })

// Pre-merge: block number alone determines the active hardfork
console.log(
  `HF at block 12_965_000 (London): ${common.getHardforkBy({ blockNumber: 12_965_000n })}`,
)
common.setHardforkBy({ blockNumber: 12_965_000n })
console.log(`After setHardforkBy: ${common.hardfork()}`)

// Post-merge: pass timestamp (and block number) for timestamp-based forks
common.setHardforkBy({ blockNumber: 19_000_000n, timestamp: 1_710_338_135n })
console.log(`HF at Cancun timestamp: ${common.hardfork()}`)

common.setHardforkBy({ blockNumber: 19_000_000n, timestamp: 1_746_612_311n })
console.log(`HF at Prague timestamp: ${common.hardfork()}`)
console.log(
  `Prague active on block 19M: ${common.hardforkIsActiveOnBlock(Hardfork.Prague, 19_000_000n)}`,
)
```

More examples: [`examples/activateEIPs.ts`](./examples/activateEIPs.ts), [`examples/hardforkEvents.ts`](./examples/hardforkEvents.ts). Full EIP definitions live in [`src/eips.ts`](./src/eips.ts).

## Parameter access & hot-path helpers

Gas costs, limits, and fork parameters live in [`src/hardforks.ts`](./src/hardforks.ts) and [`src/eips.ts`](./src/eips.ts) and are merged automatically by downstream packages (`@ethereumjs/tx`, `@ethereumjs/evm`, `@ethereumjs/vm`).

| Method / property | Purpose |
| --- | --- |
| `param(name)` / `paramByHardfork()` / `paramByBlock()` | Read active `bigint` protocol parameters |
| `paramNumber(name)` | Cached JS `number` lookup for hot loops (throws above `Number.MAX_SAFE_INTEGER`) |
| `hardforkRank()` / `hardforkGteHardfork()` | O(1) hardfork ordering checks |
| `configVersion` | Monotonic counter incremented on hardfork, EIP, or param changes for cheap cache invalidation |
| `getBlobGasSchedule()` | EIP-4844 / EIP-7892 BPO blob gas targets & update fraction ([example](./examples/blobGasSchedule.ts)) |
| `updateParams(params)` | Inject or override parameter dictionaries on a standalone `Common` ([example](./examples/paramAccess.ts)) |

## Custom & private chains

Use `createCustomCommon()` for L2 chain IDs or custom schedules, and `createCommonFromGethGenesis()` for devnets started from a Geth `genesis.json`:

```ts
// ./examples/customChainId.ts

import { Mainnet, createCustomCommon } from '@ethereumjs/common'

// Keep Mainnet params but override chainId — typical for L2 / private networks
const l2Common = createCustomCommon({ chainId: 42161 }, Mainnet)

console.log(`chainId=${l2Common.chainId()} name=${l2Common.chainName()}`)
console.log(`Hardfork schedule inherited (${l2Common.hardforks().length} entries)`)
```

More chain configs: [`examples/fromGethGenesis.ts`](./examples/fromGethGenesis.ts) (Geth `genesis.json` + `setForkHashes`), [`examples/customChain.ts`](./examples/customChain.ts) (full `ChainConfig`), [`examples/consensusConfig.ts`](./examples/consensusConfig.ts) (PoA / Clique metadata).

## Custom Cryptography (WASM / KZG)

By default, EthereumJS uses audited pure-JS crypto from `@noble/hashes` and `@noble/curves`. Pass overrides on `customCrypto` ([`src/types.ts`](./src/types.ts)) to accelerate hashing or enable KZG across every library that receives that `Common` instance.

> **Security note:** WASM backends add supply-chain and audit surface. Keep pure-JS defaults unless profiling shows hashing or KZG is your bottleneck.

### WASM `keccak256` with `@awasm/noble`

```ts
// ./examples/customCrypto.ts

import { keccak_256 } from '@awasm/noble'
import { createBlock } from '@ethereumjs/block'
import { Common, Mainnet } from '@ethereumjs/common'

const main = () => {
  const common = new Common({ chain: Mainnet, customCrypto: { keccak256: keccak_256 } })
  const block = createBlock({}, { common })

  // Method invocations within EthereumJS library instantiations where the common
  // instance above is passed will now use the custom keccak_256 implementation
  console.log(block.hash())
}

main()
```

### KZG for EIP-4844 / PeerDAS (EIP-7594)

Wire any library implementing the `KZG` interface (for example `micro-eth-signer`):

```ts
// ./examples/initKZG.ts

import { Common, Hardfork, Mainnet } from '@ethereumjs/common'
import { trustedSetup } from '@paulmillr/trusted-setups/fast-peerdas.js'
import { KZG as microEthKZG } from 'micro-eth-signer/kzg.js'

const main = async () => {
  const kzg = new microEthKZG(trustedSetup)
  const common = new Common({
    chain: Mainnet,
    hardfork: Hardfork.Cancun,
    customCrypto: { kzg },
  })
  console.log(common.customCrypto.kzg !== undefined)
}

void main()
```

## Gotchas & defaults

- **`Common` is mutable:** calling `setHardfork()` or `setHardforkBy()` mutates the instance in place; use `common.copy()` before sharing across independent runners.
- **Standalone param dicts:** `new Common()` ships hardfork schedules, while tx/EVM-specific EIP gas tables (`paramsTx`, `paramsEVM`, `paramsVM`) are merged automatically when passed into `@ethereumjs/tx`, `@ethereumjs/evm`, or `@ethereumjs/vm`.

## API & browser

- Generated TypeDoc: [Documentation](./docs/README.md)
- Dual ESM/CJS builds (`dist/esm/`, `dist/cjs/`) · pure-JS browser-ready ([`examples/browser.html`](./examples/browser.html)) · Node.js ≥ 22
- Monorepo overview & architecture: [README](../../README.md) · [ARCHITECTURE.md](../../ARCHITECTURE.md) · [DEVELOPER.md](../../DEVELOPER.md)

## License

[MIT](https://opensource.org/licenses/MIT)

[discord-badge]: https://img.shields.io/static/v1?logo=discord&label=discord&message=Join&color=blue
[discord-link]: https://discord.gg/TNwARpR
[common-npm-badge]: https://img.shields.io/npm/v/@ethereumjs/common.svg
[common-npm-link]: https://www.npmjs.com/package/@ethereumjs/common
[common-issues-badge]: https://img.shields.io/github/issues/ethereumjs/ethereumjs-monorepo/package:%20common?label=issues
[common-issues-link]: https://github.com/ethereumjs/ethereumjs-monorepo/issues?q=is%3Aopen+is%3Aissue+label%3A"package%3A+common"
[common-actions-badge]: https://github.com/ethereumjs/ethereumjs-monorepo/actions/workflows/build.yml/badge.svg?branch=master
[common-actions-link]: https://github.com/ethereumjs/ethereumjs-monorepo/actions/workflows/build.yml
[common-coverage-badge]: https://codecov.io/gh/ethereumjs/ethereumjs-monorepo/branch/master/graph/badge.svg?flag=common
[common-coverage-link]: https://codecov.io/gh/ethereumjs/ethereumjs-monorepo/tree/master/packages/common
