# Binary EVM (`@ethereumjs/evm`) — Progress, Decisions & Change Ledger

This file is the **single source of truth** for the Binary EVM fast-path initiative across `@ethereumjs/util`, `@ethereumjs/common`, `@ethereumjs/statemanager`, `@ethereumjs/evm`, and `@ethereumjs/vm`.

It coordinates handoffs between the **Coordinator** (Gemini 4 Neon), **Planner** (Grok 4.7), and **Implementer** (Composer 2.5).

> **Rule for all agents:** Whenever you finish planning a Work Package (Planner) or implementing a Work Package (Implementer), you **must** update this file and the target `work-packages/WP-XX-*.md` file before finishing your turn.

---

## 1. Current Project Snapshot

- **Branch:** `binary-evm`
- **Goal:** Add an opt-in, backwards-compatible binary-level JS/TS execution path (`createEVM({ binary: true })`) that delivers **~10–15× faster bytecode processing** (and **15–25×+** on tight compute/memory loops, paired with optional caller-supplied WASM cryptography) while keeping the classic `Interpreter` untouched as the default production path.
- **Current Stage:** All six Work Packages (`WP-01`–`WP-06`) are scoped. **`WP-01`** is **`READY_FOR_PLANNING`** for Grok 4.7 to pick up immediately.
- **Target API:** `createEVM({ binary: true })` in `@ethereumjs/evm` (default `false`) and `createVM({ binary: true })` / `createVM({ evmOpts: { binary: true } })` in `@ethereumjs/vm`.

---

## 2. Work Package Status Matrix

| ID | Work Package | Status | Dependencies | Spec File | Notes |
| --- | --- | --- | --- | --- | --- |
| **WP-01** | **Benchmark Harness, `@ethereumjs/util` Binary Primitives & Stack Limb Bake-Off** | `READY_FOR_PLANNING` | None | [`work-packages/WP-01-benchmark-harness-util-primitives-and-stack-bakeoff.md`](./work-packages/WP-01-benchmark-harness-util-primitives-and-stack-bakeoff.md) | Establishes classic EVM baseline benchmarks, removes `util` byte-padding spread allocations & hex round-trips, and empirically benchmarks `Uint32Array` (8×32) vs `BigUint64Array` (4×64) vs flat `bigint[]` stack on Node 22 V8. |
| **WP-02** | **Binary EVM Core Data Structures (`packages/evm/src/binary/`)** | `SCOPED` | WP-01 (`DONE`) | [`work-packages/WP-02-binary-evm-core-data-structures.md`](./work-packages/WP-02-binary-evm-core-data-structures.md) | Builds `BinaryStack`, `BinaryMemory`, `BytecodeAnalysis` cache, `ForkConfig`, `BinaryJournal`, and `BinaryTransientStorage` with zero changes to classic EVM + differential unit tests. |
| **WP-03** | **Binary Interpreter Core Loop (Frontier → Osaka) & Opt-In `createEVM({ binary: true })` Wiring** | `SCOPED` | WP-02 (`DONE`) | [`work-packages/WP-03-binary-interpreter-core-and-opt-in-wiring.md`](./work-packages/WP-03-binary-interpreter-core-and-opt-in-wiring.md) | Synchronous giant-`switch` interpreter with `number` gas fast path, async yield only on state/call/create boundaries, transparent fallback to classic `Interpreter`, and first major benchmark milestone (target ≥10×–20× on compute/memory bytecode). |
| **WP-04** | **`StateManager` Binary Fast Path & Per-Transaction Sync Warm-Hit Overlay** | `SCOPED` | WP-03 (`DONE`) | [`work-packages/WP-04-statemanager-binary-fast-path-and-sync-overlay.md`](./work-packages/WP-04-statemanager-binary-fast-path-and-sync-overlay.md) | Optional binary/sync hooks on `StateManagerInterface`, zero-inflation `FlatStateManager` fast path, `O(1)` checkpoint `SimpleStateManager`, and `BinaryStateOverlay` so warm `SLOAD`/`SSTORE`/`CALL` stay synchronous (target 6×–15× on contract workloads). |
| **WP-05** | **Amsterdam / Hegota Parity & Full `@ethereumjs/vm` / EST Consensus Matrix** | `SCOPED` | WP-04 (`DONE`) | [`work-packages/WP-05-amsterdam-hegota-parity-and-vm-consensus-matrix.md`](./work-packages/WP-05-amsterdam-hegota-parity-and-vm-consensus-matrix.md) | Adds EIP-7708, EIP-7928 BAL, EIP-8024, EIP-8037, and EIP-8038 to `BinaryInterpreter`, wires `binary: true` into `@ethereumjs/vm`, and gates on zero differential mismatches across EST (`Prague`, `Osaka`, `Amsterdam`). |
| **WP-06** | **Optional WASM Crypto Pairing, CI Benchmarks, Bundle Audit & Docs** | `SCOPED` | WP-05 (`DONE`) | [`work-packages/WP-06-wasm-crypto-pairing-ci-benchmarks-and-docs.md`](./work-packages/WP-06-wasm-crypto-pairing-ci-benchmarks-and-docs.md) | Benchmarks `binary: true` paired with opt-in WASM crypto (`@awasm/noble`, `rustbn-wasm`, `mcl-wasm`), adds CodSpeed CI benchmarks, audits browser bundle size + Playwright suite, updates READMEs, and optionally wires `@ethereumjs/ethy`. |

