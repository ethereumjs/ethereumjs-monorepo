# @ethereumjs/statemanager `v10`

[![NPM Package][statemanager-npm-badge]][statemanager-npm-link]
[![GitHub Issues][statemanager-issues-badge]][statemanager-issues-link]
[![Actions Status][statemanager-actions-badge]][statemanager-actions-link]
[![Code Coverage][statemanager-coverage-badge]][statemanager-coverage-link]
[![Discord][discord-badge]][discord-link]

| Library to provide high level access to Ethereum State |
| ------------------------------------------------------ |

- 🫧 Transparent state access from EVM/VM
- 🌴 Tree-shakeable API
- 👷🏼 Controlled dependency set (5 external + `@Noble` crypto)
- ⏳ Checkpoints + Diff-based Caches
- 🔌 Unified interface (for custom SMs)
- 🎁 5 SMs included (Merkle / Simple / Flat / RPC / Binary Tree)
- 🛵 233KB bundle size (for Merkle SM) (63KB gzipped)
- 🏄🏾‍♂️ WASM-free default + Fully browser ready

Runnable examples live in [`examples/`](./examples/).

## Table of Contents

- [Installation](#installation)
- [Overview](#overview)
- [Core concepts](#core-concepts)
- [MerkleStateManager](#merklestatemanager)
- [SimpleStateManager](#simplestatemanager)
- [FlatStateManager (experimental)](#flatstatemanager-experimental)
- [RPCStateManager](#rpcstatemanager)
- [Binary Tree State Manager (experimental)](#binary-tree-state-manager-experimental)
- [Customization](#customization)
- [Browser](#browser)
- [API](#api)
- [Development](#development)
- [EthereumJS](#ethereumjs)
- [License](#license)

## Installation

```shell
npm install @ethereumjs/statemanager
```

## Overview

The `StateManager` interface (defined in `@ethereumjs/common`) exposes account, code, and storage access for `@ethereumjs/evm` and `@ethereumjs/vm`. This package ships five implementations:

| Implementation | Backing store | Use when |
| --- | --- | --- |
| `MerkleStateManager` | `@ethereumjs/mpt` tries | Production, proofs, state roots |
| `SimpleStateManager` | In-memory maps | Lightweight EVM runs, tests |
| `FlatStateManager` | Hash-keyed 104-byte binary arena | Snap sync, flat BAL application, fast Binary EVM execution without MPT roots (experimental) |
| `RPCStateManager` | JSON-RPC provider | Fork/mainnet replay without local state |
| `StatefulBinaryTreeStateManager` | `@ethereumjs/binarytree` | EIP-7864 research (experimental) |

All implementations support nested `checkpoint()` / `commit()` / `revert()` for revertible execution. `SimpleStateManager` and `FlatStateManager` also implement the optional synchronous read/write hooks (`getStorageSync`, `putStorageSync`, `getCodeSync`, `getBinaryAccountSync`) used by [@ethereumjs/evm Binary EVM](https://github.com/ethereumjs/ethereumjs-monorepo/tree/master/packages/evm#binary-evm-experimental) to keep hot storage and account opcodes synchronous.

## Core concepts

### Checkpointing

`checkpoint()` / `commit()` / `revert()` form a stack of provisional diffs. The EVM and VM use this around calls and transactions so failed execution can roll back without touching committed state.

- **`checkpoint()`** — push a new diff layer (nesting is allowed).
- **`commit()`** — fold the top layer into its parent (or into the live caches when nesting depth is one).
- **`revert()`** — drop the top layer and restore the previous view.
- **`flush()`** (Merkle / binary-tree) — write committed cache entries into the underlying trie. Prefer an explicit flush before hashing roots when you need a stable trie view.

Checkpointing is in-process and ephemeral. It is not the same as saving a `stateRoot` for later rewind (see below).

### State roots

`getStateRoot()` / `setStateRoot()` identify a full account-trie snapshot. Store the root bytes after a successful block or contract run, keep using the same state manager (so the trie still has the old nodes), then `setStateRoot(savedRoot)` to rewind — the pattern from [discussion #2338](https://github.com/ethereumjs/ethereumjs-monorepo/discussions/2338). `SimpleStateManager` does not implement roots; use `MerkleStateManager` (or the binary-tree SM) when you need them.

Durable on-disk persistence means a DB-backed `@ethereumjs/mpt` trie passed into `MerkleStateManager` (see the MPT package examples). That LevelDB wiring is intentionally omitted here to keep example runs dependency-light.

### Customization

Implement [`StateManagerInterface`](../common/src/interfaces.ts) from `@ethereumjs/common` for a fully custom backend, or configure a built-in SM (custom trie, caches, `Common` / EIPs). Details under [Customization](#customization).

## MerkleStateManager

Production state manager used by `@ethereumjs/client` and `@ethereumjs/vm`. Backed by account and storage Merkle Patricia Tries.

```ts
// ./examples/basicUsage.ts

import { MerkleStateManager } from '@ethereumjs/statemanager'
import { Account, Address, hexToBytes } from '@ethereumjs/util'

const main = async () => {
  const stateManager = new MerkleStateManager()
  const address = new Address(hexToBytes('0xa94f5374fce5edbc8e2a8697c15331677e6ebf0b'))
  const account = new Account(BigInt(0), BigInt(1000))
  await stateManager.checkpoint()
  await stateManager.putAccount(address, account)
  await stateManager.commit()
  await stateManager.flush()

  // Account at address 0xa94f5374fce5edbc8e2a8697c15331677e6ebf0b has balance 1000
  console.log(
    `Account at address ${address.toString()} has balance ${
      (await stateManager.getAccount(address))?.balance
    }`,
  )
}
void main()
```

### Checkpoints

See [Checkpointing](#checkpointing) for the stack model. Short revert / commit demo:

```ts
// ./examples/checkpointRevert.ts

import { MerkleStateManager } from '@ethereumjs/statemanager'
import { Account, Address, hexToBytes } from '@ethereumjs/util'

const main = async () => {
  const sm = new MerkleStateManager()
  const address = new Address(hexToBytes('0xa94f5374fce5edbc8e2a8697c15331677e6ebf0b'))

  await sm.checkpoint()
  await sm.putAccount(address, new Account(0n, 1000n))
  await sm.revert()
  console.log(`After revert: ${(await sm.getAccount(address))?.balance ?? 'none'}`)

  await sm.checkpoint()
  await sm.putAccount(address, new Account(0n, 2000n))
  await sm.commit()
  await sm.flush()
  console.log(`After commit: ${(await sm.getAccount(address))?.balance}`)
}

void main()
```

### State roots

Save a root, mutate state, then rewind with `setStateRoot` (same trie instance):

```ts
// ./examples/stateRootSaveRestore.ts

import { MerkleStateManager } from '@ethereumjs/statemanager'
import { Account, Address, bytesToHex, hexToBytes } from '@ethereumjs/util'

const main = async () => {
  const sm = new MerkleStateManager()
  const address = new Address(hexToBytes('0xa94f5374fce5edbc8e2a8697c15331677e6ebf0b'))

  await sm.putAccount(address, new Account(0n, 1000n))
  const savedRoot = await sm.getStateRoot()
  console.log(`Saved state root: ${bytesToHex(savedRoot)}`)

  await sm.putAccount(address, new Account(0n, 9999n))
  console.log(`Mutated balance: ${(await sm.getAccount(address))?.balance}`)

  // Rewind while the same trie still holds the old nodes
  await sm.setStateRoot(savedRoot)
  console.log(`Restored balance: ${(await sm.getAccount(address))?.balance}`)
}

void main()
```

### Code and storage

```ts
// ./examples/storageAndCode.ts

import { MerkleStateManager } from '@ethereumjs/statemanager'
import { Account, Address, hexToBytes } from '@ethereumjs/util'

const main = async () => {
  const sm = new MerkleStateManager()
  const address = new Address(hexToBytes('0xa94f5374fce5edbc8e2a8697c15331677e6ebf0b'))
  const storageKey = hexToBytes(
    '0x0000000000000000000000000000000000000000000000000000000000000001',
  )
  const code = hexToBytes('0x60016001600155') // PUSH1 1 PUSH1 1 PUSH1 1 SSTORE

  await sm.putAccount(address, new Account(0n, 0n))
  await sm.putCode(address, code)
  await sm.putStorage(address, storageKey, hexToBytes('0x01'))

  console.log(`Code length: ${(await sm.getCode(address)).length} bytes`)
  const slot = await sm.getStorage(address, storageKey)
  console.log(`Storage value: ${slot[0]}`)
}

void main()
```

### EIP-1186 proofs

Build partial state from merkle proofs with `getMerkleStateProof()`, `fromMerkleStateProof()`, and `addMerkleStateProofData()`:

```ts
// ./examples/fromProofInstantiation.ts

import {
  MerkleStateManager,
  addMerkleStateProofData,
  fromMerkleStateProof,
  getMerkleStateProof,
} from '@ethereumjs/statemanager'
import { Address, hexToBytes } from '@ethereumjs/util'

const main = async () => {
  // setup `stateManager` with some existing address
  const stateManager = new MerkleStateManager()
  const contractAddress = new Address(hexToBytes('0xa94f5374fce5edbc8e2a8697c15331677e6ebf0b'))
  const byteCode = hexToBytes('0x67ffffffffffffffff600160006000fb')
  const storageKey1 = hexToBytes(
    '0x0000000000000000000000000000000000000000000000000000000000000001',
  )
  const storageKey2 = hexToBytes(
    '0x0000000000000000000000000000000000000000000000000000000000000002',
  )
  const storageValue1 = hexToBytes('0x01')
  const storageValue2 = hexToBytes('0x02')

  await stateManager.putCode(contractAddress, byteCode)
  await stateManager.putStorage(contractAddress, storageKey1, storageValue1)
  await stateManager.putStorage(contractAddress, storageKey2, storageValue2)

  const proof = await getMerkleStateProof(stateManager, contractAddress)
  const proofWithStorage = await getMerkleStateProof(stateManager, contractAddress, [
    storageKey1,
    storageKey2,
  ])
  const partialStateManager = await fromMerkleStateProof(proof)

  // To add more proof data, use `addMerkleStateProofData`
  await addMerkleStateProofData(partialStateManager, proofWithStorage)
  console.log(await partialStateManager.getCode(contractAddress)) // contract bytecode is not included in proof
  console.log(await partialStateManager.getStorage(contractAddress, storageKey1), storageValue1) // should match
  console.log(await partialStateManager.getStorage(contractAddress, storageKey2), storageValue2) // should match

  const accountFromNewSM = await partialStateManager.getAccount(contractAddress)
  const accountFromOldSM = await stateManager.getAccount(contractAddress)
  console.log(accountFromNewSM, accountFromOldSM) // should match

  const slot1FromNewSM = await stateManager.getStorage(contractAddress, storageKey1)
  const slot2FromNewSM = await stateManager.getStorage(contractAddress, storageKey2)
  console.log(slot1FromNewSM, storageValue1) // should match
  console.log(slot2FromNewSM, storageValue2) // should match
}
void main()
```

## SimpleStateManager

Minimal in-memory implementation — no trie, no state root, no proofs. Default for lightweight `@ethereumjs/evm` usage.

```ts
// ./examples/simpleStateManager.ts

import { SimpleStateManager } from '@ethereumjs/statemanager'
import { Account, createAddressFromPrivateKey, randomBytes } from '@ethereumjs/util'

const main = async () => {
  const sm = new SimpleStateManager()
  const address = createAddressFromPrivateKey(randomBytes(32))
  const account = new Account(0n, 0xfffffn)
  await sm.putAccount(address, account)
  const read = await sm.getAccount(address)
  console.log(`Account balance: ${read?.balance}`)
}

void main()
```

## FlatStateManager (experimental)

> **Experimental:** `FlatStateManager` is currently experimental. Its API and functionality are not yet stable and may change across releases; production usage should be evaluated with care depending on the use case. Use `MerkleStateManager` when you need stable production state roots or EIP-1186 proofs.

Hash-keyed in-memory state store backed by a compact 104-byte [`BinaryAccount`](https://github.com/ethereumjs/ethereumjs-monorepo/tree/master/packages/util#binaryaccount-104-byte-layout-experimental) arena (`@ethereumjs/util`). Designed for high-volume SNAP state ingestion, flat EIP-7928 BAL application (`consumeBAL()` / `consumeBALBatch()`), and fast EVM/VM simulation without Merkle Patricia Trie overhead.

```ts
// ./examples/flatStateManager.ts

import { FlatStateManager } from '@ethereumjs/statemanager'
import {
  Account,
  createAddressFromString,
  getBinaryAccountBalance,
  hexToBytes,
} from '@ethereumjs/util'
import { keccak_256 } from '@noble/hashes/sha3.js'

const main = async () => {
  const sm = new FlatStateManager()
  const address = createAddressFromString('0xa94f5374fce5edbc8e2a8697c15331677e6ebf0b')
  const slot = hexToBytes('0x0000000000000000000000000000000000000000000000000000000000000001')

  await sm.putAccount(address, new Account(1n, 5_000n))
  await sm.putCode(address, hexToBytes('0x600160005260206000f3'))
  await sm.putStorage(address, slot, hexToBytes('0x2a'))

  // Nested checkpoint / revert rolls back provisional writes without a trie
  await sm.checkpoint()
  await sm.putAccount(address, new Account(2n, 9_999n))
  await sm.revert()

  // Accounts live in a compact 104-byte BinaryAccount arena keyed by keccak256(address)
  const raw = sm.getBinaryAccountByHash(keccak_256(address.bytes))
  console.log(`Committed balance (BinaryAccount): ${getBinaryAccountBalance(raw!)}`)
  console.log(`Code bytes: ${(await sm.getCode(address)).length}`)
  console.log(`Storage[1]: ${(await sm.getStorage(address, slot))[0]}`)
}

void main()
```

**Key properties:**

- **No Merkle state roots:** `getStateRoot()` throws by design — use `MerkleStateManager` when you need live MPT roots or EIP-1186 proofs.
- **Sync hooks for Binary EVM:** exposes zero-copy resident binary reads (`getBinaryAccountSync`, `getStorageSync`, `putStorageSync`, `getCodeSync`) so `createEVM({ binary: true, stateManager: new FlatStateManager() })` avoids async overhead on hot state opcodes.
- **Bounded memory & cold lookups:** optional `maxResidentAccounts` / `maxResidentStorageSlots` / `maxResidentCodeBytes` caps with FIFO eviction, dirty-eviction callbacks, `coldAccountLookup` / `coldStorageLookup` / `coldCodeLookup` disk fallbacks, and `shallowCopy()` overlays for isolated simulation.
- **Snap ingestion:** `putSnapAccountsBatch()`, `putSnapBinaryAccountsBatch()`, `putSnapBinaryAccountsFromSlab()`, and `putSnapStorageBatch()` write directly by 32-byte account/slot hash.

## RPCStateManager

Sources state from a JSON-RPC provider. Requires a fixed block number — not `latest`/`pending`.

```ts
// ./examples/rpcStateManager.ts

import { RPCStateManager } from '@ethereumjs/statemanager'
import { createAddressFromString } from '@ethereumjs/util'

const main = async () => {
  try {
    const provider = 'https://path.to.my.provider.com'
    const stateManager = new RPCStateManager({ provider, blockTag: 500000n })
    const vitalikDotEth = createAddressFromString('0xd8da6bf26964af9d7eed9e03e53415d37aa96045')
    const account = await stateManager.getAccount(vitalikDotEth)
    console.log('Vitalik has a current ETH balance of ', account?.balance)
  } catch (e) {
    console.log((e as Error).message) // fetch fails because provider url is not real. please replace provider with a valid rpc url string.
  }
}
void main()
```

Pair with `RPCBlockChain` for `BLOCKHASH` opcode support — see [`evm.ts`](./examples/evm.ts).

## Binary Tree State Manager (experimental)

[`StatefulBinaryTreeStateManager`](./src/statefulBinaryTreeStateManager.ts) uses [@ethereumjs/binarytree](../binarytree/) (EIP-7864):

```ts
// ./examples/binaryTreeStateManager.ts

import { Common, Mainnet } from '@ethereumjs/common'
import { StatefulBinaryTreeStateManager } from '@ethereumjs/statemanager'
import { Account, createAddressFromString } from '@ethereumjs/util'

const main = async () => {
  const common = new Common({ chain: Mainnet, eips: [7864] })
  const sm = new StatefulBinaryTreeStateManager({ common })
  const address = createAddressFromString('0x9e5ef720fa2cdfa5291eb7e711cfd2e62196f4b3')

  await sm.putAccount(address, new Account(1n, 1000n))
  const account = await sm.getAccount(address)
  console.log(`Binary tree SM balance: ${account?.balance}`)
}

void main()
```

Not production-ready.

## Customization

All implementations satisfy `StateManagerInterface` from `@ethereumjs/common`. Paths to customize:

1. **Implement the interface** — for a foreign backend (remote DB, mocked test double, research trie). The EVM/VM only depend on the interface methods they call.
2. **Inject a trie** — pass `{ trie }` into `MerkleStateManager` to share storage or swap the backing DB without subclassing:

```ts
// ./examples/customTrie.ts

import { Common, Mainnet } from '@ethereumjs/common'
import { MerklePatriciaTrie } from '@ethereumjs/mpt'
import { MerkleStateManager } from '@ethereumjs/statemanager'
import { Account, Address, hexToBytes } from '@ethereumjs/util'

const main = async () => {
  const common = new Common({ chain: Mainnet })
  const trie = new MerklePatriciaTrie({ useKeyHashing: true, common })
  const sm = new MerkleStateManager({ trie, common })
  const address = new Address(hexToBytes('0xa94f5374fce5edbc8e2a8697c15331677e6ebf0b'))

  await sm.putAccount(address, new Account(0n, 42n))
  console.log(`Balance via custom trie: ${(await sm.getAccount(address))?.balance}`)
}

void main()
```

3. **Caches / Common** — optional `caches` and `common` on the Merkle / binary-tree constructors tune read performance and fork rules.

Optional `consumeBAL(bal, expectedStateRoot?)` applies an [EIP-7928](https://eips.ethereum.org/EIPS/eip-7928) block-level access list onto state without EVM execution (last post-balance / nonce / code / storage; EIP-161 empty-account deletes). Every implementation in this package forwards to a shared `consumeBAL()` helper.

## Browser

Hybrid ESM/CJS builds are provided. See [./examples/browser.html](./examples/browser.html).

## API

Generated TypeDoc [documentation](./docs/README.md).

## Development

See [DEVELOPER.md](./DEVELOPER.md).

## EthereumJS

The `EthereumJS` GitHub organization and its repositories are managed by members of the former Ethereum Foundation JavaScript team and the broader Ethereum community. If you want to join for work or carry out improvements on the libraries see the [developer docs](../../DEVELOPER.md) for an overview of current standards and tools and review our [code of conduct](../../CODE_OF_CONDUCT.md).

## License

[MPL-2.0](<https://tldrlegal.com/license/mozilla-public-license-2.0-(mpl-2)>)

[discord-badge]: https://img.shields.io/static/v1?logo=discord&label=discord&message=Join&color=blue
[discord-link]: https://discord.gg/TNwARpR
[statemanager-npm-badge]: https://img.shields.io/npm/v/@ethereumjs/statemanager.svg
[statemanager-npm-link]: https://www.npmjs.com/package/@ethereumjs/statemanager
[statemanager-issues-badge]: https://img.shields.io/github/issues/ethereumjs/ethereumjs-monorepo/package:%20statemanager?label=issues
[statemanager-issues-link]: https://github.com/ethereumjs/ethereumjs-monorepo/issues?q=is%3Aopen+is%3Aissue+label%3A"package%3A+statemanager"
[statemanager-actions-badge]: https://github.com/ethereumjs/ethereumjs-monorepo/actions/workflows/build.yml/badge.svg?branch=master
[statemanager-actions-link]: https://github.com/ethereumjs/ethereumjs-monorepo/actions/workflows/build.yml
[statemanager-coverage-badge]: https://codecov.io/gh/ethereumjs/ethereumjs-monorepo/branch/master/graph/badge.svg?flag=statemanager
[statemanager-coverage-link]: https://codecov.io/gh/ethereumjs/ethereumjs-monorepo/tree/master/packages/statemanager
