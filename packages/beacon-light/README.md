# @ethereumjs/beacon-light `v10`

[![NPM Package][beacon-light-npm-badge]][beacon-light-npm-link]
[![GitHub Issues][beacon-light-issues-badge]][beacon-light-issues-link]
[![Actions Status][beacon-light-actions-badge]][beacon-light-actions-link]
[![Code Coverage][beacon-light-coverage-badge]][beacon-light-coverage-link]
[![Discord][discord-badge]][discord-link]

Trustless Ethereum consensus light client in TypeScript — verify canonical execution `blockHash` and `stateRoot` values from untrusted Beacon REST endpoints using BLS12-381 sync committee signatures and SSZ Merkle proofs.

> **Experimental:** `@ethereumjs/beacon-light` is experimental. Its API, persistence format, and proof layouts may change across releases; evaluate carefully before production use.

- **No trusted execution RPC needed** — verify head and finalized execution headers cryptographically from any Beacon API
- **Three adoptable layers** — pure verifier core (browser-ready), live REST runner + snapshot store (Node), and standalone `beacon-light` CLI
- **Fork-aware through Amsterdam** — switches generalized-index proof layouts automatically across Capella, Deneb, Electra, Fulu, and Gloas/Amsterdam
- **Pure JS by default** — audited `@noble/curves` (BLS12-381) and `@noble/hashes` (SHA-256), with optional custom `sha256` / `verifyAggregate` hooks

## Installation

```shell
npm install @ethereumjs/beacon-light
```

## Choose your entry point

| Layer | Exports | Runtime | Use when |
| --- | --- | --- | --- |
| **Pure verifier** | `createBeaconLightClient`, wire parsers | Browser & Node | You supply bootstrap/updates from your own transport, P2P, or tests |
| **Live runner** | `LightClientRunner`, `BeaconLightTransport`, `BeaconLightStore` | Node (store needs Node ≥ 22.3) | You want automated Beacon REST polling, quorum bootstrap, and persistence |
| **CLI** | `npx beacon-light` | Node ≥ 22.3 | You want to watch verified execution heads from a terminal or script |

## Quick start

### Live polling from Beacon REST endpoints

```ts
import {
  BeaconLightStore,
  BeaconLightTransport,
  LightClientRunner,
  createBeaconLightClient,
  defaultLightClientPath,
} from '@ethereumjs/beacon-light'
import { Common, Sepolia } from '@ethereumjs/common'
import { bytesToHex } from '@ethereumjs/util'

const common = new Common({ chain: Sepolia })
const client = createBeaconLightClient({ common })
const transport = new BeaconLightTransport({ common })
const store = new BeaconLightStore(defaultLightClientPath('sepolia'))

const runner = new LightClientRunner({ common, client, transport, store })
await runner.ensureBootstrapped() // restores valid snapshot, or bootstraps from trusted checkpoint / quorum
await runner.pollOnce()

const head = client.getHeadExecution()
console.log(`Verified slot=${head?.slot} blockHash=${head ? bytesToHex(head.blockHash) : 'none'}`)
```

### Pure offline verifier (browser & custom transports)

Feed parsed `LightClientBootstrap`, `LightClientUpdate`, `LightClientFinalityUpdate`, or `LightClientOptimisticUpdate` payloads straight into `BeaconLightClient` — no network calls and no Node builtins:

```ts
import {
  createBeaconLightClient,
  parseLightClientBootstrapJson,
  parseLightClientOptimisticUpdateJson,
} from '@ethereumjs/beacon-light'
import { Common, Mainnet } from '@ethereumjs/common'

const common = new Common({ chain: Mainnet })
const client = createBeaconLightClient({ common })

client.bootstrap(parseLightClientBootstrapJson(bootstrapJson), expectedBlockRoot)
client.applyOptimisticUpdate(parseLightClientOptimisticUpdateJson(optimisticJson))

const head = client.getHeadExecution()
const finalized = client.getFinalizedExecution()
```

For an offline runnable walkthrough with a synthetic sync committee, see [`examples/verifyUpdate.ts`](./examples/verifyUpdate.ts).

## Consensus fork & proof-layout support

Proof generalized indices change across consensus upgrades. `BeaconLightClient` resolves the active layout from `@ethereumjs/common` Beacon metadata (`proofLayoutAtEpoch`) and rejects unknown future forks loudly with `UnsupportedConsensusForkError`:

