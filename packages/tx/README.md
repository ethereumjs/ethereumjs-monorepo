# @ethereumjs/tx `v10`

[![NPM Package][tx-npm-badge]][tx-npm-link]
[![GitHub Issues][tx-issues-badge]][tx-issues-link]
[![Actions Status][tx-actions-badge]][tx-actions-link]
[![Code Coverage][tx-coverage-badge]][tx-coverage-link]
[![Discord][discord-badge]][discord-link]

Create, sign, serialize, recover, and validate every Ethereum transaction type from Legacy through **EIP-7702** and **Amsterdam** gas rules — pure TypeScript, browser-ready, and frozen by default.

- **All 5 transaction types** — Legacy (`0x00`), EIP-2930 (`0x01`), EIP-1559 (`0x02`), EIP-4844 / PeerDAS EIP-7594 Blobs (`0x03`), and EIP-7702 Set-Code (`0x04`)
- **Amsterdam validation** — EIP-2780 intrinsic gas split, EIP-7976 calldata floor raise, and EIP-7981 access-list floor tokens
- **Strict input guards** — rejects negative, decimal, `NaN`, `Infinity`, and malformed fee/value/nonce inputs; freezes tx instances by default
- **Pure JS & browser-ready** — audited `@noble/*` defaults, tree-shakeable factory API, opt-in WASM/KZG via `Common.customCrypto`

Runnable examples live in [`examples/`](./examples/).

## Installation

```shell
npm install @ethereumjs/tx
```

## Quick start

Prefer standalone factories (`createFeeMarket1559Tx`, `createTx`, …) over direct class constructors, and pass a `Common` for chain ID, hardfork, and validation rules:

```ts
// ./examples/txFromRLP.ts

import { Common, Mainnet } from '@ethereumjs/common'
import { createFeeMarket1559Tx, createTxFromRLP } from '@ethereumjs/tx'
import { bytesToHex, hexToBytes } from '@ethereumjs/util'

const common = new Common({ chain: Mainnet })
const privateKey = hexToBytes('0xe331b6d69882b4cb4ea581d88e0b604039a3de5967688d3dcffdd2270c0fd109')

const tx = createFeeMarket1559Tx(
  {
    type: 2,
    nonce: 0n,
    gasLimit: 21_000n,
    maxFeePerGas: 20n,
    maxPriorityFeePerGas: 1n,
    to: '0xcccccccccccccccccccccccccccccccccccccccc',
  },
  { common },
).sign(privateKey)

const roundTrip = createTxFromRLP(tx.serialize(), { common })

console.log(`Type preserved: ${roundTrip.type === tx.type}`)
console.log(`Hash match: ${bytesToHex(roundTrip.hash()) === bytesToHex(tx.hash())}`)
```

## Choose a transaction type

| Type | Spec | Factory | Hardfork | Use when | Example |
| --- | --- | --- | --- | --- | --- |
| `0x02` | EIP-1559 | `createFeeMarket1559Tx()` | London+ | Standard mainnet/L2 fee-market transfers & calls | [`eip1559Tx.ts`](./examples/eip1559Tx.ts) |
| `0x03` | EIP-4844 / EIP-7594 | `createBlob4844Tx()` | Cancun / Osaka+ | Blob & PeerDAS cell-proof transactions (requires KZG) | [`blobTx.ts`](./examples/blobTx.ts) |
| `0x04` | EIP-7702 | `createEOACode7702Tx()` | Prague+ | EOA code delegation via signed `authorizationList` | [`eoaCode7702Tx.ts`](./examples/eoaCode7702Tx.ts) · [`setEOATx.ts`](./examples/setEOATx.ts) |
| `0x01` | EIP-2930 | `createAccessList2930Tx()` | Berlin+ | Explicit pre-warmed `accessList` without 1559 fees | [`accessListTx.ts`](./examples/accessListTx.ts) |
| `0x00` | Legacy / EIP-155 | `createLegacyTx()` | Chainstart+ | Pre-Berlin chains or legacy wallet compatibility | [`legacyTx.ts`](./examples/legacyTx.ts) |

For generating access lists from network state, use `reportAccessList` on `VM.runTx()` in [`@ethereumjs/vm`](../vm/README.md).

## Runtime dispatch & deserialization

When the transaction type is only known at runtime, use the generic factories in `transactionFactory.ts`:

| Factory | Input |
| --- | --- |
| `createTx(txData, opts?)` | Typed `TxData` object (dispatches on `type`) |
| `createTxFromRLP(serialized, opts?)` | Canonical RLP / EIP-2718 bytes |
| `createTxFromBlockBodyData(values, opts?)` | Decoded block body entry |
| `createTxFromRPC(rpcTx, opts?)` | JSON-RPC transaction payload |
| `createTxFromJSONRPCProvider(provider, txHash, opts?)` | Fetch directly by hash from an RPC URL |

```ts
// ./examples/txFactory.ts

import { Common, Hardfork, Mainnet } from '@ethereumjs/common'
import { Capability, createTx } from '@ethereumjs/tx'

import type { EIP1559CompatibleTx } from '@ethereumjs/tx'

const common = new Common({ chain: Mainnet, hardfork: Hardfork.London })

const txData = { type: 2, maxFeePerGas: BigInt(20) } // Creates an EIP-1559 compatible transaction
const tx = createTx(txData, { common })

if (tx.supports(Capability.EIP1559FeeMarket)) {
  console.log(
    `The max fee per gas for this transaction is ${(tx as EIP1559CompatibleTx).maxFeePerGas}`,
  )
}
```

More signing, custom chain ID, and L2 examples: [`examples/transactions.ts`](./examples/transactions.ts), [`examples/customChainTx.ts`](./examples/customChainTx.ts), [`examples/customChainIdTx.ts`](./examples/customChainIdTx.ts), [`examples/l2Tx.ts`](./examples/l2Tx.ts).

