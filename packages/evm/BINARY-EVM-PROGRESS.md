# Binary EVM (`@ethereumjs/evm`) — Progress, Decisions & Change Ledger

This file is the **single source of truth** for the Binary EVM fast-path initiative across `@ethereumjs/util`, `@ethereumjs/common`, `@ethereumjs/statemanager`, `@ethereumjs/evm`, and `@ethereumjs/vm`.

It coordinates handoffs between the **Coordinator** (Gemini 4 Neon), **Planner** (Grok 4.7), and **Implementer** (Composer 2.5).

> **Rule for all agents:** Whenever you finish planning a Work Package (Planner) or implementing a Work Package (Implementer), you **must** update this file and the target `work-packages/WP-XX-*.md` file before finishing your turn.

---

## 1. Current Project Snapshot

- **Branch:** `binary-evm`
- **Goal:** Add an opt-in, backwards-compatible binary-level JS/TS execution path (`createEVM({ binary: true })`) that delivers **~10–15× faster bytecode processing** (and **15–25×+** on tight compute/memory loops, paired with optional caller-supplied WASM cryptography) while keeping the classic `Interpreter` as the default production path.
- **Current Stage:** **`WP-01`** through **`WP-06`** are **`DONE`** (2026-12-16). Binary + opt-in WASM pairing, CodSpeed benches, bundle audit, and final verification gates are complete on branch `binary-evm`. **`@ethereumjs/ethy` adoption remains deferred** post-`10.2.0`.
- **Target API:** `createEVM({ binary: true })` in `@ethereumjs/evm` (default `false`) and `createVM({ binary: true })` / `createVM({ evmOpts: { binary: true } })` in `@ethereumjs/vm`.

---

## 2. Work Package Status Matrix

| ID | Work Package | Status | Dependencies | Spec File | Notes |
| --- | --- | --- | --- | --- | --- |
| **WP-01** | **Benchmark Harness, `@ethereumjs/util` Binary Primitives & Stack Limb Bake-Off** | `DONE` | None | [`work-packages/WP-01-benchmark-harness-util-primitives-and-stack-bakeoff.md`](./work-packages/WP-01-benchmark-harness-util-primitives-and-stack-bakeoff.md) | Util byte primitives, local Prague benches, Node 22 stack bake-off; `D-007` locks Candidate C. |
| **WP-02** | **Binary EVM Core Data Structures** | `DONE` | WP-01 (`DONE`) | [`work-packages/WP-02-binary-evm-core-data-structures.md`](./work-packages/WP-02-binary-evm-core-data-structures.md) | Consolidated under `D-009`: unified in-place `Stack`, `Memory`, flat undo-log `Journal`, `TransientStorage`, `bytecodeAnalysis.ts`, and `EVMForkContext` backed by `Common.configVersion`/`paramNumber`/`hardforkRank`. |
| **WP-03** | **Binary Interpreter Core Loop (Frontier → Osaka) & Opt-In `createEVM({ binary: true })` Wiring** | `DONE` | WP-02 (`DONE`) | [`work-packages/WP-03-binary-interpreter-core-and-opt-in-wiring.md`](./work-packages/WP-03-binary-interpreter-core-and-opt-in-wiring.md) | Synchronous `BinaryInterpreter` + lean `binaryCalls.ts` (278 lines; delegates `BLOCKHASH`, `CREATE`, `CREATE2`, `SELFDESTRUCT`, `CALL` family, and pre-Istanbul `SSTORE` to canonical `Interpreter.runStep`), 3,376 EVM tests green; **12.7×** arithmetic, **9.5×** memory (4 KiB) on Node 22. |
| **WP-04** | **`StateManager` Binary & Sync Fast Path (`@ethereumjs/common` + `@ethereumjs/statemanager`)** | `DONE` | WP-03 (`DONE`) | [`work-packages/WP-04-statemanager-binary-fast-path-and-sync-overlay.md`](./work-packages/WP-04-statemanager-binary-fast-path-and-sync-overlay.md) | Optional sync/binary `StateManagerInterface` hooks, zero-copy `FlatStateManager` arena view + address/slot hash caches (**5.70×** `erc20 flat` vs WP-01 classic, **2.67×** classic Flat speedup), `SimpleStateManager` lazy undo-log + `Account` isolation (**1.88×** `erc20 simple`, ~70% remaining wall time is delegated `evm.runCall`), `Journal` `Set<bigint>` warmth, `OriginalStorageCache` bigint maps, and `MerkleStateManager` warm-cache reads. |
| **WP-05** | **Amsterdam / Hegota Parity & Full `@ethereumjs/vm` / EST Consensus Matrix** | `DONE` | WP-04 (`DONE`) | [`work-packages/WP-05-amsterdam-hegota-parity-and-vm-consensus-matrix.md`](./work-packages/WP-05-amsterdam-hegota-parity-and-vm-consensus-matrix.md) | EIP-8024 inline; EIP-8038/8037/7928 on hot leaves; `hasAmsterdamExecutionEips` removed; `createVM({ binary: true })`; consensus `--binary` / `BINARY_EVM=1`; **106,419/106,419 EST cases passed (0 failed)** across `Prague` (30,824), `Osaka` (32,258), and `Amsterdam` (43,337). |
| **WP-06** | **Optional WASM Crypto Pairing, CI Benchmarks, Bundle Audit & Final Verification** | `DONE` | WP-05 (`DONE`) | [`work-packages/WP-06-wasm-crypto-pairing-ci-benchmarks-and-docs.md`](./work-packages/WP-06-wasm-crypto-pairing-ci-benchmarks-and-docs.md) | `createEVM` preserves caller `bn254`; WASM differential tests + local pairing benches; five CodSpeed binary benches; browser + bundle audit; README § reconciled. `ethy` deferred post-`10.2.0`. |

