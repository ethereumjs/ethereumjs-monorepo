# WP-04: `StateManager` Binary & Sync Fast Path (`@ethereumjs/common` + `@ethereumjs/statemanager`)

- **Status:** `READY_FOR_PLANNING` *(2026-12-15, re-scoped under `D-009` — next active WP for Grok 4.7)*
- **Dependencies:** `WP-03` (`DONE`)
- **Packages Touched:** `@ethereumjs/common`, `@ethereumjs/statemanager`, `@ethereumjs/evm`
- **Coordinator:** Gemini 4 Neon
- **Planner:** Grok 4.7 *(next)*
- **Implementer:** Composer 2.5 *(pending plan)*

---

## 1. Holistic Scope & Architectural Requirements

### Goal
Eliminate the async `Promise`, repeated `keccak256`, hex-key concatenation, and `new Account()` class-inflation bottleneck at the `EVM ↔ StateManager` boundary so realistic state- and call-heavy contracts achieve **6×–15× speedup** on both `FlatStateManager` and `SimpleStateManager` (and accelerate warm accesses on `MerkleStateManager` too) — **while strictly honoring package responsibility boundaries (`D-009` / `.cursor/rules/architecture.mdc`)**.

### Architectural Boundaries & Invariants
- **State ownership stays strictly in `@ethereumjs/statemanager` (`D-009`):** Do **not** build a `BinaryStateOverlay` inside `packages/evm/src/binary/` and do **not** add overlay flush hooks to `@ethereumjs/vm`. All world-state storage, checkpoint/commit/revert, warm caching, and optional synchronous read/write fast paths live inside `@ethereumjs/statemanager` implementations behind optional (`?`) `StateManagerInterface` methods declared in `@ethereumjs/common`.
- **100% backwards-compatible `StateManagerInterface`:** Every new method on `StateManagerInterface` (`@ethereumjs/common`) is optional (`?`) and strictly guarded before calling, so third-party custom state managers continue working without modification.
- **Boundary-only class inflation:** Internal binary state seams pass 104-byte `BinaryAccount` (`Uint8Array`) and raw 20-byte / 32-byte buffers — never `new Account()` or `new Address()` on hot paths.
- **Respect `FlatStateManager` open-world / Ethy invariants:** Never bypass `FlatStateManager`'s cold-lookup, tombstone, proven-empty, or open-world miss resolution semantics! Sync fast-path methods must return `undefined` ("miss — fall back to async") whenever cold/network resolution is needed.
- **Both classic and binary benefit where natural:** Upgrading `FlatStateManager` (hash deduplication) and `SimpleStateManager` (`O(1)` delta checkpoints) in place accelerates both classic EVM and binary EVM with zero duplicated state logic.

---

### Track A — Optional Binary & Sync-Hit Seam (`@ethereumjs/common`)

Extend `StateManagerInterface` in `packages/common/src/interfaces.ts` with optional binary/sync methods:
- `getBinaryAccountSync?(addressBytes: Uint8Array, target?: Uint8Array, offset?: number): BinaryAccount | null | undefined`
  - Returns `BinaryAccount` (104 B) on resident hit, `null` when definitely absent (e.g. closed bucket / tombstone / proven empty), or `undefined` when async resolution (`getAccount`) is required.
- `getStorageSync?(addressBytes: Uint8Array, slotBytes32: Uint8Array): Uint8Array | undefined`
  - Returns 0..32-byte value on resident hit (empty `Uint8Array(0)` when known zero), or `undefined` when async `getStorage` is required.
- `putStorageSync?(addressBytes: Uint8Array, slotBytes32: Uint8Array, value: Uint8Array): boolean`
  - Performs an in-memory synchronous storage write when supported and returns `true`, or returns `false` to fall back to async `putStorage`.
- `getOriginalStorageSync?(addressBytes: Uint8Array, slotBytes32: Uint8Array): Uint8Array | undefined`
  - Returns the cached pre-tx original storage value synchronously on hit (for zero-`await` `SSTORE` gas/refund calculation), or `undefined` on cold miss.
- `getCodeSync?(addressBytes: Uint8Array): Uint8Array | undefined`
  - Returns bytecode `Uint8Array` on resident hit, or `undefined` on miss.
- `putBinaryAccount?(addressBytes: Uint8Array, binary: BinaryAccount | undefined): Promise<void>`
  - Writes a 104-byte `BinaryAccount` (or deletes on `undefined`) without inflating an `Account` object.

*(Planner may refine exact method signatures for minimal surface & ergonomic zero-allocation usage while preserving strict optionality.)*

---

### Track B — `FlatStateManager`, `SimpleStateManager`, and `MerkleStateManager` Upgrades (`@ethereumjs/statemanager`)

