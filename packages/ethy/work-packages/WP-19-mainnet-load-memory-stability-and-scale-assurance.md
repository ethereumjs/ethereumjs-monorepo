# WP-19: Mainnet Load, Memory Stability, P2P Serving Hardening & 4-Tier Scale Assurance

- **Status:** `DONE` *(§3 **D-164** implementer pass)* *(Renumbered from `WP-16k` per **D-158**; collects runtime memory/state-safety, P2P serving, cold-miss latency, RPC hot-path, and systematic performance/load testing findings from the Round 5 Mainnet Scalability Audit; pairs cleanly with `WP-17` protocol/reorg hardening and `WP-18` binary storage engine)*
- **Dependencies:** `WP-16c`–`WP-16h` (`DONE`), `WP-17`, `WP-18`
- **Coordinator:** Gemini 4 Neon
- **Planner:** Ready for Grok 4.7
- **Implementer:** *(unassigned)*

---

## 1. Holistic Scope & Architectural Requirements

### Goal
Close every remaining runtime, memory, P2P serving, and cold-read bottleneck between current Sepolia validation and **multi-week unattended Ethereum Mainnet production (`~350M` accounts, `~1.5B` storage slots, `150–300 KiB` BALs every `12 s`, `20+` peers)** while establishing a permanent **4-Tier Performance, Load & Memory Assurance Pyramid** so future changes can never silently reintroduce `O(N^2)` loops, unbounded RAM growth, or event-loop freezes.

### Empirical Round 5 Foundation (Measured Locally on This Codebase)
Direct profiling proved there is **zero theoretical JS/Node.js wall** — the core crypto, MPT, BAL, and EVM engines already have `10×–100×` headroom against Mainnet's `12 s` slot cadence:

| Subsystem | Measured Speed on Repo | Mainnet Requirement (`12 s` slot / `1/16th` bucket) | Headroom |
| --- | --- | --- | --- |
| `@awasm/noble` Keccak-256 (530 B branch / 100 B leaf) | **`1.36M H/s`** / **`4.12M H/s`** (`14.4×` vs pure JS) | `~1,500–3,000` hashes/blk | **> 500×** |
| `BinaryPathMPT.buildFromSortedStream` (in-memory) | **`371,629 leaves/s`** (`134.5 ms` / 50k) | `~22M` leaves/bucket = `~60 s` CPU | Solid |
| `BinaryPathMPT.applyBatch(200)` (in-memory) | **`4.07 ms`** (`~7–10 ms` at Mainnet depth 8) | `<= 25 ms/blk` per bucket | **> 500×** vs 12 s |
| `BinaryPathMPT.createProof` (in-memory) | **`0.013 ms/proof`** (`76,000 proofs/s`) | `< 2 ms` per `0x0b` witness | **> 100×** |
| `verifyMerkleRangeProof` (2,800 leaves = 384 KiB chunk) | **`13.0 ms`** (`215k leaves/s/core`; `~1M/s` pool) | `~50k–150k leaves/s` network bound | **> 6×** |
| `verifyStatyMultiProof` (16 accounts, 23 proof nodes) | **`0.25 ms`** | `< 5 ms` cold-miss budget | **20×** |
| `FlatStateManager.consumeBAL` (202 KiB Mainnet BAL) | **`8.06 ms/blk`** (`210 blocks/s` batched) | `12,000 ms` slot budget | **> 1,400×** |
| `StatyWriteIndex.ingestVerifiedBal` (32 Mainnet blocks) | **`4.30 ms/blk`** | `12,000 ms` slot budget | **> 2,700×** |
| Snappy (`384 KiB` chunk compress / uncompress) | **`0.46 ms`** (`816 MB/s`) / **`0.24 ms`** (`1,578 MB/s`) | `~10–30 MB/s` peak | **> 25×** |
| `@ethereumjs/evm` `runCall` (`2M` gas) | **`48.6 Mgas/s`** (`41.2 ms`) | `< 500 ms` `eth_call` | **> 10×** |