*Status lifecycle: `SCOPED` (full §1 scope authored, waiting on predecessor WP) → `READY_FOR_PLANNING` (next active WP for Grok 4.7) → `PLANNED` (Grok 4.7 wrote concrete §2 plan) → `IN_PROGRESS` (Composer 2.5 implementing) → `DONE` (all gates green + Coordinator reviewed).*

---

## 3. Architectural Decision Log (ADR)

| ID | Date | Decision | Reasoning |
| --- | --- | --- | --- |
| **D-001** | 2026-12-14 | **Dual-Engine Interpreter + Shared Consensus Shell (`packages/evm/src/binary/`):** Keep classic `Interpreter` as the default engine; add an opt-in synchronous `BinaryInterpreter` sharing `EVM` call/create lifecycle, precompiles, `Common`, and `VM`. *(Refined by `D-009`: internal primitives `Stack`, `Memory`, `Journal`, `TransientStorage`, `bytecodeAnalysis.ts`, and `EVMForkContext` are unified in place rather than duplicated.)* | Eliminates regression risk to production classic EVM users while avoiding duplicating the full `evm.ts` / precompile / `runTx` / `runBlock` consensus surface. Enables direct differential testing (`classic === binary`) against the full EST suite. |
| **D-002** | 2026-12-14 | **Public API shape is `createEVM({ binary: true })` (default `false`)** and `createVM({ binary: true })` / `createVM({ evmOpts: { binary: true } })`. | Human decision: simplest, cleanest ergonomics directly on `@ethereumjs/evm` and `@ethereumjs/vm`. Bundle-size delta is tracked explicitly in `WP-06`. |
| **D-003** | 2026-12-14 | **Transparent automatic fallback to classic `Interpreter`:** When `binary: true` encounters `step` event listeners, `DEBUG`, `profiler.enabled`, `customOpcodes`, `gasLimit > Number.MAX_SAFE_INTEGER`, or EIP-6800/7864 Verkle/BinaryTree code-chunk access witnesses, `evm.ts` routes that frame to classic `Interpreter`. | Keeps the binary inner loop completely free of tracing, debug, profiler, and custom-opcode branches while preserving 100% backwards compatibility for every `EVM` option and event. |
| **D-004** | 2026-12-14 | **Zero WASM or new runtime dependencies inside core libraries (`security.mdc` S3 & `dependencies.mdc`).** | Core packages (`util`, `common`, `statemanager`, `evm`, `vm`) stay pure JS/TS and browser-safe. WASM crypto (`@awasm/noble`, `rustbn-wasm`, `mcl-wasm`) remains strictly opt-in via caller-supplied `customCrypto`, `bn254`, and `bls` options. |
| **D-005** | 2026-12-14 | **Leave `@ethereumjs/tx` (Trust Tier S0) untouched.** | Transaction validation/signing runs once per tx, is S0 security-critical, and its primary CPU cost (`ecrecover`) is already accelerated by opt-in `customCrypto.ecdsaRecover`. |
| **D-006** | 2026-12-14 | **Empirical V8 stack-limb bake-off before locking `BinaryStack` (`WP-01` → `D-007`).** | V8 boxing behavior for `BigUint64Array` vs unboxed `Uint32Array` (8×32-bit limbs) vs allocation-free `bigint[]` varies substantially by opcode mix. Measuring on Node 22 before writing `WP-02` prevents guessing. |
| **D-008** | 2026-12-15 | **Prague classic baselines; the 20-tx block bench lives in `@ethereumjs/vm`; `D-007` is measured on Node 22.** | `@ethereumjs/evm` does not depend on `@ethereumjs/vm` and must not gain that dependency. Workloads 1–4 stay in `packages/evm/benchmarks/binary-evm.local.bench.ts`. The 20-tx `runBlock` pair lives in `packages/vm/benchmarks/binary-vm.local.bench.ts`. Every workload uses `Hardfork.Prague` with `setHardfork: false` on `runBlock`, so Amsterdam BAL and block gas do not sit inside the interpreter baseline. §5 records the classic path **after** the `WP-01` util byte fixes, which both engines will share. Numbers come from Node 22 even when the developer default is newer. |
| **D-007** | 2026-12-15 | **Lock hot stack as Candidate C — pre-sized `bigint[]` (1024 slots) + integer `sp`, wrapping via `BigInt.asUintN(256, …)` / `& MAX_256` on hot ops.** | Node 22 genuine in-place limb bake-off (`stack-bakeoff.local.bench.ts`, step-by-step lockstep verified against C across all three workloads): **Mixed** ops/sec: C **14_997** vs A **9_619** vs B **9_618** (**1.56× faster** than both genuine in-place `Uint32Array` and `BigUint64Array` limb machines; `gap(C, A) = +55.9%`). Winner rule §2.I step 1: C is fastest → lock C. Note: `Uint32Array` wins pure memory round-trips (3.15×) due to zero BigInt boxing, but V8 native C++ BigInt arithmetic + division wins both arithmetic (+18.1%) and mixed (+55.9%) while minimizing consensus bug surface. |
| **D-009** | 2026-12-15 | **Library Boundary Discipline, Unified Internal Primitives & Canonical Async-Op Delegation (codified in `.cursor/rules/architecture.mdc`):** (1) Move `configVersion`, `paramNumber()`, and `hardforkRank()` into `@ethereumjs/common` and `bigIntBitLength()` / `bigIntByteLength()` into `@ethereumjs/util`; eliminate `forkConfig.ts` and all `Common` monkey-patching / hardcoded hardfork+EIP catalogs. (2) Upgrade internal EVM primitives (`Stack`, `Memory`, `Journal`, `TransientStorage`) in place and promote `bytecodeAnalysis.ts` + `EVMForkContext` (`evmFeatureFlags.ts`), deleting all 5 shadow files under `src/binary/`. (3) Delegate consensus-heavy async opcodes (`BLOCKHASH` `0x40`, `CREATE` `0xf0`, `CREATE2` `0xf5`, `SELFDESTRUCT` `0xff`, `CALL`/`CALLCODE`/`DELEGATECALL`/`STATICCALL` `0xf1`/`0xf2`/`0xf4`/`0xfa`, and pre-Istanbul `SSTORE`) directly to canonical `Interpreter.runStep` sharing the unified `Stack`/`Memory`/`Journal`/`RunResult` with zero buffer allocation; keep only hot leaf state ops (`BALANCE`, `EXTCODESIZE`, `EXTCODECOPY`, `EXTCODEHASH`, `SLOAD`, Istanbul+ `SSTORE`) in `binaryCalls.ts` (278 lines) so `WP-04` can make them synchronous. (4) Keep ALL state caching & optional sync fast paths strictly inside `@ethereumjs/statemanager` (`WP-04`) — zero `BinaryStateOverlay` in `@ethereumjs/evm` or flush coupling in `@ethereumjs/vm`. | Eliminates ~1,900+ lines of shadow data structures and consensus-sensitive opcode duplication while giving both classic and binary engines the faster `Memory`, flat undo-log `Journal`, `TransientStorage`, and `Common` param caches. Delegating the `CALL` family measured 0.25% delta on `erc20 flat` (~2 µs on `erc20 simple`) while eliminating ~200+ lines of future EIP-7708/7928/8037/8038 duplication in `WP-05`. |