*Status lifecycle: `SCOPED` (full §1 scope authored, waiting on predecessor WP) → `READY_FOR_PLANNING` (next active WP for Grok 4.7) → `PLANNED` (Grok 4.7 wrote concrete §2 plan) → `IN_PROGRESS` (Composer 2.5 implementing) → `DONE` (all gates green + Coordinator reviewed).*

---

## 3. Architectural Decision Log (ADR)

| ID | Date | Decision | Reasoning |
| --- | --- | --- | --- |
| **D-001** | 2026-12-14 | **Dual-Engine Interpreter + Shared Consensus Shell (`packages/evm/src/binary/`):** Keep classic `Interpreter`, `Stack`, `Memory`, `Journal`, and `opcodes/*` untouched and default; add a new synchronous `BinaryInterpreter` engine sharing `EVM` call/create lifecycle, precompiles, `Common`, and `VM`. | Eliminates regression risk to production classic EVM users while avoiding duplicating the full `evm.ts` / precompile / `runTx` / `runBlock` consensus surface. Enables direct differential testing (`classic === binary`) against the full EST suite. |
| **D-002** | 2026-12-14 | **Public API shape is `createEVM({ binary: true })` (default `false`)** and `createVM({ binary: true })` / `createVM({ evmOpts: { binary: true } })`. | Human decision: simplest, cleanest ergonomics directly on `@ethereumjs/evm` and `@ethereumjs/vm`. Bundle-size delta is tracked explicitly in `WP-06`. |
| **D-003** | 2026-12-14 | **Transparent automatic fallback to classic `Interpreter`:** When `binary: true` encounters `step` event listeners, `DEBUG`, `profiler.enabled`, `customOpcodes`, `gasLimit > Number.MAX_SAFE_INTEGER`, or EIP-6800/7864 Verkle/BinaryTree code-chunk access witnesses, `evm.ts` routes that frame to classic `Interpreter`. | Keeps the binary inner loop completely free of tracing, debug, profiler, and custom-opcode branches while preserving 100% backwards compatibility for every `EVM` option and event. |
| **D-004** | 2026-12-14 | **Zero WASM or new runtime dependencies inside core libraries (`security.mdc` S3 & `dependencies.mdc`).** | Core packages (`util`, `common`, `statemanager`, `evm`, `vm`) stay pure JS/TS and browser-safe. WASM crypto (`@awasm/noble`, `rustbn-wasm`, `mcl-wasm`) remains strictly opt-in via caller-supplied `customCrypto`, `bn254`, and `bls` options. |
| **D-005** | 2026-12-14 | **Leave `@ethereumjs/tx` (Trust Tier S0) untouched.** | Transaction validation/signing runs once per tx, is S0 security-critical, and its primary CPU cost (`ecrecover`) is already accelerated by opt-in `customCrypto.ecdsaRecover`. |
| **D-006** | 2026-12-14 | **Empirical V8 stack-limb bake-off before locking `BinaryStack` (`WP-01` → `D-007`).** | V8 boxing behavior for `BigUint64Array` vs unboxed `Uint32Array` (8×32-bit limbs) vs allocation-free `bigint[]` varies substantially by opcode mix. Measuring on Node 22 before writing `WP-02` prevents guessing. |

