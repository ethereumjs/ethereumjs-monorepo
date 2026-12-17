# @ethereumjs/blockchain `v10`

[![NPM Package][blockchain-npm-badge]][blockchain-npm-link]
[![GitHub Issues][blockchain-issues-badge]][blockchain-issues-link]
[![Actions Status][blockchain-actions-badge]][blockchain-actions-link]
[![Code Coverage][blockchain-coverage-badge]][blockchain-coverage-link]
[![Discord][discord-badge]][discord-link]

Persistent or in-memory Ethereum chain store for [`@ethereumjs/block`](../block/README.md) blocks — tracks the canonical head, handles reorgs via `putBlock()`, iterates blocks sequentially, and integrates directly with [`@ethereumjs/vm`](../vm/README.md).

- **Canonical head & reorgs** — validates parent links, updates canonical pointers, and emits `deletedCanonicalBlocks` on reorg
- **Pluggable storage** — in-memory `MapDB` by default, or any `@ethereumjs/util` `DB`-compatible persistent backend
- **Flexible genesis & hardforks** — built-in network genesis states (`@ethereumjs/genesis`), Geth `genesis.json`, and `hardforkByHeadBlockNumber`
- **Pluggable consensus** — PoS (`CasperConsensus`, default), PoW (`EthashConsensus`), PoA (`CliqueConsensus`), or custom implementations

Runnable examples live in [`examples/`](./examples/).

## Installation

```shell
npm install @ethereumjs/blockchain
```

## Quick start

Use the async factory `createBlockchain()` (it awaits genesis setup and consensus initialization):

```ts
import { createBlockchain } from '@ethereumjs/blockchain'
import { Common, Hardfork, Mainnet } from '@ethereumjs/common'
import { bytesToHex } from '@ethereumjs/util'

const common = new Common({ chain: Mainnet, hardfork: Hardfork.Osaka })
const blockchain = await createBlockchain({ common })
console.log(`Genesis hash: ${bytesToHex(blockchain.genesisBlock.hash())}`)
```

## Core workflows

| Task | API | Example |
| --- | --- | --- |
| Initialize chain | `createBlockchain()`, `createBlockchainFromBlocksData()` | [`hardforkByHead.ts`](./examples/hardforkByHead.ts) |
| Append & look up blocks | `putBlock()`, `getBlock(num \| hash)`, `getBlocks()`, `getLatestHeader()` | [`getBlock.ts`](./examples/getBlock.ts) |
| Walk canonical chain | `iterator(name, fn)`, `getIteratorHead()` | [`iterateChain.ts`](./examples/iterateChain.ts) |
| Load Geth `genesis.json` | `createCommonFromGethGenesis()` + `parseGethGenesisState()` | [`gethGenesis.ts`](./examples/gethGenesis.ts) |
| Configure PoA / custom consensus | `consensusDict`, `CliqueConsensus`, `Consensus` interface | [`clique.ts`](./examples/clique.ts) · [`customConsensus.spec.ts`](./test/customConsensus.spec.ts) |

## Custom genesis (Geth JSON)

```ts
// ./examples/gethGenesis.ts

import { createBlockchain } from '@ethereumjs/blockchain'
import { createCommonFromGethGenesis, parseGethGenesisState } from '@ethereumjs/common'
import { postMergeGethGenesis } from '@ethereumjs/testdata'
import { bytesToHex } from '@ethereumjs/util'

const main = async () => {
  // Load geth genesis file
  const common = createCommonFromGethGenesis(postMergeGethGenesis, { chain: 'customChain' })
  const genesisState = parseGethGenesisState(postMergeGethGenesis)
  const blockchain = await createBlockchain({
    genesisState,
    common,
  })
  const genesisBlockHash = blockchain.genesisBlock.hash()
  common.setForkHashes(genesisBlockHash)
  console.log(
    `Genesis hash from geth genesis parameters - ${bytesToHex(blockchain.genesisBlock.hash())}`,
  )
}

void main()
```

Built-in network genesis states (`Mainnet`, `Sepolia`, `Holesky`, `Hoodi`) live in [`@ethereumjs/genesis`](../genesis/README.md).

## Consensus types

| Algorithm | Class | Notes |
| --- | --- | --- |
| PoS (default post-merge) | `CasperConsensus` | Difficulty `0`; beacon consensus handles finality |
| PoW (pre-merge) | `EthashConsensus` | Historical Ethash difficulty rules |
| PoA (historical testnets) | `CliqueConsensus` | Goerli-style signer voting |

## Storage, events & debugging

- **Storage:** defaults to in-memory `MapDB` (`@ethereumjs/util`). Pass any `DB`-conforming wrapper for persistence (see [`@ethereumjs/mpt` LevelDB recipe](../mpt/recipes/level.ts)).
- **Events:** `blockchain.events.on('deletedCanonicalBlocks', (blocks) => …)` fires whenever a reorg unwinds canonical blocks.
- **Debug logs:** enable with `DEBUG=ethjs,blockchain:*` (loggers: `blockchain:#`, `blockchain:clique`, `blockchain:ethash`).

## Gotchas & defaults

- **Strict validation by default:** `putBlock()` validates block headers and consensus rules; pass `validateBlocks: false` / `validateConsensus: false` only for synthetic tests or examples with partial headers.
- **Pinning hardfork to head:** pass `hardforkByHeadBlockNumber: true` to sync `Common` to the stored canonical head on startup ([`examples/hardforkByHead.ts`](./examples/hardforkByHead.ts)).
- **Blob blocks:** EIP-4844 / EIP-7594 blocks require `Common.customCrypto.kzg` — see [`@ethereumjs/tx` KZG setup](../tx/README.md#kzg-setup).

## API & browser

- Generated TypeDoc: [Documentation](./docs/README.md)
- Dual ESM/CJS builds (`dist/esm/`, `dist/cjs/`) · pure-JS browser-ready ([`examples/browser.html`](./examples/browser.html)) · Node.js ≥ 22
- Monorepo overview & architecture: [README](../../README.md) · [ARCHITECTURE.md](../../ARCHITECTURE.md) · [DEVELOPER.md](../../DEVELOPER.md)

## License

[MPL-2.0](<https://tldrlegal.com/license/mozilla-public-license-2.0-(mpl-2)>)

[discord-badge]: https://img.shields.io/static/v1?logo=discord&label=discord&message=Join&color=blue
[discord-link]: https://discord.gg/TNwARpR
[blockchain-npm-badge]: https://img.shields.io/npm/v/@ethereumjs/blockchain.svg
[blockchain-npm-link]: https://www.npmjs.com/package/@ethereumjs/blockchain
[blockchain-issues-badge]: https://img.shields.io/github/issues/ethereumjs/ethereumjs-monorepo/package:%20blockchain?label=issues
[blockchain-issues-link]: https://github.com/ethereumjs/ethereumjs-monorepo/issues?q=is%3Aopen+is%3Aissue+label%3A"package%3A+blockchain"
[blockchain-actions-badge]: https://github.com/ethereumjs/ethereumjs-monorepo/actions/workflows/build.yml/badge.svg?branch=master
[blockchain-actions-link]: https://github.com/ethereumjs/ethereumjs-monorepo/actions/workflows/build.yml
[blockchain-coverage-badge]: https://codecov.io/gh/ethereumjs/ethereumjs-monorepo/branch/master/graph/badge.svg?flag=blockchain
[blockchain-coverage-link]: https://codecov.io/gh/ethereumjs/ethereumjs-monorepo/tree/master/packages/blockchain