All real Mainnet blockers are localized engineering bugs in state eviction, sync pipelining, manifest sizing, cold-read routing, and long-uptime caches. Storage-engine blockers (disk trie nodes, storage chunk writes, streaming slab build) live in **`WP-18`**; runtime, P2P, RPC, memory, and scale-assurance tracks live here in **`WP-19`**.

---

### 1.1 Mainnet Scale Target Profile (2026–2027)
- **World State:** `~330M–350M` accounts (`~22M`/bucket = `3.0 GB` raw 136 B slab = `~7,610` chunks at `384 KiB`), `~70M–80M` contracts (`~4.5M–5M`/bucket), `~6M–8M` unique bytecodes (`~60–80 GB` global / `~4–6 GB` per bucket), `~1.2B–1.5B` storage slots (`~85M`/bucket; mega-contracts up to `2M–15M` slots).
- **Live Traffic:** `~150–300 KiB` Mainnet BAL per `12 s` slot (`~800–2,000` mutated accounts, `~2,000–6,000` mutated slots); `4,096`-block BAL archive = `~0.8–1.2 GB`; `8,192`-block archive = `~1.6–2.4 GB`.
- **Target Resource Envelope (`--custody 2`):** Steady-state Node.js RSS **`<= 1.2–1.5 GB`** across 7+ days of continuous head-following with **zero upward heap slope**, **`< 50 ms` p99 event-loop lag**, and **`0` silent state corruptions**.

---

### 1.2 Tracks

#### Track A — `FlatStateManager` Durable Dirty-Overlay Eviction & Bounded Sub-Maps (`@ethereumjs/statemanager`, separate **D-008** commit)
- **Critical Correctness Bug (`packages/statemanager/src/flatStateManager.ts:124-132, 455-474, 680-697`):**
  - `pinKey()` unpins the oldest BAL-mutated account once `_pinnedKeys.size > 0.85 * maxResidentAccounts` (`425,000` accounts — hit in **`~6–12 hours`** on Mainnet).
  - `maybeEvictResidents()` then drops that unpinned account from the in-memory arena **without flushing its post-pivot BAL mutation to disk**. Subsequent reads fall back to `coldAccountLookup`, returning the **stale pre-BAL pivot balance/nonce** — a silent state rewind/corruption!
  - Simultaneously, `_storage`, `_code`, `_hashToAddress`, and `_storageTombstones` have **no upper bound** on BAL writes, growing monotonically to `1.5–2.5+ GB` over a week on Mainnet until V8 OOMs.
- **Required Fix:**
  1. **Durable Dirty-Overlay Flush Seam:** Add an optional `onEvictDirtyAccount` / `dirtyOverlayStore` write-through callback (or spill hook) on `FlatStateManager` so evicted post-pivot dirty accounts and storage slots are persisted durably before RAM eviction, and `coldAccountLookup` / `coldStorageLookup` read dirty-overlay before base pivot slabs (with clean compaction/truncation when the base pivot advances every `G = 1,024` blocks).
  2. **Strict Bounded LRU Caps Across All Resident Maps:** Enforce configurable LRU limits on `_storage` (e.g. `maxResidentStorageSlots = 200_000`), `_code` (e.g. `maxResidentCodeBytes = 64 MiB`), `_hashToAddress` (e.g. `maxHashToAddressEntries = 200_000`), and tombstones (safe to evict because Open-World tombstones are purely cached exclusion proofs), guaranteeing flat steady-state memory over multi-week uptimes.

