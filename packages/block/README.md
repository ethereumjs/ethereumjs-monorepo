# @ethereumjs/block `v10`

[![NPM Package][block-npm-badge]][block-npm-link]
[![GitHub Issues][block-issues-badge]][block-issues-link]
[![Actions Status][block-actions-badge]][block-actions-link]
[![Code Coverage][block-coverage-badge]][block-coverage-link]
[![Discord][discord-badge]][discord-link]

Construct, serialize, validate, and hash Ethereum blocks and headers across every fork through **Osaka** and **Amsterdam** — including EIP-1559 base fees, EIP-4895 withdrawals, EIP-4844/7594 blobs, EIP-7685 CL requests, EIP-7928 BAL hashes, and EIP-7843 slot numbers.

- **Complete schema through Amsterdam** — PoS default, plus historical PoW (Ethash) and PoA (Clique) support
- **Multiple ingestion sources** — raw RLP, JSON-RPC payloads, and consensus-layer `ExecutionPayload` JSON
- **Built-in trie & pricing helpers** — `genTransactionsTrieRoot()`, `genWithdrawalsTrieRoot()`, `genRequestsRoot()`, `calcNextBaseFee()`, `getBlobGasPrice()`
- **Pure JS & browser-ready** — frozen by default, audited `@noble/*` crypto, opt-in WASM/KZG via `Common.customCrypto`

Runnable examples live in [`examples/`](./examples/).

## Installation

```shell
npm install @ethereumjs/block
```

## Quick start

Use standalone factory functions (`createBlock()`, `createBlockHeader()`, …) rather than direct constructors:

```ts
// ./examples/blockFromRLP.ts

import { createBlock, createBlockFromRLP } from '@ethereumjs/block'
import { Common, Mainnet } from '@ethereumjs/common'
import { bytesToHex } from '@ethereumjs/util'

const common = new Common({ chain: Mainnet })

const block = createBlock(
  {
    header: {
      number: 1n,
      gasLimit: 30_000_000n,
    },
  },
  { common, skipConsensusFormatValidation: true },
)

const serialized = block.serialize()
const decoded = createBlockFromRLP(serialized, { common })

console.log(`Serialized ${serialized.length} bytes`)
console.log(`Round-trip hash match: ${bytesToHex(decoded.hash()) === bytesToHex(block.hash())}`)
```

## Factories & trie helpers

| Factory / helper | Purpose |
| --- | --- |
| `createBlock()` / `createEmptyBlock()` | Build from `BlockData` or header-only defaults |
| `createBlockFromRLP()` | Decode canonical RLP block bytes |
| `createBlockFromRPC()` / `createBlockFromJSONRPCProvider()` | Convert from JSON-RPC block objects or fetch by RPC |
| `createBlockFromExecutionPayload()` / `createBlockFromBeaconPayloadJSON()` | Build from CL Engine API / Beacon payloads |
| `createBlockHeader()` *(+ `FromRLP`, `FromRPC`, …)* | Header-only counterparts of the factories above |
| `genTransactionsTrieRoot()` / `genWithdrawalsTrieRoot()` / `genRequestsRoot()` | Compute canonical block body roots |

See [`examples/createBlockHeader.ts`](./examples/createBlockHeader.ts) and [`examples/createBlockWithTxs.ts`](./examples/createBlockWithTxs.ts).

## Hardfork header & body features

| Feature | Fork | Key fields / APIs | Example |
| --- | --- | --- | --- |
| **EIP-1559** base fee | London+ | `header.baseFeePerGas`, `header.calcNextBaseFee()` | [`1559.ts`](./examples/1559.ts) |
| **EIP-4895** withdrawals | Shanghai+ | `block.withdrawals`, `header.withdrawalsRoot`, `withdrawalsTrieIsValid()` | [`withdrawals.ts`](./examples/withdrawals.ts) |
| **EIP-4844 / EIP-7594** blobs | Cancun / Osaka+ | `header.excessBlobGas`, `header.blobGasUsed`, `header.getBlobGasPrice()` | [`eip4844Block.ts`](./examples/eip4844Block.ts) · [`blobGasPrice.ts`](./examples/blobGasPrice.ts) |
| **EIP-7685** CL requests | Prague+ | `header.requestsHash`, `genRequestsRoot(requests, sha256)` | [CL requests example](./examples/clrequests.ts) |
| **EIP-7928** BAL hash | Amsterdam | `header.blockAccessListHash` (from `@ethereumjs/util` BAL or VM `runBlock`) | [`blockAccessListHash.ts`](./examples/blockAccessListHash.ts) |
| **EIP-7843** slot number | Amsterdam | `header.slotNumber` (exposed to EVM `SLOTNUM` opcode `0x4b`) | [`blockSlotNumber.ts`](./examples/blockSlotNumber.ts) |

