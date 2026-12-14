# WP-01: Benchmark Harness, `@ethereumjs/util` Binary Primitives & Stack Limb Bake-Off

- **Status:** `READY_FOR_PLANNING`
- **Dependencies:** None
- **Packages Touched:** `@ethereumjs/util`, `@ethereumjs/evm` *(local benchmarks & bake-off only — no production EVM changes yet)*
- **Coordinator:** Gemini 4 Neon
- **Planner:** Grok 4.7 *(next)*
- **Implementer:** Composer 2.5 *(pending plan)*

---

## 1. Holistic Scope & Architectural Requirements

### Goal
Establish hard, reproducible performance baselines for the classic EVM, eliminate two glaring low-level byte conversion bottlenecks in `@ethereumjs/util` that hurt both classic and binary execution, and run an **empirical V8 bake-off on Node 22** to lock the exact 256-bit stack representation (`D-007`) before building `WP-02`.

### Architectural Boundaries & Invariants
- **Zero new dependencies** (`dependencies.mdc`).
- **Browser-safe production code** (`code-conventions.mdc`): no `node:*` imports in `packages/util/src/`.
- **Offset-aware binary helpers** (`binary-and-scale.mdc`): every new binary word helper takes `(buf: Uint8Array, offset = 0)`.
- **Classic EVM untouched:** No changes to `packages/evm/src/` in this WP.
- **CI benchmark discipline (`benchmarks.mdc`):** Heavy local suites use `*.local.bench.ts` so CI CodSpeed stays lean until `WP-06`.

---

### Track A — Local Binary-EVM Benchmark Suite (`packages/evm/benchmarks/binary-evm.local.bench.ts`)

Build a comprehensive, deterministic, in-memory Vitest benchmark suite (all fixtures constructed at module scope per `benchmarks.mdc`) measuring **five distinct workload shapes** so every later WP has an apples-to-apples scoreboard:

1. **Arithmetic & Bitwise Tight Loop:** Real EVM loop running 1,000+ iterations of `ADD`, `MUL`, `SUB`, `XOR`, `AND`, `SHL`, `SHR`, `LT`, `DUP`, `SWAP`, `JUMPI` (exercises pure interpreter dispatch, gas accounting, and 256-bit stack math).
2. **Memory & ABI Copy Loop:** Real EVM loop exercising `MSTORE`, `MLOAD`, `MSTORE8`, `MCOPY`, `CALLDATALOAD`, `CALLDATACOPY` across 4 KiB–32 KiB of memory (exercises memory expansion and 32-byte word conversions).
3. **`KECCAK256` Hashing Loop:** Real EVM bytecode hashing 64-byte and 1 KiB memory slices repeatedly (separates opcode/memory overhead from pure hashing cost).
4. **State & Multi-`CALL` Contract Workload (ERC-20-style):** Realistic bytecode performing selector dispatch (`PUSH4` + `EQ` + `JUMPI`), multiple `SLOAD` / `SSTORE` reads/writes, `LOG3`, and nested `CALL` / `STATICCALL` frames — benchmarked on **both** `SimpleStateManager` and `FlatStateManager`.
5. **Multi-Transaction Block Execution (`runBlock` / `runTx` loop):** 20 contract-call transactions in sequence on `FlatStateManager` and on `MerkleStateManager` (using `@ethereumjs/vm` or a matching `packages/vm/benchmarks/binary-vm.local.bench.ts` file if `packages/evm` does not depend on `@ethereumjs/vm`).

Record the classic EVM baseline numbers (`ops/s` and mean `ms`) in [`../BINARY-EVM-PROGRESS.md`](../BINARY-EVM-PROGRESS.md) §5.

---

### Track B — `@ethereumjs/util` Zero-Allocation Byte & 32-Byte Word Primitives

**Codebase findings (`packages/util/src/bytes.ts`):**
- `setLength` (`bytes.ts:139-142`) executes `new Uint8Array([...new Uint8Array(length - msg.length), ...msg])`, spreading every byte into a temporary JS Array on every `MSTORE`, `SLOAD`, `SSTORE`, `TLOAD`, `TSTORE`, and `LOG`!
- `bytesToBigInt` (`bytes.ts:59-75`) converts bytes → hex string → `BigInt("0x...")`, and `bigIntToBytes` (`bytes.ts:110-114`) converts bigint → `.toString(16)` → `padToEven` → `hexToBytes`.

Required work (100% backwards-compatible, S0/S2 safe):
1. **Fix `setLength` (`setLengthLeft` / `setLengthRight`) in `packages/util/src/bytes.ts`:**
   - Replace the spread-array construction with `const out = new Uint8Array(length); out.set(msg, right ? 0 : length - msg.length); return out`.
   - Preserve exact error behavior (`allowTruncate` default `false`, truncation via zero-copy slice views, returning `msg` when `msg.length === length`).