1. **`FlatStateManager` (`packages/statemanager/src/flatStateManager.ts`):**
   - **Eliminate redundant `keccak256` calls:** Currently `getAccount` hashes `address.bytes` twice on misses, and `getStorage` / `putStorage` hash `address.bytes` 2–3 times and `key` twice per call. Compute `accountHash` / `slotHash` once per call and add a small bounded per-instance Map/LRU caching `addressKey → accountHashBytes` (e.g. 4,096 entries) so repeated accesses to active contracts in a tx/block pay zero address hashing.
   - **Implement optional sync/binary hooks (`getBinaryAccountSync`, `getStorageSync`, `putStorageSync`, `getOriginalStorageSync`, `getCodeSync`, `putBinaryAccount`):**
     - `getBinaryAccountSync` reads directly from `BinaryAccountArena.copyOut(slot, target, offset)` into a caller-owned 104-byte scratch buffer — **zero heap allocation, zero `new Account()`**.
     - Returns `undefined` whenever a cold lookup or open-world resolver is required so `BinaryInterpreter` cleanly `await`s the standard async `getAccount` / `getStorage` / `getCode` path.
   - Verify all existing `FlatStateManager` tests (open-world tombstones, BAL undo, `shallowCopy` overlays, eviction, `BinaryAccountArena`) remain 100% green.
2. **`SimpleStateManager` (`packages/statemanager/src/simpleStateManager.ts`):**
   - **Fix `O(N)` checkpoint cloning:** Replace full `Map` cloning on `checkpointSync()` with an `O(1)` delta/undo-log checkpoint stack (storing only mutated keys per frame while preserving backwards-compatible behavior for every existing test).
   - **Implement optional sync/binary hooks:** Because `SimpleStateManager` is 100% in-memory, every read and storage write hits synchronously with zero `Promise`s!
3. **`MerkleStateManager` (`packages/statemanager/src/merkleStateManager.ts`) *(lightweight warm-cache sync hooks)*:**
   - Expose read-only sync cache-hit hooks (`getBinaryAccountSync` / `getStorageSync` / `getCodeSync` / `getOriginalStorageSync`) reading strictly from its existing warm `accountCache` / `storageCache` / `codeCache` / `originalStorageCache` (returning `undefined` on any cache miss so cold trie lookups stay untouched on the async path).

---

### Track C — Sync Fast-Path Consumption in `BinaryInterpreter` (`@ethereumjs/evm`)

1. **Consume optional `StateManagerInterface` sync hooks inside `BinaryInterpreter` (`binaryInterpreter.ts` / `binaryCalls.ts`):**
   - On `SLOAD`, `SSTORE`, `BALANCE`, `EXTCODESIZE`, `EXTCODEHASH`, `EXTCODECOPY`, and `CALL`-family target account checks: probe the optional sync hooks first (using reusable 20-byte / 32-byte / 104-byte scratch buffers on the interpreter frame — zero `Address` / `Account` wrapper allocations).
   - When the sync hook hits (e.g. resident `FlatStateManager`, any `SimpleStateManager`, or warm `MerkleStateManager` cache), execute **synchronously inside `runSync()` without yielding to the microtask queue**!
   - When a hook is absent or returns `undefined` / `false`, fall through seamlessly to the existing `PENDING_ASYNC` → `runAsyncOpcode` path.
2. **Eliminate redundant post-`SSTORE` account re-reads** in `BinaryInterpreter` (classic `Interpreter.storageStore` does `await stateManager.getAccount(this._env.address)` after every `SSTORE`).
3. **Zero state cache in `@ethereumjs/evm`:** `evm` never buffers dirty state or requires external flush calls — `stateManager` remains the single source of truth at every opcode, precompile, event, and `runTx` boundary!

---

### Acceptance Criteria & Quality Gates
1. `@ethereumjs/common`, `@ethereumjs/statemanager`, `@ethereumjs/evm`, and `@ethereumjs/vm` API tests all pass 100% (classic + binary differential).
2. Dedicated unit + differential tests verify sync hooks on `FlatStateManager`, `SimpleStateManager`, and `MerkleStateManager` across nested `CALL` reverts, `CREATE` collisions, `SELFDESTRUCT` + `clearStorage`, `originalStorageCache` SSTORE refund edge cases, and `FlatStateManager` open-world cold misses.
3. Public API snapshots checked (`node --import tsx/esm --test scripts/public-api-snapshot.spec.mjs`).
4. **Benchmark Milestone 2:** Run `packages/evm/benchmarks/binary-evm.local.bench.ts` on Node 22 and record results in [`../BINARY-EVM-PROGRESS.md`](../BINARY-EVM-PROGRESS.md) §5 (target: **6×–15× speedup** on multi-call / ERC-20 contract workloads on `SimpleStateManager` and `FlatStateManager`).
5. `npm run tsc`, `npm run lint:diff`, and `npm run spellcheck` pass across all touched packages.

---

## 2. Concrete Implementation Plan (Planner — Grok 4.7)

*(To be filled by Grok 4.7 — `WP-04` is now `READY_FOR_PLANNING`.)*

---

## 3. Implementation Notes & Deviations (Implementer — Composer 2.5)

*(To be filled by Composer 2.5 upon completing `WP-04`.)*
