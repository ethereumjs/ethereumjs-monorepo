# @ethereumjs/mpt `v10`

[![NPM Package][mpt-npm-badge]][mpt-npm-link]
[![GitHub Issues][mpt-issues-badge]][mpt-issues-link]
[![Actions Status][mpt-actions-badge]][mpt-actions-link]
[![Code Coverage][mpt-coverage-badge]][mpt-coverage-link]
[![Discord][discord-badge]][discord-link]

Pure-TypeScript [Modified Merkle Patricia Trie](https://ethereum.org/en/developers/docs/data-structures-and-encoding/patricia-merkle-trie/) powering Ethereum state, storage, transaction, and receipt roots — with EIP-1186 proofs, SNAP range proofs, nested checkpoints, and pluggable storage.

- **EIP-1186 & range proofs** — generate and verify inclusion, exclusion, and SNAP-sync leaf range proofs (`verifyMPTRangeProof()`)
- **Nested checkpoints** — transactional `checkpoint()` / `commit()` / `revert()` stack used by `@ethereumjs/statemanager` and `@ethereumjs/vm`
- **Pluggable storage & pruning** — in-memory `MapDB` default, LevelDB / LMDB recipes, optional root persistence and node pruning
- **Pure JS & browser-ready** — audited `@noble/*` defaults, opt-in WASM `keccak256` via `Common.customCrypto`

Runnable examples live in [`examples/`](./examples/). Walk-throughs: [`examples/README.md`](./examples/README.md).

## Installation

```shell
npm install @ethereumjs/mpt
```

## Quick start

Use `createMPT()` (async factory) or `new MerklePatriciaTrie(opts)`:

```ts
// ./examples/basicUsage.ts

import { createMPT } from '@ethereumjs/mpt'
import { MapDB, bytesToUtf8, utf8ToBytes } from '@ethereumjs/util'

async function test() {
  const trie = await createMPT({ db: new MapDB() })
  await trie.put(utf8ToBytes('test'), utf8ToBytes('one'))
  const value = await trie.get(utf8ToBytes('test'))
  console.log(value ? bytesToUtf8(value) : 'not found') // 'one'
}

void test()
```

Pass `useKeyHashing: true` for Ethereum state/storage tries (hashes keys with `keccak256` before lookup); leave `false` (default) for raw-key tries such as transaction or receipt tries.

## Core workflows

| Task | Key APIs | Example |
| --- | --- | --- |
| Speculative writes | `checkpoint()`, `commit()`, `revert()` | [`checkpoint.ts`](./examples/checkpoint.ts) |
| EIP-1186 inclusion & exclusion proofs | `createMerkleProof()`, `verifyMPTWithMerkleProof()` | [`proofs.ts`](./examples/proofs.ts) |
| Partial trie from proofs | `createMPTFromProof()`, `updateMPTFromMerkleProof()` | [`createFromProof.ts`](./examples/createFromProof.ts) |
| SNAP-sync range verification | `verifyMPTRangeProof()` | [API docs](./docs/README.md) |
| Traverse nodes or dump leaves | `walkTrieIterable()`, `walkTrie()`, `getValueMap()` | [`trieWalking.ts`](./examples/trieWalking.ts) · [`getValueMap.ts`](./examples/getValueMap.ts) |
| Persist root across restarts | `useRootPersistence: true` | [`rootPersistence.ts`](./examples/rootPersistence.ts) |

## Checkpoints

```ts
// ./examples/checkpoint.ts

import { createMPT } from '@ethereumjs/mpt'
import { bytesToHex, hexToBytes } from '@ethereumjs/util'

const main = async () => {
  const trie = await createMPT()
  const key = hexToBytes('0x11')

  await trie.put(key, hexToBytes('0xaa'))
  trie.checkpoint()
  await trie.put(key, hexToBytes('0xbb'))
  console.log(`In checkpoint: ${bytesToHex((await trie.get(key))!)}`)

  await trie.revert()
  console.log(`After revert: ${bytesToHex((await trie.get(key))!)}`)

  trie.checkpoint()
  await trie.put(key, hexToBytes('0xcc'))
  await trie.commit()
  console.log(`After commit: ${bytesToHex((await trie.get(key))!)}`)
}

void main()
```

## Storage backends

Pass any `@ethereumjs/util` [`DB`](../util/src/db.ts) implementation via `opts.db` (default is in-memory `MapDB`):

| Backend | Reference |
| --- | --- |
| LevelDB (TypeScript recipe) | [`recipes/level.ts`](./recipes/level.ts) · [`examples/level.js`](./examples/level.js) |
| LMDB | [`examples/lmdb.js`](./examples/lmdb.js) |
| Custom DB | Implement [`DB`](../util/src/db.ts) from `@ethereumjs/util` |

## Gotchas & tuning

- **Key hashing (`useKeyHashing`):** defaults to `false` (raw keys). Enable `useKeyHashing: true` when matching Ethereum mainnet account or storage roots, and pass the same setting to `createMPTFromProof()`.
- **Node pruning (`useNodePruning: true`):** deletes superseded trie nodes to save disk space — only enable when historical state roots do not need to remain readable.
- **Custom hashing:** pass a `Common` with [`customCrypto.keccak256`](../common/README.md#custom-cryptography-wasm--kzg) to use a WASM hash backend.
- **Debugging & benchmarks:** enable logs with `DEBUG=ethjs,mpt:*`; in-memory benchmarks live in `benchmarks/mpt.bench.ts` (run `npm run bench` from the repo root; see [DEVELOPER.md](../../DEVELOPER.md)).

## API & browser

- Generated TypeDoc: [Documentation](./docs/README.md)
- Dual ESM/CJS builds (`dist/esm/`, `dist/cjs/`) · pure-JS browser-ready ([`examples/browser.html`](./examples/browser.html)) · Node.js ≥ 22
- References: [Ethereum Trie Specification](https://github.com/ethereum/wiki/wiki/Patricia-Tree) · [Merkling in Ethereum](https://blog.ethereum.org/2015/11/15/merkling-in-ethereum/)
- Monorepo overview & architecture: [README](../../README.md) · [ARCHITECTURE.md](../../ARCHITECTURE.md) · [DEVELOPER.md](../../DEVELOPER.md)

## License

[MPL-2.0](<https://tldrlegal.com/license/mozilla-public-license-2.0-(mpl-2)>)

[discord-badge]: https://img.shields.io/static/v1?logo=discord&label=discord&message=Join&color=blue
[discord-link]: https://discord.gg/TNwARpR
[mpt-npm-badge]: https://img.shields.io/npm/v/@ethereumjs/mpt.svg
[mpt-npm-link]: https://www.npmjs.com/package/@ethereumjs/mpt
[mpt-issues-badge]: https://img.shields.io/github/issues/ethereumjs/ethereumjs-monorepo/package:%20mpt?label=issues
[mpt-issues-link]: https://github.com/ethereumjs/ethereumjs-monorepo/issues?q=is%3Aopen+is%3Aissue+label%3A"package%3A+mpt"
[mpt-actions-badge]: https://github.com/ethereumjs/ethereumjs-monorepo/actions/workflows/build.yml/badge.svg?branch=master
[mpt-actions-link]: https://github.com/ethereumjs/ethereumjs-monorepo/actions/workflows/build.yml
[mpt-coverage-badge]: https://codecov.io/gh/ethereumjs/ethereumjs-monorepo/branch/master/graph/badge.svg?flag=mpt
[mpt-coverage-link]: https://codecov.io/gh/ethereumjs/ethereumjs-monorepo/tree/master/packages/mpt
