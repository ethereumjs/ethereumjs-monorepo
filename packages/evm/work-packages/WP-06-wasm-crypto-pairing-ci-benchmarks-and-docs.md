# WP-06: Optional WASM Crypto Pairing, CI Benchmarks, Browser Bundle Audit & Final Verification

- **Status:** `READY_FOR_PLANNING` *(2026-12-16 — scoped & reconciled for `v10.2.0` release; next active WP for Grok 4.7)*
- **Dependencies:** `WP-05` (`DONE`), plus post-`WP-05` branch commits (`88549c132` dual CI, `a1828961c` Binary EVM READMEs & examples, `d4a143308` `v10.2.0` pre-release prep)
- **Packages Touched:** `@ethereumjs/evm`, `@ethereumjs/vm` *(read-only verification in `util`, `common`, `statemanager`; `@ethereumjs/ethy` explicitly deferred post-`10.2.0`)*
- **Coordinator:** Gemini 4 Neon
- **Planner:** Grok 4.7 *(next)*
- **Implementer:** Composer 2.5 *(pending plan)*

---

## 1. Holistic Scope & Architectural Requirements

### Goal
Close the Binary EVM track to `v10.2.0` production-merge quality: verify and benchmark `createEVM({ binary: true })` / `createVM({ binary: true })` paired with opt-in WASM cryptography (filling in the remaining `TBD` column in `BINARY-EVM-PROGRESS.md` §5), integrate lean classic-vs-binary cases into the CodSpeed CI benchmark suite, verify browser compatibility & bundle-size footprint, reconcile README speedup figures with final measurements, confirm TypeDoc & public API snapshots, and pass all monorepo verification gates.

### Context Already Landed Since `WP-05` (Do Not Redo)
- **Dual Classic + Binary CI (`88549c132`):** `test:node:binary` in `evm`, `test:API:binary` in `vm`, plus PR / EST consensus / nightly dual workflows are already wired.
- **User-Facing READMEs & Examples (`a1828961c`, `d4a143308`):** `packages/evm/README.md` and `packages/vm/README.md` already contain complete `## Binary EVM (experimental)` sections, embedded examples (`binaryEvm.ts`, `binaryVm.ts`), companion examples (`binaryEvmStateComparison.ts`, `binaryVmBlockScenarios.ts`), automatic fallback tables, and `(experimental)` release banners. Do **not** rewrite those sections or remove any `(experimental)` notices.
- **Deferred Scope — `@ethereumjs/ethy` Adoption:** Explicitly **dropped from `WP-06`** and deferred to a post-`10.2.0` follow-up PR. `binary: true` ships as opt-in experimental (`default: false`) in `10.2.0`, `@ethereumjs/ethy` is isolated at `0.1.0` (`AGPL-3.0-only`) on an independent cadence, and keeping the `binary-evm` PR scoped purely to shipping libraries avoids expanding merge/CI blast radius.

### Architectural Boundaries & Invariants
- **Strict WASM boundary (`security.mdc` S3):** Core library packages (`evm`, `vm`, `statemanager`, `util`, `common`) MUST NEVER add WASM runtime dependencies, touch `package.json` / `package-lock.json` for WASM libs, or turn WASM on by default. Test & benchmark WASM crypto strictly via opt-in `customCrypto`, `RustBN254`, and `MCLBLS` using **already-installed devDependencies** (`@polkadot/wasm-crypto` in root `devDependencies`; `rustbn-wasm` and `mcl-wasm` in `packages/evm` `devDependencies`). Do **not** import `@awasm/noble` into `evm` or `vm` (it belongs exclusively to `packages/ethy`).
- **CodSpeed CI discipline (`benchmarks.mdc`):** Only fast, in-memory, deterministic pure-JS bench cases go into `*.bench.ts`; heavy multi-block and WASM-paired benches stay in `*.local.bench.ts`.
- **Browser test exclusion discipline:** Keep any WASM crypto tests inside `packages/evm/test/precompiles/wasmCrypto.spec.ts` / `bn254Wasm.spec.ts` (already excluded from `packages/evm/vitest.config.browser.mts`) so `npm run test:browser` stays 100% pure-JS and green.
- **Full monorepo finish gates:** `npm run tsc --workspaces`, `npm run lint:diff`, `npm run spellcheck`, `npm run examples:check`, public API snapshots, Node + binary-mode + browser tests.

---

### Track A — Opt-In WASM Crypto Pairing & End-to-End Performance Report

1. **Binary + WASM Differential Correctness (`packages/evm/test/precompiles/wasmCrypto.spec.ts`):**
   - Extend `wasmCrypto.spec.ts` (already excluded from browser tests) to verify `createEVM({ common: wasmCommon, binary: true })` produces identical gas and return values to classic `Interpreter` under `@polkadot/wasm-crypto` `customCrypto` (`KECCAK256` opcode, `ECRECOVER`, `SHA256`), and verify `createEVM({ binary: true, bn254: new RustBN254(rustbn) })` invokes the WASM BN254 precompile identically to classic.
