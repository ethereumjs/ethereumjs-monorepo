# WP-02: Binary EVM Core Data Structures (`packages/evm/src/binary/`)

- **Status:** `READY_FOR_PLANNING` *(promoted 2026-12-15 after `WP-01` review locked ADR `D-007` to Candidate C)*
- **Dependencies:** `WP-01` (`DONE`)
- **Packages Touched:** `@ethereumjs/evm` *(strictly additive under `packages/evm/src/binary/` — zero edits to classic EVM files)*
- **Coordinator:** Gemini 4 Neon
- **Planner:** Grok 4.7 *(next)*
- **Implementer:** Composer 2.5 *(pending plan)*

---

## 1. Holistic Scope & Architectural Requirements

### Goal
Build and differentially unit-test the six foundational low-level data structures for the Binary EVM under `packages/evm/src/binary/` so `WP-03` can focus purely on the synchronous opcode execution loop without mixing data-structure bugs and interpreter semantics.

### Architectural Boundaries & Invariants
- **Zero edits to classic EVM files:** `interpreter.ts`, `stack.ts`, `memory.ts`, `journal.ts`, `transientStorage.ts`, `opcodes/*`, and `evm.ts` remain untouched in `WP-02`.
- **Browser-safe pure JS/TS** (`code-conventions.mdc`): no `node:*` imports, no external dependencies.
- **Zero per-op heap allocations on hot paths:** Typed arrays, flat undo-logs, `DataView`, and `Int32Array` tables replace Maps-of-Sets, hex-string keys, and per-call object graphs.
- **Match classic consensus semantics bit-for-bit:** Every structure must have differential unit tests proving identical behavior against its classic counterpart across edge cases.

---

### Component 1 — `BinaryStack` (`packages/evm/src/binary/binaryStack.ts`)

Implements the 1024-word EVM stack using the representation locked by **ADR `D-007`** in `WP-01` (**Candidate C: pre-sized `bigint[]` (1024 slots) + integer `sp`**):
- Fixed `maxHeight = 1024` (configurable in constructor for parity with classic `Stack`), pre-allocated once with `0n` entries so hot operations never resize the backing array.
- Explicit integer stack pointer `sp` (`0..1024`), throwing `EVMError(STACK_OVERFLOW)` / `EVMError(STACK_UNDERFLOW)` identically to classic `Stack`.
- Zero-allocation operations for:
  - `push` / `pop` / `peek` / `dup(n)` (`1..16`, plus general `dupN(n)` for EIP-8024) / `swap(n)` (`1..16`, plus `swapN(n)`) / `exchange(n, m)` (no `popN()` temporary array allocations!).
  - Direct top-of-stack helper access (`items: bigint[]`, `sp: number`, or inline methods) so `WP-03`'s synchronous opcode loop can perform 256-bit `BigInt` math (`BigInt.asUintN(256, …)`) directly on `items[sp - 1]` / `items[sp - 2]` with zero intermediate array allocations.
  - Direct 32-byte big-endian read/write helpers bridging top-of-stack `bigint` and `(buf: Uint8Array, offset: number)` slices (reusing `readBigIntFromBytes32` / `writeBigIntToBytes32` or cached `DataView` on `BinaryMemory`).
  - `toBigIntArray(): bigint[]` boundary export (`items.slice(0, sp)`) for `RunState` inspection / error parity.
- Optional **stack array pooling** (reusable pool of 16–32 pre-allocated `bigint[1024]` arrays across sequential call frames so nested `CALL`s avoid allocating a new 1024-slot array per frame; released on frame exit with `sp = 0` reset).

---

### Component 2 — `BinaryMemory` (`packages/evm/src/binary/binaryMemory.ts`)

