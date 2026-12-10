# WP-23a: Arbitrary & Preset Network Discovery, Standalone `Genesis → BAL` Sync, Hoodi Readiness & Local `--dev` Producer

- **Status:** `DONE` *(Coordinator review-hardened — **D-193**; all 5 tracks + 3-node devnet E2E green)*
- **Holistic Domain:** `#3 Protocol Evolution & Live Hardforks` + `#7 Real-World Network Topology & Bootstrap` ([`HOLISTIC-MATRIX.md`](../HOLISTIC-MATRIX.md))
- **Dependencies:** `WP-14` (`DONE`), `WP-16f` (`DONE`), `WP-22` (`DONE`), `WP-23` (`DONE`)
- **Coordinator:** Gemini 4 Neon
- **Planner:** Grok 4.7 (**D-191**)
- **Implementer:** Composer 2.5 (review-hardened by Coordinator Gemini 4 Neon)

---

## 1. Holistic Scope & Architectural Requirements

### Goal
Make `@ethereumjs/ethy` truly **network-independent** and **first-class integrated with `@ethereumjs/common`**:
1. **Automatic preset-network discovery:** Adding a new testnet to `@ethereumjs/common` makes it immediately usable in `@ethereumjs/devp2p` and `@ethereumjs/ethy` with zero hardcoded network tables.
2. **Arbitrary Geth-genesis networks (`--genesis` + `--bootnodes`):** Anyone can point Ethy at a brand-new Amsterdam+ devnet, Kurtosis network, or private testnet using standard Geth `genesis.json` files built on enhanced, backwards-compatible `@ethereumjs/common` + `@ethereumjs/block` helpers.
3. **Zero-`snap/1` standalone `Genesis → BAL` sync (Amsterdam+ networks):** On any network where EIP-7928 (Amsterdam or later) is active at genesis, Ethy materializes pivot `#0` directly from genesis `alloc`, verifies `stateRoot` locally via `BinaryPathMPT`, streams `#1 → #head` via batched `eth/71` BALs, and immediately graduates into serving `ETHY/0` — **never touching `snap/1` for the entire lifetime of that network**.
4. **Hoodi readiness & pre-Amsterdam grace:** Prepare clean pre-fork waiting/rollover handling for Hoodi (and any scheduled pre-Amsterdam network) ahead of Hoodi's Amsterdam activation.
5. **Lightweight local single-producer `--dev` mode:** Opt-in untrusted local network producer powered by `@ethereumjs/vm`'s existing `buildBlock()` (which already emits real EIP-7928 BALs + headers) so Ethy can spin up self-contained multi-node local networks for end-to-end testing and debugging with **zero CL/Engine API bloat**.
6. **Dependency hygiene:** Explicitly declare `@ethereumjs/genesis`, `@noble/curves`, and `@noble/hashes` in `packages/ethy/package.json` (eliminating phantom root-hoisted imports per updated `.cursor/rules/ethy-workflow.mdc` §3.1).

---

### Architectural Boundaries & Cost-Benefit Decisions

- **Why `Genesis → BAL` is strictly Amsterdam-and-onwards:** Pre-Amsterdam chains (Mainnet, Sepolia, Hoodi) lack EIP-7928 BALs before their Amsterdam fork block; crossing pre-fork history without `snap/1` would require full historical EVM re-execution. Legacy chains keep `--snap-bootstrap` (or future offline self-proving checkpoint import) for the one-time Day-0 seeder, while **all new Amsterdam+ networks become 100% `snap/1`-free from block `#0`**.
- **Why `--dev` is single-producer & untrusted (explicit non-goal: no Beacon node / Engine API):** Building a real PoS CL or Engine API server would duplicate consensus clients and blur Ethy's execution-free light-node identity. By contrast, `@ethereumjs/vm` `buildBlock()` already executes transactions and produces canonical EIP-7928 `BlockLevelAccessList` + `blockAccessListHash` + `stateRoot` + `receiptTrie` out of the box (~200–300 lines of isolated opt-in dev glue), giving immediate zero-internet, real-TCP end-to-end testing of `Genesis → BAL → BucketSubtreeTrie → ETHY/0` and live hardfork rollovers!
- **Dependency baseline (updated in `.cursor/rules/ethy-workflow.mdc` §3.1):** Active `@ethereumjs/*` workspace packages and version-aligned `@noble/*` cryptography packages are approved production dependencies for `@ethereumjs/ethy`; third-party libraries outside `@ethereumjs/*` and `@noble/*` remain gated on explicit human approval.
- **Zero WASM in libraries (`security.mdc` S3):** All `@ethereumjs/common`, `@ethereumjs/block`, and `@ethereumjs/devp2p` additions stay pure JS.

---

### Upstream Commit Isolation (`D-008`) & Order
Land changes cleanly in atomic dependency order:
1. `@ethereumjs/common` (preset chain registry + Amsterdam/Hegota Geth genesis support + public API snapshot + tests)
2. `@ethereumjs/block` (`createGenesisBlockHeader` helper + public API snapshot + tests)
3. `@ethereumjs/devp2p` (dynamic `findPresetChainConfig` in `commonFromInit` + custom Geth-genesis `ChainConfig` worker test)
4. `@ethereumjs/ethy` (explicit `package.json` deps, dynamic network loader, `--genesis` / `--bootnodes`, `Genesis → BAL` sync transport, pre-Amsterdam Hoodi grace, opt-in `--dev` producer, residual `WP-23` polish, and 3-node loopback devnet tests)

---

### Track A — `@ethereumjs/common` & `@ethereumjs/block` Generic Network & Amsterdam Genesis Support

1. **Dynamic Preset Chain Registry (`packages/common/src/utils.ts`, `index.ts`):**
   - Keep `getPresetChainConfig(chain)` 100% backwards-compatible (existing callers rely on its `Mainnet` default).
   - Export additive, strict helpers:
     - `PRESET_CHAIN_CONFIGS: Readonly<Record<string, ChainConfig>>` (keyed by lowercase preset name, e.g. `mainnet`, `sepolia`, `holesky`, `hoodi`, automatically extensible whenever a new preset is added to `chains.ts`).
     - `findPresetChainConfig(chain: string | number): ChainConfig | undefined` (case-insensitive name or numeric `chainId` lookup; returns `undefined` on unknown input instead of defaulting to `Mainnet`).
     - `listPresetChainNames(): string[]`.
   - Update `config/public-api-snapshots/common.json`.
2. **Amsterdam & Hegota Geth Genesis Support (`packages/common/src/gethGenesis.ts`, `utils.ts`, `types.ts`, `constructors.ts`):**
   - Extend `GethGenesisConfig` with `osakaTime?: number`, `bpo1Time?: number`, `bpo2Time?: number`, `bpo3Time?: number`, `bpo4Time?: number`, `bpo5Time?: number`, `amsterdamTime?: number`, and `hegotaTime?: number`.
   - Extend `forkMap` in `parseGethParams()` (`utils.ts:150-175`) with:
     - `[Hardfork.Amsterdam]: { name: 'amsterdamTime', postMerge: true, isTimestamp: true }`
     - `[Hardfork.Hegota]: { name: 'hegotaTime', postMerge: true, isTimestamp: true }`
   - Extend `GethGenesis` and `GenesisBlockConfig` with optional Amsterdam/post-Cancun genesis header fields (`blobGasUsed?`, `parentBeaconBlockRoot?`, `blockAccessListHash?`, `slotNumber?`) and forward them in `parseGethParams()`.
   - Ensure `parseGethParams()` handles `amsterdamTime === genesisTimestamp` (normalizing genesis-active timestamp forks to `timestamp: 0` cleanly after sort) so `common.setHardforkBy({ blockNumber: 0n, timestamp: genesisTs })` selects `amsterdam` and `common.setForkHashes(genesisHash)` computes the exact EIP-2124 `forkHash`.
   - Preserve backwards compatibility for all existing Geth genesis test fixtures (`packages/common/test/`).
