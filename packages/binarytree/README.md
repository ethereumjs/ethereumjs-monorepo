# @ethereumjs/binarytree `v10` (EXPERIMENTAL)

[![NPM Package][binarytree-npm-badge]][binarytree-npm-link]
[![GitHub Issues][binarytree-issues-badge]][binarytree-issues-link]
[![Actions Status][binarytree-actions-badge]][binarytree-actions-link]
[![Code Coverage][binarytree-coverage-badge]][binarytree-coverage-link]
[![Discord][discord-badge]][discord-link]

Pure-TypeScript implementation of **EIP-7864 Unified Binary State Trees** — a binary-branching alternative to Ethereum's Merkle Patricia Trie designed for smaller stateless proofs. Keys map to a 31-byte **stem** and a 1-byte **slot index** within a stem node.

> **Experimental:** [EIP-7864](https://eips.ethereum.org/EIPS/eip-7864) is an active research proposal. APIs and proof formats are not stable and this package must not be used in production.

- **Stem-indexed layout** — batch `put(stem, indices, values)` / `get(stem, indices)` for 256-slot stem nodes
- **Inclusion & exclusion proofs** — `createBinaryProof()`, `verifyBinaryProof()`, and `binaryTreeFromProof()`
- **Pluggable DB & hash** — defaults to in-memory `MapDB` and BLAKE3 (`@noble/hashes`)
- **State manager integration** — backs `StatefulBinaryTreeStateManager` in [`@ethereumjs/statemanager`](../statemanager/README.md)

Runnable examples live in [`examples/`](./examples/).

## Installation

```shell
npm install @ethereumjs/binarytree
```

## Quick start

```ts
// ./examples/basicUsage.ts

import { createBinaryTree } from '@ethereumjs/binarytree'
import { bytesToHex, hexToBytes } from '@ethereumjs/util'

const main = async () => {
  const tree = await createBinaryTree()

  const key = hexToBytes(`0x${'00'.repeat(32)}`)
  const value = hexToBytes(`0x${'01'.repeat(32)}`)
  const stem = key.slice(0, 31)
  const index = key[31]

  await tree.put(stem, [index], [value])
  const [retrieved] = await tree.get(stem, [index])

  console.log(`Root: ${bytesToHex(tree.root())}`)
  console.log(`Value match: ${bytesToHex(retrieved!)}`)
}

void main()
```

Options (`BinaryTreeOpts`): `db`, `useRootPersistence`, `cacheSize`, and `hashFunction` (defaults to BLAKE3).

## Proofs

```ts
// ./examples/binaryProof.ts

import { binaryTreeFromProof, createBinaryTree, verifyBinaryProof } from '@ethereumjs/binarytree'
import { bytesToHex, hexToBytes } from '@ethereumjs/util'
import { blake3 } from '@noble/hashes/blake3.js'

const main = async () => {
  const tree = await createBinaryTree()

  const key = hexToBytes(`0x${'00'.repeat(31)}01`)
  const hashedKey = blake3(key)
  const value = hexToBytes(`0x${'02'.repeat(32)}`)
  const stem = hashedKey.slice(0, 31)
  const index = hashedKey[31]

  await tree.put(stem, [index], [value])

  const proof = await tree.createBinaryProof(hashedKey)
  const verified = await verifyBinaryProof(tree.root(), hashedKey, proof)
  const sparse = await binaryTreeFromProof(proof)

  console.log(`Proof length: ${proof.length} nodes`)
  console.log(`Verified value: ${bytesToHex(verified!)}`)
  console.log(`Sparse tree root match: ${bytesToHex(sparse.root()) === bytesToHex(tree.root())}`)
}

void main()
```

Proof keys typically follow `blake3(address || treeIndex || subIndex)`. A valid exclusion proof returns `null` / `undefined` from `verifyBinaryProof()`.

## API & browser

- Generated TypeDoc: [Documentation](./docs/README.md) — main exports: `BinaryTree`, `createBinaryTree`, `binaryTreeFromProof`, `verifyBinaryProof`, `CheckpointDB`
- Dual ESM/CJS builds (`dist/esm/`, `dist/cjs/`) · pure-JS browser-ready ([`examples/browser.html`](./examples/browser.html)) · Node.js ≥ 22
- Monorepo overview & architecture: [README](../../README.md) · [ARCHITECTURE.md](../../ARCHITECTURE.md) · [DEVELOPER.md](../../DEVELOPER.md)

## License

[MIT](https://opensource.org/licenses/MIT)

[discord-badge]: https://img.shields.io/static/v1?logo=discord&label=discord&message=Join&color=blue
[discord-link]: https://discord.gg/TNwARpR
[binarytree-npm-badge]: https://img.shields.io/npm/v/@ethereumjs/binarytree.svg
[binarytree-npm-link]: https://www.npmjs.com/package/@ethereumjs/binarytree
[binarytree-issues-badge]: https://img.shields.io/github/issues/ethereumjs/ethereumjs-monorepo/package:%20binarytree?label=issues
[binarytree-issues-link]: https://github.com/ethereumjs/ethereumjs-monorepo/issues?q=is%3Aopen+is%3Aissue+label%3A"package%3A+binarytree"
[binarytree-actions-badge]: https://github.com/ethereumjs/ethereumjs-monorepo/actions/workflows/build.yml/badge.svg?branch=master
[binarytree-actions-link]: https://github.com/ethereumjs/ethereumjs-monorepo/actions/workflows/build.yml
[binarytree-coverage-badge]: https://codecov.io/gh/ethereumjs/ethereumjs-monorepo/branch/master/graph/badge.svg?flag=binarytree
[binarytree-coverage-link]: https://codecov.io/gh/ethereumjs/ethereumjs-monorepo/tree/master/packages/binarytree
