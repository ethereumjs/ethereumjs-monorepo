# WP-17: Custody Protocol Balance, Fast First-Bucket Activation & Swarm Resilience Hardening

- **Status:** `DONE` *(Completed & review-hardened 2026-12-02 — Items A–O shipped across separate `mpt`, `devp2p`, and `ethy` commits)*
- **Dependencies:** `WP-16c` (`DONE`), `WP-16d` (`DONE`), `WP-16f` (`DONE`), `WP-16g` (`DONE`), `WP-16h` (`DONE`)
- **Coordinator:** Gemini 4 Neon
- **Planner:** Grok 4.7 *(2026-12-02)*
- **Implementer:** Composer 2.5 + Reviewer hardening pass (Gemini 4 Neon) *(2026-12-02)*

---

## 1. Holistic Scope & Architectural Requirements

### Goal
Harden **Unified Custody `ETHY/0`** against real-world P2P swarm dynamics, hit-and-run laptop churn, and adversarial reciprocity edge cases — without sacrificing second-1 live UX (`HEAD_FOLLOWING` via rolling BALs) or the simplicity of static 16-bucket (`1/16th`) sharding.

This work package is intentionally **opened in `SCOPING` mode** so actionable improvements discovered across our post-`WP-16h` protocol-balance analysis rounds can be captured directly in one cohesive package and handed off cleanly to the Planner once the exploration rounds wrap up.

---

### 1.1 Confirmed Actionable Items (Rounds 1–4 — 2026-12-01)

#### Round 1 & 2 — Protocol Balance, Fast Activation & Swarm Reciprocity

#### Item A — Bucket-First Serialized Custody Sync (`Fast First-Bucket Activation`)
- **Gap observed (`packages/ethy/src/sync/ethySwarmSync.ts:660` & `ethyCodeStorageSync.ts`):**
  - `EthySwarmSynchronizer.pumpAllBuckets()` currently round-robins chunk flights across **all** assigned buckets simultaneously (and does not explicitly skip unassigned buckets in the loop itself, relying solely on `manifestOrigins`).
  - Under default `--custody 2` (and especially `--custody 4`..`16`), splitting bandwidth evenly across all assigned buckets doubles (up to 16× on `--full`) the wall-clock time before the **first** bucket completes all 3 planes (`Accounts` + `Code` + `Storage`) and flips `closedBucketsMask` / `bucketsBitmask` from `0` to `1 << b`.
  - Short-lived laptop users therefore stay at `bucketsBitmask === 0` much longer than necessary and risk never flipping a single bucket inside a typical session.
- **Requirement:**
  - Order `requiredBuckets()` deterministically (preferring any bucket with existing partial progress on disk so resumed sessions finish first) and **focus chunk/code/storage concurrency on the active primary bucket** until its 3 planes + `BucketSubtreeTrie` complete and flip `closedBucketsMask` + `ETHY/0 STATUS`.
  - Allow **spare-capacity spillover** to the next assigned bucket *only* when the active primary bucket is peer-saturated (`inFlight >= maxPipelineForBucket(primary)` or waiting on slow/missing seeders) so link bandwidth is never wasted.
  - Strictly filter `pumpAllBuckets()` through `bucketInCustody(b)`.

#### Item B — Minute-1 Partial-Asset Reciprocity (Immediate Serving of Verified Data)
- **Gap observed:**
  - While `bucketsBitmask` must remain **100% honest** (never advertising bit `b` until bucket `b` is completely closed and verified), a booting or partially synced node already holds cryptographically verified assets within seconds/minutes: rolling `eth/71` BALs (`0x07`/`0x08`), cached verified `0x0b`/`0x0c` hot witnesses (e.g. USDC, Uniswap, ENS), verified `kind = 0` bytecode (`SharedCodeDisk`), and completed `0x03` account chunks.
- **Requirement:**
  - Audit and ensure that verified rolling BALs, cached verified `0x0c` witnesses, and content-addressed `SharedCodeDisk` code blobs are served immediately once locally verified (subject to `ServeGovernor` upload caps), even while `bucketsBitmask === 0`.
  - Keep `bucketsBitmask`, `storageBucketsBitmask`, `codeBucketsBitmask`, and `trieBucketsBitmask` strictly truthful (atomic flip only after full bucket closure).

#### Item C — Bounded Guest-Slot Isolation for `bucketsBitmask === 0` Peers (`@ethereumjs/devp2p`)
- **Gap observed (`packages/devp2p/src/rlpx/rlpx.ts`):**
  - `_enforceEthyPeerReserve` protects up to `_minEthyPeers` custodian slots and evicts mask-0 peers first when a new custodian arrives, which keeps the core custodian mesh healthy.
  - However, once `existingCustodianCount >= _minEthyPeers`, all remaining `maxPeers - _minEthyPeers` slots can still fill up with short-lived mask-0 hit-and-run laptops, causing dial/handshake thrash under high free-rider ratios (e.g. 50:1 or 100:1 wallet surges).