**D-007 stack bake-off (Node 22, 256-repeat programs, genuine in-place limbs)**

| Program | C (`bigint[]`) | A (`Uint32Array`) | B (`BigUint64Array`) |
| --- | --- | --- | --- |
| mixed *(decision metric)* | 14_997 ops/s (0.067 ms) | 9_619 ops/s (0.104 ms) | 9_618 ops/s (0.104 ms) |
| arithmetic | 27_072 ops/s (0.037 ms) | 22_923 ops/s (0.044 ms) | 15_420 ops/s (0.065 ms) |
| memory | 71_974 ops/s (0.014 ms) | 226_995 ops/s (0.004 ms) | 88_499 ops/s (0.011 ms) |

---

## 4. Cross-Package Touch Queue

Every upstream/sibling package change must stay **100% backwards-compatible**, browser-safe (`code-conventions.mdc`), and follow library responsibility boundaries (`.cursor/rules/architecture.mdc`).

| Package | Planned WPs | Scope Summary | Status |
| --- | --- | --- | --- |
| `@ethereumjs/util` | `WP-01`, `WP-03` *(D-009)* | Fast `setLength`, hex-free `bytesToBigInt` / `bigIntToBytes` / `toBytes(bigint)`, `DataView` 32-byte word I/O, and canonical `bigIntBitLength` / `bigIntByteLength`. | Done |
| `@ethereumjs/common` | `WP-03` *(D-009)*, `WP-04` | `configVersion`, `paramNumber()`, `hardforkRank()` with pre-converted caches (`D-009`); optional (`?`) sync/binary fast-path hooks on `StateManagerInterface` (`WP-04`). | Done |
| `@ethereumjs/statemanager` | `WP-01` *(fix)*, `WP-04` | Nested checkpoint `commit()` merge fix in `FlatStateManager`; zero-copy resident binary reads/writes, address+slot hash caches, `SimpleStateManager` lazy `O(1)` undo-log checkpoints with `Account` isolation, `OriginalStorageCache` bigint keys, and `MerkleStateManager` warm-cache reads (`WP-04`). | Done |
| `@ethereumjs/evm` | `WP-01`–`WP-06` | Unified primitives + `BinaryInterpreter` through Hegota; WASM pairing tests/benches; CodSpeed + docs (`WP-06` done). | Done |
| `@ethereumjs/vm` | `WP-05`, `WP-06` | `createVM({ binary: true })` + consensus `--binary`; WASM `runBlock` benches + README (`WP-06` done). | Done |
| `@ethereumjs/ethy` | Deferred *(post-`10.2.0`)* | Deferred to a dedicated follow-up PR after `10.2.0`: `binary: true` ships as opt-in experimental (`default: false`) and `@ethereumjs/ethy` is isolated on its independent `0.1.0` (`AGPL-3.0-only`) release cadence. | Deferred |

