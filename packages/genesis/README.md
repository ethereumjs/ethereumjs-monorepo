# @ethereumjs/genesis `v10`

[![NPM Package][genesis-npm-badge]][genesis-npm-link]
[![GitHub Issues][genesis-issues-badge]][genesis-issues-link]
[![Actions Status][genesis-actions-badge]][genesis-actions-link]
[![Code Coverage][genesis-coverage-badge]][genesis-coverage-link]
[![Discord][discord-badge]][discord-link]

Canonical Ethereum genesis state maps (`GenesisState`) for **Mainnet**, **Sepolia**, **Holesky**, and **Hoodi** — ready to pass into [`@ethereumjs/blockchain`](../blockchain/README.md) or [`@ethereumjs/vm`](../vm/README.md).

## Installation

```shell
npm install @ethereumjs/genesis
```

## Quick start

```ts
// ./examples/mainnetGenesis.ts

import { Chain } from '@ethereumjs/common' // or directly use chain ID
import { getGenesis } from '@ethereumjs/genesis'

const mainnetGenesis = getGenesis(Chain.Mainnet)
console.log(
  `This balance for account 0x000d836201318ec6899a67540690382780743280 in this chain's genesis state is ${parseInt(
    mainnetGenesis!['0x000d836201318ec6899a67540690382780743280'] as string,
  )}`,
)
```

## Supported networks

| Network | `Chain` enum | Chain ID |
| --- | --- | --- |
| Mainnet | `Chain.Mainnet` | `1` |
| Sepolia | `Chain.Sepolia` | `11155111` |
| Holesky | `Chain.Holesky` | `17000` |
| Hoodi | `Chain.Hoodi` | `560048` |

`getGenesis(chainId)` returns a `GenesisState` record (`@ethereumjs/common`) or `undefined` for unsupported chain IDs. For custom Geth `genesis.json` files, use `parseGethGenesisState()` in [`@ethereumjs/common`](../common/README.md).

## API & browser

- Dual ESM/CJS builds (`dist/esm/`, `dist/cjs/`) · pure-JS browser-ready · Node.js ≥ 22
- Monorepo overview & architecture: [README](../../README.md) · [ARCHITECTURE.md](../../ARCHITECTURE.md) · [DEVELOPER.md](../../DEVELOPER.md)

## License

[MIT](https://opensource.org/licenses/MIT)

[discord-badge]: https://img.shields.io/static/v1?logo=discord&label=discord&message=Join&color=blue
[discord-link]: https://discord.gg/TNwARpR
[genesis-npm-badge]: https://img.shields.io/npm/v/@ethereumjs/genesis.svg
[genesis-npm-link]: https://www.npmjs.com/package/@ethereumjs/genesis
[genesis-issues-badge]: https://img.shields.io/github/issues/ethereumjs/ethereumjs-monorepo/package:%20genesis?label=issues
[genesis-issues-link]: https://github.com/ethereumjs/ethereumjs-monorepo/issues?q=is%3Aopen+is%3Aissue+label%3A"package%3A+genesis"
[genesis-actions-badge]: https://github.com/ethereumjs/ethereumjs-monorepo/actions/workflows/build.yml/badge.svg?branch=master
[genesis-actions-link]: https://github.com/ethereumjs/ethereumjs-monorepo/actions/workflows/build.yml
[genesis-coverage-badge]: https://codecov.io/gh/ethereumjs/ethereumjs-monorepo/branch/master/graph/badge.svg?flag=genesis
[genesis-coverage-link]: https://codecov.io/gh/ethereumjs/ethereumjs-monorepo/tree/master/packages/genesis