| Consensus forks | Execution payload generalized index | Sync committee generalized indices (current / next) |
| --- | --- | --- |
| Phase 0 → Deneb (Capella+) | `25` (`EXECUTION_PAYLOAD_GINDEX`) | `54` / `55` |
| Electra · Fulu (Osaka) | `25` (`EXECUTION_PAYLOAD_GINDEX`) | `86` / `87` |
| Gloas (Amsterdam / EIP-7732) | `2856` (`AMSTERDAM_EXECUTION_BLOCK_HASH_GINDEX`) | `2945` / `2946` |

Chain metadata (genesis validators root, fork epochs, default Beacon endpoints) ships in `@ethereumjs/common` for `Mainnet`, `Sepolia`, `Hoodi`, and `Holesky`.

## CLI

```shell
npx beacon-light sepolia --once                 # bootstrap + one poll, print JSON, exit
npx beacon-light mainnet --checkpoint 0x<root>  # pin a trusted weak-subjectivity root
npx beacon-light sepolia --demo                 # offline synthetic ticker (no network)
```

Key flags: `--beacon-url <url>` (preferred REST endpoint), `--checkpoint <root>` (trusted bootstrap root), `--store <path>` (override default `~/.ethy/networks/<net>/cl/light-client.json`), `--once`, `--demo`.

## Security model & limitations

- **Sync committee trust model:** verifies BLS12-381 supermajority (≥ 2/3 of 512) sync committee signatures per the Altair+ light-client specification — lighter than full consensus verification, so committee collusion is outside the light-client threat model.
- **Weak subjectivity:** bootstrapping requires a trusted recent checkpoint root within the weak-subjectivity window (`checkWeakSubjectivity`, default `DEFAULT_WEAK_SUBJECTIVITY_PERIOD_EPOCHS`). `LightClientRunner` rejects expired snapshots by default (`weakSubjectivityRecovery: 'strict'`); pass a fresh `--checkpoint` or enable `quorum_bootstrap` across multiple independent endpoints (`BootstrapQuorumError` surfaces disagreement).
- **Transport hardening:** `BeaconLightTransport` enforces HTTPS on non-loopback endpoints (`validateBeaconEndpoint`, opt-out via `allowInsecureHttp`) and caps response sizes (`MAX_BEACON_RESPONSE_BYTES` = 2 MiB).
- **Browser vs. Node:** `BeaconLightClient`, wire parsers, SSZ/Merkle helpers, and `BeaconLightTransport` are browser-safe (no static `node:*` imports). `BeaconLightStore` and `defaultLightClientPath` resolve `node:fs` lazily via `process.getBuiltinModule` and require **Node.js ≥ 22.3**.

## API & docs

- Generated TypeDoc: [Documentation](./docs/README.md)
- Dual ESM/CJS builds (`dist/esm/`, `dist/cjs/`) · pure-JS default · Node.js ≥ 22 (≥ 22.3 for `BeaconLightStore`)
- Monorepo overview & architecture: [README](../../README.md) · [ARCHITECTURE.md](../../ARCHITECTURE.md)

## License

[MIT](https://opensource.org/licenses/MIT)

[discord-badge]: https://img.shields.io/static/v1?logo=discord&label=discord&message=Join&color=blue
[discord-link]: https://discord.gg/TNwARpR
[beacon-light-npm-badge]: https://img.shields.io/npm/v/@ethereumjs/beacon-light.svg
[beacon-light-npm-link]: https://www.npmjs.com/package/@ethereumjs/beacon-light
[beacon-light-issues-badge]: https://img.shields.io/github/issues/ethereumjs/ethereumjs-monorepo/package:%20beacon-light?label=issues
[beacon-light-issues-link]: https://github.com/ethereumjs/ethereumjs-monorepo/issues?q=is%3Aopen+is%3Aissue+label%3A"package%3A+beacon-light"
[beacon-light-actions-badge]: https://github.com/ethereumjs/ethereumjs-monorepo/actions/workflows/build.yml/badge.svg?branch=master
[beacon-light-actions-link]: https://github.com/ethereumjs/ethereumjs-monorepo/actions/workflows/build.yml
[beacon-light-coverage-badge]: https://codecov.io/gh/ethereumjs/ethereumjs-monorepo/branch/master/graph/badge.svg?flag=beacon-light
[beacon-light-coverage-link]: https://codecov.io/gh/ethereumjs/ethereumjs-monorepo/tree/master/packages/beacon-light