---

## 5. Benchmark Tracking Table

Baseline numbers are captured in `WP-01` on the local machine (Node v22.24.0, Apple M5) and updated after `WP-03`, `WP-04`, `WP-05`, and `WP-06`.

| Benchmark Workload | Classic Baseline (`ops/s`) | WP-03 Binary Pure JS | WP-04/05 + Binary State (Pure JS) | WP-06 + Opt-in WASM | Target Speedup |
| --- | --- | --- | --- | --- | --- |
| Arithmetic & bitwise tight loop | 104 ops/s (9.61 ms) | **1,325 ops/s (0.755 ms) — 12.7×** | — | n/a (no crypto) | **12× – 25×** |
| Memory & ABI copy loop (`MLOAD`/`MSTORE`/`MCOPY`, 4 KiB) | 968 ops/s (1.03 ms) | **9,178 ops/s (0.109 ms) — 9.5×** | — | n/a (no crypto) | **10× – 25×** |
| Memory & ABI copy loop (`MLOAD`/`MSTORE`/`MCOPY`, 32 KiB) | 967 ops/s (1.03 ms) | **8,796 ops/s (0.114 ms) — 9.1×** | — | n/a (no crypto) | **10× – 25×** |
| `KECCAK256` hashing loop (64 B) | 2,266 ops/s (0.441 ms) | **3,547 ops/s (0.282 ms) — 1.57×** | — | **13,971 ops/s (0.072 ms) — 6.17×** *(3.94× vs binary pure-JS)* | **10× – 25×** *(with WASM)* |
| `KECCAK256` hashing loop (1 KiB) | 1,003 ops/s (1.00 ms) | **1,110 ops/s (0.901 ms) — 1.11×** | — | **10,699 ops/s (0.094 ms) — 10.67×** *(9.64× vs binary pure-JS)* | **10× – 25×** *(with WASM)* |
| Multi-`CALL` ERC-20 style contract (`SimpleStateManager`) | 16,408 ops/s (0.061 ms) | **26,566 ops/s (0.038 ms) — 1.62×** | **30,846 ops/s (0.032 ms) — 1.88×** *(~70% in delegated `CALL`s; 4×SLOAD+3×SSTORE = 9.4 µs)* | **34,258 ops/s (0.029 ms) — 2.09×** *(1.11× vs WP-04 binary)* | **8× – 15×** *(capped by delegated calls under `D-009`)* |
| Multi-`CALL` ERC-20 style contract (`FlatStateManager`) | 3,747 ops/s (0.267 ms) | **4,327 ops/s (0.231 ms) — 1.15×** | **21,344 ops/s (0.047 ms) — 5.70×** *(classic Flat also jumped **2.67×** to 10,009 ops/s)* | **23,024 ops/s (0.043 ms) — 6.14×** *(1.08× vs WP-04 binary)* | **8× – 15×** *(6.6× at min; 6.8× on 100× SLOAD+SSTORE)* |
| `runBlock` 20-tx contract block (`FlatStateManager`) | 100 ops/s (10.04 ms) | — | **273 ops/s (3.66 ms) — 2.73×** *(1.40× over post-WP-04 classic 195 ops/s; pure-JS `ecrecover` + system contracts dominate until WP-06 WASM)* | **317 ops/s (3.16 ms) — 3.17×** *(1.19× vs binary pure-JS; smoke runs `ecrecover`, timed samples do not)* | **6× – 12×** *(with WASM)* |
| `runBlock` 20-tx contract block (`MerkleStateManager`) | 53 ops/s (18.98 ms) | — | **53 ops/s (18.95 ms) — 1.05×** *(vs side-by-side classic 50.2 ops/s; MPT trie hashing + pure-JS crypto dominate ~95% of wall time)* | **73.7 ops/s (13.57 ms) — 1.39×** *(1.38× vs binary pure-JS; smoke `ecrecover`, timed hashing)* | **2× – 6×** *(with WASM)* |