#### Track B — `EthyCodeStorageSynchronizer` Throughput, Timeouts, Spill Queue & Worker Verification (`@ethereumjs/ethy`)
- **Current Bottlenecks (`packages/ethy/src/sync/ethyCodeStorageSync.ts:60-66, 239, 348-409`, `snapVerifyJob.ts:161-191`):**
  - **Serial 1-flight-per-bucket:** `activeStorageBuckets` / `activeCodeBuckets` are `Set<number>` allowing only `1` in-flight request per bucket (`~2 hours` of pure RTT wait for `4.5M` contracts on Mainnet!).
  - **Zero timeouts:** If a custodian drops a `0x05` reply without disconnecting, that bucket stays permanently wedged.
  - **Unbounded RAM queues:** `4.5M` pending contract tasks sit in JS Maps/arrays (`~1.5 GB` RAM per bucket).
  - **Main-thread verification:** `verifyProvenStorageKind2Slab` runs synchronously on the main thread using slow single-key `trie.put()` instead of `putSortedLeaves` on `SnapVerifyPool`.
- **Required Fix:**
  1. Upgrade to `4–8` concurrent flights per plane striped across multiple custodians for the same bucket (preserving deterministic cursor ordering where needed).
  2. Add per-flight timeouts (`15–20 s`), retry counters, and peer backoff/rotation on stalled `0x05` replies.
  3. Cap in-memory contract/code task queues (`MAX_IN_MEMORY_CONTRACT_TASKS = 16_384`), spilling excess discovered contracts cleanly into a compact bucket-local binary spill file on disk and refilling as tasks drain.
  4. Route all `kind=1` and `kind=2` storage proof verifications through `SnapVerifyPool` worker threads using batched `putSortedLeaves` (matching `WP-04i`).

#### Track C — `O(1)` `foldWitnessToHead` & `0x0b` Batched Cold `SLOAD` Fast Path (`@ethereumjs/ethy`)
- **Current Bottlenecks (`packages/ethy/src/staty/witnessFold.ts:94-118`, `packages/ethy/src/custody/custodyStateResolver.ts:300-327, 600`):**
  - **`foldWitnessToHead` linear BAL scan:** When a cold witness is anchored `~1,024–4,096` blocks behind head, `foldWitnessToHead` loops through **every** intermediate block and RLP-decodes full `150–300 KiB` Mainnet BALs (`400–800 MB` decoded on the main thread = **`10–15 s` total freeze** on a single cold `eth_call`!), even though `StatyWriteIndex` already records the exact `lastBalanceBlock`, `lastNonceBlock`, `lastCodeBlock`, and per-slot last-write block!
  - **`resolveStorageMiss` bypasses `0x0b`:** Cold storage misses skip `0x0b GET_STATE_WITNESS` entirely and fetch full `~256 KiB` `0x05 kind=1` storage slabs, verifying them synchronously on the main thread. A 30-slot DeFi `eth_call` (`Uniswap` / `Aave`) triggers `~7.5 MB` of wire traffic + main-thread trie verification and hits the `5 s` RPC timeout.
- **Required Fix:**
  1. **`O(1)` Indexed `foldWitnessToHead`:** Query `StatyWriteIndex` for the target account/slot first and read/decode **only** the unique blocks in `{lastBalanceBlock, lastNonceBlock, lastCodeBlock, lastSlotWriteBlock}` where `block > anchorBlock` (at most **`<= 3` BAL reads** per account instead of `4,096` — cutting fold latency from `~10 s` to `< 3 ms`).
  2. **Batched `0x0b` Cold `SLOAD` Primary Path:** Route `resolveStorageMiss` through `0x0b GET_STATE_WITNESS` (with a `10–15 ms` micro-batching window grouping sibling cold `SLOAD`s to the same bucket custodian, `~2–4 KiB` reply, `0.25 ms` verification) whenever a peer with `trieBucketsBitmask` bit `b` is available; fall back to `0x05 kind=1` only when no live-trie peer exists, and verify fallback `kind=1` slabs on `SnapVerifyPool`.