Replaces classic `Memory` (`concatBytes` + 8 KiB linear growth + hex-based word reads/writes):
- Backed by a single `Uint8Array` + cached `DataView` with **geometric `2×` growth** (initial 4 KiB or 8 KiB, rounding up to next power-of-two ≥ required word-aligned size), eliminating quadratic `concatBytes` copies as memory grows.
- Tracks `wordCount: number` and `highestCost: number` as 53-bit JS numbers (avoiding `bigint` math on every `MLOAD`/`MSTORE`!).
- Provides `expandGas(offset: number, size: number, memGas: number, quadDiv: number): number` computing exact Yellow Paper quadratic memory cost `3 * words + floor(words^2 / 512) - highestCost` in pure integer math (with an explicit safe-integer guard for huge offsets that must trigger `OUT_OF_GAS` before overflowing 53 bits!).
- Direct typed operations:
  - `readWord32` / `writeWord32` (direct stack ↔ `DataView`, zero intermediate `Uint8Array`)
  - `writeByte(offset, byte)` (for `MSTORE8`, zero buffer allocation)
  - `copyWithin(dst, src, len)` (for EIP-5656 `MCOPY`, directly via `Uint8Array.prototype.copyWithin`)
  - `writeSlice(offset, src, srcOffset, len)` (zero-pad tail in place for `CALLDATACOPY` / `CODECOPY` / `RETURNDATACOPY` / `EXTCODECOPY`)
  - `readSliceCopy(offset, len)` and `readSliceView(offset, len)` (matching classic `avoidCopy` semantics).

---

### Component 3 — `BytecodeAnalysis` Cache (`packages/evm/src/binary/bytecodeAnalysis.ts`)

Replaces classic per-frame `_getValidJumpDestinations(code)` (`interpreter.ts:581`):
- Single linear pass over `code: Uint8Array` producing an immutable `BytecodeAnalysis` object:
  - `validJumps: Uint8Array` — **bit-packed bitmap** (`(code.length + 7) >>> 3` bytes, 8× smaller than classic `Uint8Array(code.length)`), checked inline via `(validJumps[dest >>> 3] & (1 << (dest & 7))) !== 0`.
  - Pre-decoded `PUSH1..PUSH32` immediates stored in a compact flat slab indexed cleanly (e.g., direct lookup or pre-parsed array for `PUSH` fast path, handling truncated trailing `PUSH` at EOF with right zero-padding exactly like classic).
  - Hardfork-aware immediate skipping for **EIP-8024** (`0xe6` `DUPN`, `0xe7` `SWAPN`, `0xe8` `EXCHANGE` valid immediate ranges via `isEIP8024SingleImmediateValid` / `isEIP8024PairImmediateValid`).
