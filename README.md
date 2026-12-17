<p align="center">
  <img src="https://user-images.githubusercontent.com/47108/78779352-d0839500-796a-11ea-9468-fd2a0b3fe1ef.png" width="240" alt="EthereumJS">
</p>

<h1 align="center">EthereumJS</h1>

<p align="center">
  <strong>Spec-tested TypeScript building blocks for the Ethereum execution layer — Node.js &amp; browser.</strong>
</p>

<p align="center">
  <a href="https://codecov.io/gh/ethereumjs/ethereumjs-monorepo"><img src="https://codecov.io/gh/ethereumjs/ethereumjs-monorepo/branch/master/graph/badge.svg" alt="Code Coverage"></a>
  <a href="https://github.com/ethereumjs/ethereumjs-monorepo/actions/workflows/build.yml"><img src="https://github.com/ethereumjs/ethereumjs-monorepo/actions/workflows/build.yml/badge.svg?branch=master" alt="Build Status"></a>
  <a href="https://discord.gg/TNwARpR"><img src="https://img.shields.io/static/v1?logo=discord&label=discord&message=Join&color=blue" alt="Discord"></a>
</p>

Composable protocol libraries for EVM execution, transactions, blocks, Merkle & flat state, networking, and consensus light-client verification. Install only the primitives you need — dual ESM/CJS, tree-shakeable, audited pure-JS `@noble/*` crypto by default, and WASM-free unless you opt in.