For release ↔ spec tracking across the 14-EIP Amsterdam bundle, see the [canonical Amsterdam overview](../vm/README.md#amsterdam-hardfork) in `@ethereumjs/vm`.

### Amsterdam header fields (EIP-7843 & EIP-7928)

```ts
// ./examples/blockSlotNumber.ts

import { createBlock } from '@ethereumjs/block'
import { Common, Hardfork, Mainnet } from '@ethereumjs/common'

const main = () => {
  const common = new Common({ chain: Mainnet, hardfork: Hardfork.Amsterdam })

  const block = createBlock(
    {
      header: {
        slotNumber: 42n,
      },
    },
    { common, skipConsensusFormatValidation: true },
  )

  console.log(`slotNumber: ${block.header.slotNumber}`)
}

void main()
```

### Blob gas pricing (EIP-4844 / EIP-7892)

```ts
// ./examples/blobGasPrice.ts

import { createBlockHeader } from '@ethereumjs/block'
import { Common, Hardfork, Mainnet } from '@ethereumjs/common'

const common = new Common({ chain: Mainnet, hardfork: Hardfork.Cancun })
const header = createBlockHeader({ excessBlobGas: 1_000_000n }, { common })

console.log(`Blob gas price at excessBlobGas=1_000_000: ${header.getBlobGasPrice()}`)
```

## Consensus modes

| Consensus | Fork / chain | Notes | Example |
| --- | --- | --- | --- |
| **PoS (default)** | Paris+ | Difficulty `0`, no uncle headers (EIP-3675) | [`pos.ts`](./examples/pos.ts) |
| **Ethash (PoW)** | Pre-merge / custom PoW | Pass `calcDifficultyFromHeader` to auto-compute difficulty | [`pow.ts`](./examples/pow.ts) |
| **Clique (PoA)** | Historical Goerli / PoA | `createSealedCliqueBlock()` with `cliqueSigner`; helpers throw outside PoA | [`clique.ts`](./examples/clique.ts) |

## Gotchas & validation

- **Frozen by default:** block and header instances are frozen on construction (`{ freeze: false }` to opt out).
- **Full validation:** call `await block.validateData()` to verify consensus rules, trie roots, and transactions. Use `skipConsensusFormatValidation: true` only when intentionally constructing partial blocks in tests or examples.
- **Slot numbers on Amsterdam:** set `header.slotNumber` explicitly or let `buildBlock()` default it to `parent.slotNumber + 1` (`runBlock({ generate: true })` does not invent a consensus slot).
- **Blob blocks require KZG:** configure `Common.customCrypto.kzg` before constructing or validating EIP-4844/7594 blob transactions — see [`@ethereumjs/tx` KZG setup](../tx/README.md#kzg-setup).
- **Consensus test coverage:** primary block validation coverage lives in `@ethereumjs/vm`'s `BlockchainTests`; local JSON fixtures can be wrapped with [`scripts/wrap-ethereum-test.sh`](./scripts/wrap-ethereum-test.sh).

## API & browser

- Generated TypeDoc: [Documentation](./docs/README.md)
- Dual ESM/CJS builds (`dist/esm/`, `dist/cjs/`) · pure-JS browser-ready ([`examples/browser.html`](./examples/browser.html)) · Node.js ≥ 22
- Opt-in WASM crypto via [`Common.customCrypto`](../common/README.md#custom-cryptography-wasm--kzg)
- Monorepo overview & architecture: [README](../../README.md) · [ARCHITECTURE.md](../../ARCHITECTURE.md) · [DEVELOPER.md](../../DEVELOPER.md)

## License

[MPL-2.0](<https://tldrlegal.com/license/mozilla-public-license-2.0-(mpl-2)>)

[discord-badge]: https://img.shields.io/static/v1?logo=discord&label=discord&message=Join&color=blue
[discord-link]: https://discord.gg/TNwARpR
[block-npm-badge]: https://img.shields.io/npm/v/@ethereumjs/block.svg
[block-npm-link]: https://www.npmjs.com/package/@ethereumjs/block
[block-issues-badge]: https://img.shields.io/github/issues/ethereumjs/ethereumjs-monorepo/package:%20block?label=issues
[block-issues-link]: https://github.com/ethereumjs/ethereumjs-monorepo/issues?q=is%3Aopen+is%3Aissue+label%3A"package%3A+block"
[block-actions-badge]: https://github.com/ethereumjs/ethereumjs-monorepo/actions/workflows/build.yml/badge.svg?branch=master
[block-actions-link]: https://github.com/ethereumjs/ethereumjs-monorepo/actions/workflows/build.yml
[block-coverage-badge]: https://codecov.io/gh/ethereumjs/ethereumjs-monorepo/branch/master/graph/badge.svg?flag=block
[block-coverage-link]: https://codecov.io/gh/ethereumjs/ethereumjs-monorepo/tree/master/packages/block