- **Two-tier cache:**
  - `WeakMap<Uint8Array, BytecodeAnalysis>` (split by `eip8024Active: boolean`, zero memory leaks when transient initcode is GC'd) for `O(1)` identity hits across repeated calls to the same contract code buffer.
  - Optional bounded LRU cache (e.g. 512 entries) keyed by `codeHash` hex/bytes for state managers that return fresh `Uint8Array` copies per `getCode`.

---

### Component 4 — `ForkConfig` (`packages/evm/src/binary/forkConfig.ts`)

Eliminates repeated `common.isActivatedEIP(...)`, `common.gteHardfork(...)`, and `common.param(...)` lookups inside the opcode loop:
- `compileForkConfig(common: Common): ForkConfig` builds a frozen, monomorphic object once per hardfork (cached on `EVM` and automatically refreshed when `common` emits `hardforkChanged` or `updateParams` is called):
  - **Bitmask flags (`eipFlags` + `hfRank`):** Covers every fork/EIP branch needed by the interpreter (Homestead, TangerineWhistle, SpuriousDragon, Byzantium, Constantinople, Petersburg, Istanbul, Berlin, London, Paris, Shanghai, Cancun, Prague, Osaka, Amsterdam, Hegota, plus individual EIPs: `145`, `150`, `161`, `170`, `1014`, `1052`, `1153`, `1283`, `1344`, `1884`, `2200`, `2929`, `3198`, `3529`, `3541`, `3651`, `3855`, `3860`, `4399`, `4844`, `5656`, `6780`, `6800`, `7516`, `7610`, `7702`, `7708`, `7843`, `7864`, `7928`, `7939`, `8024`, `8037`, `8038`, `8246`).
  - **`opcodeBaseGas: Int32Array(256)`:** Exact base gas fee for each opcode (`0x00..0xff`), with `-1` marking invalid or inactive opcodes in the current hardfork (so validity + base gas is a single `Int32Array` lookup!).
  - **Flat numeric gas & limit constants:** `memoryGas`, `quadCoefficientDivGas`, `copyGas`, `keccak256WordGas`, `expByteGas`, `logTopicGas`, `logDataGas`, `coldAccountAccessGas`, `coldSloadGas`, `warmStorageReadGas`, `sstoreSetGas`, `sstoreResetGas`, `sstoreClearRefundGas`, `sstoreInitGasEIP2200`, `sstoreCleanGasEIP2200`, `sstoreDirtyGasEIP2200`, `sstoreClearRefundEIP2200`, `sstoreNoopGasEIP2200`, `sstoreReentryGasEIP2200`, `callValueTransferGas`, `callNewAccountGas`, `callStipendGas`, `createInitCodeWordGas`, `maxInitCodeSize`, `maxCodeSize`, `stackLimit`, `selfdestructRefundGas`, `selfdestructNewAccountGas`, etc.

---

### Component 5 — `BinaryJournal` (`packages/evm/src/binary/binaryJournal.ts`)

Replaces classic `Journal`'s per-checkpoint `new Set(), new Map(), new Set()` allocations and repeated hex conversions:
- **Flat append-only undo-log architecture:**
  - `checkpoint()`: pushes current undo-log length (`this._checkpoints.push(this._undoLen)`) — **zero object allocations**!
  - `commit()`: pops the top checkpoint mark (`this._checkpoints.pop()`) — **zero object allocations**!
  - `revert()`: replays undo records backward from `this._undoLen` down to the popped mark, deleting only newly warmed addresses/slots and newly touched accounts (strictly preserving the `RIPEMD160_ADDRESS_STRING` EIP-161 rule from classic `Journal`!).
- **Fast warm-address & warm-slot tables:**
  - Maintain a flat `Map<string, number>` (or packed numeric ID table) mapping 20-byte addresses to compact integer IDs per transaction so warm-slot lookups avoid allocating `${addr}:${slot}` string concatenations on every `SLOAD`/`SSTORE`.
  - Support both `Uint8Array` (20-byte / 32-byte) fast-path methods and classic `Journal`-compatible methods (`putAccount`, `deleteAccount`, `addAlwaysWarmAddress`, `addAlwaysWarmSlot`, `isWarmedAddress`, `addWarmedAddress`, `isWarmedStorage`, `addWarmedStorage`, `cleanup`, `cleanJournal`, `startReportingAccessList`, `startReportingPreimages`).

---

### Component 6 — `BinaryTransientStorage` (`packages/evm/src/binary/binaryTransientStorage.ts`)

- Implements `TransientStorageInterface` plus raw `Uint8Array` fast-path methods (`getBytes(addrBytes, keyBytes32)`, `putBytes(addrBytes, keyBytes32, valBytes32)`).
- Flat append-only undo-log for `checkpoint()` / `commit()` / `revert()` (zero allocations on checkpoint/commit), returning a shared immutable zero-32-byte constant on read misses instead of allocating `new Uint8Array(32)` on every empty `TLOAD`.

---

### Acceptance Criteria & Quality Gates
1. All six modules implemented under `packages/evm/src/binary/` with clean TypeScript types and zero edits to classic EVM files.
2. Differential unit test suites under `packages/evm/test/binary/` verifying bit-for-bit parity against classic `Stack`, `Memory`, `_getValidJumpDestinations`, `Journal`, and `TransientStorage` (including fuzz tests on random operation sequences, nested checkpoints/reverts, memory expansion edge cases, and EIP-8024 jump analysis).
3. `npm run tsc`, `npm run lint:diff`, `npm run test:node`, and `npm run spellcheck` pass in `packages/evm`.

---

## 2. Concrete Implementation Plan (Planner — Grok 4.7)

*(Ready for planning by Grok 4.7 now that `WP-01` is `DONE` and `D-007` locks `BinaryStack` to Candidate C.)*

---

## 3. Implementation Notes & Deviations (Implementer — Composer 2.5)

*(To be filled by Composer 2.5 upon completing `WP-02`.)*