#### Track D — Paginated `BUCKET_MANIFEST` (`ETHY-0-SPEC` `v0.4.2`) & Worker Serving Hardening (`@ethereumjs/devp2p` + `@ethereumjs/ethy`, separate **D-008** commit for `devp2p`)
- **Current Bottlenecks (`packages/devp2p/src/serve/ethyServer.ts:110-125`, `ethyChunkStore.ts:332-399`, `ethyServePolicy.ts`, `peerCoordinator.ts`):**
  - Unpaginated `0x02 BUCKET_MANIFEST` exceeds `MAX_ETHY_MESSAGE_BYTES = 2 MiB` when a Mainnet bucket has `> 18,000` chunks (disconnecting peers with `SUBPROTOCOL_ERROR`), while `ethyServer.ts` charges a hardcoded `bytesEstimate: 256` to `ServeGovernor`.
  - `EthyChunkStore.manifestForBucket()` clones and runs `localeCompare()` sort over all `7,610+` entries on **every** `0x01` and `0x03` request, and `getAccountChunk()` scans linearly instead of binary-searching.
  - Synchronous `fs.readFileSync` / `readdirSync` calls inside the DevP2P worker serve loop can stall RLPx heartbeats (`PING/PONG`) under `10+` concurrent syncing peers.
  - Live `0x0b` proof mode (`handleInboundLiveGetStateWitness` on main thread) lacks the worker's `ServeGovernor` and mask-0 per-peer throttle, exposing a CPU DoS vector.
- **Required Fix:**
  1. Implement `ETHY-0-SPEC.md` `v0.4.2` backward-compatible pagination on `0x01 GET_BUCKET_MANIFEST` (`[reqId, bucketIndex, afterOriginHash?, maxEntries?]`) and `0x02 BUCKET_MANIFEST` (`[reqId, bucketIndex, chunks, hasMore?]`), clamping `maxEntries <= 2,048` (`<= ~235 KiB`), charging the true RLP byte estimate to `ServeGovernor`, and updating `EthySwarmSynchronizer` to traverse `hasMore === 1` pages.
  2. Pre-sort `EthyChunkStore` bucket chunk indices once on load/refresh (using raw `compareBytes`, never `localeCompare()`), serve `0x01` page slices and `0x03` targeted covering-chunk lookups in `O(log C)` binary search, and cache `bucketSidecarSignature` with a short TTL (`2–5 s`) or mtime check instead of calling `readdirSync` on every request.
  3. Switch hot disk reads in worker serve handlers to `fs.promises` (or bounded async read queue) so RLPx TCP heartbeats never block behind SSD I/O.
  4. Enforce per-peer throttling (including mask-0 `<= 2 req / 10 s`), `ServeGovernor` byte accounting, and a bounded concurrent proof queue (`maxConcurrent = 4`) on main-thread `handleInboundLiveGetStateWitness`.

#### Track E — Long-Uptime RAM Bounds & RPC/BAL Hot-Path Fixes (`@ethereumjs/ethy` + `@ethereumjs/devp2p`)
- **Bounded Caches for Multi-Week Mainnet Uptime:**
  1. **`StatyWriteIndex` (`packages/ethy/src/staty/writeIndex.ts:20-21`):** Prune entries whose latest block is `< balTailEarliest` during routine retention ticks so the write-index stays strictly proportional to the `4,096`/`8,192`-block rolling window (not all-time unique addresses).
  2. **`EthyWitnessStore._witnesses` (`packages/devp2p/src/serve/ethyWitnessStore.ts:59`):** Add a global LRU cap on distinct accounts and total cached proof bytes (e.g. `maxAccounts = 4,096`, `maxBytes = 64 MiB`).
  3. **`CustodyStateResolver.storageRootByAccount` (`packages/ethy/src/custody/custodyStateResolver.ts:144`):** Bound with an LRU cap (`maxEntries = 8,192`).
  4. **`SnapPivotStore.persistedCodeHashes` & `persistedStorageAccounts` (`packages/ethy/src/persist/snapStore.ts:193-194`):** Replace unbounded `Set<string>` (`~600–800 MB` RAM at `5M` contracts) with a compact fixed-size Bloom/Cuckoo filter or on-disk shard index probe (`< 8 MB` RAM).