**Measurement machine (WP-01 – WP-06):** Node **v22.24.0**, CPU **Apple M5**. EVM workloads: `PATH="$HOME/.nvm/versions/node/v22.24.0/bin:$PATH" npx vitest bench --run -c ./config/vitest-bench-local.mts packages/evm/benchmarks/binary-evm.local.bench.ts`. VM `runBlock` pair: same Node path with `packages/vm/benchmarks/binary-vm.local.bench.ts`. WASM column uses `@awasm/noble` (`keccak_256`, `sha256`) via shared `benchmarks/wasmCustomCrypto.ts` (`customCrypto` on Prague `Common`).

### Bundle audit (WP-06)

Minified + gzipped **package entry** bytes from `node scripts/bundle-size.mjs` after `npm run build` in `util` → `common` → `statemanager` → `evm` → `vm`:

| Package | Entry (min + gzip) |
| --- | --- |
| `@ethereumjs/util` | 18,385 B |
| `@ethereumjs/common` | 14,825 B |
| `@ethereumjs/statemanager` | 49,187 B |
| `@ethereumjs/evm` | 67,928 B |
| `@ethereumjs/vm` | 110,513 B |

**Binary-only footprint** (`packages/evm/dist/esm/binary/*.js`): raw JS sum **68,950 B**, isolated minified **24,770 B**, isolated minified + gzipped **7,953 B (~7.8 KiB)**. Bundling `binary/index.js` standalone via esbuild with shared `@ethereumjs/evm` internals (`Interpreter`, `Stack`, `Memory`, `Journal`, opcodes) produces **23,739 B (~23.2 KiB)** gzipped. **35 KiB gate:** pass (`< 35 × 1024`).

Stateful samples use `runStable` (`checkpoint` → `originalStorageCache.clear()` → body → `revert`) so EIP-2929 warmth and nonces replay identically across samples. Note: memory copy (9.1×–9.5×) sits right at the `D-007` Candidate C prediction (256-bit BigInt `CALLDATALOAD`/`MSTORE` boxing accounts for ~23 µs of the 109 µs total, while classic itself sped up ~2% from the unified `Memory`).

---

## 6. Chronological Progress Log

