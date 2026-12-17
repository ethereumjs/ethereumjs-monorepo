# @ethereumjs/e2store `v10`

[![NPM Package][e2store-npm-badge]][e2store-npm-link]
[![GitHub Issues][e2store-issues-badge]][e2store-issues-link]
[![Actions Status][e2store-actions-badge]][e2store-actions-link]
[![Code Coverage][e2store-coverage-badge]][e2store-coverage-link]
[![Discord][discord-badge]][discord-link]

| Readers, writers, and validators for Ethereum e2store archive formats (E2HS, Era1, and Era). |
| -------------------------------------------------------------------------------------------- |

`@ethereumjs/e2store` provides utilities for working with Ethereum data storage formats, including E2HS, Era1, and Era files. These formats are commonly used for storing historical blockchain data, beacon states, and block data in an efficient, provable, and standardized way.

## Table of Contents

- [@ethereumjs/e2store `v10`](#ethereumjse2store-v10)
  - [Table of Contents](#table-of-contents)
  - [Installation](#installation)
  - [Usage](#usage)
    - [E2HS](#e2hs)
      - [Format E2HS](#format-e2hs)
      - [Read Tuples from E2HS](#read-tuples-from-e2hs)
      - [Read E2HS Tuple at Index](#read-e2hs-tuple-at-index)
      - [E2HS Helper Functions](#e2hs-helper-functions)
    - [Era1](#era1)
      - [Read Era1 file](#read-era1-file)
      - [Validate Era1 file](#validate-era1-file)
      - [Era1 Helper Functions](#era1-helper-functions)
    - [Era](#era)
      - [Read Era file](#read-era-file)
  - [Common Use Cases](#common-use-cases)
  - [EthereumJS](#ethereumjs)
  - [License](#license)

## Installation

> **Runtime note:** `@ethereumjs/e2store` targets **Node.js ≥ 22** (it uses `node:fs` and `node:stream` for file loading and Snappy framing streams and is not browser-compatible).

To obtain the latest version, simply require the project using `npm`:

```shell
npm install @ethereumjs/e2store
```

## Usage

All helpers are re-exported from the root level and deep imports are not necessary:

```ts
import { formatEntry } from '@ethereumjs/e2store'
```

### E2HS

E2HS is a format for storing historical blockchain data along with proofs. It provides efficient access to block headers, bodies, and receipts, and can be used to bootstrap a Portal History Network DB.

#### Format E2HS

```ts
import { formatE2HS } from '@ethereumjs/e2store'

// Format data into E2HS format
// data is an array of block tuple data and an epoch index
const e2hs = await formatE2HS(data)
```

#### Read Tuples from E2HS

```ts
// ./examples/e2hs.ts#L30-L32

const tuples = readTuplesFromE2HS(e2hsFile)

const tuple = (await tuples.next()).value
```

#### Read E2HS Tuple at Index

```ts
// ./examples/e2hs.ts#L47-L49

const targetIndex = 1234
const tupleAtIndex = await readE2HSTupleAtIndex(e2hsFile, targetIndex)
console.log('tuple at index 1234', tupleAtIndex)
```

#### E2HS Helper Functions

`getBlockIndex` returns the index of the block in the e2hs file:
`readBlockIndex` returns the starting number and offsets of the blocks in the e2hs file:

```ts
// ./examples/e2hs.ts#L18-L28

const blockIndex = getBlockIndex(e2hsFile)
console.log('blockIndex', {
  type: blockIndex.type,
  count: blockIndex.count,
  recordStart: blockIndex.recordStart,
  data: blockIndex.data.length + ' bytes',
})

const { startingNumber, offsets } = readBlockIndex(blockIndex.data, blockIndex.count)
console.log('startingNumber', startingNumber)
console.log('offsets', offsets.length)
```

`decompressE2HSTuple` decompresses a block tuple:
`parseEH2SBlockTuple` parses a block tuple:

```ts
// ./examples/e2hs.ts#L35-L39

const decompressedTuple = await decompressE2HSTuple(tuple!)
console.log('decompressedTuple', decompressedTuple)

const parsedTuple = parseEH2SBlockTuple(decompressedTuple)
console.log('parsedTuple', parsedTuple)
```

### Era1

Era1 files store historical data in epochs of 8192 blocks, making it efficient to access large ranges of historical data. Era1 block tuples contain a header, body, receipts, and total difficulty. The data can be verified by reconstructing the epoch accumulator and validating against the accumulator root contained in the era1 file.

#### Read Era1 file

`readERA1` returns an async iterator of block tuples (header + body + receipts + totalDifficulty):

```ts
// ./examples/era1.ts#L48-L50

const tuples = await readERA1(era1File)
const tupleEntry = await tuples.next()
console.log('tupleEntry', tupleEntry.value!)
```

#### Validate Era1 file

`validateERA1` validates the era1 file by reconstructing the epoch accumulator and validating the accumulator root:

```ts
// ./examples/era1.ts#L57-L59

const valid = await validateERA1(era1File)
console.log('valid', valid)
```

#### Era1 Helper Functions

`getBlockIndex` returns the index of the block in the era1 file:
`readBlockIndex` returns the starting number and offsets of the blocks in the era1 file:
`readOtherEntries` returns the accumulator root and other entries of the era1 file:
`getHeaderRecords` returns the header records of the era1 file:

```ts
// ./examples/era1.ts#L21-L45

const blockIndex = getBlockIndex(era1File)
console.log('blockIndex', {
  type: blockIndex.type,
  count: blockIndex.count,
  recordStart: blockIndex.recordStart,
  data: blockIndex.data.length + ' bytes',
})

const { startingNumber, offsets } = readBlockIndex(blockIndex.data, blockIndex.count)
console.log('startingNumber', startingNumber)
console.log('offsets', offsets.length)

const { accumulatorRoot, otherEntries } = await readOtherEntries(era1File)
console.log('accumulatorRoot', bytesToHex(accumulatorRoot))
console.log('otherEntries', otherEntries.length)

const headerRecords = await getHeaderRecords(era1File)
const epochAccumulator = EpochAccumulator.encode(headerRecords)
const epochAccumulatorRoot = EpochAccumulator.merkleRoot(headerRecords)

console.log('epochAccumulator', epochAccumulator.length + ' bytes')
console.log('epochAccumulatorRoot', bytesToHex(epochAccumulatorRoot))
console.log(
  'Reconstructed root matches encoded root',
  bytesToHex(epochAccumulatorRoot) === bytesToHex(accumulatorRoot),
```

`parseBlockTuple` parses a block tuple:
`blockFromTuple` converts a block tuple to a block:

```ts
// ./examples/era1.ts#L53-L58

console.log('parsed tuple', tuple)

const block = blockFromTuple(tuple)
console.log('block', block)

const valid = await validateERA1(era1File)
```

### Era

Era files store consensus-layer beacon states and signed beacon blocks. `readBeaconState`, `readBeaconBlock`, and `readBlocksFromEra` return raw decompressed SSZ bytes (`Uint8Array`), keeping the reader fork-agnostic so callers can pass payloads to any consensus-layer SSZ decoder.

#### Read Era file

`readBeaconState` reads the raw SSZ beacon state bytes from an era file:

```ts
// ./examples/era.ts#L17-L21

// Read raw SSZ beacon state bytes from era file
const stateBytes = await readBeaconState(eraFile)
console.log('beaconState', {
  byteLength: stateBytes.length,
})
```

`readBeaconBlock` reads a specific raw SSZ signed beacon block from an era file:

```ts
// ./examples/era.ts#L23-L27

// Read a specific raw SSZ signed beacon block
const blockBytes = await readBeaconBlock(eraFile, 0)
console.log('beaconBlock', {
  byteLength: blockBytes.length,
})
```

`readBlocksFromEra` returns an async iterator of raw SSZ signed beacon blocks:

```ts
// ./examples/era.ts#L29-L34

// Stream raw SSZ signed beacon blocks from era file
const blocks = readBlocksFromEra(eraFile)
const firstBlock = (await blocks.next()).value!
console.log('firstBlock', {
  byteLength: firstBlock.length,
})
```

`readSlotIndex` reads the slot index from an era file:

```ts
// ./examples/era.ts#L9-L15

// Read slot index from era file
const slotIndex = readSlotIndex(eraFile)
console.log('slotIndex', {
  startSlot: slotIndex.startSlot,
  recordStart: slotIndex.recordStart,
  slotOffsets: slotIndex.slotOffsets.length + ' slots',
})
```

## Common Use Cases

1. **Historical Data Access**: Use E2HS and Era1 formats to efficiently access historical blockchain data
2. **Beacon Chain Analysis**: Extract raw SSZ beacon chain states and blocks from Era archives across all consensus forks
3. **Data Archival**: Format and verify historical epochs in standardized e2store containers
4. **Portal History Network**: Bootstrap a Portal History Network DB using E2HS
5. **Execution Client Sync**: Sync an execution client without devp2p using Era1 or E2HS files

## EthereumJS

The `EthereumJS` GitHub organization and its repositories are managed by members of the former Ethereum Foundation JavaScript team and the broader Ethereum community. If you want to join for work or carry out improvements on the libraries see the [developer docs](../../DEVELOPER.md) for an overview of current standards and tools and review our [code of conduct](../../CODE_OF_CONDUCT.md).

## License

[MIT](./LICENSE)

[e2store-npm-badge]: https://img.shields.io/npm/v/@ethereumjs/e2store.svg
[e2store-npm-link]: https://www.npmjs.com/package/@ethereumjs/e2store
[e2store-issues-badge]: https://img.shields.io/github/issues/ethereumjs/ethereumjs-monorepo/package:%20e2store?label=issues
[e2store-issues-link]: https://github.com/ethereumjs/ethereumjs-monorepo/issues?q=is%3Aopen+is%3Aissue+label%3A"package%3A+e2store"
[e2store-actions-badge]: https://img.shields.io/github/actions/workflows/build.yml/badge.svg?branch=master
[e2store-actions-link]: https://github.com/ethereumjs/ethereumjs-monorepo/actions/workflows/build.yml
[e2store-coverage-badge]: https://codecov.io/gh/ethereumjs/ethereumjs-monorepo/branch/master/graph/badge.svg?flag=e2store
[e2store-coverage-link]: https://codecov.io/gh/ethereumjs/ethereumjs-monorepo/tree/master/packages/e2store
[discord-badge]: https://img.shields.io/static/v1?logo=discord&label=discord&message=Join&color=blue
[discord-link]: https://discord.gg/TNwARpR