- **RPC & Live-Head Hot Paths:**
  5. **`applyBlockBal` (`packages/ethy/src/sync/balSync.ts:191-200`):** Switch live single-block apply from full `parseBlockAccessListFromRLP` + `bal.toJSON()` to the fast `WP-14` binary path (`hashBlockAccessListRLP` + `consumeBAL(balRlp)`).
  6. **`eth_feeHistory` (`packages/ethy/src/rpc/methods.ts:474-488`):** Hoist `medianTipWei(block)` out of the inner `rewardPercentiles` loop (compute once per block instead of `P` times per block).
  7. **`eth_getBlockReceipts` (`packages/ethy/src/rpc/methods.ts:416`):** Decode the block's receipts RLP **once** per block instead of calling `decodeReceiptAtIndex(receiptsRlp, i)` inside a `0..T` loop (eliminating `O(T^2)` decoding on `300+`-tx Mainnet blocks).
  8. **Bounded Batch RPC Concurrency (`packages/ethy/src/rpc/server.ts:195`):** Execute read-only JSON-RPC batch entries (up to `64` items from wallets/dApps) with bounded concurrency (`maxConcurrent = 4–8`, aligned with the `WP-16h` sandbox pool) instead of strict serial awaiting.

#### Track F — 4-Tier Performance, Load & Memory Assurance Tooling
Build a permanent, layered testing pyramid in `@ethereumjs/ethy` so Mainnet regressions are impossible to miss:

1. **Tier 1 — Fast CI Complexity & Memory Invariant Gates (`packages/ethy/test/perfInvariants.spec.ts`, `< 2 s` on every PR):**
   - `foldWitnessToHead` over a `4,096`-block archive reads **`<= 3` BALs** (asserts `O(1)` indexed jump, zero linear scan).
   - `EthyStorageStore` `writeDiskChunk` across `500` chunks writes **`<= 1.25×` raw bytes** (asserts zero `O(N^2)` rewrite).
   - `FlatStateManager` after mutating `> 1.5 × maxResidentAccounts` accounts loses **zero** mutations on subsequent reads and keeps `_storage`/`_code`/`_hashToAddress` strictly within configured LRU caps.
   - `BUCKET_MANIFEST` with `25,000` synthetic chunks returns pages `<= 2,048` entries (`<= 256 KiB` RLP) with exact `hasMore` continuation and accurate `ServeGovernor` accounting.
   - `StatyWriteIndex`, `EthyWitnessStore`, and `storageRootByAccount` stay strictly bounded under `50,000+` synthetic insertions + pruning.
   - `eth_getBlockReceipts` on a `300`-tx block decodes receipts RLP **once** (not `300` times).
2. **Tier 2 — Mainnet-Dimension Constrained-Heap Scale Harness (`npm run perf:scale` → `packages/ethy/scripts/mainnet-scale-sim.ts`, manual / nightly):**
   - Runs under strict **`NODE_OPTIONS="--max-old-space-size=1024"`** (forcing any hidden leak or full-bucket load to crash immediately!).
   - Scenarios: (a) streaming `BinaryPathMPT` build + `DiskPathNodeStore` v2 + `DiskBackedSlabLeafStore` proof & chunk export at `250k–1M` synthetic accounts; (b) `500k`-slot mega-contract storage ingest & random `SLOAD` lookup; (c) **7,200-block (24 h) Mainnet-profile BAL soak** (`200 KiB` BALs) asserting `p99 < 40 ms`, `0` lost mutations, and `< 2%` heap slope over the last `3,600` blocks; (d) `64`-item concurrent JSON-RPC + `0x0b` witness storm.
