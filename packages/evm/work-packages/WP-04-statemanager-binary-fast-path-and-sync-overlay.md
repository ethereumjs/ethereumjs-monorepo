# WP-04: `StateManager` Binary Fast Path & Per-Transaction Sync Warm-Hit Overlay

- **Status:** `SCOPED` *(promotes to `READY_FOR_PLANNING` after `WP-03` is `DONE`)*
- **Dependencies:** `WP-03` (`DONE`)
- **Packages Touched:** `@ethereumjs/common`, `@ethereumjs/statemanager`, `@ethereumjs/evm`
- **Coordinator:** Gemini 4 Neon
- **Planner:** Grok 4.7 *(pending WP-03)*
- **Implementer:** Composer 2.5 *(pending plan)*

---

## 1. Holistic Scope & Architectural Requirements

### Goal
Eliminate the async Promise, repeated `keccak256`, hex-key concatenation, and `new Account()` class-inflation bottleneck at the `EVM ↔ StateManager` boundary so realistic state- and call-heavy contracts achieve **6×–15× speedup** on both `FlatStateManager` and `SimpleStateManager` (and accelerate warm accesses on `MerkleStateManager` too).

### Architectural Boundaries & Invariants
- **100% backwards-compatible `StateManagerInterface`:** Every new method on `StateManagerInterface` (`@ethereumjs/common`) is optional (`?`) and strictly guarded before calling, so third-party custom state managers continue working without modification.
- **Boundary-only class inflation (`binary-and-scale.mdc`):** Internal binary state seams pass 104-byte `BinaryAccount` (`Uint8Array`) and raw 20-byte / 32-byte buffers — never `new Account()` or `new Address()` on hot paths.
- **Atomic per-package commits:** Keep `@ethereumjs/common`, `@ethereumjs/statemanager`, and `@ethereumjs/evm` changes cleanly separable.
- **Respect `FlatStateManager` open-world / Ethy invariants:** Never bypass `FlatStateManager`'s cold-lookup, tombstone, proven-empty, or open-world miss resolution semantics! Sync fast-path methods must return `undefined` ("miss — fall back to async") whenever cold/network resolution is needed.

---

### Track A — Optional Binary & Sync-Hit Seam (`@ethereumjs/common`)

Extend `StateManagerInterface` in `packages/common/src/interfaces.ts` with optional binary/sync methods:
- `getBinaryAccountSync?(addressBytes: Uint8Array, target?: Uint8Array, offset?: number): BinaryAccount | null | undefined`
  - Returns `BinaryAccount` (104B) on resident hit, `null` when definitely absent (e.g. closed bucket / tombstone / proven empty), or `undefined` when async resolution (`getAccount`) is required.
- `getStorageSync?(addressBytes: Uint8Array, slotBytes32: Uint8Array): Uint8Array | undefined`
  - Returns 0..32-byte value on resident hit (empty `Uint8Array(0)` when known zero), or `undefined` when async `getStorage` is required.
- `getCodeSync?(addressBytes: Uint8Array): Uint8Array | undefined`
  - Returns bytecode `Uint8Array` on resident hit, or `undefined` on miss.
- `putBinaryAccount?(addressBytes: Uint8Array, binary: BinaryAccount | undefined): Promise<void>`
  - Writes a 104-byte `BinaryAccount` (or deletes on `undefined`) without inflating an `Account` object.

---

### Track B — `FlatStateManager` & `SimpleStateManager` Upgrades (`@ethereumjs/statemanager`)

1. **`FlatStateManager` (`packages/statemanager/src/flatStateManager.ts`):**
   - **Eliminate redundant `keccak256` calls:** Currently `getAccount` hashes `address.bytes` twice on misses, and `getStorage` / `putStorage` hash `address.bytes` 2–3 times and `key` twice per call! Compute `accountHash` / `slotHash` once per call and add a small bounded per-instance LRU/Map caching `addressKey → accountHashBytes` (e.g., 4,096 entries) so repeated accesses to active contracts in a tx/block pay zero address hashing.
   - **Implement `getBinaryAccountSync`, `getStorageSync`, `getCodeSync`, `putBinaryAccount`:**
     - `getBinaryAccountSync` reads directly from `BinaryAccountArena.copyOut(slot, target, offset)` into a caller-owned scratch buffer — **zero heap allocation, zero `new Account()`**!
     - Returns `undefined` whenever a cold lookup or open-world resolver is required so `BinaryInterpreter` cleanly `await`s the standard async `getAccount`/`getStorage`/`getCode` path.
   - Verify all existing `FlatStateManager` tests (including open-world tombstones, BAL undo, shallowCopy overlays, eviction, and `BinaryAccountArena`) remain 100% green.