- **2026-12-14 (Coordinator — Gemini 4 Neon):** Initialized Binary EVM architecture assessment, ADR baseline (`D-001`–`D-006`), `BINARY-EVM-PROGRESS.md`, and all six Work Packages (`WP-01`–`WP-06`) under `packages/evm/work-packages/`. Marked `WP-01` as `READY_FOR_PLANNING`.
- **2026-12-15 (Planner — Grok 4.7):** Wrote the `WP-01` implementation plan (§2) and locked measurement choices in `D-008` (Prague, evm vs vm file split, baselines taken after the util byte fixes, Node 22). Stack representation stays unlocked until the implementer fills `D-007`. Status `PLANNED`.
- **2026-12-15 (Implementer — Composer 2.5):** Implemented `WP-01`: util `bytes.ts` fast paths + word helpers; `binaryEvmFixtures` + `binary-evm` / `binary-vm` / `stack-bakeoff` local benches; `vitest-bench-local.mts`; initial baselines and ADR `D-007`.
- **2026-12-15 (Coordinator — Gemini 4 Neon):** Reviewed and hardened `WP-01`: (1) rewrote `stack-bakeoff.local.bench.ts` with genuine in-place zero-allocation `Uint32Array` and `BigUint64Array` limb loops plus step-by-step lockstep verification — confirmed **Candidate C** (`bigint[]` + integer `sp`) wins mixed by **1.56×** and arithmetic by **1.18×**; (2) fixed `TOKEN_SOURCE`/`CALLEE_SOURCE`; (3) fixed nested checkpoint `commit()` frame-merge bug discovered in `FlatStateManager`; (4) optimized `bytesToBigInt`, `bigIntByteLengthBE`, and `toBytes(bigint)`; (5) re-measured Node v22.24.0 baselines and promoted **`WP-02`** to **`READY_FOR_PLANNING`**.
- **2026-12-15 (Planner — Grok 4.7):** Wrote the `WP-02` implementation plan (§2). Status `PLANNED`.
- **2026-12-15 (Implementer — Composer 2.5):** Implemented `WP-02` (`packages/evm/src/binary/*` + `test/binary/*`).
- **2026-12-15 (Coordinator — Gemini 4 Neon):** Reviewed and hardened `WP-02` (replaced `BinaryJournal` with flat undo-log, fixed `BinaryMemory.ensure`, `BytecodeAnalysis` truncated-EOF index, `ForkConfig` safe-integer guard, browser-safe specs) and promoted **`WP-03`** to **`READY_FOR_PLANNING`**.
- **2026-12-15 (Planner — Grok 4.7):** Wrote the `WP-03` implementation plan (§2). Status `PLANNED`.
- **2026-12-15 (Implementer — Composer 2.5):** Implemented initial `WP-03` (`binaryInterpreter.ts`, `binaryDynamicGas.ts`, `binaryCalls.ts`, `evm.ts` wiring, `binaryDifferential.spec.ts`, `binaryFallback.spec.ts`, and classic-vs-binary benchmarks).
- **2026-12-15 (Coordinator — Gemini 4 Neon):** Executed **`D-009`** architectural consolidation & reconciled `WP-03` through `WP-06`:
  1. Moved `bigIntBitLength` / `bigIntByteLength` into `@ethereumjs/util` and `configVersion` / `paramNumber()` / `hardforkRank()` (with pre-converted param caches) into `@ethereumjs/common`; updated `config/public-api-snapshots/util.json`.
  2. Unified `Stack`, `Memory`, `Journal`, and `TransientStorage` in place; promoted `bytecodeAnalysis.ts` and `EVMForkContext` (`evmFeatureFlags.ts`); deleted all 5 shadow files (`forkConfig.ts`, `binaryStack.ts`, `binaryMemory.ts`, `binaryJournal.ts`, `binaryTransientStorage.ts`).
  3. Rewired `BinaryInterpreter` and `binaryCalls.ts` to share unified primitives (zero-copy `runState` snapshot) and delegate cold consensus-heavy async opcodes (`BLOCKHASH`, `CREATE`, `CREATE2`, `SELFDESTRUCT`) directly to canonical `Interpreter.runStep`, cutting `binaryCalls.ts` nearly in half.
  4. Tuned hot memory/calldata paths (`CALLDATALOAD` cached `DataView`, inline non-expanding `OP_MEMORY` gas fast path, hoisted length BigInts, single `MCOPY` expansion check); measured **12.7×** arithmetic and **9.5×** memory (4 KiB) on Node v22.24.0 with 3,376/3,376 `@ethereumjs/evm` + 253/253 `@ethereumjs/vm` API + 424/424 `@ethereumjs/util` + 93/93 `@ethereumjs/common` tests green.
  5. Re-scoped `WP-04` and `WP-05` to keep state caching strictly inside `@ethereumjs/statemanager` (zero overlay in `evm`/`vm`), codified package boundaries and canonical ownership in `.cursor/rules/architecture.mdc` + `AGENTS.md`, marked **`WP-03`** `DONE`, and promoted **`WP-04`** to **`READY_FOR_PLANNING`**.
- **2026-12-15 (Planner — Grok 4.7):** Wrote the `WP-04` implementation plan (§2). Sync leaf opcodes go through a non-async `trySyncLeaf` (an `async` early-return still yields). `FlatStateManager` sync reads stay resident-only. `SimpleStateManager` checkpoints become an undo log. `MerkleStateManager` exposes cache reads only (no sync `SSTORE`). Status `PLANNED`.
- **2026-12-15 (Implementer — Composer 2.5):** Implemented initial `WP-04` across `@ethereumjs/common`, `@ethereumjs/statemanager`, and `@ethereumjs/evm` (`06f0022dc`, `27f81f8e2`).
- **2026-12-15 (Coordinator — Gemini 4 Neon):** Reviewed, fixed, and optimized `WP-04`:
  1. Fixed 4 correctness bugs: `EXTCODECOPY` pre-warming/memory-mutating before `PENDING_ASYNC`, `FlatStateManager.getCodeSync` checking `bucketClosedForHash` before `readCodeKeyResident`, `FlatStateManager` cold-lookup / open-world short-circuiting under closed buckets, and `SimpleStateManager` in-place `Account` mutation corrupting undo frames on `revert()`.
  2. Eliminated the measured hot-path bottlenecks: added bounded 4,096-entry `bigint`-keyed `slotHashCache` + zero-copy `BinaryAccountArena.view()` in `FlatStateManager`, switched `Journal._warmSlots` / `OriginalStorageCache` to `bigint` keys (44× faster warmth lookup), added lazy undo-frame Maps + `SMALL_SLOT_HEX` in `SimpleStateManager`, and removed `trySyncLeaf` result-object + `SSTORE` 32-byte buffer allocations (`sstoreGas2200Words`).
  3. Re-measured on Node v22.24.0: `erc20 flat` jumped from **3,747 → 21,344 ops/s (5.70× vs WP-01 baseline; classic Flat 2.67× faster)** and `erc20 simple` reached **30,846 ops/s (1.88×; ~70% remaining wall time sits in the 2 delegated async `evm.runCall` frames under `D-009`)**, while `100× SLOAD+SSTORE` runs **6.8×** (Flat) / **3.8×** (Simple) faster than pre-WP-04 classic.
  4. Completed full §2.H test coverage (`syncStateHooks.spec.ts` + `binarySyncState.spec.ts`), verified all gates green (`common` 93, `statemanager` 1,119, `evm` 3,384, `vm` API 253, public API snapshots, `tsc`, `lint:diff`, `spellcheck`), marked **`WP-04`** `DONE`, and promoted **`WP-05`** to **`READY_FOR_PLANNING`**.
