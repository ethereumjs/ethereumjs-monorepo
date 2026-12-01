# WP-16j: Compact Sharded Binary Subtree Node Store (`DiskPathNodeStore` v2)

- **Status:** `SCOPING` *(Cleanly separated storage-engine package behind the `BinaryPathNodeStore` interface; independent of `WP-16i` P2P/protocol changes)*
- **Dependencies:** `WP-16e` (`DONE`), `WP-16f` (`DONE`)
- **Coordinator:** Gemini 4 Neon
- **Planner:** *(unassigned until scoping closes)*
- **Implementer:** *(unassigned)*

---

## 1. Holistic Scope & Architectural Requirements

### Goal
Replace Ethy's prototype one-file-per-node `DiskPathNodeStore` (`<dataDir>/tries/<b_hex>/nodes/<shard>/<pathKey>.bin`) with a compact, zero-dependency, 256-shard binary segment store so Mainnet-scale `1/16th` custody subtree tries (`~3–5M` internal MPT nodes per bucket; `~6–10M` nodes under default `--custody 2`) run with **< 5 ms/block** write latency, **zero inode exhaustion**, and **no 10× filesystem block-size bloat**.

### Why This Is Scoped Separately from `WP-16i`
`BinaryPathMPT` already talks to persistence exclusively through the clean 4-method `BinaryPathNodeStore` interface (`getNode`, `putNode`, `deleteNode`, `applyBatch`) in `@ethereumjs/mpt`. Because the storage backend has zero P2P, wire, or protocol-calendar coupling, isolating it as **`WP-16j`** keeps `WP-16i` focused on swarm balance and clock/gossip mechanics while giving the storage engine its own focused benchmark, crash-recovery, and compaction test gates.

---

### 1.1 Problem Statement (Observed in `packages/ethy/src/custody/diskPathNodeStore.ts`)
1. **10× Disk Amplification & Inode Exhaustion:** Individual packed binary MPT nodes are typically `100–500` bytes, but storing each node as a separate file consumes at least one `4 KiB` filesystem block on macOS/ext4 (`~25–40 GB` on disk for `~2–3 GB` of raw trie nodes) and millions of filesystem inode entries.
2. **Per-Block IOPS Spike:** `applyBatch()` currently issues sequential `await fs.writeFile(...)` / `fs.unlink(...)` calls per mutated trie node (`~1,000–3,000` nodes per block across `--custody 2`), risking `50–300 ms/block` SSD latency spikes instead of the `< 5 ms/block` target.
3. **Unbounded Per-Contract Node Caches:** Each open contract storage trie instantiates its own `DiskPathNodeStore` with an independent `4,096`-entry RAM cache rather than sharing a single bounded byte/entry budget across the bucket.

---

### 1.2 Architectural Requirements
1. **256-Shard Binary Segment Files (Zero New Runtime Dependencies):**
   - Replace per-node `.bin` files with `256` sharded binary files per bucket (keyed on `pathKey[1]` or a uniform hash prefix, following the zero-dependency framed binary pattern established by `balTailArchive.ts` and `SnapPivotStore`).
   - Support both bucket account tries and per-contract storage tries (multiplexed cleanly into bucket-level shard files keyed by `(trieNamespace, pathKey)` so thousands of small contracts do not create thousands of extra directories/files).
2. **Batched Single-Write `applyBatch()` & Atomic Crash Safety:**
   - Append/update all ops in one `applyBatch()` grouped by shard with length-prefixed framed records + CRC/magic validation and atomic index/tail truncation recovery on unclean laptop power-off.
   - Maintain a compact on-disk offset index (or sorted shard index + append journal) with automatic background compaction when dead bytes exceed a configured threshold (e.g. `> 40%` dead space) so disk footprint stays bounded forever without blocking live head-following.
3. **Shared Bounded RAM Budget (`GlobalNodeCache`):**
   - Share one bounded byte-budget LRU cache across the account trie and all open storage tries in a bucket (eliminating `N_contracts × 4,096` unbounded RAM growth).
4. **Backward Compatibility & Clean Migration:**
   - Detect legacy one-file-per-node `tries/<b_hex>/nodes/` directories on startup and rebuild cleanly from existing flat slabs (`loadSortedSubtreeSlabRows`) if an older format is encountered.

---

### 1.3 Preliminary Acceptance Criteria
1. **File Count Bound:** Storing `100,000+` account trie nodes and `500+` contract storage tries creates `<= 512` files total per custody bucket (vs. `100,000+` files previously).
2. **Disk Efficiency:** On-disk footprint for `100,000` packed nodes stays within `<= 1.6×` of raw payload bytes (eliminating the `~10×` `4 KiB` block waste).
3. **Batch Latency & Compaction:** `applyBatch` for a `1,000`-node block mutation completes in `< 10 ms` on local SSD, background compaction reclaims overwritten-node space without losing any active key, and truncated tail records recover cleanly on `reopen()`.
4. **Drop-In `BinaryPathMPT` Parity:** Existing `BinaryPathMPT` + `BucketSubtreeTrie` oracle tests pass unchanged against `DiskPathNodeStore` v2.
5. **All Gates Green:** `npm run tsc`, `npm test`, Biome, and `npm run spellcheck` pass cleanly in `@ethereumjs/ethy` (zero new runtime dependencies).

---

## 2. Concrete Implementation Plan (Planner — Grok 4.7)

*(Pending — will be authored after scoping closes and status moves to `READY_FOR_PLANNING`.)*

---

## 3. Implementation Notes & Deviations (Implementer — Composer 2.5)

*(Pending.)*
