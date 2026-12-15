# WP-18: Mainnet-Scale Binary Storage Engine (`DiskPathNodeStore` v2, Append-Only Indexed Storage & Streaming Subtree Leaf Store)

- **Status:** `DONE` *(Renumbered from `WP-16j` per **D-158**; **D-161 / D-162** shipped & review-hardened — see §3)*
- **Dependencies:** `WP-16e` (`DONE`), `WP-16f` (`DONE`)
- **Coordinator:** Gemini 4 Neon
- **Planner:** Grok 4.7 *(complete — **D-161**)*
- **Implementer:** Composer 2.5 *(initial landing)* · Gemini 4 Neon *(review & hardening — **D-162**)*

---

## 1. Holistic Scope & Architectural Requirements

### Goal
Upgrade Ethy's three disk-storage hot paths so Mainnet-scale `1/16th` custody buckets (`~22M` accounts, `~4.5M–5M` contracts, `~85M` storage slots including `2M–15M`-slot mega-contracts, and `~29M` internal account-trie nodes per bucket; `2×` under default `--custody 2`) build, sync, look up, and follow head in **`< 10 ms/block`** with **zero inode exhaustion**, **zero `O(N^2)` SSD write amplification**, **zero `500 MB` synchronous file reads**, and **strictly bounded RAM (`< 1 GB` V8 heap)**.

### Why This Is Scoped Separately from `WP-17` and `WP-19`
All three bottlenecks live strictly behind clean storage-backend seams (`BinaryPathNodeStore`, `ExternalLeafStore`, `EthyStorageStore`, and `SnapPivotStore` storage shards) with zero wire-protocol or consensus-clock changes. Grouping them in **`WP-18`** lets Grok 4.7 and Composer 2.5 design one coherent, zero-dependency, framed-binary segmented storage layer (sharing segment framing, crash-recovery tail truncation, offset indexing, and compaction primitives) with dedicated disk-scale benchmarks and crash-recovery gates.

---

### 1.1 Empirical Baseline & Problem Statements (Audited in Rounds 3 & 5)

Live benchmarks measured on this codebase (`@awasm/noble` Keccak-256 = `1.36M H/s` on 530 B branch nodes; `BinaryPathMPT.buildFromSortedStream` = **`371,629 leaves/s`** in RAM vs. `DiskPathNodeStore` = **`10,774 leaves/s`**) exposed **three Mainnet-scale storage blockers**:

1. **Blocker A — One-File-Per-Node `DiskPathNodeStore` (`packages/ethy/src/custody/diskPathNodeStore.ts`):**
   - **Empirical measurement:** Building just `2,000` leaves on `DiskPathNodeStore` took **`185.6 ms`** and created **`2,645` separate files** (`35×` slower than in-memory `BinaryPathMPT`; cold `applyBatch(200)` took **`41.1 ms`**).
   - **Mainnet impact:** A `22M`-account Mainnet bucket contains `~29M` internal MPT nodes. At `4 KiB` minimum filesystem block size (macOS/ext4), one file per node consumes **`~116 GB` per bucket (`~232 GB` on `--custody 2`)** for `~4–6 GB` of raw trie payload, exhausts filesystem inode entries, and drives `50–300 ms/block` IOPS spikes during `applyBatch()`.
   - **Unbounded per-contract caches:** Each open contract storage trie instantiates its own `DiskPathNodeStore` with an independent `4,096`-entry RAM cache rather than sharing a single bounded byte/entry budget across the bucket.

2. **Blocker B — `O(N^2)` Storage Chunk Rewrite & `500 MB` Sync Shard Reads (`packages/devp2p/src/serve/ethyStorageStore.ts:216-250`, `packages/ethy/src/persist/snapStore.ts:2884-3018`):**
   - **`EthyStorageStore.writeDiskChunk` (`@ethereumjs/devp2p`):** On every persisted storage chunk for a contract, `writeDiskChunk` synchronously reads the entire `<accountHash>.rlp` file from disk, RLP-decodes all prior chunks, appends 1 new chunk, re-RLP-encodes the entire file, and rewrites it synchronously. For a Mainnet mega-contract (`USDT`/`USDC`/`WETH`, `~10M` slots = `~2,500` chunks of `256 KiB` = `~640 MB`), total write amplification is `N*(N+1)/2 × 256 KiB ≈ 800 GB` written to SSD for one contract while blocking the network worker for seconds per chunk!
   - **`SnapPivotStore.lookupStorageByHash` (`@ethereumjs/ethy`):** Every `appendStorageSlots` call invalidates `storageLookupIndex`, and the next cold storage lookup executes `fs.readFileSync(file)` on the entire `storage/shard-<xx>.bin` (`~350–500 MB` per shard on Mainnet) on the main thread — freezing the event loop for `300–800 ms` and spiking RSS by `500 MB`.