- **2026-12-15 (Planner — Grok 4.7):** Wrote the `WP-05` implementation plan (§2). Hot leaves gain EIP-8024, EIP-8038 fees, EIP-8037 `SSTORE` spill, and EIP-7928 BAL records. `CALL` / `CREATE` / `SELFDESTRUCT` stay delegated. `hasAmsterdamExecutionEips` comes out. `createVM({ binary: true })` forwards the flag, including across `shallowCopy`. Consensus `--binary` does not download fixtures. `runTx` account re-fetches stay out. Status `PLANNED`.
- **2026-12-15 (Implementer — Composer 2.5):** Implemented `WP-05`: Amsterdam/Hegota hot-path parity in `binaryCalls.ts` / `binaryInterpreter.ts`, removed `hasAmsterdamExecutionEips`, `createVM({ binary: true })`, consensus `--binary` / `BINARY_EVM=1`, differential Vitest, `amsterdamParity.spec.ts`, runBlock binary benchmarks.
- **2026-12-15 (Coordinator — Gemini 4 Neon):** Reviewed, fixed, and consensus-verified `WP-05`:
  1. Reverted unintended edit to `packages/vm/test/consensus/sample/fixtures/state_tests/for_osaka/smoke/stack_overflow.json` (`security.mdc` S1).
  2. Added missing `eip8037BurnLeftoverAfterCreateHaltOntoAlive` check in `BinaryInterpreter.run()` (matching canonical `Interpreter.run()`), hardened `applySstoreStateGas8037` with `BigInt(frame.gasLeft) < remaining` + zero-amount guard, and aligned `trySyncLeaf` `SSTORE` stack pop order.
  3. Replaced broken/incomplete tests in `amsterdamParity.spec.ts` (previous `SWAPN`/`EXCHANGE`/`CALL` tests omitted opcode bytes or stopped before `CALL`, and invalid-immediate used valid default `0x00`) with real differential coverage across EIP-8024, EIP-8038, EIP-8037 (including delegated `CALL` spill sync), EIP-7928 BAL RLP parity, EIP-7708 `CALL` logs, EIP-8246 `SELFDESTRUCT` logs, and standalone EIP activation; upgraded `binaryDifferential.spec.ts` to run real Osaka `runTx` (against the unmodified sample fixture) and Amsterdam `runBlock` (`stateRoot`, `gasUsed`, `receiptsRoot`, `logsBloom`, `blockAccessListHash`, logs).
  4. Executed full local cached EST consensus matrices (`tests@v21.0.1`) in `--binary` mode: **Prague 30,824/30,824**, **Osaka 32,258/32,258**, **Amsterdam 43,337/43,337** — **106,419 / 106,419 passed, 0 failed**.
  5. Re-measured clean Node v22.24.0 `binary-vm.local.bench.ts` side-by-side (`Flat`: **273 ops/s** binary vs 195 ops/s classic / 100 ops/s WP-01 baseline; `Merkle`: **52.8 ops/s** binary vs 50.2 ops/s classic), fixed §5 column placement, confirmed **`WP-05`** `DONE`, and promoted **`WP-06`** to **`READY_FOR_PLANNING`**.
