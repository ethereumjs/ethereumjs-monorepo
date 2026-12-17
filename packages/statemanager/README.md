# @ethereumjs/statemanager `v10`

[![NPM Package][statemanager-npm-badge]][statemanager-npm-link]
[![GitHub Issues][statemanager-issues-badge]][statemanager-issues-link]
[![Actions Status][statemanager-actions-badge]][statemanager-actions-link]
[![Code Coverage][statemanager-coverage-badge]][statemanager-coverage-link]
[![Discord][discord-badge]][discord-link]

Pluggable Ethereum state backends for `@ethereumjs/evm` and `@ethereumjs/vm` — choose between Merkle Patricia Trie roots/proofs, lightweight in-memory maps, compact binary arenas for Binary EVM & SNAP sync, remote JSON-RPC forking, or EIP-7864 binary trees.

- **Five built-in backends** sharing one `StateManagerInterface` (`@ethereumjs/common`)
- **Nested checkpoints everywhere** — `checkpoint()` / `commit()` / `revert()` for revertible execution
- **Binary EVM & BAL ready** — synchronous read/write hooks on `SimpleStateManager` & `FlatStateManager`, plus `consumeBAL()` for execution-free EIP-7928 state application
- **Pure JS & browser-ready** — dual ESM/CJS, audited `@noble/*` defaults

Runnable examples live in [`examples/`](./examples/).

## Installation

```shell
npm install @ethereumjs/statemanager
```

## Choose a backend

| Implementation | Backing store | Roots & proofs | Binary EVM sync hooks | Use when |
| --- | --- | --- | --- | --- |
| `MerkleStateManager` | `@ethereumjs/mpt` tries | Yes (MPT + EIP-1186) | No | Production VM runs, state roots, proofs, DB persistence |
| `SimpleStateManager` | In-memory maps | No | Yes | Lightweight EVM sandboxes, fast unit tests |
| `FlatStateManager` *(exp.)* | Hash-keyed 104-byte `BinaryAccount` arena | No | Yes | Fast Binary EVM runs, SNAP ingestion, flat BAL application |
| `RPCStateManager` | Remote JSON-RPC provider | No | No | Replaying live mainnet/testnet blocks at a fixed `blockTag` |
| `StatefulBinaryTreeStateManager` *(exp.)* | `@ethereumjs/binarytree` | Yes (EIP-7864) | No | EIP-7864 binary-tree research |

## Quick start (`MerkleStateManager`)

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

## Core concepts

### Checkpointing vs. state roots

- **Checkpointing (`checkpoint()` / `commit()` / `revert()`):** ephemeral in-process diff stack used around EVM calls and transactions. Always call `flush()` on `MerkleStateManager` before reading a stable underlying trie view. Demo: [`examples/checkpointRevert.ts`](./examples/checkpointRevert.ts).
- **State roots (`getStateRoot()` / `setStateRoot()`):** snapshot and rewind full account-trie state on `MerkleStateManager` (or binary-tree SM) while the trie retains older nodes. Demo: [`examples/stateRootSaveRestore.ts`](./examples/stateRootSaveRestore.ts).
- **Code, storage & EIP-1186 proofs:** [`examples/storageAndCode.ts`](./examples/storageAndCode.ts) and [`examples/fromProofInstantiation.ts`](./examples/fromProofInstantiation.ts) (`getMerkleStateProof`, `fromMerkleStateProof`, `addMerkleStateProofData`).

### Applying EIP-7928 BALs without execution

Every state manager in this package exposes `consumeBAL(bal, expectedStateRoot?)`, applying an EIP-7928 Block Level Access List directly onto state (final post-balances, nonces, code, storage, and EIP-161 empty-account deletions) without running the EVM.

## SimpleStateManager

Zero-trie in-memory store (the default inside standalone `createEVM()`), supporting synchronous hooks for Binary EVM:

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

> **Experimental:** `FlatStateManager`'s API and internals may evolve across releases; use `MerkleStateManager` when you need stable production state roots or EIP-1186 proofs.

Hash-keyed in-memory store backed by a compact 104-byte [`BinaryAccount`](../util/README.md#binaryaccount-104-byte-layout-experimental) arena (`@ethereumjs/util`). Built for high-throughput SNAP ingestion, flat BAL application (`consumeBAL()` / `consumeBALBatch()`), and fast [Binary EVM](../evm/README.md#binary-evm-experimental) execution.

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

- **No Merkle roots:** `getStateRoot()` throws by design.
- **Sync hooks:** `getBinaryAccountSync`, `getStorageSync`, `putStorageSync`, `getCodeSync` keep hot Binary EVM opcodes synchronous.
- **Bounded memory & cold fallbacks:** optional `maxResidentAccounts` / `maxResidentStorageSlots` / `maxResidentCodeBytes` eviction caps, dirty-eviction callbacks, `coldAccountLookup` / `coldStorageLookup` / `coldCodeLookup` hooks, `shallowCopy()` overlays, and direct hash-keyed SNAP batch writers (`putSnapBinaryAccountsFromSlab`, etc.).

## RPCStateManager & Binary Tree State Manager

- **`RPCStateManager`:** fetches accounts, code, and storage on demand from a JSON-RPC endpoint at a **fixed** `blockTag` (not `latest`/`pending`). Pair with `RPCBlockChain` for `BLOCKHASH`. Examples: [`examples/rpcStateManager.ts`](./examples/rpcStateManager.ts), [`examples/evm.ts`](./examples/evm.ts).
- **`StatefulBinaryTreeStateManager` *(experimental)*:** EIP-7864 unified binary state tree backed by [`@ethereumjs/binarytree`](../binarytree/README.md) — research only, not production-ready. Example: [`examples/binaryTreeStateManager.ts`](./examples/binaryTreeStateManager.ts).

## Customization

- **Custom trie / DB:** pass `{ trie }` (e.g. a LevelDB-backed `@ethereumjs/mpt` trie) and optional `caches` into `MerkleStateManager` — see [`examples/customTrie.ts`](./examples/customTrie.ts).
- **Custom backend:** implement [`StateManagerInterface`](../common/src/interfaces.ts) from `@ethereumjs/common`.

## API & browser

- Generated TypeDoc: [Documentation](./docs/README.md)
- Dual ESM/CJS builds (`dist/esm/`, `dist/cjs/`) · pure-JS browser-ready ([`examples/browser.html`](./examples/browser.html)) · Node.js ≥ 22
- Package dev notes & monorepo architecture: [DEVELOPER.md](./DEVELOPER.md) · [ARCHITECTURE.md](../../ARCHITECTURE.md)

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