3. **Blocker C — Full-Bucket RAM Load in Subtree Build & `SlabOverlayLeafStore` (`packages/ethy/src/custody/subtreeSlabBuild.ts:22-46`, `slabLeafStore.ts:15-46`, `subtreeCustodyRegistry.ts:147-155`):**
   - **`loadSortedSubtreeSlabRows`** loads every 136-byte row of a custody bucket into an in-memory JS `Map<string, Uint8Array>` plus a sorted JS array (`22M` rows on Mainnet = `~8–10 GB` V8 heap → immediate OOM!).
   - **`SlabOverlayLeafStore`** copies all `22M` rows into a second JS `Map` plus `_sortedKeys[]` (`~8 GB` V8 heap → immediate OOM!), even though `BinaryPathMPT` was explicitly designed in `WP-16e` to stream leaves in `O(depth)` RAM and read unchanged base leaves lazily from flat disk journals via `ExternalLeafStore`.

---

### 1.2 Architectural Requirements

#### Part A — 256-Shard Binary Segment `DiskPathNodeStore` v2 & Shared `GlobalNodeCache`
1. **256-Shard Framed Binary Segment Files (Zero New Runtime Dependencies):**
   - Replace per-node `.bin` files with `256` sharded binary segment files per bucket (keyed on `pathKey[1]` or a uniform prefix, following the zero-dependency framed binary pattern established by `balTailArchive.ts` and `SnapPivotStore`).
   - Multiplex both the bucket account trie and per-contract storage tries cleanly into bucket-level shard files keyed by `(trieNamespace, pathKey)` so thousands of small contracts do not create thousands of extra directories/files.
2. **Batched Single-Write `applyBatch()` & Atomic Crash Safety:**
   - Group all mutations in one `applyBatch()` by shard and append length-prefixed framed records with magic + CRC/checksum validation, plus atomic index/tail-truncation recovery on unclean laptop power-off.
   - Maintain a compact on-disk offset index (or sorted shard index + append journal) with automatic background compaction whenever dead bytes exceed a configured threshold (e.g. `> 40%` dead space) so disk footprint stays bounded without stalling live head-following.
3. **Shared Bounded RAM Budget (`GlobalNodeCache`):**
   - Share one bounded byte-budget LRU cache across the account trie and all open contract storage tries in a bucket (eliminating `N_contracts × 4,096` unbounded RAM growth).
4. **Backward Compatibility & Clean Migration:**
   - Detect legacy one-file-per-node `tries/<b_hex>/nodes/` directories on startup and rebuild cleanly from existing flat slabs via the new streaming builder if an older format is encountered.

#### Part B — Append-Only Indexed Storage Chunk & Slot Persistence (`EthyStorageStore` + `SnapPivotStore`)
1. **`EthyStorageStore` Append-Only Chunk Segments (`@ethereumjs/devp2p` — separate **D-008** commit):**
   - Replace whole-file read-decode-rewrite `<accountHash>.rlp` with append-only chunk data files (`<accountHash>.chunks.bin` or sharded bucket storage segments) paired with a compact sorted offset index (`originHash, lastHash, offset, length, hasRight`), turning `writeDiskChunk` into an **`O(1)` single append** (`~256 KiB` written per chunk regardless of contract size) and targeted `kind=1` lookups into an **`O(log C)` binary search + single positioned `fs.read`**.
   - Keep read-fallback compatibility (or clean format-version marker) for legacy `.rlp` files during transition.