- **Requirement:**
  - Introduce a clean, explicit **bounded guest-slot ceiling** (`maxGuestEthyPeers`, default e.g. `4–6` out of `maxPeers = 20`) for `bucketsBitmask === 0` inbound/outbound ETHY peers in `@ethereumjs/devp2p` (separate **D-008** upstream commit), preserving headroom for additional custodians and `eth/69–71` head peers while still letting casual second-1 users connect and send transactions cleanly.
  - Add discrete-event swarm stress test coverage (`ethy-sim`) simulating a high hit-and-run free-rider ratio (e.g. `80–90%` short-lived mask-0 laptops vs `10–20%` sticky custodians) proving `16/16` custodian 1-hop reachability stays `100%` unaffected.

#### Item D — Post-Handshake Custody Claim Verification (Anti-"Mask Lie" Probe)
- **Gap observed (`packages/devp2p/src/serve/ethyServer.ts`):**
  - `allowWitnessServe()` currently trusts `remoteBucketsBitmask` self-reported in `0x00 STATUS` without verification. A modified non-custodian client could advertise `bucketsBitmask = 0x0001` to bypass both the `2 / 10s` non-custodian witness throttle and mask-0 eviction.
- **Requirement:**
  - Add lightweight, bounded **post-handshake custody verification**: when a remote peer advertises a non-zero `bucketsBitmask` (or `trieBucketsBitmask`) and starts consuming full-rate witness bandwidth, issue a single cheap verification probe against one of its claimed buckets (e.g. `0x0d GET_SUBTREE_ROOTS` for a recent `32`-block anchor or a single `0x0b GET_STATE_WITNESS` for a random/known key in that bucket).
  - Peers that fail to prove custody (empty/invalid/timeout) are **demoted to mask-0 QoS tier** (throttled + guest-slot eviction eligible) and excluded from `ETHY_PEX` recommendations; repeated invalid proofs disconnect cleanly.

#### Item E — Cross-Session Partial Bucket Resume Durability
- **Gap observed:**
  - Short-lived laptop sessions (`5–15 min`) across multiple opens/closes risk restarting partial bucket progress if a macro pivot (`1024` blocks / `~3.4 h`) rotates while Bucket #1 is half-synced, even when the partial pivot is still well within the `8192`-block (`~27.3 h`) BAL retention horizon.
- **Requirement:**
  - Verify and harden `SnapPivotStore` + `ResumeCoordinator` + `EthySwarmSynchronizer` so partial custody bucket progress (accounts chunks + code + storage + per-bucket completion state) resumes seamlessly across restarts as long as `head - pivot <= BAL_RETENTION_WINDOW_BLOCKS` (`8192`), only discarding an unfinished pivot once it genuinely ages beyond the swarm's BAL bridgeable horizon.

---

#### Round 3 — Protocol Clock Cadences, Live Subtree Gossip, Reorg Safety & Macro Export Hardening (2026-12-01)

#### Item F — Active `0x0e` Push + `0x0d` Pull & Reactive `[h_0..h_f]` Root Assembly
- **Gap observed (`packages/devp2p/src/worker/host.ts:307`, `packages/ethy/src/custody/subtreeLiveServe.ts:105`, `packages/ethy/src/net/peerCoordinator.ts:1749,3076`):**
  - `publishLocalSubtreeRoots` calls `client.putEthySubtreeRoots`, which only populates the local worker's `_ethySubtreeBook` — it **never broadcasts unsolicited `0x0e SUBTREE_ROOTS (reqId = 0)`** to connected `ETHY/0` peers.
  - `peerCoordinator.ts` **never sends `0x0d GET_SUBTREE_ROOTS`** to pull missing nibbles from connected peers.
  - `verifyAnchor(appliedBlock, blockStateRoot)` is called only **once** right after local BAL application (`peerCoordinator.ts:1751`); when peer `0x0e` gossip arrives 1–3 seconds later (`noteInboundSubtreeRootsGossip`), `verifyAnchor` is never re-triggered.
- **Requirement:**
  - Broadcast unsolicited `0x0e SUBTREE_ROOTS (reqId = 0)` to connected `ETHY/0` peers when local anchor `h_b` entries are published (`@ethereumjs/devp2p` worker host, bounded dedupe per `(peerId, anchorBlock)`).
  - Add bounded pull fallback: if an anchor still has missing nibbles after a short jittered delay (`1.5–3 s`), send `0x0d GET_SUBTREE_ROOTS` (with the missing-buckets bitmask) to connected `ETHY/0` peers covering those buckets.
  - Re-trigger `verifyAnchor(anchorBlock, verifiedStateRoot)` reactively whenever inbound `0x0e SUBTREE_ROOTS` closes the missing bucket set (so normal network block-arrival skew never stalls `[h_0..h_f]` root assembly).