2. **Optimize `bytesToBigInt` and `bigIntToBytes` (or add verified fast paths) without hex-string intermediate allocations:**
   - Use `DataView` / big-endian 64-bit (`getBigUint64`) or 32-bit chunk accumulation for `bytesToBigInt` (preserving `littleEndian = true` and `BIGINT_CACHE` for 0–2 bytes, plus `assertIsBytes` check).
   - Use `DataView` / 64-bit shifts for `bigIntToBytes` / `bigIntToUnpaddedBytes` (verify exact parity on `0n`, 1-byte, 8-byte, 20-byte, 32-byte, and >32-byte `bigint` values, and negative/error edge cases).
3. **Add offset-aware 32-byte word helpers (`packages/util/src/bytes.ts`, exported from `index.ts`):**
   - `readBigIntFromBytes32(buf: Uint8Array, offset = 0): bigint` — reads a 32-byte big-endian unsigned 256-bit word via 4 × 64-bit reads (bounds-checked, zero hex allocations).
   - `writeBigIntToBytes32(value: bigint, target: Uint8Array, offset = 0): void` — writes a 256-bit unsigned integer (`0 <= value < 2^256`) in big-endian directly into `target[offset .. offset + 32]` with zero temporary allocations (throws if out of range or `offset + 32 > target.length`).
4. **Tests & API Snapshot:**
   - Add thorough unit + fuzz/round-trip tests in `packages/util/test/bytes.spec.ts` covering `0n`, `1n`, `2^64 - 1`, `2^128`, `2^256 - 1`, non-zero offsets, out-of-bounds, and negative inputs.
   - Update `config/public-api-snapshots/util.json` if required by snapshot tests.

---

### Track C — Empirical 256-Bit Stack Limb Bake-Off (Locking ADR `D-007`)

**Why this matters:** The single biggest architectural fork in `WP-02` and `WP-03` is how `BinaryStack` represents 256-bit EVM words in V8:
- **Candidate A — `Uint32Array` (8 × 32-bit limbs):** Flat `Uint32Array(1024 * 8)` (32 KiB). Zero heap allocations for `ADD`, `SUB`, `MUL` (`Math.imul`), `AND`, `OR`, `XOR`, `NOT`, `SHL`, `SHR`, `SAR`, `LT`, `GT`, `EQ`, `ISZERO`, `PUSH`, `DUP`, `SWAP`, `MLOAD`, `MSTORE`. Bridges to `BigInt` only for rare ops (`DIV`, `SDIV`, `MOD`, `SMOD`, `ADDMOD`, `MULMOD`, `EXP`, `SIGNEXTEND`).
- **Candidate B — `BigUint64Array` (4 × 64-bit limbs):** Flat `BigUint64Array(1024 * 4)` (32 KiB). Simpler carry math (4 limbs instead of 8), but V8 may allocate boxed `BigInt` objects on typed-array element loads/stores.
- **Candidate C — Flat `bigint[]` with integer `sp` + `BigInt.asUintN(256, ...)`:** Pre-sized `Array<bigint>(1024)`, zero `popN()` allocations, direct V8 `BigInt` operators (relying on V8's internal BigInt fast paths).

Required deliverable:
1. Add a self-contained local benchmark file `packages/evm/benchmarks/stack-bakeoff.local.bench.ts` implementing the core hot operations (`PUSH`, `DUP`, `SWAP`, `POP`, `ADD`, `SUB`, `MUL`, `AND`/`OR`/`XOR`, `LT`/`EQ`, `SHL`/`SHR`, `DIV`/`MOD`, `MLOAD`/`MSTORE` round-trip into a `Uint8Array` memory buffer) for all three candidates with identical correctness assertions.
2. Run the bake-off on Node 22 and record a clear results table (ops/sec + relative speedup + complexity trade-off) in [`../BINARY-EVM-PROGRESS.md`](../BINARY-EVM-PROGRESS.md) under **ADR `D-007`**.
3. Recommend and lock the winning candidate for `WP-02` (preferring the faster representation unless the gap is `< 15%` and the simpler design substantially reduces consensus bug surface).

---

### Acceptance Criteria & Quality Gates
1. `packages/util` tests pass 100%, `npm run tsc` passes in `util` and `evm`.
2. `packages/evm/benchmarks/binary-evm.local.bench.ts` and `stack-bakeoff.local.bench.ts` execute cleanly via Vitest bench mode.
3. Classic baseline numbers and `D-007` bake-off results are recorded in `packages/evm/BINARY-EVM-PROGRESS.md`.
4. `npm run lint:diff` and `npm run spellcheck` pass with zero errors.
5. `WP-02` status is ready to be promoted to `READY_FOR_PLANNING` by the Coordinator.

---

## 2. Concrete Implementation Plan (Planner — Grok 4.7)

*(To be filled by Grok 4.7 when assigned `WP-01`.)*

---

## 3. Implementation Notes & Deviations (Implementer — Composer 2.5)

*(To be filled by Composer 2.5 upon completing `WP-01`.)*