3. **Canonical Genesis Header Helper (`packages/block/src/header/constructors.ts` or `genesis.ts`, `index.ts`):**
   - Export `createGenesisBlockHeader(common: Common, stateRoot: Uint8Array): BlockHeader`:
     - Copies `common`, positions hardfork at `{ blockNumber: 0n, timestamp: common.genesis().timestamp }`, and populates standard EIP-gated genesis defaults matching Ethereum specs and `Blockchain.createGenesisBlock`:
       - `withdrawalsRoot = KECCAK256_RLP` when EIP-4895 active (unless overridden in `common.genesis()`).
       - `blobGasUsed = 0n`, `excessBlobGas = 0n` when EIP-4844 active (unless overridden).
       - `parentBeaconBlockRoot = ZERO_HASH` when EIP-4788 active (unless overridden).
       - `requestsHash = SHA256_NULL` when EIP-7685 active (unless overridden).
       - `blockAccessListHash = KECCAK256_RLP` when EIP-7928 active (unless overridden).
       - `slotNumber = 0n` when EIP-7843 active (unless overridden).
       - PoA (`clique`) `extraData` default matching `blockchain.ts:1293`.
     - Verify unit-test parity: `bytesToHex(createGenesisBlockHeader(common, ChainGenesis[chainId].stateRoot).hash())` matches the canonical genesis hashes of `Mainnet`, `Sepolia`, `Holesky`, and `Hoodi` byte-for-byte!
   - Update `config/public-api-snapshots/block.json`.

---

### Track B — `@ethereumjs/devp2p` Preset Registry & Custom `ChainConfig` Worker Verification

1. **Remove Hardcoded 4-Chain Map (`packages/devp2p/src/worker/host.ts`):**
   - Replace the hardcoded `{ mainnet, sepolia, hoodi, holesky }` map in `commonFromInit()` (`host.ts:137`) with `@ethereumjs/common`'s `findPresetChainConfig(options.chain)`.
   - Keep `ThreadedNetworkInitOptions.chain: WorkerChainId | ChainConfig` (widening `string` preset lookup cleanly while staying backwards-compatible) so any preset chain in `Common` OR any structured-cloned custom `ChainConfig` (from `parseGethGenesis` + `setForkHashes`) works seamlessly in `createThreadedNetwork`.
2. **Custom ChainConfig Round-Trip Verification:**
   - Ensure `commonFromInit()` preserves pre-computed `forkHash` entries and `bootstrapNodes` when passed a custom `ChainConfig`, and selects `defaultHardfork` / `options.hardfork` cleanly (including when `hardfork: 'amsterdam'`).

---

### Track C — `@ethereumjs/ethy` Dependency Hygiene, Dynamic Network Loader, `Genesis → BAL` Sync & Hoodi Pre-Fork Readiness

1. **Fix Phantom Dependencies (`packages/ethy/package.json`):**
   - Add explicit workspace/version-aligned production dependencies:
     - `"@ethereumjs/genesis": "^10.1.3"`
     - `"@noble/curves": "^2.4.0"`
     - `"@noble/hashes": "^2.4.0"`
   - Keep `packages/ethy/package.json` dependency list sorted cleanly (no extraneous third-party packages).
2. **Dynamic Network Resolution & `--genesis` / `--bootnodes` CLI (`packages/ethy/src/net/chainHardfork.ts`, `genesisStatus.ts`, `networkConfig.ts`, `cli/args.ts`):**
   - Replace the hardcoded 4-entry `CHAINS` map (`chainHardfork.ts`) and `GENESIS_HASH` map (`genesisStatus.ts`) with a unified `ResolvedEthyNetwork` resolver:
     - **Built-in preset network (`ethy [mainnet|sepolia|hoodi|holesky|<future-common-chain>]`):** resolves `ChainConfig` via `findPresetChainConfig(name)`, retrieves genesis state root from `ChainGenesis[chainId]?.stateRoot` (or computes it via `genesisMPTStateRoot(getGenesis(chainId))`), and derives `genesisHash` via `createGenesisBlockHeader(common, stateRoot).hash()`.
     - **Custom Geth genesis (`ethy --genesis <path> [--bootnodes <enode,...>] [--network-name <slug>]`):**
       - Reads & validates JSON (bounded size, clear error message on missing/malformed fields).
       - Parses `ChainConfig` via `parseGethGenesis` + `GenesisState` via `parseGethGenesisState`.
       - Computes genesis `stateRoot` via `genesisMPTStateRoot` (with `ethyKeccak256` when supported or standard MPT root), builds genesis header via `createGenesisBlockHeader(common, stateRoot)` → `genesisHash`, and calls `common.setForkHashes(genesisHash)` so EIP-2124 `forkHash` and EIP-868 ENR `eth` entries are 100% live-wire compatible with Geth/Reth/Nethermind/Besu on that custom devnet!
       - Merges CLI `--bootnodes` (parsed via `@ethereumjs/devp2p` `parseEnodeUrl`) into `chain.bootstrapNodes` and passes `--ethy-dns` into `extraDnsNetworks`.
       - Names the data directory cleanly under `<dataDir>/networks/<slug>/` (`slug = --network-name ?? sanitized genesis.name ?? custom-<chainId>-<genesisHash8>`) and guards against cross-genesis collisions via `chain.json` (`chainId` + `genesisHash`).
   - Accept any valid `findPresetChainConfig(arg)` network name as the positional CLI network argument (`cli/args.ts`), removing any hardcoded 4-network allowlist in `args.ts` and `userConfig.ts`.
   - **Deterministic Custody Defaults (zero silent heuristics, avoids the "forgot `--full`" pitfall):**
     - Update `resolveEffectiveCustodyCount(saved, cli)` (`packages/ethy/src/persist/userConfig.ts`) to return `{ count, persistOnBoot, reason }` with a strict, flag-driven precedence (never heuristic peer-count or state-size guessing):
       1. Explicit `--full` → `16` (`persistOnBoot: !noSave`, `reason: 'explicit_full'`)
       2. Explicit `--custody N` → `N` (`persistOnBoot: !noSave`, `reason: 'explicit_custody'`); rejected with a clear error if `--dev` is set and `N < 16`
       3. Saved per-network `userConfig.json` `custodyCount` → `saved.custodyCount` (`persistOnBoot: false`, `reason: 'saved_config'`)
       4. `--dev` → **`16`** (`persistOnBoot: false`, `reason: 'dev_default'`) — VM block production requires full state
       5. `--genesis <path>` or `--sync-mode genesis-bal` → **`16`** (`persistOnBoot: false`, `reason: 'genesis_default'`) — the caller already has 100% of `genesis.json` on disk and downloads 100% of every `eth/71` BAL on the wire anyway; defaulting to `16` makes custom/new devnets work out of the box as full `ETHY/0` seeders without forgetting `--full`, while still letting callers explicitly pass `--custody 2` whenever they want partial custody
       6. Any preset network (`mainnet`, `sepolia`, `hoodi`, future `Common` presets) → **`2`** (`DEFAULT_CUSTODY_COUNT`, `persistOnBoot: false`, `reason: 'default'`)
     - **Transparency & non-pollution:**
       - Always print a clear single-line boot notice when defaulting to `16` via `--genesis` / `genesis-bal` (e.g. `Custody: 16/16 buckets (full — default for --genesis; pass --custody 2 for lightweight partial custody)`) and expose `custodyReason` in `/diagnose`.
       - Because `persistOnBoot` stays `false` for implicit defaults, running `--genesis` or `--dev` never silently overwrites `userConfig.json` for later preset-network runs.
       - If a **preset** Amsterdam-at-genesis network runs `Genesis → BAL` with `custody < 16`, do **not** silently auto-flip to `--full` — emit a single actionable NoticeBoard/log hint (`Bootstrapping via Genesis → BAL with N/16 custody; seeding a new network? Restart with --full to serve all 16 buckets to ETHY/0 peers`).