---

## 4. Cross-Package Touch Queue

Every upstream/sibling package change must stay **100% backwards-compatible**, browser-safe (`code-conventions.mdc`), and committed in **clean, atomic commits** per package when practical.

| Package | Planned WPs | Scope Summary | Status |
| --- | --- | --- | --- |
| `@ethereumjs/util` | `WP-01` | Replace spread-array padding in `setLength`; add zero-hex `DataView` 32-byte word read/write helpers (`(buf, offset = 0)`). | Pending |
| `@ethereumjs/common` | `WP-04` | Add optional (`?`) sync/binary fast-path hooks to `StateManagerInterface`. | Pending |
| `@ethereumjs/statemanager` | `WP-04` | Zero-inflation binary reads/writes & double-keccak removal in `FlatStateManager`; `O(1)` checkpoint stack in `SimpleStateManager`; per-tx `BinaryStateOverlay`. | Pending |
| `@ethereumjs/evm` | `WP-01`–`WP-06` | `src/binary/` data structures, synchronous `BinaryInterpreter`, `binary: true` option & transparent fallback, Amsterdam/Hegota parity, benchmarks, docs. | Pending |
| `@ethereumjs/vm` | `WP-05`, `WP-06` | `createVM({ binary: true })` forwarding, hot `runTx` state path cleanup, EST differential consensus verification, CI benchmarks, docs. | Pending |
| `@ethereumjs/ethy` | `WP-06` *(optional)* | Evaluate enabling `binary: true` on on-demand `eth_call` / `/simulate` EVM instances paired with Ethy's `@awasm/noble` `customCrypto`. | Optional |

---

## 5. Benchmark Tracking Table

Baseline numbers are captured in `WP-01` on the local machine (Node 22) and updated after `WP-03`, `WP-04`, `WP-05`, and `WP-06`.

| Benchmark Workload | Classic Baseline (`ops/s`) | WP-03 Binary Pure JS | WP-04 + Binary State | WP-06 + Opt-in WASM | Target Speedup |
| --- | --- | --- | --- | --- | --- |
| Arithmetic & bitwise tight loop | TBD (`WP-01`) | TBD | — | TBD | **12× – 25×** |
| Memory & ABI copy loop (`MLOAD`/`MSTORE`/`MCOPY`) | TBD (`WP-01`) | TBD | — | TBD | **12× – 25×** |
| `KECCAK256` hashing loop | TBD (`WP-01`) | TBD | — | TBD | **10× – 25×** *(with WASM)* |
| Multi-`CALL` ERC-20 style contract (`SimpleStateManager`) | TBD (`WP-01`) | TBD | TBD | TBD | **8× – 15×** |
| Multi-`CALL` ERC-20 style contract (`FlatStateManager`) | TBD (`WP-01`) | TBD | TBD | TBD | **8× – 15×** |
| `runBlock` 20-tx contract block (`FlatStateManager`) | TBD (`WP-01`) | — | — | TBD (`WP-05`/`06`) | **6× – 12×** |
| `runBlock` 20-tx contract block (`MerkleStateManager`) | TBD (`WP-01`) | — | — | TBD (`WP-05`/`06`) | **2× – 6×** |

---

## 6. Chronological Progress Log

- **2026-12-14 (Coordinator — Gemini 4 Neon):** Initialized Binary EVM architecture assessment, ADR baseline (`D-001`–`D-006`), `BINARY-EVM-PROGRESS.md`, and all six Work Packages (`WP-01`–`WP-06`) under `packages/evm/work-packages/`. Marked `WP-01` as `READY_FOR_PLANNING`.