2. **Paired Local Benchmarks (`packages/evm/benchmarks/binary-evm.local.bench.ts` & `packages/vm/benchmarks/binary-vm.local.bench.ts`):**
   - Using `@polkadot/wasm-crypto` (`customCrypto` for `keccak256`, `sha256`, `ecsign`, `ecrecover` — matching `wasmCrypto.spec.ts`), add opt-in WASM-paired cases alongside the existing classic & binary pure-JS benches:
     - In `binary-evm.local.bench.ts`: `binary+wasm keccak256 64b`, `binary+wasm keccak256 1kib`, `binary+wasm erc20 simple`, and `binary+wasm erc20 flat` (plus confirm arithmetic/memory loops remain unchanged or note N/A since they do no crypto).
     - In `binary-vm.local.bench.ts`: `binary+wasm runBlock 20tx flat` and `binary+wasm runBlock 20tx merkle` (measuring end-to-end speedup when tx `ecrecover` + MPT `keccak256` move off pure JS).
   - Measure on Node 22 (matching §5's measurement environment) and populate the `WP-06 + Opt-in WASM` column in [`../BINARY-EVM-PROGRESS.md`](../BINARY-EVM-PROGRESS.md) §5 with honest, reproducible numbers.

---

### Track B — CodSpeed CI Benchmarks, Browser Suite & Bundle-Size Audit

1. **CodSpeed CI Benchmarks (`packages/evm/benchmarks/evm.bench.ts`, `packages/vm/benchmarks/vm.bench.ts`):**
   - Add concise, high-signal binary-mode counterparts alongside existing classic benches (`evm binary arithmetic loop`, `evm binary warm sload`, `evm binary warm sstore`, `evm binary call opcode`, `vm binary block contract sstore`) following `benchmarks.mdc` (pure JS, in-memory, deterministic).
   - Verify `npm run bench` from the repo root exits `0`.
2. **Browser Compatibility Suite (`test:browser`):**
   - Run `npm run test:browser` in `packages/evm` (exercises all 12 `test/binary/*.spec.ts` files in headless Chromium), `packages/vm` (exercises `test/api/binaryOption.spec.ts`), and `packages/statemanager` (exercises `FlatStateManager` / `SimpleStateManager` sync hooks). Fix any browser-only issue uncovered.
3. **Bundle-Size Audit (`scripts/bundle-size.mjs`):**
   - Build touched packages (`util`, `common`, `statemanager`, `evm`, `vm`) and measure the minified + gzipped entry chunk sizes using the canonical CI script `node scripts/bundle-size.mjs` (plus inspect the isolated `packages/evm/dist/esm/binary/*.js` raw and minified+gzipped size via `esbuild` + `zlib.gzipSync`).
   - Do **not** leave untracked `stats.html` or `ethereumjs-evm-bundle.es.js` artifacts behind in `packages/evm/`.
   - Record exact raw & minified+gzipped figures in `BINARY-EVM-PROGRESS.md` (target: `< 35 KB` gzipped for `src/binary/`; trim dead code only if exceeded).

---

### Track C — Doc Reconciliation, TypeDoc / API Snapshots & Final Verification

1. **README Speedup Reconciliation (`packages/evm/README.md`, `packages/vm/README.md`):**
   - Keep the existing `## Binary EVM (experimental)` sections, embedded examples, and experimental banners intact.
   - Reconcile any speedup ranges / add a concise factual note citing the measured Track A WASM-paired `KECCAK256` and `runBlock` speedups so the READMEs match `BINARY-EVM-PROGRESS.md` §5.
   - Verify `npm run examples:check` exits `0`.
2. **Public API Snapshots & TypeDoc:**
   - Run `node --test --import tsx/esm scripts/public-api-snapshot.spec.mjs` — all 17 package snapshots must pass.
   - Run `npm run docs:build` in `packages/evm` and `packages/vm` to confirm zero broken `{@link ...}` warnings (`api-docs.mdc`). Only commit regenerated `packages/*/docs/` files if they are clean, scoped updates for `binary` / Binary EVM JSDocs (otherwise revert unrelated doc churn and fix any broken JSDoc links in `src/`).
3. **Final Monorepo Verification & Ledger Closure:**
   - `npm run tsc --workspaces`
   - `npm run lint:diff`
   - `npm run spellcheck`
   - `npm run examples:check`
   - `npm run bench`
   - Package test suites: `util`, `common`, `statemanager` (`test:node` + `test:browser`), `evm` (`test:node`, `test:node:binary`, `test:browser`), and `vm` (`test:API`, `test:API:binary`, `test:consensus:smoke`, `test:browser`).
   - Update `BINARY-EVM-PROGRESS.md` (status matrix `WP-06` → `DONE`, §4 touch queue, §5 final WASM column + bundle-size audit, §6 progress log) and `WP-06` §3 Implementation Notes.
   - Remind human to confirm `test: consensus`, `test: browser`, and `test: performance` PR labels when pushing for final pre-merge CI validation.

---

### Acceptance Criteria & Quality Gates
1. Binary + WASM differential tests pass in `packages/evm/test/precompiles/wasmCrypto.spec.ts` (zero new dependencies added).
2. Final WASM-paired speedup column & bundle-size audit recorded in `packages/evm/BINARY-EVM-PROGRESS.md`.
3. CI benchmarks (`evm.bench.ts`, `vm.bench.ts`) run cleanly via `npm run bench`.
4. `packages/evm`, `packages/vm`, and `packages/statemanager` browser tests (`npm run test:browser`) pass 100%.
5. `node --test --import tsx/esm scripts/public-api-snapshot.spec.mjs` and `npm run docs:build` (in `evm` & `vm`) pass with zero errors/broken links.
6. `npm run tsc --workspaces`, `npm run lint:diff`, `npm run spellcheck`, and `npm run examples:check` exit `0`.
7. `BINARY-EVM-PROGRESS.md` reflects `WP-01`–`WP-06` `DONE` (`ethy` explicitly marked deferred post-`10.2.0`) and the branch is ready for final push, CI, and merge ahead of `v10.2.0`.

---

## 2. Concrete Implementation Plan (Planner — Grok 4.7)

*(To be filled by Grok 4.7 once `WP-05` is `DONE` and `WP-06` is promoted to `READY_FOR_PLANNING`.)*

---

## 3. Implementation Notes & Deviations (Implementer — Composer 2.5)

*(To be filled by Composer 2.5 upon completing `WP-06`.)*