2. **`SnapPivotStore` Indexed Binary Storage Shards (`@ethereumjs/ethy`):**
   - Replace full-shard `fs.readFileSync(shardPath)` scans in `lookupStorageByHash` with an incremental sorted/indexed binary storage layout (per-shard compact `(accountHash, slotCount, fileOffset, byteLen)` index + sorted 64-byte `(slotHash, slotValue)` slot runs allowing binary/interpolation `fs.read` via cached file descriptors, matching the `WP-14` account-journal lookup pattern).
   - Update the shard index incrementally on `appendStorageSlots` instead of discarding and re-reading `500 MB` shards on every write.
   - Provide an async `lookupStorageByHashAsync` path so cold storage reads never block the main event loop.

#### Part C — Streaming `O(1)`-RAM Subtree Builder & Disk-Backed `ExternalLeafStore`
1. **Streaming K-Way Merge Iterator (`streamSortedSubtreeSlabRows` in `subtreeSlabBuild.ts`):**
   - Replace full-bucket `Map` loading in `loadSortedSubtreeSlabRows` with an async/sync streaming k-way merge iterator over a bucket's already-sorted `accounts/<b_hex>*.bin` / segment journals (`O(numSegmentFiles)` RAM = a few MB even for `22M` accounts), streaming directly into `BinaryPathMPT.buildFromSortedStream(...)`.
   - Apply any post-pivot dirty account overlay rows in-flight during the merge (or via a single post-build `applyBatch`).
2. **Disk-Backed `ExternalLeafStore` (`DiskBackedSlabLeafStore` replacing full-RAM `SlabOverlayLeafStore`):**
   - Implement `ExternalLeafStore` backed directly by `SnapPivotStore`'s sorted on-disk binary account journals (using the existing Keccak interpolation search + small bounded LRU leaf cache, e.g. `<= 16,384` leaves) plus a compact dirty overlay map solely for post-pivot mutations since the bucket's base slab.
   - Eliminate the `22M`-entry JS `Map` and `_sortedKeys[]` copy in `subtreeCustodyRegistry.ts` (`~8–10 GB` → `< 20 MB` RAM per bucket).
   - Provide streaming sorted key iteration over disk segments + overlay for `walkLeaves` / `exportPivotAccountChunks` so Option C macro chunk export also stays strictly `O(chunkSize)` in RAM.

---

### 1.3 Preliminary Acceptance Criteria
1. **Trie File Count & Disk Efficiency:** Storing `100,000+` account trie nodes and `500+` contract storage tries creates `<= 512` files total per custody bucket (vs. `100,000+` files previously), with on-disk footprint `<= 1.6×` raw payload bytes (eliminating the `~10×` `4 KiB` block bloat).
2. **Trie Batch Latency & Crash Recovery:** `applyBatch` for a `1,000`-node block mutation completes in `< 10 ms` on local SSD, background compaction reclaims overwritten-node space without losing any active key, and truncated tail records recover cleanly on `reopen()`.
3. **Linear Storage Chunk Write Amplification:** Appending `500` sequential storage chunks to `EthyStorageStore` writes `<= 1.25×` total raw payload bytes (strictly `O(N)`, zero `O(N^2)` file rewrites) and completes `kind=1` lookups without reading unrelated chunks.
4. **Zero Full-Shard Storage Reads:** `SnapPivotStore.lookupStorageByHash` performs bounded positioned `fs.read` I/O (`< 64 KiB` per lookup) and never calls `fs.readFileSync` on an entire storage shard; appending new slots updates the index incrementally in `O(1)`.
5. **Bounded-Heap Streaming Subtree Build & `ExternalLeafStore`:** Building a `100,000`-account `BucketSubtreeTrie` from disk journals + opening `DiskBackedSlabLeafStore` + generating EIP-1186 and range proofs keeps heap delta strictly bounded (`< 64 MB` RSS delta at `100k` accounts, scaling `O(1)` with bucket size) and matches classic `BinaryPathMPT` + `BucketSubtreeTrie` oracle outputs bit-for-bit.
6. **Commit Isolation & All Gates Green:** `@ethereumjs/devp2p` (`EthyStorageStore`) changes land in a separate **D-008** commit; `npm run tsc`, `npm test`, Biome, and `npm run spellcheck` pass cleanly across touched packages with zero new runtime dependencies.

---

## 2. Concrete Implementation Plan (Planner — Grok 4.7)

No new runtime dependencies. No wire or consensus-clock changes. `@ethereumjs/devp2p` (`EthyStorageStore`) lands in a separate **D-008** commit (`ethy` may import `devp2p`, not the reverse); frame magics are specified once here and implemented privately per package.