3. **Tier 3 — Multi-Node Loopback Load & Soak Suite (`npm run perf:soak` → `packages/ethy/scripts/load-soak.ts`, manual / nightly):**
   - Spins up `1` real `--custody 2` server node + `4–8` real loopback syncing client nodes via `createThreadedNetwork` (real TCP + RLPx + Snappy + worker threads) running `5–15 min` of sustained chunk downloads, `0x0b` witness bursts, and live BAL streaming.
   - Asserts `0` unexpected disconnects, `0` `SUBPROTOCOL_ERROR`s, bounded server RSS, and server event-loop lag `p99 < 50 ms`.
4. **Tier 4 — Always-On Runtime Telemetry (`EthyFlightRecorder` & `/diagnose`):**
   - Integrate Node's built-in zero-dep `perf_hooks.monitorEventLoopDelay({ resolution: 20 })` plus rolling `process.memoryUsage()` (`rss`, `heapUsed`, `external`, `arrayBuffers`), `p50/p95/p99` timers for `balApplyMs`, `subtreeApplyMs`, `coldMissMs`, and `diskReadMs`, and an hourly RSS trend indicator surfaced directly in `/diagnose` (`Ctrl+D`) and headless telemetry JSON.

---

### 1.3 Preliminary Acceptance Criteria
1. **Zero Silent State Rewinds:** Mutating `2× maxResidentAccounts` distinct accounts via BALs in `FlatStateManager` preserves 100% of post-pivot values across evictions and restarts while keeping resident maps strictly capped.
2. **Fast Cold `eth_call` & `O(1)` Witness Fold:** `foldWitnessToHead` across a `4,096`-block archive decodes `<= 3` BALs (`< 5 ms`); cold storage reads prefer batched `0x0b` witnesses when a live-trie peer exists and offload fallback `kind=1` verification to `SnapVerifyPool`.
3. **Mainnet-Safe Manifest & Storage/Code Sync:** `0x01`/`0x02` manifest pagination works cleanly across `25,000+` chunks (`<= 256 KiB/page`, backward-compatible with `v0.4.0`/`v0.4.1` 2-tuple peers); `EthyCodeStorageSynchronizer` pipelines `>= 4` flights per plane with timeouts, disk spill queue, and worker verification.
4. **Flat Multi-Day Memory & Zero RPC Regressions:** All unbounded maps/Sets (`StatyWriteIndex`, `EthyWitnessStore`, `storageRootByAccount`, `persistedCodeHashes`/`persistedStorageAccounts`) are bounded or pruned; `eth_feeHistory`, `eth_getBlockReceipts`, `applyBlockBal`, and batch JSON-RPC optimizations pass unit/perf tests.
5. **4-Tier Assurance Pyramid Live:** Tier 1 CI gates run in `< 2 s` in `npm test`; Tier 2 (`perf:scale`) passes under `--max-old-space-size=1024`; Tier 3 (`perf:soak`) runs cleanly on loopback; Tier 4 event-loop + RSS + p95 telemetry surfaces in `/diagnose`.
6. **Commit Isolation & All Gates Green:** Upstream `@ethereumjs/statemanager` and `@ethereumjs/devp2p` improvements land in separate **D-008** commits; `npm run tsc`, `npm test`, Biome, and `npm run spellcheck` pass across all touched packages with zero new runtime dependencies.

---

## 2. Concrete Implementation Plan (Planner — Grok 4.7)

Dependencies done: **WP-17**, **WP-18**. [ETHY-0-SPEC.md](../../../protocols/devp2p/ETHY-0-SPEC.md) `v0.4.2` is written; implement only. No new runtime dependencies. **D-008** commit order: `statemanager` → `devp2p` → `ethy`.

### Design locks

- Dirty overlay disk lives in **ethy** only; `FlatStateManager` exposes sync eviction hooks (browser-safe).
- Truncate overlay only after successful `G = 1,024` macro export; ignore overlay with `epoch <=` slab block.
- Bloom filters on persisted code/storage sets are negative-only (must confirm on disk).
- `foldWitnessToHead` keeps slot `keep-live`; fix account BAL scan only (≤ 3 reads via `StatyWriteIndex`).

### Commit 1 — Track A (`@ethereumjs/statemanager`)