3. **Standalone Zero-`snap/1` `Genesis → BAL` Sync Transport (`packages/ethy/src/sync/genesisBalBootstrap.ts`, `peerCoordinator.ts`, `machineOrchestrator.ts`):**
   - **When eligible:** `isAmsterdamActiveAtGenesis(chain)` is `true` (i.e. a `Common` positioned at `{ blockNumber: 0n, timestamp: genesis.timestamp }` has `common.isActivatedEIP(7928)`), AND either:
     - `--sync-mode genesis-bal` was requested, OR
     - `--sync-mode auto` finds no existing disk pivot (or `--fresh`) and no ready `ETHY/0` checkpoint peer during initial warmup (or immediately when `--genesis` is passed with no `ETHY/0` peers).
   - **Exact bootstrap flow (zero `snap/1` packets):**
     1. Materialize all genesis `alloc` accounts (104-byte `BinaryAccount`, contract bytecode, storage slots) into `FlatStateManager` and `SnapPivotStore` as pivot `#0` (`blockNumber = 0n`, `stateRoot = genesisHeader.stateRoot`, `blockHash = genesisHash`), recording all 16 buckets closed (`closedBucketsMask = 0xffff` for `--full`, or the node's assigned custody buckets closed while remaining genesis accounts are also resident/persisted for small devnet genesis states so local custody tries build cleanly).
     2. Build initial live `BucketSubtreeTrie`s (`WP-16f`) at anchor `#0` and verify the assembled root matches `genesisHeader.stateRoot` (cryptographic self-check!).
     3. Put genesis header into `RollingBlockStore` and hand off directly to `BalChainStreamer` starting from `#0 + 1` (`#1 → #head`) using our existing batched `eth/71` BAL pipeline (`WP-14` `consumeBALBatch`) — verifying every header's `parentHash`, `blockAccessListHash`, and `stateRoot` (via `BucketSubtreeTrie` root assembly / BAL verification) all the way to live head!
     4. Once caught up, the node immediately advertises `ETHY/0` custody (`ethyDiscoveryTag: true`) and serves verified state chunks, witnesses, and BAL tails to later Ethy peers joining the network!
   - **Guardrail for large/expired networks:** If peer head is far ahead of `#0` and peers return empty `eth/71` BALs for `#1` (e.g. beyond peer BAL retention window), fall back cleanly with a diagnostic (`Peer does not retain BALs back to genesis #1 — trying ETHY/0 peers or SNAP/1 gap-fill`) instead of looping forever.
4. **Hoodi & Pre-Amsterdam Network Readiness (`peerCoordinator.ts`, `spine/types.ts`, `tools/diagnose.ts`):**
   - Detect when `hardforkTracker.currentHardfork()` does **not** yet activate EIP-7928 (e.g. `ethy hoodi` before Hoodi's Amsterdam fork activates, or a custom `--genesis` whose `amsterdamTime` is in the future):
     - Stay connected on `eth/69–71`, keep `HardforkTracker` + `ConsensusTracker` running, and pause `eth/71` BAL streaming cleanly instead of spinning on rejected/empty BAL replies.
     - Surface an explicit status in `/diagnose`, `/p2p`, and `NoticeBoard`: `Pre-Amsterdam (<hardfork>): waiting for Amsterdam activation (<timestamp> or unscheduled)`.
     - Once `HardforkTracker` detects Amsterdam activation (either via wall-clock or verified post-fork header timestamp from `WP-23`), automatically wake the sync/BAL pipeline!
   - *(Note on Hoodi fork config: do **not** invent unconfirmed timestamps in `packages/common/src/chains.ts`. If official Hoodi Amsterdam EL timestamp & CL epoch are verified from upstream specs before implementation, pin them in a clean `@ethereumjs/common` commit; otherwise leave `hoodi` `{ name: 'amsterdam', block: null }` untouched and test pre→post rollover with a Hoodi-derived custom genesis.)*
5. **Close `WP-23` Residual Notes (if still open):**
   - Check the two minor residuals recorded in `PROGRESS.md` **D-189** (`ethySwarmSync.ts` boot hardfork fallback and `userConfig.ts` legacy schema migration check) and close them cleanly in the `ethy` commit if still present.

---

### Track D — Lightweight Single-Producer Local Devnet (`ethy --dev`) (Opt-In Testing & Debugging Mode)

1. **Isolated Opt-In Producer (`packages/ethy/src/dev/devBlockProducer.ts`, `devGenesis.ts`):**
   - Activated **only** by `--dev` (plus optional `--dev-block-time <sec>`, default `4`; `0` = mine on incoming tx only; optional `--genesis <path>` override; `--port <n>` for real TCP RLPx listening so peer nodes can `--connect`).
   - Built-in default dev genesis (`devGenesis.ts`): Amsterdam active at genesis (`timestamp: 0`, `amsterdamTime: 0`, `chainId: 313370` or `13370` so it never collides with Mainnet/Sepolia/Hoodi), 2 deterministic pre-funded accounts with a bold console/TUI notice (`DEV MODE — WELL-KNOWN UNSAFE TEST KEYS; LOCAL TESTING ONLY`).
   - Uses `@ethereumjs/vm` (`createVM` + `buildBlock(vm, { parentBlock, headerData })`) to:
     1. Pull valid pending transactions from `EthyTxPool` (`eth_sendRawTransaction`).
     2. Execute them and seal a canonical EIP-7928 Amsterdam block (`block`, `blockLevelAccessList`, `receipts`, `header.blockAccessListHash`, `header.stateRoot`, `header.slotNumber`).
     3. Publish the sealed bundle directly into Ethy's `RollingBlockStore` (servable over `eth/69–71` to peers!), `FlatStateManager` + `SubtreeCustodyRegistry` (servable over `ETHY/0` to peers!), `RpcBlockWindowStore`, `ETHEconomyDataManager`, and `EthySpine` (so `/live` Plaza, Economy, Contract Intelligence, `/simulate`, and JSON-RPC all update live!).
     4. Broadcast `BLOCK_RANGE_UPDATE` (and `ETHY/0` anchor/subtree updates) to connected peers so Nodes B and C follow in real time!
   - **Honest CL status:** Sets `clStatus = 'p2p_only'` with clear `clStatusReason = 'Local --dev single-authority producer (untrusted; testing only)'` — never impersonates BLS-verified consensus and touches zero `@ethereumjs/beacon-light` code.
   - **Zero runtime overhead in normal mode:** `devBlockProducer.ts` is only instantiated when `--dev` is passed.

---

### Track E — Offline Deterministic CI Verification (`common`, `block`, `devp2p`, `ethy`)

| Layer | What It Verifies | Offline Mechanism |
| :--- | :--- | :--- |
| **1. `@ethereumjs/common` & `@ethereumjs/block` tests** | `findPresetChainConfig` / `listPresetChainNames` (strict `undefined` on unknown, case-insensitive, numeric `chainId`); `parseGethGenesis` with `amsterdamTime` / `hegotaTime` + EIP-7928/7843 genesis fields + `setForkHashes`; `createGenesisBlockHeader` exact hash parity against `Mainnet`, `Sepolia`, `Holesky`, and `Hoodi` plus an Amsterdam-at-genesis custom chain. | Pure unit tests (`< 1 s`). |
| **2. `@ethereumjs/devp2p` tests** | `commonFromInit` resolving presets dynamically; `createThreadedNetwork` accepting a `parseGethGenesis`-built custom `ChainConfig` (verifying `forkHash`, `nextFork`, and `bootstrapNodes` survive worker init). | `inProcess` worker test (`< 1 s`). |
| **3. `@ethereumjs/ethy` 3-Node Standalone Custom Devnet E2E (`test/genesisBalDevnet.spec.ts`)** | **Node A (`--dev` — auto `16/16`):** boots custom Amsterdam-at-genesis JSON, accepts real signed txs (ETH transfer + contract deploy + `SSTORE` + log), seals real blocks `#1..#5` with EIP-7928 BALs via `@ethereumjs/vm` `buildBlock`. **Node B (`--genesis` + `--connect A` — auto `16/16`):** syncs `#0 → #5` via **standalone `Genesis → BAL` (zero `snap/1`!)**, verifies balances/code/storage/`eth_call`, and activates live `ETHY/0` full-custody serving without needing `--full`. **Node C (`--genesis --custody 2` + `--connect B`):** overrides to `2/16` partial custody, joins Node B via **`ETHY/0`**, and resolves verified state end-to-end! | Real `127.0.0.1` loopback TCP / `inProcess` RLPx (`< 10 s`, zero external internet). |
| **4. `@ethereumjs/ethy` Pre-Amsterdam Guard, Custody Defaults & CLI Tests (`test/customNetwork.spec.ts`)** | `--genesis` + `--bootnodes` + `--network-name` CLI parsing & `chain.json` mismatch guard; `resolveEffectiveCustodyCount` matrix (`--genesis` → `16` non-persisted, `--genesis --custody 2` → `2`, `--dev --custody 2` → error, preset → `2`, saved config precedence); pre-Amsterdam network (e.g. Hoodi pre-fork or future `amsterdamTime`) enters clean wait state without spamming BAL errors and wakes on rollover; `Genesis → BAL` graceful fallback when peer lacks BALs from `#1`. | Deterministic unit + mock coordinator tests (`< 2 s`). |

---

### Acceptance Criteria (Coordinator Gate for `DONE`)
- [x] **Track A:** `@ethereumjs/common` exports `PRESET_CHAIN_CONFIGS`, `findPresetChainConfig`, `listPresetChainNames`, and supports `amsterdamTime`/`hegotaTime` + EIP-7928/7843 fields in `parseGethGenesis`; `@ethereumjs/block` exports `createGenesisBlockHeader` verified byte-for-byte against `Mainnet`, `Sepolia`, `Holesky`, and `Hoodi` genesis hashes.
- [x] **Track B:** `@ethereumjs/devp2p` `commonFromInit` uses `findPresetChainConfig` (no hardcoded 4-chain map) and accepts custom Geth-genesis `ChainConfig` cleanly.
- [x] **Track C:** `packages/ethy/package.json` explicitly declares `@ethereumjs/genesis`, `@noble/curves`, and `@noble/hashes`; Ethy has zero hardcoded 4-network tables; `--genesis` + `--bootnodes` + standalone `Genesis → BAL` sync works with zero `snap/1` on Amsterdam-at-genesis networks; deterministic custody defaults (`--genesis`/`genesis-bal`/`--dev` → `16` non-persisted with transparent boot log, overridable via `--custody N` except `--dev`; presets → `2` with actionable hint); pre-Amsterdam networks (Hoodi pre-fork) enter clean wait state and wake on rollover.
- [x] **Track D:** Opt-in `ethy --dev` produces real VM-executed EIP-7928 blocks + BALs and serves them over `eth/71` + `ETHY/0` with clear untrusted-dev labeling and zero CL bloat.
- [x] **Track E & Gates:** Atomic **D-008** commits (`common` → `block` → `devp2p` → `ethy`); `npm run tsc`, full `npm test`, `npm run spellcheck`, Biome, and `node --test scripts/public-api-snapshot.spec.mjs` all green across all touched packages.

---

## 2. Concrete Implementation Plan (Planner — Grok 4.7)

### Design Refinements (D-191)

- **Four commits, one repo.** Order is `@ethereumjs/common` → `@ethereumjs/block` → `@ethereumjs/devp2p` → `@ethereumjs/ethy`. Each commit is green alone (`tsc`, package `npm test`, Biome, spellcheck, and `node --test scripts/public-api-snapshot.spec.mjs` when that commit changes an export). No `protocols` edit: the wire does not change.
- **One preset map.** `PRESET_CHAIN_CONFIGS` is the only table. `getPresetChainConfig` stays "unknown → Mainnet" and stays case-sensitive (`'SEPOLIA'` still falls through to Mainnet). `findPresetChainConfig` is the strict, case-insensitive lookup and returns `undefined` on a miss. Adding a preset later is one entry in that map plus the existing `chains.ts` export. Do not scan module exports.
- **Timestamp-at-genesis normalization already exists.** `parseGethParams` (`utils.ts`, the loop that sets `hf.timestamp = 0` when it equals the genesis timestamp) already covers every timestamp fork. Do not add a second pass. Tests lock `amsterdamTime` and `hegotaTime` on that path.
- **Empty block-access-list hash is not the header default.** `headerEipHardforkDefaults` fills EIP-7928 with 32 zero bytes. An empty access list is RLP `0xc0`, whose hash is `KECCAK256_RLP` (same value `balPipeline.spec.ts` uses). `createGenesisBlockHeader` must set that hash itself when EIP-7928 is active and `common.genesis()` does not override it.
- **String worker chains follow `defaultHardfork`.** Today `commonFromInit` forces `'london'` whenever `options.chain` is a string, while the four presets declare `defaultHardfork: 'prague'`. Both branches become `options.hardfork ?? chain.defaultHardfork ?? 'london'`. Tests that needed London pass `hardfork: 'london'`. Do not weaken those assertions.
- **Genesis → BAL cannot reconstruct pre-Amsterdam history.** It runs only when EIP-7928 is active at block 0. A Hoodi-style wait parks `eth/71` BAL streaming, then wakes the **existing** ETHY/0-then-snap selector. It does not later switch into Genesis → BAL.
- **`--connect` beats immediate Genesis → BAL.** A joiner that dials a seeder uses the ETHY/0 path (today `explicitConnect` already forces mode `ethy`). Node C in the devnet test is that joiner. `--sync-mode genesis-bal` is the only flag that forces Genesis → BAL while `--connect` is set.
- **Saved custody does not leak across networks.** `config.json` lives on the data-dir root, not per network. A saved Sepolia `--custody 2` must not override the Genesis → BAL / `--dev` default of 16. Explicit `--full` and `--custody` still win. Implicit 16 is not written back, so a later preset run still sees the saved dial.
- **Alloc cap.** More than `50_000` genesis accounts refuses Genesis → BAL with a clear error (Mainnet-sized allocations stay on snap / ETHY). The devnet fixture stays far under the cap. File reads refuse above `32 MiB` before `JSON.parse`.
- **Hoodi timestamps stay untouched.** `packages/common/src/chains.ts` Hoodi `amsterdam` / `hegota` rows keep `block: null` and no invented timestamp. Pre-fork tests use a custom genesis.
- **No new phase.** Do not extend `EthyPhase`. Materialize pivot `#0` while booting, then enter `BAL_CATCHUP`. Add `SyncTransport` value `'genesis-bal'`. Pre-Amsterdam wait is a spine field, not a phase.
- **One block-commit path.** The `--dev` producer seals with `buildBlock`, then commits through the same helper the BAL streamer uses after a verified bundle. Do not write a second economy / RPC / spine / serve update.
- **Unsafe dev keys are a boot warning, not a per-block log.** One `console.error` before the TUI attaches, plus one `NoticeBoard` line. No `console.log` from the producer loop. `EthyCore` still does not import the TUI.
- **`--dev` does not start a light client.** `clStatus = 'p2p_only'`, `clStatusReason = 'Local --dev single-authority producer (untrusted; testing only)'`. No `@ethereumjs/beacon-light` import from `src/dev/`.

### Design locks

| Topic | Lock |
| --- | --- |
| Commit order | `common` → `block` → `devp2p` → `ethy` |
| Preset miss | `findPresetChainConfig` → `undefined`. `getPresetChainConfig` → `Mainnet`. Case fold only on `find*` |
| Worker chain type | `WorkerChainId = string`. Unknown name throws `Unsupported worker chain: <name>` |
| Worker hardfork | `options.hardfork ?? chain.defaultHardfork ?? 'london'` |
| Custom fork hashes | `setForkHashes(genesisHash)`, then copy `forkHash` onto the `ChainConfig` passed to the worker |
| Genesis → BAL gate | EIP-7928 active at `{ blockNumber: 0n, timestamp: genesis.timestamp }` |
| Alloc / file caps | `50_000` accounts, `32 MiB` file |
| Custody precedence | `--full`, then `--custody`, then saved **only on preset runs**, then `--dev` → 16, then `--genesis` / `genesis-bal` → 16, else `2` |
| `--dev` partial custody | `--custody` below 16 throws. `--full` is allowed |
| `--dev` + snap | `--sync-mode snap` and `--snap-bootstrap` throw |
| Network args | Positional name and `--genesis` together throw. `--dev` plus a positional name throws. `--network-name` without `--genesis` or `--dev` throws |
| Empty BAL fallback | Two empty `eth/71` replies for block `#1` from every connected ETH peer, then one diagnostic. No spin |
| Dev chain | `chainId` `313370`, name `dev`, `amsterdamTime` `0`, genesis timestamp `0` |
| Dev block time | Default `4`. `0` seals only when the pool is non-empty or `sealOnce()` is called. Tests call `sealOnce()` |
| Diagnostics | `NoticeBoard` / `recordDiagnostic` / one dev-key `console.error`. No per-block console |

### Implementation order

1. **Commit 1 — `@ethereumjs/common`** (Track A registry + Geth genesis fields)
2. **Commit 2 — `@ethereumjs/block`** (Track A `createGenesisBlockHeader`)
3. **Commit 3 — `@ethereumjs/devp2p`** (Track B)
4. **Commit 4 — `@ethereumjs/ethy`** (Tracks C, D, E, and the two `WP-23` residuals)

---

### Commit 1 — `@ethereumjs/common`

**Registry** in [`packages/common/src/utils.ts`](../../common/src/utils.ts):

```ts
export const PRESET_CHAIN_CONFIGS: Readonly<Record<string, ChainConfig>>

export function findPresetChainConfig(chain: string | number): ChainConfig | undefined

export function listPresetChainNames(): string[]
```

Build the record from `Mainnet`, `Sepolia`, `Holesky`, `Hoodi` keyed `mainnet`, `sepolia`, `holesky`, `hoodi`. `listPresetChainNames` returns those keys in that order. Numeric lookup matches `chainId` (first hit; the four ids are unique). String lookup lowercases and trims. Empty string → `undefined`.

Replace the body of `getPresetChainConfig` with: exact match on the lowercase key or numeric id, otherwise `Mainnet`. Do not route it through `findPresetChainConfig`, or `'SEPOLIA'` would stop returning `Mainnet`.

**Geth config** [`packages/common/src/gethGenesis.ts`](../../common/src/gethGenesis.ts) `GethGenesisConfig` gains optional `osakaTime`, `bpo1Time`, `bpo2Time`, `bpo3Time`, `bpo4Time`, `bpo5Time`, `amsterdamTime`, `hegotaTime` (`number`). The `forkMap` in `parseGethParams` already has Osaka and the `bpo*` rows. Add:

- `[Hardfork.Amsterdam]: { name: 'amsterdamTime', postMerge: true, isTimestamp: true }`
- `[Hardfork.Hegota]: { name: 'hegotaTime', postMerge: true, isTimestamp: true }`

**Header fields.** Add optional hex fields, same style as `requestsHash`:

- `GethGenesis`: `blobGasUsed?`, `parentBeaconBlockRoot?`, `blockAccessListHash?`, `slotNumber?`
- `GenesisBlockConfig` in [`types.ts`](../../common/src/types.ts): the same four, optional
- `parseGethParams` copies them onto `params.genesis` only when the JSON has them. No invented defaults in `common`.

`createCommonFromGethGenesis` stays as it is. Callers that need fork hashes pass `genesisHash` (Ethy does, after commit 2).

**Changelog** [`packages/common/CHANGELOG.md`](../../common/CHANGELOG.md) `## Unreleased`: one bullet for the registry, one for Amsterdam / Hegota genesis times and the four header fields.

**Snapshot:** regenerate `config/public-api-snapshots/common.json`.

**Tests** (extend `packages/common/test/chains.spec.ts` and the existing geth-genesis spec; do not duplicate fixtures):

| Case | Expect |
| --- | --- |
| `findPresetChainConfig('HoOdI')` and `560048` | Hoodi |
| `findPresetChainConfig('nope')`, `''`, `42` | `undefined` |
| `listPresetChainNames()` | `mainnet`, `sepolia`, `holesky`, `hoodi` |
| `getPresetChainConfig('nope')` and `'SEPOLIA'` | Mainnet (unchanged) |
| `getPresetChainConfig('sepolia')` and `11155111` | Sepolia |
| Genesis JSON with `amsterdamTime` equal to the genesis timestamp | that row's `timestamp` is `0` after parse; `setHardforkBy({ blockNumber: 0n, timestamp })` selects `amsterdam` |
| `hegotaTime` later than `amsterdamTime` | both rows kept, Hegota after Amsterdam |
| `amsterdamTime` in the future, genesis timestamp earlier | genesis hardfork is the previous timestamp fork, not Amsterdam |
| Existing geth fixtures with no new fields | same parsed hardfork list as today |
| JSON that includes `blockAccessListHash` and `slotNumber` | both land on `common.genesis()` |

---

### Commit 2 — `@ethereumjs/block`

**New export** in [`packages/block/src/header/constructors.ts`](../../block/src/header/constructors.ts) (re-exported by the header barrel, so `index.ts` needs no extra line):

```ts
export function createGenesisBlockHeader(common: Common, stateRoot: Uint8Array): BlockHeader
```

- Throw if `stateRoot.length !== 32`.
- `const positioned = common.copy()`. Never mutate the caller's `Common`.
- `positioned.setHardforkBy({ blockNumber: 0n, timestamp: BigInt(positioned.genesis().timestamp ?? 0) })`.
- Build `HeaderData` from `positioned.genesis()`, `number: 0`, and `stateRoot`.
- When the EIP is active **and** genesis did not set the field:
  - EIP-4895 `withdrawalsRoot = KECCAK256_RLP`
  - EIP-4844 `blobGasUsed = 0n`, `excessBlobGas = 0n`
  - EIP-4788 `parentBeaconBlockRoot = new Uint8Array(32)`
  - EIP-7685 `requestsHash = SHA256_NULL`
  - EIP-7928 `blockAccessListHash = KECCAK256_RLP` (do not use the zero default)
  - EIP-7843 `slotNumber = 0n`
- PoA (`consensusType() === 'poa'`): if genesis `extraData` is non-empty, keep it; otherwise `concatBytes(new Uint8Array(32), new Uint8Array(65))` (same bytes as `blockchain.ts` `createGenesisBlock`).
- Return `createBlockHeader(headerData, { common: positioned })`. Genesis headers for the four presets must validate. Do not pass `skipConsensusFormatValidation` on this helper.

**Changelog** one `## Unreleased` bullet. Regenerate `config/public-api-snapshots/block.json`.

**Tests** `packages/block/test/header/genesisHeader.spec.ts`:

| Case | Expect |
| --- | --- |
| Mainnet, Sepolia, Holesky, Hoodi with `ChainGenesis[id].stateRoot` | `bytesToHex(header.hash())` equals the four hashes now hardcoded in `packages/ethy/src/net/genesisStatus.ts` |
| Caller `Common` hardfork after the call | unchanged |
| Custom chain, Amsterdam at genesis, empty alloc root `KECCAK256_RLP` | header `blockAccessListHash` equals `KECCAK256_RLP`, `slotNumber` is `0n` when EIP-7843 is active, hash is stable across two calls |
| Clique chain with empty `extraData` | `extraData.length === 97` |
| Genesis that already sets `blockAccessListHash` | that value is kept |
| `stateRoot` of length `31` | throws |

---

### Commit 3 — `@ethereumjs/devp2p`

[`packages/devp2p/src/worker/protocol.ts`](../../devp2p/src/worker/protocol.ts): `export type WorkerChainId = string`.

[`packages/devp2p/src/worker/host.ts`](../../devp2p/src/worker/host.ts) `commonFromInit`:

- Delete the four-entry `chains` map and the direct `Mainnet` / `Sepolia` / `Hoodi` / `Holesky` imports if nothing else in the file uses them.
- String branch: `const resolved = findPresetChainConfig(options.chain)`. Miss → throw `Unsupported worker chain: ${options.chain}` (same message as today).
- Object branch: unchanged (`options.chain` is the `ChainConfig`).
- Both branches: `const hardfork = (options.hardfork ?? chain.defaultHardfork ?? 'london') as Hardfork`.
- A custom `ChainConfig` that already has `forkHash` on its hardfork rows must survive `new Common({ chain, hardfork })`. Do not recompute hashes inside the worker. Bootstrap nodes on that object stay on the `Common` (`chain.bootstrapNodes`).

Search tests for `chain: 'mainnet' | 'sepolia' | 'hoodi' | 'holesky'` without `hardfork`. If a test asserted London-era behavior only because of the old string default, pass `hardfork: 'london'` at that call. Production Ethy already passes an explicit hardfork.

**Test** `packages/devp2p/test/worker/customChainInit.spec.ts` (`inProcess: true`, no sockets, no timers):

| Case | Expect |
| --- | --- |
| `chain: 'hoodi'` | resolves (no throw). `options.hardfork: 'amsterdam'` is the active hardfork |
| `chain: 'no-such-net'` | throws `Unsupported worker chain` |
| `parseGethGenesis` chain, `amsterdamTime` at genesis, `setForkHashes(genesisHash)`, `forkHash` copied onto the config, `bootstrapNodes` one entry, `hardfork: 'amsterdam'` | worker telemetry fork hash equals that `forkHash`, next fork matches the schedule, bootstrap node is still present |

Changelog one bullet. Regenerate `config/public-api-snapshots/devp2p.json` because `WorkerChainId` widened.

---

### Commit 4 — `@ethereumjs/ethy`

#### Dependencies — `packages/ethy/package.json`

Add, without reordering the lines already there:

- `"@ethereumjs/genesis": "^10.1.3"` next to the other `@ethereumjs/*` dependencies
- `"@noble/curves": "^2.4.0"` and `"@noble/hashes": "^2.4.0"` next to `@awasm/noble`

No other new dependency. These match the ranges already used by sibling packages. The imports already exist (`peerCoordinator.ts`, `crypto/keccak.ts`, and others).

#### Resolved network — new [`packages/ethy/src/net/networkConfig.ts`](../src/net/networkConfig.ts)

```ts
export type CustodyReason =
  | 'explicit_full'
  | 'explicit_custody'
  | 'saved_config'
  | 'dev_default'
  | 'genesis_default'
  | 'default'

export type ResolvedEthyNetwork = {
  slug: string
  chain: ChainConfig
  chainId: bigint
  hardfork: string
  genesisHash: string
  genesisStateRoot: Uint8Array
  genesisHeaderRlp: Uint8Array
  genesisAlloc: GenesisState | undefined
  amsterdamAtGenesis: boolean
  amsterdamActivateAt: bigint | undefined
  bootnodes: PeerInfo[]
  source: 'preset' | 'genesis' | 'dev'
}

export function isAmsterdamActiveAtGenesis(chain: ChainConfig): boolean

export function resolvePresetNetwork(name: string): ResolvedEthyNetwork

export function resolveGenesisFile(opts: {
  filePath: string
  bootnodes: string[]
  networkName?: string
  readFile?: (path: string) => Uint8Array
}): ResolvedEthyNetwork

export function slugFromGenesis(name: string | undefined, chainId: number, genesisHash: string): string
```

`isAmsterdamActiveAtGenesis`: copy the chain, `setHardforkBy({ blockNumber: 0n, timestamp: genesis timestamp })`, return `isActivatedEIP(7928)`.

`amsterdamActivateAt`: smallest hardfork timestamp whose fork activates EIP-7928, or `undefined` when that row has no timestamp (Hoodi today).

**Preset path.** `findPresetChainConfig(name)`. Miss → throw `Unsupported network for P2P: ${name}` (same text `chainConfigForNetwork` throws today). State root from `ChainGenesis[chainId].stateRoot`. Do not call `genesisMPTStateRoot` for presets. Header from `createGenesisBlockHeader`. `genesisAlloc` is `undefined` on this path (presets do not materialize Mainnet). `hardfork` from `activeHardfork(chain)`. `slug` is the lowercase preset name.

**Genesis file path.** `readFile` defaults to `node:fs` `readFileSync`. This module may import `node:fs` (Ethy is the Node client; `common` / `block` stay browser-safe). Refuse `byteLength > 32 * 1024 * 1024`. `JSON.parse` failure names the path. `parseGethGenesis` + `parseGethGenesisState`. `genesisMPTStateRoot(alloc)` for the state root (standard MPT; do not pass a custom hasher — genesis roots in clients are standard keccak). `createGenesisBlockHeader`, then `common.setForkHashes(header.hash())`, then copy each `forkHash` back onto `chain.hardforks` so the worker clone keeps them. `hardfork` is that positioned hardfork name. Also set `chain.defaultHardfork` to it.

`--bootnodes`: split commas, `parseEnodeUrl` each entry, drop duplicate node ids, append to the `PeerInfo` list. A bad URL throws before P2P starts. Also append a `bootstrapNodes` entry on `chain` when the parsed URL has ip, port, and id, so `Common` discovery sees the same peers.

**Slug.** `networkName` if passed, otherwise genesis `name`, otherwise `custom-<chainId>-<first 8 hex chars of the hash without 0x>`. Sanitize: lowercase, any run of characters outside `a-z`, `0-9`, and `-` becomes one `-`, trim `-`, max 32 characters. Empty after sanitize throws. Preset slugs are not sanitized again.

`chain.json` stays the job of `SnapPivotStore.ensureMeta` (it already throws on genesis-hash or chain-id mismatch). Pass `slug` as `network` and the computed hash as `genesisHash`. Do not add a second guard.

#### CLI — [`packages/ethy/src/cli/args.ts`](../src/cli/args.ts)

`EthySyncMode` gains `'genesis-bal'`.

New fields on `EthyCliArgs`:

```ts
genesisPath?: string
bootnodeUrls: string[]
networkName?: string
dev: boolean
devBlockTimeSec: number
```

Flags:

- `--genesis <path>`
- `--bootnodes <enode://...[,enode://...]>` (repeatable; comma-separated also accepted)
- `--network-name <slug>`
- `--dev`
- `--dev-block-time <sec>` (integer `>= 0`, default `4`)

Positional token: accept it when `findPresetChainConfig` hits. Remove the help line that lists only four names. Help text lists the new flags in the usage block and says presets come from `@ethereumjs/common`, plus `--genesis` for a Geth file.

Reject:

- positional network together with `--genesis` or `--dev`
- `--network-name` without `--genesis` or `--dev`
- `--dev` together with `--sync-mode snap` or `--snap-bootstrap`
- `--sync-mode genesis-bal` together with `--snap-bootstrap` or `--sync-mode` repeated into snap
- `--dev-block-time` without `--dev`
- `--custody` below `16` when `--dev` (after the existing `--full` + `--custody` check)

`parseEthySnapPolicy`: `'genesis-bal'` returns `{ gapFill: false, immediate: false }` (same as `ethy`). Fallback snap is a later, explicit transport flip, not the boot policy.

`parseOllamaModelArg`: replace `KNOWN_NETWORKS` with `findPresetChainConfig(next) !== undefined`, so a future preset is not eaten as an Ollama model name.

#### Custody — [`packages/ethy/src/persist/userConfig.ts`](../src/persist/userConfig.ts)

```ts
export function resolveEffectiveCustodyCount(
  saved: EthyUserConfig | undefined,
  cli: EthyCliArgs,
): { count: number; persistOnBoot: boolean; reason: CustodyReason }
```

`savedApplies` is false when `cli.dev`, `cli.genesisPath`, or `cli.syncMode === 'genesis-bal'`. Otherwise a saved `custodyCount` is step 3.

| Input | Result |
| --- | --- |
| `--full` | `16`, persist unless `--no-save`, `explicit_full` |
| `--custody N` (and not `--dev` with `N < 16`, which already threw) | `N`, persist unless `--no-save`, `explicit_custody` |
| preset + saved `2` | `2`, no persist, `saved_config` |
| `--genesis` + saved `2` | `16`, no persist, `genesis_default` |
| `--dev` + saved `2` | `16`, no persist, `dev_default` |
| `--genesis --custody 4` | `4`, persist, `explicit_custody` |
| preset, nothing saved | `2`, no persist, `default` |

Update `test/custodyClientLeverage.spec.ts` expectations to include `reason`.

Boot notice, only when `reason` is `genesis_default` or `dev_default`, one `NoticeBoard` line:

`Custody: 16/16 buckets (full — default for --genesis; pass --custody 2 for lightweight partial custody)`

Use `--dev` in that sentence when the reason is `dev_default`. Put `custodyReason` on the spine and on the `/diagnose` summary.

When a **preset** runs with `amsterdamAtGenesis` and `count < 16` and mode is genesis-bal, one notice, no auto-flip:

`Bootstrapping via Genesis → BAL with N/16 custody; seeding a new network? Restart with --full to serve all 16 buckets to ETHY/0 peers`

#### Call-site cleanup

- [`chainHardfork.ts`](../src/net/chainHardfork.ts): delete `CHAINS`. `chainConfigForNetwork` calls `resolvePresetNetwork(name).chain`.
- [`genesisStatus.ts`](../src/net/genesisStatus.ts): delete `GENESIS_HASH`. `networkGenesisHash` / `genesisStatusFields` / `p2pHandshakeStatusFields` take the hash from `resolvePresetNetwork`. Add `genesisStatusFieldsFor(resolved)` for custom networks (`td: '0x00'`, `bestHash` and `genesisHash` from `resolved.genesisHash`, `latestBlock: '0x00'`). Honest earliest stays in `withHonestEarliest`.
- [`cli/main.ts`](../src/cli/main.ts) and [`createEthyNode.ts`](../src/core/createEthyNode.ts): resolve once, thread `ResolvedEthyNetwork` into the coordinator, the worker `chain` + `hardfork` + `bootnodes` + status fields, and `SnapPivotStore.open({ network: slug, chainId, genesisHash })`.

#### Genesis → BAL — new [`packages/ethy/src/sync/genesisBalBootstrap.ts`](../src/sync/genesisBalBootstrap.ts)

```ts
export const MAX_GENESIS_ALLOC_ACCOUNTS = 50_000

export type GenesisBalResult =
  | { ok: true; stateRoot: Uint8Array }
  | { ok: false; reason: 'alloc_too_large' | 'state_root_mismatch' | 'no_alloc' }

export async function materializeGenesisPivot(opts: {
  alloc: GenesisState
  expectedStateRoot: Uint8Array
  stateManager: FlatStateManager
  snapStore: SnapPivotStore
  registry: SubtreeCustodyRegistry
  custodyBuckets: readonly number[]
  fullCustody: boolean
}): Promise<GenesisBalResult>
```

Steps, and no `snap/1` send anywhere in this file:

1. Count accounts. Above the cap → `{ ok: false, reason: 'alloc_too_large' }`. Preset `genesisAlloc === undefined` is `{ ok: false, reason: 'no_alloc' }` (caller must not start this mode).
2. Write every account as a 104-byte `BinaryAccount` through `putSnapBinaryAccountsBatch` (balance, nonce, code hash, storage root). Store code and storage slots the same way the snap ingest path already does. Do not construct `Account` inside the loop.
3. Pivot record: block `0n`, `stateRoot`, `blockHash` = genesis hash. `closedBucketsMask = 0xffff` when `fullCustody`, otherwise only the assigned buckets. For a small alloc the **bytes** of every account are still stored, so the trie can include them. Closed mask is about serving, not about dropping genesis bytes.
4. Build the 16 bucket subtree tries from those accounts and `assembleRootBranch`. Compare to `expectedStateRoot`. Mismatch → `{ ok: false, reason: 'state_root_mismatch' }` and do not mark the pivot servable.
5. On success the caller stores the genesis header in `RollingBlockStore`, sets `spine.pivotBlockNumber = 0n`, `spine.lastVerifiedBlockNumber = 0n`, `spine.phase = 'BAL_CATCHUP'`, `spine.syncTransport = 'genesis-bal'`, and starts `BalChainStreamer` at `#1`.

**When the coordinator starts it** ([`peerCoordinator.ts`](../src/net/peerCoordinator.ts)):

- Not eligible unless `resolved.amsterdamAtGenesis`.
- Eligible and start immediately when `--sync-mode genesis-bal`, or when `--genesis` / `--dev` is set and there is no `--connect` and no on-disk pivot (or `--fresh`).
- Eligible on `--sync-mode auto` for a preset only when `genesisAlloc` is present (it is not, for the four presets today) **and** there is no pivot **and** no ETHY/0 seeder. With `genesisAlloc === undefined`, auto keeps today's selector.
- `--connect` without `--sync-mode genesis-bal` keeps the ETHY/0 path.

**Empty BAL fallback.** In the genesis-bal catch-up, an empty body for block `#1` is a peer fault (Law 1: rest that peer, do not stall the bucket). After every connected `eth/71` peer has failed that request twice, one diagnostic:

`Peer does not retain BALs back to genesis #1 — trying ETHY/0 peers or SNAP/1 gap-fill`

Then set `syncTransport` to `'ethy'` if any ETHY seeder is connected, else to `'snap'` only when snap gap-fill is still allowed (`--ethy-only` was not set). If neither is available, stay in `BAL_CATCHUP` with the notice and do not poll in a tight loop (the existing follower interval is enough). Tests call the streamer tick directly.

**Partial-custody hint** for presets is the notice above. Custom `--genesis` already defaulted to 16.

#### Pre-Amsterdam wait

Spine field (add on [`spine/types.ts`](../src/spine/types.ts)):

```ts
amsterdamWait?: { hardfork: string; activateAt?: bigint }
```

When `!resolved.amsterdamAtGenesis` and the tracker hardfork does not activate EIP-7928:

- Stay on `eth/69–71`. Do not construct a BAL catch-up. Do not log per tick.
- Set `amsterdamWait` from `tracker.snapshot()` (`hardfork`, `activateAt` from `resolved.amsterdamActivateAt`).
- `/diagnose`, `/p2p`, and one `NoticeBoard` line: `Pre-Amsterdam (<hardfork>): waiting for Amsterdam activation (<decimal timestamp> or unscheduled)`.
- `HardforkTracker.onChange`: if the new hardfork activates EIP-7928, clear `amsterdamWait` and run the normal auto selector (ETHY/0, then snap gap-fill). Do not call `materializeGenesisPivot`.

Hoodi with `{ name: 'amsterdam', block: null }` takes the `unscheduled` text. A custom genesis with a future `amsterdamTime` prints that timestamp.

#### WP-23 residuals

- [`ethySwarmSync.ts`](../src/sync/ethySwarmSync.ts) `onBalRange` (~line 1225): stop calling `activeHardfork(chain)`. Add `hardforkSource: () => string` to the swarm options (the coordinator passes `() => tracker.currentHardfork()`). For each block with `headerRlp.length > 0`, decode with `hardforkForHeaderRlp(headerRlp, chain, hardforkSource())`. Peek miss uses `hardforkSource()`.
- [`userConfig.ts`](../src/persist/userConfig.ts): add `loadUserConfig(dataDir): { status: 'missing' | 'current' | 'legacy' | 'incompatible'; config?: EthyUserConfig }`.
  - No file → `missing`.
  - `schemaVersion === 1` → `current`.
  - Object with no `schemaVersion` but a valid `ai` / `custodyCount` shape → `legacy`, config reported as schema `1`.
  - `schemaVersion > 1` → `incompatible`, no config.
  - `mergeUserConfig` on `incompatible` writes nothing (already true; keep the warning).
  - `mergeUserConfig` on `legacy` copies the file to `config.json.bak` once (skip if the bak exists) then writes schema `1`.
  - `readUserConfig` stays for callers that only need a config: `undefined` on `missing` and `incompatible`.

#### Track D — [`packages/ethy/src/dev/devGenesis.ts`](../src/dev/devGenesis.ts) and [`devBlockProducer.ts`](../src/dev/devBlockProducer.ts)

`devGenesis()` returns a `GethGenesis` object (not a file): `chainId: 313370`, `name: 'dev'`, `timestamp: '0x0'`, `amsterdamTime: 0`, `gasLimit: '0x1c9c380'`, difficulty `0x0`, and two allocations of `1000` ETH (`1000000000000000000000` wei):

| Account | Address | Private key (well-known local-tooling keys; unsafe) |
| --- | --- | --- |
| 0 | `0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266` | `0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80` |
| 1 | `0x70997970c51812dc3a010c7d01b50e0d17dc79c8` | `0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d` |

`--dev` without `--genesis` feeds that object through the same resolver as a file (`source: 'dev'`, slug `dev` unless `--network-name`). `--dev --genesis <path>` uses the file and still runs the producer.

`createDevBlockProducer` is called only from `createEthyNode` / the CLI when `cli.dev` is true. Normal boots do not import the sealing loop.

```ts
export type DevBlockProducer = {
  start(): void
  stop(): void
  sealOnce(): Promise<void>
}

export function createDevBlockProducer(opts: {
  vm: VM
  pool: EthyTxPool
  blockTimeSec: number
  commitBlock: (sealed: {
    blockRlp: Uint8Array
    headerRlp: Uint8Array
    balRlp: Uint8Array
    receipts: Uint8Array[]
  }) => Promise<void>
}): DevBlockProducer
```

`start`: if `blockTimeSec > 0`, `setInterval` of `blockTimeSec * 1000` (the timer must not keep the process alive) calls `sealOnce`. `blockTimeSec === 0` installs no timer. `sealOnce` is the test entry.

`sealOnce`:

1. `takePendingRaw()` on the pool (new method below). Empty and `blockTimeSec === 0` → return. Empty and timer mode → still seal an empty block (so followers advance).
2. `buildBlock(vm, { parentBlock, headerData })` with timestamp = parent + `blockTimeSec` (or `+ 1` when block time is `0`), `slotNumber` = parent slot + `1n` when EIP-7843 is active.
3. `addTransaction` each raw tx. A tx that throws is dropped (diagnostic), not fatal.
4. `build()`. Require `block.header.blockAccessListHash` equals the builder BAL hash.
5. `commitBlock` with the sealed bytes. `commitBlock` is the shared helper extracted in [`balSync.ts`](../src/sync/balSync.ts) (name it `commitVerifiedLocalBlock`) that updates `RollingBlockStore`, `FlatStateManager`, `SubtreeCustodyRegistry`, `RpcBlockWindowStore`, `ETHEconomyDataManager`, and spine head fields, then `putServableBlock` + `BLOCK_RANGE_UPDATE`. The streamer uses it too. One implementation.

**Pool** [`packages/ethy/src/txpool/pool.ts`](../src/txpool/pool.ts): add `takePendingRaw(): Uint8Array[]` that returns the raw txs in admission order and clears them (and `dropPooledTx` each hash on the worker). `submitRawTransactionHex` behavior stays.

**CL:** when `dev`, do not construct the beacon runner. Set the two spine CL fields to the locked strings.

#### Tests (Track E)

`test/customNetwork.spec.ts` (under 2 s, no TCP):

| Case | Expect |
| --- | --- |
| `--genesis ./g.json --bootnodes enode://... --network-name lab` | args fields set; unknown positional still throws |
| positional `hoodi` | accepted via `findPresetChainConfig` |
| positional `nope` | throws |
| `--genesis` plus positional | throws |
| `--dev --custody 2` | throws |
| `--dev --sync-mode snap` | throws |
| custody matrix in the lock table | exact `{ count, persistOnBoot, reason }` |
| slug sanitize and `custom-<id>-<8 hex>` fallback | stable |
| genesis file over `32 MiB` | throws, names the path |
| `chain.json` hash mismatch on second open | throws (existing store error) |
| alloc `50_001` accounts | `alloc_too_large` |
| tiny alloc whose MPT root is wrong on purpose | `state_root_mismatch` |
| future `amsterdamTime` | `amsterdamWait` set, diagnose text contains the timestamp, no BAL request sent |
| Hoodi-shaped chain with no Amsterdam timestamp | diagnose text contains `unscheduled` |
| tracker `evaluate` past that timestamp | `amsterdamWait` cleared, selector runs, still no `materializeGenesisPivot` |
| two empty `#1` BAL replies | one diagnostic, transport leaves `genesis-bal`, no tight loop |
| `ethySwarmSync` header on each side of a fork timestamp | `hardforkForHeaderRlp` per header, not the boot string |
| `config.json` with no `schemaVersion` | `legacy`; first merge writes `config.json.bak` once |
| `schemaVersion: 2` | `incompatible`; file bytes unchanged |

`test/genesisBalDevnet.spec.ts` (in-process RLPx, same shape as [`test/custodyEthyLoopback.spec.ts`](../test/custodyEthyLoopback.spec.ts), budget under 10 s, no `setTimeout` sleeps — poll or `sealOnce`):

- **Node A** `--dev`, custody 16, `sealOnce` five times. Include one legacy or type-2 value transfer, one contract create, one `SSTORE`, and one log. Assert each sealed header `blockAccessListHash` matches the BAL.
- **Node B** `--genesis` of A's genesis, `--connect` A is **not** set for the BAL path: B has no ETHY checkpoint and syncs `#0` through `#5` from A's `eth/71` BALs. Assert zero snap message codes on B's session. Assert balance, code, storage, and a local `eth_call`. Assert B advertises ETHY/0 full custody.
- **Node C** `--genesis` same file, `--custody 2`, `--connect` B. Assert C's transport is `ethy` (not genesis-bal), custody mask is 2 buckets, and an account in a covered bucket matches B.
- Node A `clStatus === 'p2p_only'` and the reason string matches the lock.

Update usage-text tests if a spec snapshots `printEthyUsage()`.

#### Gates for this commit

`npm run tsc` in `ethy`. `npm test` in `ethy`. `npm run spellcheck` for the touched files. Biome on touched files. No public-API snapshot in `ethy` (the package has no snapshot). Do not edit `packages/common/src/chains.ts` Hoodi rows.

---

## 3. Implementation Notes & Deviations (Implementer — Composer 2.5)

- **Commits 1–3** landed (`common`, `block`, `devp2p`) per D-008 on branch `is-it-ethy-or-ai`.
- **Commit 4 (`ethy`):** dynamic `ResolvedEthyNetwork`, `--genesis` / `--bootnodes` / `--dev` CLI, custody precedence with `reason`, `genesisBalBootstrap` (`materializeGenesisPivot` + coordinator wiring, pre-Amsterdam `amsterdamWait`), explicit `package.json` deps. `amsterdamActivateAt` reads the `amsterdam` hardfork row timestamp only (no `setHardforkBy` probe loop — it threw on presets).
- **Commit 5 (Track D):** `--dev` producer (`devBlockProducer`, Merkle VM state for `buildBlock`, `commitVerifiedLocalBlock`, `takePendingRaw`, coordinator + CLI wiring, `setAdvertiseBlockRange` on first seal).
- **Commit 6 (Track E):** `loadUserConfig().status`, genesis-bal empty-BAL hook in `BalChainStreamer`, coordinator `onGenesisBalEmpty` + peer-head `seedBalCatchUp`, single-block genesis-bal catch-up (no batch at pivot #0), `devBlockProducer.spec.ts`; `genesisBalDevnet.spec.ts` scaffold **skipped** (loopback eth/71 BAL fetch still timing out — peer head visible, verified stays #0).
- **Coordinator Review Pass (**D-193**, Gemini 4 Neon — `DONE`):**
  - Fixed wire encoding in `src/dev/blockWireEncoding.ts` (`ethBodyRlpFromBlock` uses `block.raw().slice(1)` so legacy txs are not double-RLP-encoded; `receiptsEth69RlpFromReceipts` emits canonical bloom-free `eth/69` tuples).
  - Fixed `createDevSealingStateManager` (`src/dev/devVmState.ts`) ordering (`putAccount` → `putCode` → `putStorage` → `flush`) so genesis storage roots survive; added `osakaTime: 0` to `devGethGenesisObject` (`src/net/networkConfig.ts`) for EIP-7825 `maxTransactionGasLimit`.
  - Upgraded `materializeGenesisPivot` (`src/sync/genesisBalBootstrap.ts`) to emit real `createMerkleProof` left/right proof sidecars + `closedMask` so `ETHY/0` peers can sync directly from genesis-bal nodes without `snap/1`.
  - Fixed `--bootnodes` vs `--connect` shadowing in `src/cli/args.ts`, `--dev --genesis` precedence & Amsterdam-at-genesis guard in `src/cli/main.ts`, custom `ChainConfig` threading across `createEthyNode` / `tui/session` / `ConsensusTracker` / `EthySwarmSynchronizer`, `custodyFastOnboard` + `ETHY/0` seeder deadlock in `tryLockSyncTransport`, `replayAppliedBalBlocksForSlab` + `ethySwarmSync` async slab replay ordering (fixing BAL clobber on custody bucket close), `parsePivotHeaderFromBlockHeadersPayload` DoS `try/catch`, pre-Amsterdam `amsterdamWait` scoping + `/p2p` + `/diagnose` telemetry + rollover wake, and `@noble/hashes/sha3.js` ESM specifiers.
  - Added Clique PoA `createGenesisBlockHeader` test in `@ethereumjs/block`, unskipped and completed the full 3-node loopback E2E in `test/genesisBalDevnet.spec.ts` (real legacy transfer + EIP-1559 contract deploy + `SSTORE` + `LOG0` + `eth_call` + zero `snap/1` + Node C `2/16` `ETHY/0` closure), and expanded `test/customNetwork.spec.ts` (`92` common / `120` block / `303` devp2p / `810` ethy tests, `17/17` public API snapshots, `tsc`, Biome, and `spellcheck` all green).