- **2026-12-16 (Coordinator — Gemini 4 Neon):** Reconciled `WP-06` scope ahead of the `v10.2.0` release round after post-`WP-05` branch updates (`88549c132` dual Classic+Binary CI wiring, `a1828961c` Binary EVM/FlatStateManager/BinaryAccount examples & READMEs, `d4a143308` Amsterdam activation schedule, experimental banners, `ethy` `0.1.0` isolation, and `devp2p` hold):
  1. Sharpened Track A to use already-installed devDependencies (`@polkadot/wasm-crypto`, `rustbn-wasm`) for both `binary-evm.local.bench.ts` and `binary-vm.local.bench.ts` plus differential correctness tests in `wasmCrypto.spec.ts`.
  2. Explicitly deferred optional `@ethereumjs/ethy` adoption to a post-`10.2.0` PR (keeping `binary-evm` scoped to shipping libraries and honoring the experimental `default: false` posture).
  3. Directed Track B's bundle audit to the canonical CI script (`scripts/bundle-size.mjs`) + expanded browser verification to `evm`, `vm`, and `statemanager`.
  4. Scoped Track C README work to reconciling numbers against Track A measurements (preserving the existing `## Binary EVM (experimental)` sections and examples). Ready for Grok 4.7 planning.
- **2026-12-16 (Planner — Grok 4.7):** Wrote the `WP-06` implementation plan (§2). `createEVM` keeps a caller-supplied `bn254` (the factory currently always assigns `NobleBN254`). WASM pairing stays in the existing devDependencies, tests, and `*.local.bench.ts`. Arithmetic and memory have no WASM case. CodSpeed gets five pure-JS binary benches. Timed `runBlock` samples do not re-run `ecrecover` (frozen-tx sender cache). `@ethereumjs/ethy` stays deferred. Status `PLANNED`.
- **2026-12-16 (Implementer — Composer 2.5):** Implemented `WP-06`: preserved caller `bn254` in `createEVM`; shared `wasmCustomCrypto.ts`; binary + WASM differential tests (`wasmCrypto.spec.ts`, `bn254Wasm.spec.ts`); WASM-paired local benches; five CodSpeed binary benches; §5 WASM column + bundle audit; README reconciliation; monorepo gates green on Node **v22.24.0**. Static precompile test bytecode uses differential-helper `call()` stack order for `CALLDATACOPY`. Status `DONE`.
- **2026-12-16 (Coordinator — Gemini 4 Neon):** Reviewed and hardened `WP-06`:
  1. Reverted uncommitted `packages/evm/docs/` & `packages/vm/docs/` churn and removed untracked browser failure artifacts (`packages/evm/.vitest-attachments/`, `packages/evm/test/precompiles/__screenshots__/`; the lone `0a-pointevaluation.spec.ts` failure was stale local `micro-eth-signer@0.15.0` vs lockfile `0.20.1`).
  2. Fixed two broken TypeDoc `{@link ...}` warnings introduced in Binary EVM JSDocs (`packages/evm/src/evm.ts` `EVM.getForkContext`, `packages/vm/src/types.ts` `VMOpts.binary`); confirmed `docs:build` exits cleanly with zero broken links.
  3. Fixed `packages/vm/benchmarks/binary-vm.local.bench.ts` so `smokeRunBlock(wasmFlatVm, wasmBlock)` / `smokeRunBlock(wasmMerkleVm, wasmBlock)` actually smoke `wasmBlock` instead of the pure-JS `block`, and removed redundant contract smoke setup in `binary-evm.local.bench.ts`.
  4. Hardened `bn254Wasm.spec.ts` (fixed double `initRustBN()` call that was crashing `rustbn-wasm` inside `STATICCALL` and passing silently on zero input, switched to non-zero G1 `(1, 2) + (1, 2)`, non-overlapping `retOffset`, and gas bound) and `wasmCrypto.spec.ts` (call-count assertions proving `BinaryInterpreter` actually invokes `customCrypto.keccak256`, `ecrecover`, and `sha256`).
  5. Clarified isolated `binary/*.js` gzip footprint (**7,953 B / ~7.8 KiB** isolated vs **23,739 B** standalone with shared `evm` internals) and updated `packages/evm/README.md` to cite both 64 B (`~4.6×`) and 1 KiB (`~7.6×`) `KECCAK256` WASM speedups. Confirmed all Binary EVM work packages (`WP-01`–`WP-06`) **`DONE`** and branch ready for final push & `v10.2.0` merge.
- **2026-12-16 (Optional WASM Crypto Modernization):** Removed `@polkadot/wasm-crypto` from the monorepo in favor of Paul Miller's `@awasm/noble` (`^0.1.4`, hoisted to root `devDependencies`; removed stale `^0.1.1` duplicate in `packages/mpt`), updated `packages/common/examples/customCrypto.ts` + READMEs + `evm`/`tx` WASM tests and local benches (re-measured `KECCAK256` **6.17×** on 64 B and **10.67×** on 1 KiB — 34–40% faster than `@polkadot/wasm-crypto`), verified & bumped `mcl-wasm` `^1.8.0` → `^2.7.0` (330/330 BLS/WASM tests green), and fixed the `MCLBLS` README snippet and `RustBN254` JSDoc.