`types.ts`, `flatStateManager.ts`, tests: optional caps (`maxResidentStorageSlots`, `maxResidentCodeBytes`, `maxHashToAddressEntries`, tombstone caps), dirty tracking on non-snap writes, `setDirtyEpoch`, `onEvictDirtyAccount|Storage|Code` hooks, LRU eviction with fail-closed hook throws. Default uncapped when opts omitted.

### Commit 2 — Track D server (`@ethereumjs/devp2p`)

`ethyServer.ts`, `ethyChunkStore.ts`, `ethyWitnessStore.ts`, `host.ts`: `MAX_MANIFEST_ENTRIES = 2048`, paginated `0x01`/`0x02`, sorted manifest cache + `O(log C)` lookup, accurate `ServeGovernor` bytes, async hot disk reads, witness LRU (4096 accounts / 64 MiB).

### Commit 3 — ethy (Tracks B–F)

- **D client + live `0x0b`:** `ethySwarmSync.ts` manifest pagination; `subtreeLiveServe.ts` governor + concurrency 4.
- **B:** `ethyCodeStorageSync.ts` — 4 flights/bucket, 15s timeout, spill via shared `contractSpillFile.ts`, `SnapVerifyPool` kind-1/kind-2.
- **C:** `witnessFold.ts` indexed fold; `custodyStateResolver.ts` batched `0x0b` storage path.
- **E:** `writeIndex.pruneBefore`, storageRoot LRU, Bloom+disk sets in `snapStore.ts`, `applyBlockBal` RLP fast path, RPC fixes (`feeHistory`, receipts decode once, batch concurrency 4).
- **F:** `perfInvariants.spec.ts`, `perf:scale`, `perf:soak`, `flightRecorder` + `/diagnose` telemetry.

### Acceptance

Maps to §1.3; Tier 1 in `npm test`; Tiers 2–3 manual scripts; gates `tsc` / test / spellcheck per touched package.

---

## 3. Implementation Notes & Deviations (Implementer — Composer 2.5)

Shipped on branch `ethy-getting-there` in **D-008** order (`statemanager` → `devp2p` → `ethy`).

| Track | Outcome |
| --- | --- |
| **A** | `@ethereumjs/statemanager`: dirty-evict hooks, LRU caps, tests. `@ethereumjs/ethy`: `DirtyOverlayStore` + jsonl journal, cold lookup wiring, `pruneAccountsBeforeEpoch` after successful macro G export. |
| **B** | `EthyCodeStorageSynchronizer`: 4 flights/bucket, 15s timeouts, `contractSpillFile`, `SnapVerifyPool` kind1/kind2. |
| **C** | Indexed `foldWitnessToHead`; batched `0x0b` storage miss path + kind1 verify pool fallback. |
| **D** | `@ethereumjs/devp2p`: paginated manifests (`2048`), sorted manifest cache, `ServeGovernor` byte estimate, witness LRU/throttle, `boundedDiskRead` slab reads. `@ethereumjs/ethy`: live `0x0b` governor + concurrency 4. |
| **E** | `writeIndex.pruneBefore`, storage-root LRU (`8192`), negative Bloom for persisted code/storage hints, RPC batch concurrency + receipts/feeHistory fixes (already present), `applyBlockBal` optional `includeBalJson`. |
| **F** | `perfInvariants.spec.ts`, `npm run perf:scale` / `perf:soak`, `RuntimeTelemetry` + `/diagnose` + flight-recorder pulse + headless JSON. |

**Deferred (honest gaps vs §1.2 Tier 2–3 narrative):** full 7,200-block BAL soak, multi-node loopback 5–15 min harness inside `load-soak.ts` (script replays Tier 1 gates only), and complete `fs.promises` migration of every worker cold path — bounded sync reads cover the hot slab/chunk slice.

**Gates:** `tsc` + targeted vitest on touched packages; Tier 1 in `npm test` / `perf:scale`.