### 2.1 Design locks (**D-161**)

| Topic | Rule |
| --- | --- |
| Files per bucket | `<= 512` files: `256` append-only `sXX.seg` + `256` `sXX.idx` under `tries/<b>/shards/`. Account trie + all contract storage tries in the bucket share segments. |
| Crash recovery | Append framed records, `fsync`, then commit inactive dual-header slot (generation + CRC). On `reopen()`, pick valid header with higher generation, scan intact frames, truncate torn tail. |
| Index hot path | `applyBatch` appends frames + unsorted index delta only. Background merge folds delta into sorted base when delta `> 2,048` records. Compaction when dead bytes `> 40%`, never awaited inside `applyBatch`. |
| Index lookup key | `keccak256(nsKind \|\| accountHash \|\| pathKey)` → 48-byte record `(hash32, offset, length)`. Frame carries real namespace + path key; `getNode` verifies. |
| Shard byte | `pathKey[1] ?? 0` (same as current `diskPathNodeStore.ts`). `pathKey[0]` is nibble length per `packPath`. |
| `GlobalNodeCache` | One byte-budget LRU per bucket engine (default **32 MiB**), keyed by namespace + path key, `Map` insertion-order eviction. Owned copies only (no views into segment buffers). |
| Legacy trie dirs | Do not read `tries/<b>/nodes/` or `tries/<b>/storage/<hex>/nodes/`. If present without segment headers → streaming slab rebuild, delete legacy trees. `scheduleBuildFromSlabs` **reopens** existing segment engine instead of reloading `22M` rows every start. |
| Storage slot rows (new) | Fixed **64 bytes** (`slotHash` \|\| 32-byte word, left-pad short values). `ETY1` shards stay readable via one-time streamed index build (64 KiB chunks), never whole-shard `readFileSync`. |
| CI time gates | Prod target: `applyBatch(1_000)` **< 10 ms** on local SSD. Test asserts **< 50 ms** + one append per touched shard (CI disk tolerance). Stream build at `100k` accounts: heap delta **< 64 MB**. |

### 2.2 Part A — segmented trie (`DiskPathNodeStore` v2)

| File | Role |
| --- | --- |
| `packages/ethy/src/custody/segmentFrame.ts` | Magic `ETYN` / frame `ETYR`, CRC32, dual-header encode/pick, torn-tail scan. |
| `packages/ethy/src/custody/bucketSegmentEngine.ts` | `open(dir)`, per-namespace `store(ns)`, shared cache, per-shard mutex, delta merge, compaction. |
| `packages/ethy/src/custody/globalNodeCache.ts` | Byte-budget LRU. |
| `packages/ethy/src/custody/diskPathNodeStore.ts` | Rewrite: thin `BinaryPathNodeStore` view (`nsKind 0` account + zero `accountHash`; `nsKind 1` + contract hash). `applyBatch` groups ops by shard → one append per shard. |
| `packages/ethy/src/custody/bucketSubtreeTrie.ts` | One `BucketSegmentEngine` per bucket when `dataDir` set; account + all `_openStorageTrie` multiplex. Drop per-contract `storage/<hex>/nodes`. `_diskStorageExists` → probe empty root path key in namespace. `reopen` loads engine when headers exist. Tests keep `InMemoryBinaryPathStore` + `SlabOverlayLeafStore`. |

**Frame body:** `nsKind u8`, `accountHash` 32, `pathKeyLen u8`, `pathKey`, `payloadLen u32`, payload, CRC32. Deletes = tombstone frames (`payloadLen = 0`), dropped on compaction.

### 2.3 Part B — append-only storage

#### B1. `EthyStorageStore` (`@ethereumjs/devp2p` — **D-008** commit)

Target: `packages/devp2p/src/serve/ethyStorageStore.ts` (`writeDiskChunk` today read-decode-rewrites entire `<account>.rlp`).

- `<hh>/<accountHex>.chunks.bin` — append-only `ETYS` frames (origin, last, hasRight, proofs, slab, CRC).
- `<accountHex>.idx` — sorted fixed records: `(originSlotHash, lastSlotHash, offset, length, hasRight)`.
- New origin `>` last index origin → single index append; same origin → in-place index update; gap insert may rewrite small index only, never chunk bytes.
- Read: `.chunks.bin` preferred; else legacy `.rlp`. First write migrates, then appends. `sliceKind1` / `pickCoveringDiskChunk` → binary search + positioned read one frame.