2. **`SimpleStateManager` (`packages/statemanager/src/simpleStateManager.ts`):**
   - **Fix `O(N)` checkpoint cloning:** Currently `checkpointSync()` deep-clones the entire `accountStack`, `codeStack`, and `storageStack` `Map`s on **every nested `CALL`**! Replace with an `O(1)` delta/undo-log checkpoint stack (storing only mutated keys per frame, while keeping backwards-compatible getters/behavior for existing tests that inspect state).
   - **Implement `getBinaryAccountSync`, `getStorageSync`, `getCodeSync`, `putBinaryAccount`:** Because `SimpleStateManager` is 100% in-memory, every read hits synchronously with zero Promises!

---

### Track C — Per-Transaction `BinaryStateOverlay` & `BinaryInterpreter` Sync Fast Path (`@ethereumjs/evm`)

1. **`BinaryStateOverlay` (`packages/evm/src/binary/binaryStateOverlay.ts`):**
   - A thin, transaction-scoped binary read/write cache sitting in front of any `StateManagerInterface` (so even `MerkleStateManager` or custom async state managers benefit when a contract touches the same account or storage slot multiple times in a tx!).
   - Stores accounts in a tiny contiguous 104-byte `BinaryAccount` slab (reusing `@ethereumjs/util`'s `BINARY_ACCOUNT_SIZE` layout), storage slots in a flat per-account `Map` with an append-only undo-log for `checkpoint()` / `commit()` / `revert()`, and original pre-tx storage values for zero-async `SSTORE` gas accounting (`originalStorageCache` fast path).
   - On cold miss: delegates to `stateManager.getBinaryAccountSync` / `getStorageSync` / `getCodeSync` first (zero Promise!), and only `await`s async `stateManager.getAccount` / `getStorage` / `getCode` when truly cold.
   - Flushes dirty mutations cleanly back to `stateManager` on top-level `commit()` / tx completion (and discards cleanly on `revert()`), keeping `stateManager` completely consistent at every external observation point (including nested precompiles, `EVM` events, and `runTx` post-state!).
2. **Wire sync fast paths into `BinaryInterpreter`:**
   - Warm `SLOAD`, `SSTORE`, `BALANCE`, `EXTCODESIZE`, `EXTCODEHASH`, `EXTCODECOPY`, and `CALL` account lookups run **synchronously inside the `switch` loop** on cache/sync hits — only suspending (`await`) on genuine cold misses or nested frames!
   - Remove classic `Interpreter.storageStore`'s redundant `await stateManager.getAccount(this._env.address)` re-read after every `SSTORE` (in `BinaryInterpreter`, `this._env.contract` / binary self-account stays authoritative in the overlay).
   - Avoid `Address` wrapper allocations when checking `BALANCE`, `EXTCODESIZE`, `EXTCODEHASH`, `CALL` targets directly from 20-byte scratch buffers.

---

### Acceptance Criteria & Quality Gates
1. `@ethereumjs/common`, `@ethereumjs/statemanager`, and `@ethereumjs/evm` tests all pass 100% (classic + binary differential).
2. Dedicated tests verify `BinaryStateOverlay` correctness across nested `CALL` reverts, `CREATE` collisions, `SELFDESTRUCT` + `clearStorage`, `originalStorageCache` SSTORE refund edge cases, and `FlatStateManager` open-world cold misses.
3. Public API snapshots updated cleanly (`common`, `statemanager`).
4. **Benchmark Milestone 2:** Run `packages/evm/benchmarks/binary-evm.local.bench.ts` and record results in [`../BINARY-EVM-PROGRESS.md`](../BINARY-EVM-PROGRESS.md) §5 (target: **6×–15× speedup** on multi-call / ERC-20 contract workloads on `SimpleStateManager` and `FlatStateManager`).
5. `npm run tsc`, `npm run lint:diff`, and `npm run spellcheck` pass across all touched packages.

---

## 2. Concrete Implementation Plan (Planner — Grok 4.7)

*(To be filled by Grok 4.7 once `WP-03` is `DONE` and `WP-04` is promoted to `READY_FOR_PLANNING`.)*

---

## 3. Implementation Notes & Deviations (Implementer — Composer 2.5)

*(To be filled by Composer 2.5 upon completing `WP-04`.)*
