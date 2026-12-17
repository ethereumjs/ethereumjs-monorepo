# @ethereumjs/rlp `v10`

[![NPM Package][rlp-npm-badge]][rlp-npm-link]
[![GitHub Issues][rlp-issues-badge]][rlp-issues-link]
[![Actions Status][rlp-actions-badge]][rlp-actions-link]
[![Code Coverage][rlp-coverage-badge]][rlp-coverage-link]
[![Discord][discord-badge]][discord-link]

Zero-dependency [Recursive Length Prefix (RLP)](https://ethereum.org/en/developers/docs/data-structures-and-encoding/rlp) encoder and decoder for Node.js and browsers — the canonical wire encoding behind Ethereum transactions, blocks, trie nodes, and devp2p messages.

- **Zero dependencies** — pure TypeScript, tree-shakeable, no `@ethereumjs/util` required
- **Stream decoding** — `stream: true` decodes the first RLP item and returns unconsumed trailing bytes
- **Bundled byte helpers** — `RLP.utils` (`hexToBytes`, `bytesToHex`, `utf8ToBytes`, `concatBytes`)
- **Global CLI** — quick shell encoding/decoding (`rlp encode` / `rlp decode`)

Runnable examples live in [`examples/`](./examples/).

## Installation

```shell
npm install @ethereumjs/rlp
```

Install globally (`npm install -g @ethereumjs/rlp`) to use the `rlp` CLI.

## Quick start

```ts
// ./examples/encodeDecode.ts

import { RLP } from '@ethereumjs/rlp'

const nestedList = [[], [[]], [[], [[]]]]
const encoded = RLP.encode(nestedList)
const decoded = RLP.decode(encoded)

console.log(`Encoded ${encoded.length} bytes`)
console.log(`Decoded top-level is array: ${Array.isArray(decoded)}`)
```

`RLP.encode()` accepts nested arrays of `Uint8Array`, `string`, `number`, `bigint`, `0x`-prefixed hex, or `null`/`undefined` (see [`examples/scalarTypes.ts`](./examples/scalarTypes.ts)) and always returns a `Uint8Array`. `RLP.decode()` returns a `Uint8Array` or `NestedUint8Array`.

## Stream decoding & `RLP.utils`

Pass `stream: true` when a buffer contains back-to-back RLP values:

```ts
// ./examples/decodeStream.ts

import { RLP, utils } from '@ethereumjs/rlp'

const { bytesToHex, concatBytes, hexToBytes } = utils

// Stream mode decodes the first RLP item and returns the remainder buffer
const buffer = concatBytes(RLP.encode(1), RLP.encode('hello'), RLP.encode([2, 3]))

let decoded = RLP.decode(buffer, true)
console.log(`item 1: ${bytesToHex(decoded.data as Uint8Array)}`)

decoded = RLP.decode(decoded.remainder, true)
console.log(`item 2: ${new TextDecoder().decode(decoded.data as Uint8Array)}`)

decoded = RLP.decode(decoded.remainder, true)
const list = decoded.data as Uint8Array[]
console.log(`item 3: [${list.map((x) => bytesToHex(x)).join(', ')}]`)
console.log(`remainder length: ${decoded.remainder.length}`)

// utils: hex ↔ bytes without pulling in @ethereumjs/util
console.log(`hexToBytes('0x05'): ${bytesToHex(hexToBytes('0x05'))}`)
```

## CLI

```shell
rlp encode '5'                 # → 0x05
rlp encode '[5]'               # → 0xc105
rlp encode '["cat", "dog"]'    # → 0xc88363617483646f67
rlp decode 0xc88363617483646f67 # → ["cat","dog"]
```

## API & gotchas

| Export | Behavior |
| --- | --- |
| `RLP.encode(input)` | Encodes scalars and nested arrays to `Uint8Array` |
| `RLP.decode(input, stream?)` | Decodes RLP bytes; throws on trailing bytes unless `stream: true` (returns `{ data, remainder }`) |
| `RLP.utils` | `hexToBytes`, `bytesToHex`, `utf8ToBytes`, `concatBytes` |

- **Canonical integer encoding:** unsigned integers (`number` / `bigint`) encode as minimal big-endian bytes with no leading zeros; `0` / `0n` encodes as empty bytes (`0x80`), never `0x00`.
- **Types:** `Input`, `NestedUint8Array`, `Decoded` (see [`src/index.ts`](./src/index.ts)).

## Browser & runtime

- Dual ESM/CJS builds (`dist/esm/`, `dist/cjs/`) · pure-JS browser-ready ([`examples/browser.html`](./examples/browser.html)) · Node.js ≥ 22
- Monorepo overview & architecture: [README](../../README.md) · [ARCHITECTURE.md](../../ARCHITECTURE.md) · [DEVELOPER.md](../../DEVELOPER.md)

## License

[MPL-2.0](<https://tldrlegal.com/license/mozilla-public-license-2.0-(mpl-2)>)

[discord-badge]: https://img.shields.io/static/v1?logo=discord&label=discord&message=Join&color=blue
[discord-link]: https://discord.gg/TNwARpR
[rlp-npm-badge]: https://img.shields.io/npm/v/@ethereumjs/rlp.svg
[rlp-npm-link]: https://www.npmjs.com/package/@ethereumjs/rlp
[rlp-issues-badge]: https://img.shields.io/github/issues/ethereumjs/ethereumjs-monorepo/package:%20rlp?label=issues
[rlp-issues-link]: https://github.com/ethereumjs/ethereumjs-monorepo/issues?q=is%3Aopen+is%3Aissue+label%3A"package%3A+rlp"
[rlp-actions-badge]: https://github.com/ethereumjs/ethereumjs-monorepo/actions/workflows/build.yml/badge.svg?branch=master
[rlp-actions-link]: https://github.com/ethereumjs/ethereumjs-monorepo/actions/workflows/build.yml
[rlp-coverage-badge]: https://codecov.io/gh/ethereumjs/ethereumjs-monorepo/branch/master/graph/badge.svg?flag=rlp
[rlp-coverage-link]: https://codecov.io/gh/ethereumjs/ethereumjs-monorepo/tree/master/packages/rlp