**Tests:** extend `packages/devp2p/test/serve/ethyServer.spec.ts` — 500 sequential chunks `<= 1.25×` raw bytes; `kind=1` independent of later chunks; legacy `.rlp` still reads; next write migrates.

#### B2. `SnapPivotStore` storage shards (`@ethereumjs/ethy`)

Target: `packages/ethy/src/persist/snapStore.ts` — stop `storageLookupIndex.delete(file)` on every `appendStorageSlots`; remove full-shard `readFileSync` in cold index build.

- New appends: magic **`ETY2`** — `accountHash`, `slotCount`, `slotCount × 64`-byte rows.
- Sidecar `storage/shard-XX.idx` — one fixed extent per append `(accountHash, firstSlot, lastSlot, fileOffset, slotCount)`; in-memory `accountHex → extents[]`, updated in place on append.
- Restart: load `.idx` only; missing index built by streaming `.bin` in 64 KiB chunks once. `ETY1` batches parsed only inside a batch span (existing snap response shape).
- Lookup: extent list for account → binary search by slot range → interpolation + 64-row window (same pattern as `lookupBinaryAccountInFile`). Cached fd; **< 64 KiB** per lookup.
- Add `lookupStorageByHashAsync` (`FileHandle.read`). Keep sync `lookupStorageByHash` for `FlatStateManager.coldStorageLookup` in `createEthyNode.ts` (same bounded reads).

**Tests:** extend `packages/ethy/test/snapPersist.spec.ts` — incremental index after second append; no whole-file read on shard; `ETY1` still hits; async/sync agree.

### 2.4 Part C — streaming slabs & disk leaves

| File | Role |
| --- | --- |
| `packages/ethy/src/custody/subtreeSlabBuild.ts` | Add `streamSortedSubtreeSlabRows(store, bucket)` async generator: k-way merge over `accountJournalPathsForBucket` (base + segment journals), 64-row windows per file, later files win on equal keys. Yield every **4,096** rows. Keep `loadSortedSubtreeSlabRows` for tests or delegate to stream+collect small fixtures. |
| `packages/ethy/src/custody/diskBackedSlabLeafStore.ts` | `ExternalLeafStore`: overlay → LRU `<= 16,384` leaves → `SnapPivotStore.lookupBinaryAccountByHash` + `binaryAccountToRLP`. `put`/`del` overlay only. Optional `iterateSorted` for export helpers. |
| `packages/ethy/src/custody/subtreeCustodyRegistry.ts` | When `snapStore` set: `DiskBackedSlabLeafStore` at create + `_buildFromSlabs`; pass **async stream** to `BucketSubtreeTrie.fromSortedLeaves` (not materialized `rows[]`). Reopen segment trie when shards exist. Post-pivot BALs stay on existing `applyVerifiedBal` queue (not merged into stream). |
| `packages/ethy/src/custody/slabLeafStore.ts` | Unchanged for tests / in-memory tries. |

### 2.5 Test matrix (new)

| Spec | Locks |
| --- | --- |
| `packages/ethy/test/diskSegmentStore.spec.ts` | Reopen equality; torn tail; compaction retains live keys; 500 storage namespaces + account trie `<= 512` files; shared cache byte cap; 1k-op `applyBatch` one append/shard, `< 50 ms`. |
| `packages/ethy/test/subtreeSlabStream.spec.ts` | 3 overlapping journals vs oracle; merge RAM `<= fileCount × 64` rows; 2k-account disk root vs in-memory oracle; 100k stream heap `< 64 MB`; small-fixture EIP-1186 / range proof vs in-memory oracle. |

Existing `test/subtreeTrieAndRootAssembly.spec.ts` keeps in-memory leaves (no journal dependency).

### 2.6 Implementer commit order

1. `@ethereumjs/devp2p` — append-only `EthyStorageStore` (**D-008**).
2. `@ethereumjs/ethy` — segment engine + `DiskPathNodeStore` v2 + `BucketSubtreeTrie` multiplexing.
3. `@ethereumjs/ethy` — `SnapPivotStore` `ETY2` + indexed lookup + async path.
4. `@ethereumjs/ethy` — streaming merge + `DiskBackedSlabLeafStore` + registry reopen/legacy delete.