#### Item G — Reorg-Safe Subtree Anchor Lag (`REORG_SAFETY_LAG`) & Unified Anchor Cadence (`K = 32` vs. `E = 256`)
- **Gap observed (`packages/ethy/src/sync/blockCalendar.ts`, `packages/ethy/src/custody/subtreeCustodyRegistry.ts:66,194`, `ETHY-0-SPEC.md` §2.3 & §8.1):**
  - `ETHY-0-SPEC.md` and `blockCalendar.ts` define `ANCHOR_EPOCH_BLOCKS = 256n`, whereas `SubtreeCustodyRegistry` and `peerCoordinator.ts` trigger every `CANONICAL_PIVOT_GRID_BLOCKS = 32n` (~6.4 min), leaving `ANCHOR_EPOCH_BLOCKS` unused.
  - Worse, `BucketSubtreeTrie` currently mutates and captures anchors immediately at live `head` with `0`-block reorg lag, and `captureLocalAnchor` ignores duplicate anchor keys (`if (this._localSlotByAnchor.has(key)) return`). A routine 1–2 block reorg across an anchor boundary can poison the anchor slot and falsely disarm `trieBucketsBitmask`.
- **Requirement:**
  - Keep live `FlatStateManager` / JSON-RPC at `head` (zero user latency), while trailing **`BucketSubtreeTrie` BAL commits + `0x0e` anchor gossip by `REORG_SAFETY_LAG` (`2–4` blocks, or Beacon `safe` head when CL is active)**. Because cold `0x0c` witnesses already fold forward over local BALs from `anchorBlock` to `head`, anchoring at `head - 4` eliminates ~99.9% of reorg churn at zero protocol cost.
  - Support clean anchor replacement if a deeper reorg invalidates a recorded `(anchorBlock, stateRoot)` pair.
  - Unify the canonical anchor cadence across code and `ETHY-0-SPEC.md` (standardizing lightweight `32`-block epoch anchors for fast `< 32`-block witness folding, and clarifying `E = 256` if retained strictly as a long-lived archival anchor tier or retiring the mismatch).

#### Item H — Majority-First `assembleRootBranch` (Closing 3-Bucket Sybil DoS)
- **Gap observed (`packages/ethy/src/custody/rootBranchAssembler.ts:126`):**
  - `assembleRootBranch` rejects assembly (`{ ok: false, reason: 'conflict' }`) whenever `conflictBuckets > 2`, even when 10 honest custodians agree on the true `h_b` and a single Sybil peer injected fake `h_b` entries across 3 buckets.
- **Requirement:**
  - Before invoking bounded Cartesian fallback, test the **majority / peer-count-weighted candidate vector** (`O(1)` single `keccak256` check). When all 16 majority hashes match `verifiedHeader(anchorBlock).stateRoot`, accept immediately and quarantine every disagreeing Byzantine peer across all 16 buckets simultaneously — closing the 3-bucket Sybil DoS vector completely.

#### Item I — `BucketSubtreeTrie` Storage-Trie Eviction Under Live Anchors (Closing Slow OOM Leak)
- **Gap observed (`packages/ethy/src/custody/bucketSubtreeTrie.ts:153`):**
  - `_touchStorageCache` returns early whenever `this._activeAnchors.length > 0`. Because `captureAnchor` maintains up to `maxAnchorSnapshots = 4` active anchors continuously after the first epoch (~6.4 min), `this._storage` **never evicts a single contract storage trie for the lifetime of the process**, causing unbounded RAM growth as more contracts are touched by BALs or witness queries.
- **Requirement:**
  - Track per-storage-trie anchor dirtiness (e.g. `hasActiveAnchorDiffs()` on `BinaryPathMPT` or per-trie dirty-anchor set) so untouched storage tries evict immediately under `MAX_HOT_STORAGE_TRIES`, pinning only tries that actually hold non-empty reverse-diff entries for an active anchor.

#### Item J — Disk-Backed Witness Fold Context (`balTailArchive` + `stateRoot` Ring & `balWindow[0]` Fix)
- **Gap observed (`packages/ethy/src/custody/custodyWitnessFold.ts:15-44` & `packages/ethy/src/sync/balSync.ts:132-143`):**
  - `pushBalWindow` strips `entry.balJson` on every prior entry (keeping `balJson` only on `balWindow[0]`) and caps `spine.balWindow` at 64 entries.
  - `buildWitnessFoldContext` reads BALs and `stateRootAt(block)` solely from `spine.balWindow` and mistakenly treats `spine.balWindow[0]!.blockNumber` (the **newest** block, because `pushBalWindow` prepends to the front) as `balFromWindow`. As a result, folding witnesses anchored `> 1` block behind `head` cannot read intermediate BALs, and anchors `> 64` blocks behind `head` fail `stateRootAt(block)` even when `balTailArchive` holds 4,096–8,192 verified bundles on disk.
- **Requirement:**
  - Fix the `balWindow` ordering bug and back `buildWitnessFoldContext` with `balTailArchive` (reading verified `(headerRlp, balRlp)` from disk on demand) plus a compact in-RAM `(blockNumber -> stateRoot32)` index across the active `8,192`-block window (`~256 KiB` RAM).
  - Use `statyWriteIndex` so witness folding only decodes on-disk BALs for blocks where the queried account/slot was actually written (`anchorBlock < lastWriteBlock`), keeping folds across 4,096 blocks `O(actual touches)` and `< 1 ms`.

