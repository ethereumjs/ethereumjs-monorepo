# WP-23a: Arbitrary & Preset Network Discovery, Standalone `Genesis → BAL` Sync, Hoodi Readiness & Local `--dev` Producer

- **Status:** `READY_FOR_PLANNING` *(Coordinator analysis & scope complete — **D-190**; ready for Planner Grok 4.7)*
- **Holistic Domain:** `#3 Protocol Evolution & Live Hardforks` + `#7 Real-World Network Topology & Bootstrap` ([`HOLISTIC-MATRIX.md`](../HOLISTIC-MATRIX.md))
- **Dependencies:** `WP-14` (`DONE`), `WP-16f` (`DONE`), `WP-22` (`DONE`), `WP-23` (`DONE`)
- **Coordinator:** Gemini 4 Neon
- **Planner:** *(Grok 4.7 — ready to pick up)*
- **Implementer:** *(unassigned)*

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
- [ ] **Track A:** `@ethereumjs/common` exports `PRESET_CHAIN_CONFIGS`, `findPresetChainConfig`, `listPresetChainNames`, and supports `amsterdamTime`/`hegotaTime` + EIP-7928/7843 fields in `parseGethGenesis`; `@ethereumjs/block` exports `createGenesisBlockHeader` verified byte-for-byte against `Mainnet`, `Sepolia`, `Holesky`, and `Hoodi` genesis hashes.
- [ ] **Track B:** `@ethereumjs/devp2p` `commonFromInit` uses `findPresetChainConfig` (no hardcoded 4-chain map) and accepts custom Geth-genesis `ChainConfig` cleanly.
- [ ] **Track C:** `packages/ethy/package.json` explicitly declares `@ethereumjs/genesis`, `@noble/curves`, and `@noble/hashes`; Ethy has zero hardcoded 4-network tables; `--genesis` + `--bootnodes` + standalone `Genesis → BAL` sync works with zero `snap/1` on Amsterdam-at-genesis networks; deterministic custody defaults (`--genesis`/`genesis-bal`/`--dev` → `16` non-persisted with transparent boot log, overridable via `--custody N` except `--dev`; presets → `2` with actionable hint); pre-Amsterdam networks (Hoodi pre-fork) enter clean wait state and wake on rollover.
- [ ] **Track D:** Opt-in `ethy --dev` produces real VM-executed EIP-7928 blocks + BALs and serves them over `eth/71` + `ETHY/0` with clear untrusted-dev labeling and zero CL bloat.
- [ ] **Track E & Gates:** Atomic **D-008** commits (`common` → `block` → `devp2p` → `ethy`); `npm run tsc`, full `npm test`, `npm run spellcheck`, Biome, and `node --test scripts/public-api-snapshot.spec.mjs` all green across all touched packages.

---

## 2. Concrete Implementation Plan (Planner — Grok 4.7)

*(Ready for Grok 4.7 — inspect current repo state after `WP-23`, fill exact file map, interfaces, edge cases, and test inventory, update `PROGRESS.md` to `PLANNED`, run `npm run spellcheck`, and make the standing local commit.)*

---

## 3. Implementation Notes & Deviations (Implementer — Composer 2.5)

*(Pending.)*