### 2.7 Out of scope

`WP-19` (Bloom filters, code sync, RPC, soak pyramid), `WP-17` wire/clock, `WP-22` `meta.json`, `WP-24` disk-full / `ethy.lock`. Tail truncation for trie segments is in-scope here; broader lifecycle ops stay in `WP-24`.

---

## 3. Implementation Notes & Deviations (Implementer — Composer 2.5)

- **D-008 (`devp2p`):** `EthyStorageStore.writeDiskChunk` uses `ETYS` + `.meta`; legacy monolithic `.rlp` kept when an older record must be rewritten in place.
- **Segment trie:** `BucketSegmentEngine` + dual-header tail truncate; `pickValidHeader` `DataView` offset fix; `resetBucketSegmentEngineCaches()` for tests.
- **ETY2 storage:** new appends only; cold read via `.idx` (ETY1 shards without sidecar still scanned on lookup).
- **Slab build:** `loadSortedSubtreeSlabRows` delegates to `streamSortedSubtreeSlabRows`; registry uses `DiskBackedSlabLeafStore` and segment **reopen** when shards exist.
- **ETY1 index:** `scanEty1BatchIndexFd` avoids whole-shard `readFileSync` on cold index build.
- **ETY2 index:** `buildEty2IndexFromBin` / `ensureEty2ShardIndex` when `.idx` is missing.
- **Legacy tries:** `removeLegacyTrieLayout` after slab build; RLP → `ETYS` migration on first append (`devp2p`).
- **Tests:** §2.5 matrix in `diskSegmentStore`, `subtreeSlabStream`, `snapPersist`, and extended `ethyServer` chunk gate.
- **Coordinator review & hardening (Gemini 4 Neon, **D-162**):**
  - **`@ethereumjs/devp2p` (`EthyStorageStore` + `ethyStorageChunkFiles.ts`):** Eliminated `O(N^2)` full-`.chunks.bin` read inside `writeDiskChunk` and `O(N)` full-file read inside `sliceKind1` via `lookupCoveringIndexedChunk` (`O(log C)` `.idx` binary search + single positioned frame read) and `O(1)` sequential `.idx` append; unlinked legacy `.rlp` after migration and reset chunk files on `storageRoot` rotation; upgraded `ethyServer.spec.ts` to 500 distinct sequential chunks + single-frame corruption isolation proof.
  - **Part A (`segmentFrame.ts` + `bucketSegmentEngine.ts`):** Fixed atomic single-slot dual-header commits (`headerSlotOffset(nextGen)` only writes the inactive 64B slot); eliminated `sXX.idx.delta` so files per bucket stay strictly `<= 512` (`256 sXX.seg + 256 sXX.idx`, created lazily); fixed startup to read only the 128B header (never `readFileSync` on multi-GB `.seg`); added real background dead-space compaction (`> 40%` dead bytes) + parallel shard `applyBatch` + tombstone persistence + `hasPopulatedAccountRoot` so fresh `SubtreeCustodyRegistry` builds never falsely skip `fromSortedLeaves`.
  - **Part B2 (`storageShardEty2.ts` + `snapStore.ts`):** Fixed critical value-corruption bug (switched from right-pad/strip-trailing-zeros — which corrupted `1e18` / trailing-zero storage slots — to left-pad/strip-leading-zeros per **D-161**); added bounded `< 8 KiB` binary-search row probes in `lookupEty2SlotSync`/`Async`, header+endpoint-only `buildEty2IndexFromBin`, and incremental in-place `storageEty2Index` updates on `appendStorageSlots`.
  - **Part C (`diskBackedSlabLeafStore.ts` + `subtreeCustodyRegistry.ts` + tests):** Added streaming `DiskBackedSlabLeafStore.iterateSorted()`, wired `hasPopulatedAccountRoot` in `_buildFromSlabs`, and expanded `diskSegmentStore.spec.ts`, `snapPersist.spec.ts`, and `subtreeSlabStream.spec.ts` to test real compaction, dual-header slot recovery, `1e18` trailing-zero preservation, and fresh-vs-reopen `SubtreeCustodyRegistry` with `DiskBackedSlabLeafStore`.