#### Item K — Streaming Option C Macro Chunk Export, Stagger, Dual-Gen Grace & `2G/4G` SSD-Wear Stride
- **Gap observed (`packages/ethy/src/custody/subtreeProofServer.ts:157-217`, `packages/ethy/src/net/peerCoordinator.ts`):**
  - `exportPivotAccountChunks` is not yet wired into `peerCoordinator.ts`'s live macro-generation loop.
  - Internally, `exportPivotAccountChunks` materializes **all** bucket leaves into one JS array `rows` in RAM (`~500 MB–1 GB` heap spike per Mainnet bucket), sorts in RAM, and runs `verifyMerkleRangeProof` synchronously on the main thread.
  - Without export staggering, dual-generation grace retention, and a per-node refresh stride, all custodians simultaneously hit disk at `block % 1024 === 0`, risk dropping in-flight joiners on `G - 1024`, and write `~3.5–4.5 GB/day` (`~1.3–1.6 TB/year`) per laptop SSD even with zero syncing peers.
- **Requirement:**
  - Convert `exportPivotAccountChunks` to **true streaming** directly off sorted `walkLeaves()`, flushing every `384 KiB` (`~2,890` accounts) so peak export RAM stays `< 2 MiB`, yielding between chunks / offloading range-proof self-verification to `SnapVerifyPool`.
  - Wire Option C macro chunk export into `peerCoordinator.ts` (replacing legacy `snap-mint` for armed Option C custodians) with:
    1. **Deterministic jitter** (`0–15 min` derived from `keccak256(nodeId, G)`), exporting one bucket at a time while pinning the `G` reverse-diff anchor in `BucketSubtreeTrie`.
    2. **Dual-generation grace retention** (`128–256` blocks / `~25–50 min` overlap when disk headroom allows) so joiners downloading `G - 1024` complete cleanly.
    3. **Per-node refresh stride (`2G = 2,048` or `4G = 4,096` blocks with node-ID phase offset):** the swarm as a whole still refreshes every `1,024` blocks, while each individual laptop cuts SSD write amplification by `2×–4×` within the `4,096`-block onboarding BAL window.