## KZG Setup

Blob transactions (`type 3`) require a `KZG` implementation on `Common.customCrypto.kzg` (trusted setups are intentionally not bundled):

```ts
// ./examples/initKZG.ts

import { Common, Hardfork, Mainnet } from '@ethereumjs/common'
import { trustedSetup } from '@paulmillr/trusted-setups/fast-peerdas.js'
import { KZG as microEthKZG } from 'micro-eth-signer/kzg.js'

const main = async () => {
  const kzg = new microEthKZG(trustedSetup)
  // Instantiate `common`
  const common = new Common({
    chain: Mainnet,
    hardfork: Hardfork.Cancun,
    customCrypto: { kzg },
  })

  console.log(`KZG configured: ${Boolean(common.customCrypto.kzg)}`)
}

void main()
```

Install `micro-eth-signer` and `@paulmillr/trusted-setups` (or another `KZG`-compatible backend). For JSON-RPC submission (`eth_sendRawTransaction`) of a blob tx, call `serializeNetworkWrapper()` (includes blobs and proofs) rather than `serialize()` (block-body format) — see [`examples/blobTx.ts`](./examples/blobTx.ts) and [`examples/sendRawSepoliaTx.ts`](./examples/sendRawSepoliaTx.ts).

## Amsterdam Validation

See the [canonical Amsterdam overview](../vm/README.md#amsterdam-hardfork) in `@ethereumjs/vm`.

Intrinsic gas and the calldata floor are **two meters** — wallets take `max` of both (`tx.getMinimumGasLimit()`):

- **Intrinsic ([EIP-2780](https://eips.ethereum.org/EIPS/eip-2780)):** splits the old flat `21_000` into `TX_BASE` (`12_000`) + recipient access (`3_000`) + value/transfer log (`6_000`). Value transfers to another account stay `21_000`; self-transfers skip the extras (`12_000`). `getIntrinsicGas()` adds calldata execution, create, access-list, and 7702 auth costs on top.
- **Calldata floor ([EIP-7623](https://eips.ethereum.org/EIPS/eip-7623) + [EIP-7976](https://eips.ethereum.org/EIPS/eip-7976) + [EIP-7981](https://eips.ethereum.org/EIPS/eip-7981)):** `floor_base + totalCostFloorPerToken × tokens`. Amsterdam raises the floor to **4 tokens per calldata byte** (zero and non-zero alike) at `16` gas/token (`64` gas/byte), and counts access-list bytes in the same token pool.

First-touch state gas ([EIP-8037](https://eips.ethereum.org/EIPS/eip-8037)) is **not** included in `getMinimumGasLimit()` — use `estimateTxGasDimensions()` in [`@ethereumjs/vm`](../vm/README.md#eip-8037-state-creation-gas-cost-increase-amsterdam). Runnable breakdown: [`examples/calldataFloorGas.ts`](./examples/calldataFloorGas.ts).

## Hardware Wallets

Use `tx.getMessageToSign()` for unsigned signing payloads (Legacy returns an RLP values list; typed txs return serialized bytes). See [`examples/ledgerSigner.mts`](./examples/ledgerSigner.mts) for `@ledgerhq/hw-app-eth` integration.

## Gotchas & security defaults

- **Frozen by default:** transaction properties are `Object.freeze()`d on construction so hashes and signatures cannot drift after validation (`{ freeze: false }` to opt out).
- **Custom chain IDs:** always pass a matching `Common` (e.g. `createCustomCommon({ chainId }, Mainnet)`) when deserializing non-mainnet transactions, or EIP-155 / typed chain ID checks will fail.
- **WASM crypto is opt-in:** default hashing and secp256k1 signing use pure-JS `@noble/*`; plug in WASM backends via [`Common.customCrypto`](../common/README.md#custom-cryptography-wasm--kzg).

## API & browser

- Generated TypeDoc: [Documentation](./docs/README.md)
- Dual ESM/CJS builds (`dist/esm/`, `dist/cjs/`) · pure-JS browser-ready ([`examples/browser.html`](./examples/browser.html)) · Node.js ≥ 22
- Monorepo overview & architecture: [README](../../README.md) · [ARCHITECTURE.md](../../ARCHITECTURE.md) · [DEVELOPER.md](../../DEVELOPER.md)

## License

[MPL-2.0](<https://tldrlegal.com/license/mozilla-public-license-2.0-(mpl-2)>)

[discord-badge]: https://img.shields.io/static/v1?logo=discord&label=discord&message=Join&color=blue
[discord-link]: https://discord.gg/TNwARpR
[tx-npm-badge]: https://img.shields.io/npm/v/@ethereumjs/tx.svg
[tx-npm-link]: https://www.npmjs.com/package/@ethereumjs/tx
[tx-issues-badge]: https://img.shields.io/github/issues/ethereumjs/ethereumjs-monorepo/package:%20tx?label=issues
[tx-issues-link]: https://github.com/ethereumjs/ethereumjs-monorepo/issues?q=is%3Aopen+is%3Aissue+label%3A"package%3A+tx"
[tx-actions-badge]: https://github.com/ethereumjs/ethereumjs-monorepo/actions/workflows/build.yml/badge.svg?branch=master
[tx-actions-link]: https://github.com/ethereumjs/ethereumjs-monorepo/actions/workflows/build.yml
[tx-coverage-badge]: https://codecov.io/gh/ethereumjs/ethereumjs-monorepo/branch/master/graph/badge.svg?flag=tx
[tx-coverage-link]: https://codecov.io/gh/ethereumjs/ethereumjs-monorepo/tree/master/packages/tx
