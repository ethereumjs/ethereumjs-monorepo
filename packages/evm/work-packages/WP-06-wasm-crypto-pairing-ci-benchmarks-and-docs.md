# WP-06: Optional WASM Crypto Pairing, CI Benchmarks, Browser Bundle Audit & Docs

- **Status:** `READY_FOR_PLANNING` *(2026-12-15 — next active WP for Grok 4.7 after `WP-05` `DONE`)*
- **Dependencies:** `WP-05` (`DONE`)
- **Packages Touched:** `@ethereumjs/evm`, `@ethereumjs/vm`, *(optional)* `@ethereumjs/ethy`
- **Coordinator:** Gemini 4 Neon
- **Planner:** Grok 4.7 *(next)*
- **Implementer:** Composer 2.5 *(pending plan)*

---

## 1. Holistic Scope & Architectural Requirements

### Goal
Close the Binary EVM track to production-merge quality: verify and benchmark `createEVM({ binary: true })` paired with optional WASM cryptography, integrate lean classic-vs-binary cases into the CodSpeed CI benchmark suite, audit browser compatibility & bundle size, update user-facing documentation, and optionally wire `binary: true` into `@ethereumjs/ethy`'s on-demand EVM execution path.

### Architectural Boundaries & Invariants
- **Strict WASM boundary (`security.mdc` S3):** Core library packages (`evm`, `vm`, `statemanager`, `util`, `common`) MUST NEVER add WASM runtime dependencies or turn WASM on by default. WASM crypto is tested/benchmarked strictly via opt-in `customCrypto`, `RustBN254`, and `MCLBLS` parameters (using existing devDependencies / `@ethereumjs/ethy`).
- **CodSpeed CI discipline (`benchmarks.mdc`):** Only fast, in-memory, deterministic bench cases go into `*.bench.ts`; heavy multi-block or WASM-combo benches remain in `*.local.bench.ts`.
- **Full monorepo finish gates:** `npm run tsc --workspaces`, `npm run lint:diff`, `npm run spellcheck`, Node + browser tests.

---

### Track A — Opt-In WASM Crypto Pairing & End-to-End Performance Report

1. **Paired Benchmarks (`packages/evm/benchmarks/binary-evm.local.bench.ts`):**
   - Add a local comparison section measuring:
     - Classic EVM (pure JS)
     - Binary EVM (pure JS)
     - Binary EVM + opt-in WASM crypto (`customCrypto.keccak256`, `RustBN254`, `MCLBLS` where available in devDependencies)
   - Confirm end-to-end speedup across arithmetic, memory, hashing, ERC-20 multi-call (`SimpleStateManager` & `FlatStateManager`), and `runBlock` (`FlatStateManager` & `MerkleStateManager`).
   - Record the final numbers in [`../BINARY-EVM-PROGRESS.md`](../BINARY-EVM-PROGRESS.md) §5.
2. **Optional `@ethereumjs/ethy` Adoption:**
   - Check `packages/ethy/src/rpc/` / `eth_call` / `/simulate` EVM creation sites: if clean and all Ethy tests stay green, enable `binary: true` on Ethy's on-demand EVM instances (already paired with `FlatStateManager` + `@awasm/noble` `customCrypto`) in a separate commit.

---

### Track B — CI Benchmarks, Browser Suite & Bundle-Size Audit

1. **CodSpeed CI Benchmarks (`packages/evm/benchmarks/evm.bench.ts`, `packages/vm/benchmarks/vm.bench.ts`):**
   - Add concise, high-signal binary-mode counterparts alongside existing classic benches (`evm binary arithmetic loop`, `evm binary warm sload`, `evm binary call opcode`, `vm binary block contract sstore`) following `benchmarks.mdc`.
   - Verify `npm run bench` runs cleanly locally.
2. **Browser Compatibility & Bundle Size (`packages/evm`):**
   - Run `npm run test:browser` in `packages/evm` (including binary tests!) to guarantee zero Node-only leaks or browserTypedArray issues.
   - Run `npm run visualize:bundle` (or inspect emitted ESM dist size) and record the exact raw & gzipped byte impact of `packages/evm/src/binary/` in `BINARY-EVM-PROGRESS.md`. Trim any dead code or duplicated lookup tables if the footprint exceeds budget (`~35 KB` gzipped target).

---

### Track C — Documentation, Examples & Release Readiness

1. **Package READMEs (`packages/evm/README.md`, `packages/vm/README.md`):**
   - Add a clear, concise **Binary EVM (Opt-in Fast Path)** section covering:
     - Usage (`createEVM({ binary: true })`, `createVM({ binary: true })`)
     - Transparent automatic fallback rules (`step` tracers, `DEBUG`, profiler, `customOpcodes`, Verkle witnesses)
     - Combining with `FlatStateManager` and opt-in WASM `customCrypto` / `RustBN254` / `MCLBLS`
     - Summary of measured speedups by workload category (honestly distinguishing pure bytecode vs `FlatStateManager` vs full MPT `runBlock`).
2. **Public API Snapshots & TypeDoc:**
   - Verify `npm run docs:build` succeeds in `packages/evm` and `packages/vm` with zero broken `{@link ...}` references (`api-docs.mdc`).
   - Verify all `config/public-api-snapshots/*.json` checks pass.
3. **Final Monorepo Verification:**
   - `npm run tsc --workspaces`
   - `npm run lint:diff`
   - `npm run spellcheck`
   - Full test runs in `util`, `common`, `statemanager`, `evm` (Node + browser), and `vm` (API + consensus smoke; remind human to add `test: consensus`, `test: browser`, and `test: performance` PR labels when ready for full CI!).

---

### Acceptance Criteria & Quality Gates
1. Final speedup table & bundle-size audit recorded in `packages/evm/BINARY-EVM-PROGRESS.md`.
2. CI benchmarks (`evm.bench.ts`, `vm.bench.ts`) run cleanly via `npm run bench`.
3. `packages/evm` browser tests pass 100% including binary mode.
4. `npm run tsc --workspaces`, `npm run lint:diff`, and `npm run spellcheck` exit `0`.
5. `BINARY-EVM-PROGRESS.md` reflects all `WP-01`–`WP-06` `DONE` and PR is ready for review & `test: consensus` / `test: browser` / `test: performance` CI gates.

---

## 2. Concrete Implementation Plan (Planner — Grok 4.7)

*(To be filled by Grok 4.7 once `WP-05` is `DONE` and `WP-06` is promoted to `READY_FOR_PLANNING`.)*

---

## 3. Implementation Notes & Deviations (Implementer — Composer 2.5)

*(To be filled by Composer 2.5 upon completing `WP-06`.)*