*(Note: Finding #7 from Round 3 — replacing one-file-per-node `DiskPathNodeStore` with a compact 256-shard binary segment store — is cleanly scoped into its own dedicated storage-engine package: [`WP-18`](./WP-18-mainnet-binary-storage-engine.md).)*

---

#### Round 4 — Chain Reorg Safety & 2-Tier Recovery (Mainnet, Sepolia & Hoodi — 2026-12-01)

#### Item L — Live `parentHash` Enforcement & 64-Block `ReorgUndoLog` (`FlatStateManager`, `StatyWriteIndex`, `RollingBlockStore`, `ETHEconomyDataManager`)
- **Gap observed (`packages/ethy/src/sync/blockBundle.ts:238`, `balSync.ts:675-688`, `staty/writeIndex.ts:41-55`):**
  - `advanceBlockBundleEthMessage` in `blockBundle.ts` verifies `parsed.number === bundle.blockNumber` but **never checks `header.parentHash === verifiedTipHash`**. Even a routine 1-block Mainnet/Sepolia/Hoodi reorg causes Ethy to apply canonical block `#N+1` directly on top of orphaned block `#N'`, silently corrupting live state and permanently desynchronizing `BucketSubtreeTrie`.
  - In `balSync.ts:675-688`, when the catch-up pipeline detects a `parentHash` mismatch, it clears `this.verifiedTipHash = undefined` (disabling parent-hash validation on the next block) and keeps `nextCommitBlock` moving forward without rewinding already-applied state.
  - Neither `FlatStateManager` nor `StatyWriteIndex` (which uses monotonic `Math.max`) retains per-block pre-mutation undo state across the `64`-block PoS finality window.
- **Requirement:**
  - Enforce `header.parentHash === verifiedTipHash` on **every** live `HEAD_FOLLOWING` bundle (`blockBundle.ts`) and `0x08 BAL_RANGE` / `eth/71` catch-up batch (`balSync.ts`).
  - Maintain a compact rolling `64`-block in-memory `ReorgUndoLog` (`~5–10 MiB` RAM) capturing pre-mutation `(account, storage, code)` snapshots and prior `StatyWriteIndex` entries before each non-finalized block is applied.
  - On `parentHash` mismatch: walk backward via `GET_BLOCK_HEADERS` from canonical peers to locate common ancestor `#C`, atomically rewind `FlatStateManager`, `StatyWriteIndex`, `spine.balWindow`, `RollingBlockStore` (dropping orphaned blocks `> #C`), and `ETHEconomyDataManager` to `#C` in `< 10 ms`, and replay canonical blocks `#C + 1 .. #Head`.
  - For `5..64` block reorgs that cross past `REORG_SAFETY_LAG` (`4` blocks), rewind `BucketSubtreeTrie` to the newest canonical reverse-diff anchor `<= #C` and replay canonical BALs `#C + 1 .. #Head - 4`.

#### Item M — `balTailArchive` Reorg Truncation (`truncateBalTailFrom`) & Safe Slot Overwrite
- **Gap observed (`packages/ethy/src/persist/balTailArchive.ts:110,160`):**
  - Both `writeBalTailSlot` and `appendBalTailBatch` silently skip writing whenever `slots[index]!.headerLen > 0`. On any reorg, orphaned `(headerRlp', balRlp')` bundles stay permanently pinned on disk, poisoning both outbound `0x07`/`0x08` BAL serving and local disk-backed witness folding (Item J).
- **Requirement:**
  - Add `truncateBalTailFrom(pivotRootDir, fromBlock)` using `clearBalTailSlot` across all blocks `>= fromBlock` and atomically updating `manifest.bin`'s `latest` to `fromBlock - 1n` (removing emptied tail segments as needed) before persisting canonical replacement blocks.

#### Item N — Finality-Aware `0x0e` Byzantine Quarantine & CL-Finalized `G = 1,024` Macro Export Gate
- **Gap observed (`packages/ethy/src/custody/rootBranchAssembler.ts:66`, `peerCoordinator.ts:564`, `subtreeProofServer.ts:157`):**
  - `assembleRootBranch` reports every peer whose `h_b(#A)` disagrees with `RootNode(#A)[b]` in `byzantinePeerIds`, and `peerCoordinator.ts:564` disconnects & quarantines them unconditionally. During a routine 1–2 block reorg right across `#A % 32 === 0`, an honest peer on the briefly orphaned tip gets **falsely quarantined as Byzantine**.
  - Exporting macro chunks (`G = 1,024`) immediately at `head === G` risks minting an orphaned macro generation if a 1–64 block reorg hits right at `#1024`.
- **Requirement:**
  - Gate hard `SUBPROTOCOL_ERROR` disconnect + quarantine strictly to **finalized** anchors (`anchorBlock <= clFinalizedBlockNumber` or `head - anchorBlock >= 64n`); on non-finalized anchors, drop the disagreeing candidate and apply only a soft cooldown (never ban).
  - Gate Option C macro chunk export (`G = 1,024`, Item K) on **CL finality** (or `head >= G + 64n` in P2P-only mode) so 100% of published macro chunks are on finalized blocks.

#### Item O — CL-Mismatch Recovery & Deep Non-Finality (`> 64`-Block) Replay / Fallback Path
- **Gap observed (`packages/ethy/src/cl/consensusTracker.ts:107-112`):**
  - When `@ethereumjs/beacon-light` detects a `blockHash` mismatch against our EL peer tip (`spine.clStatus = 'mismatch'`), it logs a diagnostic and takes **zero recovery action** — leaving the node stuck on a minority fork during a Sepolia/Hoodi client bug or deep non-finality split.
- **Requirement:**
  - Wire `clStatus === 'mismatch'` into the Reorg Coordinator to walk back headers against canonical / CL-matching peers, rest/disconnect minority-fork peers, and trigger either Tier-1 rewind (`<= 64` blocks) or **Tier-2 deep non-finality recovery (`> 64` blocks)**:
    - If common ancestor `#C >= localPivotBlock`: truncate `balTailArchive` from `#C + 1n`, discard non-finalized RAM state overlays, re-hydrate from immutable finalized on-disk `localPivotBlock` slabs, fast-replay canonical BALs `[localPivotBlock + 1 .. #Head]` via `consumeBALBatch`, and rebuild `StatyWriteIndex` + `BucketSubtreeTrie` from the canonical archive.
    - If `#C < localPivotBlock` (catastrophic finalized rollback / testnet reset): cleanly discard the orphaned pivot, re-anchor to a fresh canonical pivot, and post a high-visibility `NoticeBoard` warning.
  - Add a dedicated deterministic reorg test suite (`test/reorgSafety.spec.ts`) covering: (a) 1-block normal reorg, (b) 4-block reorg across an `#A % 32 === 0` anchor boundary (verifying zero false Byzantine bans and zero `BucketSubtreeTrie` drift), (c) 32-block finality-window reorg (`ReorgUndoLog` + `balTailArchive` truncation + `StatyWriteIndex` rewind), and (d) 70-block deep non-finality reorg (`> 64` blocks, Tier-2 pivot replay recovery).

---

### 1.2 Upstream `@ethereumjs/*` & Protocol Spec Touch Points (D-008 Rule)
- **`@ethereumjs/devp2p` (separate upstream commit when implemented):**
  - Guest-slot cap (`maxGuestEthyPeers`) on `RLPx` / `NetworkProfile` (Item C).
  - Verified-custody QoS demotion state on `Devp2pWorkerHost` / `ethyServer.ts` (Item D).
  - Active `0x0e SUBTREE_ROOTS (reqId = 0)` broadcast + dedupe in `Devp2pWorkerHost` when `putEthySubtreeRoots` runs (Item F).
  - `RollingBlockStore.truncateAbove(blockNumber)` (or worker command `truncateServableBlocksAbove`) so orphaned blocks are never re-served over `eth/69–71` after a reorg (Item L).
- **`@ethereumjs/mpt` (optional tiny additive helper, separate upstream commit if needed):**
  - Read-only `hasActiveAnchorDiffs()` predicate on `BinaryPathMPT` for safe storage-trie eviction under active anchors (Item I), if not tracked directly in `BucketSubtreeTrie`.
- **`@ethereumjs/ethy`:**
  - Bucket-first serialized sync scheduler (`ethySwarmSync.ts`, `ethyCodeStorageSync.ts`), partial-resume durability, custody claim probe hook (`peerCoordinator.ts`), immediate verified-asset serving verification, active `0x0d` pull + reactive `verifyAnchor`, `REORG_SAFETY_LAG`, majority-first `assembleRootBranch`, storage-trie eviction fix, disk-backed `buildWitnessFoldContext`, streaming staggered finality-gated Option C macro chunk export, live `parentHash` verification + `64`-block `ReorgUndoLog` + `balTailArchive` truncation + CL-mismatch & Tier-2 deep-reorg recovery, and hit-and-run / cadence / reorg simulation & unit gates (`src/sim/custodySwarm.ts`, `test/reorgSafety.spec.ts`).
- **`ethereumjs/protocols` (`devp2p/ETHY-0-SPEC.md` — updated to `v0.4.1` on `ethy-protocol-refinements`):**
  - Codified calendar additions (`REORG_SAFETY_LAG_BLOCKS = 4`, `FINALITY_SAFETY_DEPTH_BLOCKS = 64`, `K = 32` fast anchor vs. `E = 256` archival), guest-slot cap & anti-mask-lie reciprocity (§4.4), `0x08` parent-hash continuity & reorg truncation (§6), majority-first assembly + finality-aware `0x0e` quarantine (§3, §8.1), finality-gated staggered `2G/4G` macro exports with dual-generation grace (§8.2), 2-tier Chain Reorg Safety & Recovery state machine (§8.3), bucket-first serialized sync (§9.2), and Integrator Guide Invariants #8–#9 (§11).
- **Zero new runtime dependencies.** Zero wire-breaking `ETHY/0` `v0.4` changes required for Items A–O.

---

### 1.3 Preliminary Acceptance Criteria (To Be Finalized When Scoping Closes)
1. **Fast First-Bucket Activation:** Under `--custody 2` (and `--full`), Bucket #1 closes all 3 planes and flips `closedBucketsMask` / `bucketsBitmask` before Bucket #2 consumes primary chunk/storage slots (with spare-capacity spillover verified when Bucket #1 is saturated).
2. **Guest-Slot Isolation:** Under a simulated `80%+` short-lived mask-0 hit-and-run swarm, sticky custodians maintain `100%` `16/16` 1-hop coverage with zero custodian slot starvation.
3. **Anti-Mask-Lie Enforcement:** A simulated peer claiming `bucketsBitmask = 0x0001` that returns empty/invalid probe replies is demoted to the `2 / 10s` mask-0 throttle tier and excluded from `ETHY_PEX`.
4. **Cross-Session Resume:** Stopping and restarting a node mid-Bucket-#1 within the `8192`-block BAL window resumes from persisted chunk/code/storage progress without re-downloading completed chunks.
5. **Live Zero-`snap/1` Subtree Gossip & Assembly:** Multi-node loopback test proves nodes actively push `0x0e` / pull `0x0d`, reactively assemble `16/16` `RootNode(#A)` despite staggered peer block arrival, resist 3+ bucket Sybil spam via majority-first verification, and only hard-quarantine disagreeing peers on finalized anchors (`>= 64` blocks deep or CL-finalized).
6. **Bounded Memory & Disk-Backed Witness Folding:** Storage-trie LRU evicts untouched contracts even while 4 live anchors are pinned; `buildWitnessFoldContext` accurately folds witnesses anchored `> 64` (e.g. `512`) blocks behind `head` directly from `balTailArchive`.
7. **Streaming Finality-Gated Staggered Macro Export:** `exportPivotAccountChunks` waits for CL finality (or `head >= G + 64`), streams chunks with bounded memory (`< 2 MiB` working buffer), staggers export per `(nodeId, G)`, retains `G - 1024` during the overlap grace window, and honors the `2G/4G` per-node SSD-wear stride.
8. **End-to-End Reorg Safety (`test/reorgSafety.spec.ts`):** Passing deterministic coverage for 1-block reorg, 4-block reorg across an `#A % 32 === 0` anchor (zero false Byzantine bans, zero `BucketSubtreeTrie` drift), 32-block finality-window rewind (`ReorgUndoLog` + `StatyWriteIndex` + `balTailArchive` truncation + `RollingBlockStore` truncation), and 70-block deep non-finality recovery (CL-mismatch trigger + Tier-2 finalized-pivot BAL replay).
9. **All Gates Green:** `npm run tsc`, `npm test`, `scripts/public-api-snapshot.spec.mjs`, Biome, and `npm run spellcheck` pass cleanly across touched workspaces.

---

### 1.4 Analysis Rounds & Scope Boundary

*(Number-ahead renumbered from `WP-16i` → **`WP-17`** per **D-158**. All protocol-balance, cadence, active-gossip, and reorg-safety rounds for `WP-17` are captured; storage and runtime/load findings live in [`WP-18`](./WP-18-mainnet-binary-storage-engine.md) and [`WP-19`](./WP-19-mainnet-load-memory-stability-and-scale-assurance.md), and remaining production domains live in `WP-20`–`WP-25`.)*

- **Round 3:** *Completed 2026-12-01 — Items F–K integrated above; storage-engine item #7 separated into [`WP-18`](./WP-18-mainnet-binary-storage-engine.md).*
- **Round 4:** *Completed 2026-12-01 — Reorg safety audit (Items L–O) integrated above and codified into `ETHY-0-SPEC.md` `v0.4.1` (`ethy-protocol-refinements`).*
- **Round 5:** *Completed 2026-12-02 — Mainnet performance, load & memory audit routed into [`WP-18`](./WP-18-mainnet-binary-storage-engine.md) + [`WP-19`](./WP-19-mainnet-load-memory-stability-and-scale-assurance.md) + `ETHY-0-SPEC.md` `v0.4.2`.*

---

## 2. Concrete Implementation Plan (Planner — Grok 4.7)

**Scope:** Items A–O. Wire stays `ETHY/0` `v0.4`. Zero new deps. Spec contract is [`ETHY-0-SPEC.md`](../../../../protocols/devp2p/ETHY-0-SPEC.md) `v0.4.1` (§2.3, §4.4, §8–§9). WP-18/WP-19 are out of scope.

### Design locks

| Topic | Decision |
| --- | --- |
| Execution order | Phase 1 (parent-hash rewind) before gossip/quarantine/macro export |
| Clocks | `R=4`, `K=32`, `F=64`, `E=256`, `G=1024`; keep `ANCHOR_EPOCH_BLOCKS` for archival tier |
| Trie trail | `head - R` (or Beacon safe when known, inside `head - 64`); RPC at `head` |
| Reorg RAM | New `ReorgUndoLog` in ethy — do not use idle `FlatStateManager._deltaStack` frames |
| Resume | Harden `startupStateMachine.ts` + `SnapPivotStore` — no second `ResumeCoordinator` |

### Phase 1 — Calendar & parent-hash rewind (G constants, L, M)

- `blockCalendar.ts`: export `REORG_SAFETY_LAG_BLOCKS`, `FINALITY_SAFETY_DEPTH_BLOCKS`.
- New `src/sync/reorgCoordinator.ts`: 64-frame `ReorgUndoLog`; `StatyWriteIndex.snapshotKeys` / `restoreKeys`; rewind on `parentHash` mismatch; replay from `#C+1`.
- `blockBundle.ts`: require `parentHash === expectedParentHash`.
- `balSync.ts`: invoke rewind instead of clearing `verifiedTipHash` and advancing blindly.
- `balTailArchive.ts`: `truncateBalTailFrom`.
- `@ethereumjs/devp2p` `RollingBlockStore.truncateAbove` + worker IPC (separate commit).

### Phase 2 — Lagged anchors, gossip, assembly (F, G, H, N)

- `SubtreeCustodyRegistry`: trie BAL apply through `head - R`; anchor replace on reorg; retain `K` + `E` anchors.
- `peerCoordinator` + `subtreeLiveServe`: publish/verify on lagged anchor; reactive `verifyAnchor` on `0x0e` gossip.
- `devp2p` `host.ts`: broadcast unsolicited `0x0e` after `putEthySubtreeRoots` (dedupe per peer/anchor).
- `peerCoordinator`: bounded `0x0d` pull fallback (1.5–3 s jitter).
- `rootBranchAssembler.ts`: majority-first vector before Cartesian fallback.
- `onByzantinePeers`: hard ban only on finalized anchors; soft cooldown otherwise.

### Phase 3 — Memory & disk fold (I, J)

- `@ethereumjs/mpt` `AnchorSnapshotRing.hasNonEmptyDiff()` (separate commit).
- `bucketSubtreeTrie.ts`: evict cold storage tries under live anchors when diffs empty.
- `custodyWitnessFold.ts`: fix `balWindow[0]` = newest; `8192` state-root ring; `balTailArchive` reads.

### Phase 4 — Bucket-first sync & reciprocity (A–E)

- New `custodyActivation.ts` scheduler → `ethySwarmSync.ts` + `ethyCodeStorageSync.ts`.
- Audit partial serving (BAL/witness/code) with mask `0`; guest cap + mask-lie probe in `devp2p`/`peerCoordinator`.
- Resume within `BAL_RETENTION_WINDOW_BLOCKS` (`8192`).

### Phase 5 — Streaming macro export (K, N gate)

- Streaming `exportPivotAccountChunks`; worker verify pool; `peerCoordinator` finality-gated staggered `G` export + `2G/4G` stride.

### Phase 6 — Deep reorg (O)

- `consensusTracker` → `ReorgCoordinator` Tier-1/Tier-2 paths + `NoticeBoard` on catastrophic pivot loss.

### Tests & commits

- `test/reorgSafety.spec.ts`, `custodyActivation.spec.ts`, extend assembly/fold/devp2p specs; offline only.
- Commits: `mpt` → `devp2p` → `ethy` (per phase), logged in `PROGRESS.md` upstream touch queue.

---

## 3. Implementation Notes & Deviations (Implementer — Composer 2.5 + Review Pass — Gemini 4 Neon)

- **Upstream `@ethereumjs/mpt` (separate D-008 commit):** `AnchorSnapshotRing.hasNonEmptyDiff()` + `BinaryPathMPT.hasActiveAnchorDiffs()` for anchor-aware storage trie LRU eviction (Item I).
- **Upstream `@ethereumjs/devp2p` (separate D-008 commits):**
  - `maxGuestEthyPeers` bounded mask-0 guest cap + `enforceEthyPeerPolicy` invoked on `ETHY` `0x00 STATUS` and `setEthyPeerDemoted` QoS demotion (Items C & D).
  - `setEthyPeerQos` worker IPC demoting mask-liars to mask-0 witness throttle (`2 / 10s`), guest-slot eviction eligibility, and `ETHY_PEX` exclusion (Item D).
  - Unsolicited `0x0e SUBTREE_ROOTS (reqId = 0)` broadcast on `putEthySubtreeRoots` with payload-fingerprinted dedupe so post-reorg anchor replacements are still broadcast (Item F).
  - `RollingBlockStore.truncateAbove` + worker IPC calling `_syncBlockRangeFromStore(true)` before re-broadcasting updated `BLOCK_RANGE_UPDATE` (Item L).
- **`@ethereumjs/ethy` (Items A–O complete):**
  - **Phase 1 (Items G, L, M):** Calendar constants (`REORG_SAFETY_LAG_BLOCKS = 4n`, `FINALITY_SAFETY_DEPTH_BLOCKS = 64n`); fast hardfork-agnostic `parentHashFromHeaderRlp` reading header field `[0]` directly (fixed Amsterdam header parse failure); self-contained `64`-frame `ReorgUndoLog` capturing `O(touched)` pre-block account/storage/`StatyWriteIndex` deltas via `capturePreBlockUndo` (zero `FlatStateManager.checkpoint()` / `_deltaStack` leak); live single-block `HEAD_FOLLOWING` + batch catch-up rewind; `truncateBalTailFrom` disk truncation.
  - **Phase 2 (Items F, G, H, N):** Trie commit lag (`head - 4`) via `SubtreeCustodyRegistry.noteChainHead` + `rewindTo(keepThrough)` + `lastAppliedBlock()`; lagged `0x0e` publish + reactive `verifyAnchor` on inbound gossip; bounded `0x0d` pull across all 16 world buckets (`missingCustodyBucketsAtAnchor` fixed from local-only to `0..15`, non-zero `reqId`, up to 3 peers, timers unref'd and cleared on stop); majority-first `assembleRootBranch`; finality-gated `onByzantinePeers` (`soft rest` on non-finalized anchors).
  - **Phase 3 (Items I, J):** Restored `this._storageBaseDir === undefined` guard in `BucketSubtreeTrie._touchStorageCache` (preventing in-memory eviction data loss) while evicting clean disk-backed storage tries under active anchors; `StateRootRing` (`8,192` blocks) + disk-backed `buildWitnessFoldContext` with `balWindow` ordering fix.
  - **Phase 4 (Items A–E):** `custodyActivation` bucket-first scheduler wired into `ethySwarmSync` + `ethyCodeStorageSync`; Minute-1 mask-0 partial-asset serving verified (BAL/code/throttled witness); `CustodyClaimVerifier` (`src/custody/custodyProbe.ts`) wired into `peerCoordinator.ts` for Item D anti-mask-lie probes + demotion; `8,192`-block partial-bucket resume verified; `'custody-hit-and-run-guest-isolation'` stress scenario (`85%` mask-0 free-riders vs `32` sticky custodians) added to `src/sim/custodySwarm.ts`.
  - **Phase 5 (Items K, N):** Streaming `exportPivotAccountChunks`, `macroPivotExportAllowed`, `shouldExportMacroGenerationForNode` (`2G`/`4G` SSD-wear stride), `macroExportJitterMs` (`0–15 min` stagger), `shouldRetainPreviousMacroGeneration` (`192`-block dual-gen grace), wired into `peerCoordinator.ts` (`maybeScheduleOptionCMacroExport`).
  - **Phase 6 (Item O):** `handleClExecutionMismatch` + `performTier2PivotReplay` (finalized-pivot BAL replay + catastrophic `< pivot` `NoticeBoard` alert) wired from `startConsensusTracker.onClExecutionMismatch` in `cli/main.ts` → `peerCoordinator.handleClMismatch`.
- **Verification:** `mpt` (`402` tests), `devp2p` (`216` passed, `1` skipped), `ethy` (`105` files / `596` tests including 4-scenario `test/reorgSafety.spec.ts`, `test/custodyActivation.spec.ts`, `test/custodyProbe.spec.ts`, and `test/swarmSimulator.spec.ts`), `tsc`, `public-api-snapshot` (`17/17`), Biome, and `cspell` all green.