- **Spec-tested through Amsterdam** — passes official Ethereum execution-spec tests ([hardfork status ↓](#hardfork-status))
- **Fast when it matters** — opt-in synchronous **Binary EVM** (`binary: true`, experimental) speeds up compute and flat-state workloads by **2×–13×** while preserving full fork fidelity
- **Pure JS by default, WASM opt-in** — zero mandatory native/WASM deps; plug in `@awasm/noble`, `mcl-wasm`, `rustbn-wasm`, or KZG only where needed
- **Beyond execution** — includes an experimental BLS12-381 consensus light client (`beacon-light`) and **Ethy**, an execution-free verified custody node (`ETHY/0`)

## Hardfork status

| Fork | Status |
| --- | --- |
| **Osaka** | Mainnet live — stable on npm |
| **Amsterdam** | Full 14-EIP support — Sepolia & Hoodi active, Mainnet scheduled Jan 26, 2027 (`tests@v21.0.3`, [details →](./packages/vm/README.md#amsterdam-hardfork)) |

## Start here

| I want to… | Start with |
| --- | --- |
| Run signed txs, replay or build blocks (incl. BAL & 2D gas) | [`@ethereumjs/vm`](./packages/vm/README.md) |
| Execute bytecode, custom opcodes, precompiles, or Binary EVM | [`@ethereumjs/evm`](./packages/evm/README.md) |
| Create, sign, or validate transactions (Legacy → EIP-7702 / PeerDAS) | [`@ethereumjs/tx`](./packages/tx/README.md) |
| Construct or validate blocks, headers, and withdrawals | [`@ethereumjs/block`](./packages/block/README.md) |
| Plug in Merkle, Simple, Flat, RPC, or Binary-Tree state | [`@ethereumjs/statemanager`](./packages/statemanager/README.md) |
| Configure chains, hardforks, EIPs, or `customCrypto` | [`@ethereumjs/common`](./packages/common/README.md) |
| Verify execution heads without a trusted RPC via Beacon REST APIs | [`@ethereumjs/beacon-light`](./packages/beacon-light/README.md) *(exp.)* |
| Speak Ethereum `devp2p` (DPT, RLPx, ETH, SNAP) | [`@ethereumjs/devp2p`](./packages/devp2p/README.md) |
| Run an execution-free verified node with local RPC & TUI | [`@ethereumjs/ethy`](./packages/ethy/README.md) *(preview)* |

## Quick start

Execute a signed EIP-1559 transaction against an in-memory VM:

```shell
npm install @ethereumjs/vm @ethereumjs/common @ethereumjs/tx @ethereumjs/util
```

```ts
import { Common, Hardfork, Mainnet } from '@ethereumjs/common'
import { createFeeMarket1559Tx } from '@ethereumjs/tx'
import {
  createAccount,
  createAddressFromPrivateKey,
  createZeroAddress,
  hexToBytes,
} from '@ethereumjs/util'
import { createVM, runTx } from '@ethereumjs/vm'

const common = new Common({ chain: Mainnet, hardfork: Hardfork.Osaka })
const vm = await createVM({ common })

const senderKey = hexToBytes(`0x${'20'.repeat(32)}`)
const sender = createAddressFromPrivateKey(senderKey)
await vm.stateManager.putAccount(sender, createAccount({ nonce: 0n, balance: 10n ** 18n }))

const tx = createFeeMarket1559Tx(
  { gasLimit: 21_000n, maxFeePerGas: 10n ** 9n, value: 1n, to: createZeroAddress() },
  { common },
).sign(senderKey)

const res = await runTx(vm, { tx })
console.log(res.totalGasSpent) // 21000n
```

For raw bytecode execution without transaction rules, start with [`@ethereumjs/evm`](./packages/evm/README.md). Blob transactions (EIP-4844 / PeerDAS) require an opt-in KZG library — see [KZG setup](./packages/tx/README.md#kzg-setup).

## Package map

Active `v10` libraries are versioned and published together (see [`scripts/release-packages.ts`](./scripts/release-packages.ts)):

| Layer | Package | Version | Role |
| --- | --- | --- | --- |
| **Execution** | [`@ethereumjs/vm`](./packages/vm/README.md) | [![npm](https://img.shields.io/npm/v/@ethereumjs/vm.svg)](https://www.npmjs.com/package/@ethereumjs/vm) | `runTx`, `runBlock`, `buildBlock`, Amsterdam BAL & 2D gas |
| | [`@ethereumjs/evm`](./packages/evm/README.md) | [![npm](https://img.shields.io/npm/v/@ethereumjs/evm.svg)](https://www.npmjs.com/package/@ethereumjs/evm) | Classic & opt-in Binary EVM interpreter, opcodes, precompiles |
| **State** | [`@ethereumjs/statemanager`](./packages/statemanager/README.md) | [![npm](https://img.shields.io/npm/v/@ethereumjs/statemanager.svg)](https://www.npmjs.com/package/@ethereumjs/statemanager) | Merkle, Simple, Flat *(exp.)*, RPC, and Binary-Tree state backends |
| | [`@ethereumjs/mpt`](./packages/mpt/README.md) | [![npm](https://img.shields.io/npm/v/@ethereumjs/mpt.svg)](https://www.npmjs.com/package/@ethereumjs/mpt) | Modified Merkle Patricia Trie and EIP-1186 proofs |
| | [`@ethereumjs/binarytree`](./packages/binarytree/README.md) | [![npm](https://img.shields.io/npm/v/@ethereumjs/binarytree.svg)](https://www.npmjs.com/package/@ethereumjs/binarytree) | EIP-7864 unified binary state tree *(exp.)* |
| **Protocol** | [`@ethereumjs/tx`](./packages/tx/README.md) | [![npm](https://img.shields.io/npm/v/@ethereumjs/tx.svg)](https://www.npmjs.com/package/@ethereumjs/tx) | Legacy, 2930, 1559, 4844/7594 blob, and 7702 transactions |
| | [`@ethereumjs/block`](./packages/block/README.md) | [![npm](https://img.shields.io/npm/v/@ethereumjs/block.svg)](https://www.npmjs.com/package/@ethereumjs/block) | Blocks, headers, withdrawals, and Amsterdam fields |
| | [`@ethereumjs/blockchain`](./packages/blockchain/README.md) | [![npm](https://img.shields.io/npm/v/@ethereumjs/blockchain.svg)](https://www.npmjs.com/package/@ethereumjs/blockchain) | Canonical chain storage and header validation |
| **Config & CL** | [`@ethereumjs/common`](./packages/common/README.md) | [![npm](https://img.shields.io/npm/v/@ethereumjs/common.svg)](https://www.npmjs.com/package/@ethereumjs/common) | Chains, hardforks, EIP parameters, Beacon metadata, `customCrypto` |
| | [`@ethereumjs/genesis`](./packages/genesis/README.md) | [![npm](https://img.shields.io/npm/v/@ethereumjs/genesis.svg)](https://www.npmjs.com/package/@ethereumjs/genesis) | Canonical genesis state allocations for known chains |
| | [`@ethereumjs/beacon-light`](./packages/beacon-light/README.md) | [![npm](https://img.shields.io/npm/v/@ethereumjs/beacon-light.svg)](https://www.npmjs.com/package/@ethereumjs/beacon-light) | BLS12-381 sync committee & SSZ Merkle light client *(exp.)* |
| **Networking** | [`@ethereumjs/devp2p`](./packages/devp2p/README.md) | [![npm](https://img.shields.io/npm/v/@ethereumjs/devp2p.svg)](https://www.npmjs.com/package/@ethereumjs/devp2p) | DPT discovery, RLPx transport, ETH & SNAP wire protocols + CLI lab |
| **Codec & core** | [`@ethereumjs/rlp`](./packages/rlp/README.md) | [![npm](https://img.shields.io/npm/v/@ethereumjs/rlp.svg)](https://www.npmjs.com/package/@ethereumjs/rlp) | RLP encode/decode and stream parsing |
| | [`@ethereumjs/util`](./packages/util/README.md) | [![npm](https://img.shields.io/npm/v/@ethereumjs/util.svg)](https://www.npmjs.com/package/@ethereumjs/util) | Bytes, addresses, accounts, signatures, BAL, and DB primitives |
| | [`@ethereumjs/wallet`](./packages/wallet/README.md) | [![npm](https://img.shields.io/npm/v/@ethereumjs/wallet.svg)](https://www.npmjs.com/package/@ethereumjs/wallet) | Key generation, BIP-32/BIP-39 HD wallets, and V3 keystores *(under re-activation review)* |
| | [`@ethereumjs/e2store`](./packages/e2store/README.md) | [![npm](https://img.shields.io/npm/v/@ethereumjs/e2store.svg)](https://www.npmjs.com/package/@ethereumjs/e2store) | Era, Era1, and E2HS archive file readers and writers |

### Independent applications

Developed in this workspace on its own versioning, license, and release cadence (excluded from synchronized `v10` library publishes):

| Package | Role | Notes |
| --- | --- | --- |
| [`@ethereumjs/ethy`](./packages/ethy/README.md) | Execution-free verified state & intelligence node (`ETHY/0`, BALs, JSON-RPC, TUI) | `0.x` preview · `AGPL-3.0-only` |

<details>
<summary>Other &amp; deprecated packages</summary>

| Package | Role | Status |
| --- | --- | --- |
| [`@ethereumjs/ethash`](./packages/ethash/README.md) | Ethash PoW verification | Maintained for deps; outside active release round |
| [`@ethereumjs/client`](./archive/client) | Full execution client | Archived (not a workspace — see [archive/README.md](./archive/README.md)) |

</details>

## Architecture

```mermaid
flowchart BT
  rlp --> util --> common
  common --> tx & block & mpt & genesis & beacon-light
  mpt --> block & statemanager
  tx --> block --> vm
  statemanager --> evm --> vm
  block --> blockchain
  common & rlp & util --> devp2p
```

Full dependency boundaries, execution pipeline (`runBlock` → `runTx` → `evm`), and state layers: **[ARCHITECTURE.md](./ARCHITECTURE.md)**.

## Contribute & community

```sh
git clone https://github.com/ethereumjs/ethereumjs-monorepo.git
cd ethereumjs-monorepo
npm install
```

- **Developer guide, CI & release policy:** [DEVELOPER.md](./DEVELOPER.md) · [CONTRIBUTING.md](./.github/CONTRIBUTING.md)
- **Community:** maintained by former members of the [Ethereum Foundation](https://ethereum.foundation/) JavaScript team and contributors. Join [Discord](https://discord.gg/TNwARpR) and follow the [Code of Conduct](./CODE_OF_CONDUCT.md).
- **Related:** [Lodestar](https://github.com/ChainSafe/lodestar) — TypeScript consensus client and SSZ tooling.
- **License:** most libraries are [MPL-2.0](https://tldrlegal.com/license/mozilla-public-license-2.0-(mpl-2)) licensed (some MIT; `@ethereumjs/ethy` is `AGPL-3.0-only`). Check each package directory for its license file.
