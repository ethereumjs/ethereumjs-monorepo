# WP-06: Optional WASM Crypto Pairing, CI Benchmarks, Browser Bundle Audit & Final Verification

- **Status:** `DONE` *(2026-12-16 — Composer 2.5)*
- **Dependencies:** `WP-05` (`DONE`), plus post-`WP-05` branch commits (`88549c132` dual CI, `a1828961c` Binary EVM READMEs & examples, `d4a143308` `v10.2.0` pre-release prep)
- **Packages Touched:** `@ethereumjs/evm`, `@ethereumjs/vm` *(read-only verification in `util`, `common`, `statemanager`; `@ethereumjs/ethy` explicitly deferred post-`10.2.0`)*
- **Coordinator:** Gemini 4 Neon
- **Planner:** Grok 4.7
- **Implementer:** Composer 2.5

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

Implement in this order: **B → C → D → E → F → G → H → I → J → K**. Item **A** is already decided. Do not start a later track before the previous track's tests or benches run.

No new runtime dependency. No `package.json` / `package-lock.json` edit. No WASM import under `packages/*/src/`. No `@ethereumjs/ethy` edit. No classic `Interpreter`, opcode, gas, or precompile behavior change except item B. No EST fixture, expected hash, or skip-list edit. No CI workflow edit. Do not download execution-spec fixtures.

### A. Decisions locked with this plan

1. **`createEVM` currently discards a caller-supplied `bn254`.** `packages/evm/src/constructors.ts` line 22 is `opts.bn254 = new NobleBN254()` with no `undefined` check, so `createEVM({ bn254: new RustBN254(rustbn) })` (the JSDoc example, and Track A's required call) always runs Noble. A gas comparison of "wasm" vs classic would pass while both sides used Noble. Item B fixes that one assignment. When `bn254` is omitted it stays `NobleBN254`, which is what every current caller gets.
2. **WASM crypto is only reached through objects that already read `customCrypto` or `bn254`.** The binary loop reads `common.customCrypto.keccak256` at the `KECCAK256` opcode (`binaryInterpreter.ts`). Precompiles `0x01` / `0x02` read `customCrypto.ecrecover` / `customCrypto.sha256` on the EVM's `Common`. Precompiles `0x06` / `0x07` / `0x08` call `evm._bn254`. `FlatStateManager` and `MerkleStateManager` capture `common.customCrypto.keccak256` in their constructors. `getSenderAddress()` uses `tx.common.customCrypto.ecrecover`, not the VM's `Common`. A wasm `Common` on `createVM` alone does not move tx recovery or trie hashing.
3. **Sender recovery is not inside the timed `runBlock` samples.** `createLegacyTx` freezes by default, and `getSenderPublicKey` stores `tx.cache.senderPubKey` only on a frozen tx. The smoke run fills that cache. Timed samples do not recover again. Do not clear `tx.cache`, pass `freeze: false`, or add an uncached-recovery bench to chase the §5 "6× – 12×" target. Record the steady `runBlock` number. In the cell note, say recovery ran during smoke and the timed delta is hashing (Merkle trie nodes, Flat address/slot hashes) plus the interpreter.
4. **Arithmetic and memory have no WASM case.** Those loops do not hash or recover. Do not add benches for them. The §5 WASM cells for those three rows are `n/a (no crypto)` and the pure-JS binary numbers stay in the WP-03 column.
5. **Speedup ratios use the classic pure-JS baseline already in §5** (`wasm ops/s` divided by that row's classic `ops/s`), same direction as the existing `2.73×` cells. Also note the ratio against the pure-JS binary number when the two are close.
6. **`CALL` / `STATICCALL` stay delegated (`D-009`).** Precompile differentials run a binary outer frame that `STATICCALL`s the precompile. Assert `runState.interpreter` is `undefined` on that outer result. Do not try to execute the inner call frame on `BinaryInterpreter`.
7. **CodSpeed files stay pure JS.** New cases go in `evm.bench.ts` and `vm.bench.ts` only. No `@polkadot/wasm-crypto`, `rustbn-wasm`, or `mcl-wasm` import in any `*.bench.ts`. Heavy and WASM-paired cases stay in the existing `*.local.bench.ts` files (`config/vitest-bench.mts` already excludes them).
8. **`mcl-wasm` / BLS is out of this WP.** It is an allowed devDependency and is not on the keccak, ecrecover, or `runBlock` path being measured. Do not add an `MCLBLS` test or bench.
9. **Browser WASM exclusions stay.** New assertions live in `test/precompiles/wasmCrypto.spec.ts` and `test/precompiles/bn254Wasm.spec.ts`, which `packages/evm/vitest.config.browser.mts` already excludes. Do not add a binary spec to that exclude list to make `test:browser` pass. Fix the spec or the source instead.
10. **README sections stay.** Do not rewrite `## Binary EVM (experimental)`, the embedded examples, the fallback table, or any `(experimental)` banner. Item J adds measured numbers only. Do not run `examples:build` unless a fence marker is stale.
11. **The §5 target column is not a go/no-go.** Acceptance is an honest Node 22 number. A WASM row under its printed target still passes this WP. Do not change the workload, drop system-contract setup, or delete a bench to lift the number.
12. **Label recommendation for the human at push time (do not push in this WP):** set `test: performance` because Track G adds CodSpeed cases. Leave `test: consensus` and `test: browser` off unless a later edit changes execution results or a browser-only API. Item B does not change the default Noble path, and the new tests are browser-excluded. `test: bogota` stays off.

### B. Preserve a caller-supplied BN254 backend — `packages/evm/src/constructors.ts`

Replace the unconditional assignment with:

```ts
if (opts.bn254 === undefined) {
  opts.bn254 = new NobleBN254()
}
```

Leave the rest of `createEVM` as it is, including the in-place write onto the caller's options object when the field is missing. Do not add a `bn254` option to `createVM`. Do not import `rustbn-wasm` here.

### C. One WASM `customCrypto` helper — `packages/evm/benchmarks/wasmCustomCrypto.ts`

Move `wasmCustomCrypto()` out of `wasmCrypto.spec.ts` into this file and export it. Same body: `await waitReady()`, then `keccak256`, `sha256`, `ecsign`, and `ecrecover` using `@polkadot/wasm-crypto` and the existing noble signature conversion. The spec and both local benches import this function so the four hooks cannot drift.

This file is not part of the published `files` list (`dist`, `src` only). Do not put it under `src/`.

`wasmCrypto.spec.ts` imports `wasmCustomCrypto` from `../../benchmarks/wasmCustomCrypto.ts` and deletes the local copy. The three existing classic noble-vs-wasm `it`s stay, assertions unchanged.

### D. Differential correctness

Run these two files before any benchmark. Both already sit on the browser exclude list.

**D1. `packages/evm/test/precompiles/wasmCrypto.spec.ts`**

Add a describe `[EVM/Precompile]: customCrypto WASM backend on BinaryInterpreter`. One `wasmCommon`: `new Common({ chain: Mainnet, hardfork: Hardfork.Prague, customCrypto: await wasmCustomCrypto() })`. For each case, `createEVM({ common: wasmCommon })` and `createEVM({ common: wasmCommon, binary: true })`, then `runCode`.

Assert on every case:

- both `exceptionError` are `undefined`
- `executionGasUsed` is equal
- `bytesToHex(returnValue)` is equal
- classic `runState.interpreter` is defined
- binary `runState.interpreter` is `undefined` (fails closed if `DEBUG=ethjs` forced a fallback)

Cases:

| `it` | Program | `data` | Extra assert |
| --- | --- | --- | --- |
| `KECCAK256 opcode matches on BinaryInterpreter` | `6001600052602060002060005260206000f3` | none | `returnValue` equals `keccak_256` of the 32-byte word `MSTORE` wrote (`1n` left-padded) |
| `ECRECOVER matches on BinaryInterpreter` | `600060006080376020608060806000600161fffffa60806020f3` | the 128-byte `prefixedMessage \|\| v \|\| r \|\| s` already in this file | last 20 bytes equal `0xa6fb229e9b0a4e4ef52ea6991adcfc59207c7711` |
| `SHA256 matches on BinaryInterpreter` | `600060006020376020602060206000600261fffffa60206020f3` | `SHA256_INPUT` (32 bytes of `0xab`) | return is 32 bytes |

`gasLimit: 1_000_000n` on all three. The hex is `CALLDATACOPY` + `STATICCALL` + `RETURN`. `STATICCALL` stack order, bottom to top: `retSize`, `retOffset`, `argsSize`, `argsOffset`, `address`, `gas`. The success flag is left under the `RETURN` arguments. Address `1` is `ECRECOVER`, address `2` is `SHA256`. Input length is `0x80` for `ECRECOVER` and `0x20` for `SHA256`. Output length is `0x20`.

Do not call `precompile01` / `precompile02` directly for these three `it`s. The existing direct calls stay in the old describe.

**D2. `packages/evm/test/precompiles/bn254Wasm.spec.ts`**

Keep the existing class-level `add` / `mul` test.

Add `it('createEVM keeps RustBN254 on classic and binary')`:

1. `const rustbn = await initRustBN()` once.
2. A counting wrapper around `new RustBN254(rustbn)` implementing `EVMBN254Interface`. `add` increments `addCount` and returns `inner.add(input)`. `mul` and `pairing` forward.
3. Two wrappers, two EVMs: `createEVM({ bn254: wrapper })` and `createEVM({ bn254: wrapper, binary: true })`. Pass a Prague `Common` with no `customCrypto`.
4. `runCode` on both with program `600060006080376020608060806000600661fffffa60806020f3` (same shape as `ECRECOVER`, address `6`, 128-byte zero calldata) and `gasLimit: 1_000_000n`.
5. Each wrapper's `addCount === 1`. Equal `executionGasUsed`, equal `returnValue`, both `exceptionError` undefined, binary `runState.interpreter` undefined, classic interpreter defined.
6. `returnValue` equals `new NobleBN254().add` of 128 zero bytes (the input `precompile06` pads to).

`addCount === 0` means item B did not hold. Do not weaken the count to make the test pass.

### E. Paired local benchmarks

**E1. `packages/evm/benchmarks/binary-evm.local.bench.ts`**

After the existing pure-JS EVMs:

1. `const customCrypto = await wasmCustomCrypto()`.
2. `const wasmCommon = new Common({ chain: Mainnet, hardfork: Hardfork.Prague, customCrypto })`.
3. `binaryWasmSimple = createEVM({ common: wasmCommon, binary: true })`.
4. `binaryWasmFlat = createEVM({ common: wasmCommon, binary: true, stateManager: new FlatStateManager({ common: wasmCommon }) })`. The flat manager must be constructed with `wasmCommon` so its captured keccak is the WASM function. Do not reuse `flatState` / `simpleEvm.stateManager`.

Before the new benches, smoke:

- `KECCAK_64_PARAMS` and `KECCAK_1KIB_PARAMS`: `binaryWasmSimple` `executionGasUsed` equals `simpleEvm` on the same params, `exceptionError` undefined, `runState.interpreter` undefined.
- `smokeContract(binaryWasmSimple)` and `smokeContract(binaryWasmFlat)`. Gas from those smokes equals the pure-JS binary contract smoke gas (run the pure-JS smoke first and keep the number). A mismatch is a crypto or path bug, not a bench result.

Add a describe `binary-evm wasm pairing` with exactly these bench names, bodies identical to the matching pure-JS binary bench (`runCode` / `runStable` + `TOKEN_PARAMS`):

- `binary+wasm keccak256 64b`
- `binary+wasm keccak256 1kib`
- `binary+wasm erc20 simple`
- `binary+wasm erc20 flat`

Do not add WASM arithmetic or memory benches.

**E2. `packages/vm/benchmarks/binary-vm.local.bench.ts`**

Import `wasmCustomCrypto` from `../../evm/benchmarks/wasmCustomCrypto.ts`.

Build a separate pair, not aliases of `flatSm` / `merkleSm`:

1. `wasmCommon` as in E1 (Prague + `customCrypto`).
2. `new FlatBenchStateManager({ common: wasmCommon })` and `new MerkleStateManager({ common: wasmCommon })`.
3. Same `setupContractState`, `installPragueRequestContracts`, and sender funding as `buildVm`, using this common and these managers.
4. Twenty legacy txs signed with `{ common: wasmCommon }` and the same fields as the existing `transactions` array (`nonce`, `gasPrice: 10n`, `gasLimit: 200_000n`, `to: TOKEN_ADDR`, `value: 0n`, `data: TRANSFER_CALLDATA`). `createBlock` with the same header fields (`number: 1n`, `gasLimit: 30_000_000n`, `baseFeePerGas: 1n`, `timestamp: 0n`, `parentBeaconBlockRoot` 32 zeros, `withdrawals: []`).
5. `createVM({ common: wasmCommon, stateManager, binary: true })` for flat and for Merkle.

`runBlock` options stay `{ block: wasmBlock, skipBlockValidation: true, setHardfork: false, generate: true }` inside `runStable`. Do not point the wasm VM at the pure-JS `block`: those txs carry the pure-JS `Common`.

Smoke both wasm VMs with the existing `smokeRunBlock`. `gasUsed` must equal the pure-JS binary VM's `gasUsed` for that state manager (flat compared with flat, Merkle with Merkle). Assert the wasm sender address equals `sender` once, before the smoke.

Add a describe `binary-vm wasm pairing`:

- `binary+wasm runBlock 20tx flat`
- `binary+wasm runBlock 20tx merkle`

Keep the Prague request-contract install. Keep `FlatBenchStateManager.getStateRoot` returning 32 zero bytes on the wasm flat subclass too (copy the subclass or construct wasm flat as `FlatBenchStateManager`).

### F. Measure on Node 22 and fill §5

From the repo root, with Node **22** (the §5 machine is v22.24.0; if that exact build is missing, `nvm exec 22` and write the real `node -v` into the §5 measurement note):

```sh
PATH="$HOME/.nvm/versions/node/v22.24.0/bin:$PATH" npx vitest bench --run -c ./config/vitest-bench-local.mts packages/evm/benchmarks/binary-evm.local.bench.ts
PATH="$HOME/.nvm/versions/node/v22.24.0/bin:$PATH" npx vitest bench --run -c ./config/vitest-bench-local.mts packages/vm/benchmarks/binary-vm.local.bench.ts
```

Fill only the `WP-06 + Opt-in WASM` column:

| Row | Cell |
| --- | --- |
| Arithmetic, memory 4 KiB, memory 32 KiB | `n/a (no crypto)` |
| `KECCAK256` 64 B and 1 KiB | ops/s from `binary+wasm keccak256 64b` / `1kib`, ratio vs the classic baseline cell |
| ERC-20 simple and flat | ops/s from `binary+wasm erc20 simple` / `flat`, ratio vs the classic baseline cell |
| `runBlock` flat and Merkle | ops/s from the two wasm `runBlock` benches, ratio vs the classic baseline cell, plus the item A.3 note that timed samples do not re-run `ecrecover` |

Do not rewrite the classic, WP-03, or WP-04/05 cells. Do not change the target column.

### G. CodSpeed benches (pure JS)

Mirror the classic bench. Where the classic bench constructs the EVM or VM **inside** the callback (`evm warm sstore`, `evm call opcode`, every `vm` bench), the binary twin does too. Those callbacks mutate state, and hoisting them would measure a different workload than the classic name next to them. Where the classic bench already uses a module-scope EVM (`evm arithmetic loop`, `evm warm sload`), the binary twin gets its own module-scope EVM created with `{ common, binary: true }` and the same seeded account, code, and storage. Do not refactor the classic benches. Do not import WASM.

`packages/evm/benchmarks/evm.bench.ts`, inside the existing `describe('evm')`, using `ARITHMETIC_CODE`, `WARM_SLOAD_CODE`, `WARM_SSTORE_CODE`, `contract`, `caller`, and `common` already in that file:

| Bench name | Body |
| --- | --- |
| `evm binary arithmetic loop` | `runCode` of `ARITHMETIC_CODE` on a module-scope `createEVM({ common, binary: true })` |
| `evm binary warm sload` | same `runCode` as `evm warm sload` on a second module-scope EVM, seeded like `warmStorageEvm` (`putAccount`, `putCode`, `putStorage` of slot 0) |
| `evm binary warm sstore` | same body as `evm warm sstore` with `createEVM({ common, binary: true })` inside the callback |
| `evm binary call opcode` | same body as `evm call opcode` with `createEVM({ common, binary: true })` inside the callback |

`packages/vm/benchmarks/vm.bench.ts`:

| Bench name | Body |
| --- | --- |
| `vm binary block contract sstore` | same body as `vm block contract sstore` with `createVM({ common, binary: true })` |

Then `npm run bench` from the repo root. It must exit 0. That command uses `config/vitest-bench.mts` and must not run the `*.local.bench.ts` files.

### H. Browser suites

From each package directory, `npm run test:browser`:

- `packages/evm` (includes `test/binary/*.spec.ts`)
- `packages/vm` (includes `test/api/binaryOption.spec.ts`)
- `packages/statemanager` (Flat and Simple sync hooks)

Fix browser-only failures in source or in the spec (no `node:` imports, no Node-only globals). Do not exclude a binary spec. Do not run `playwright install`.

### I. Bundle-size audit

Build first so `dist` matches source, in dependency order: `util`, `common`, `statemanager`, `evm`, `vm` (`npm run build` in each package).

From the repo root, `node scripts/bundle-size.mjs` with no `--output` and no `--baseline`. It prints JSON and writes nothing. Record minified+gzipped **entry** bytes for those five packages.

Then measure `src/binary` only, without leaving a file in `packages/evm/`:

1. Raw size: sum of byte lengths of `packages/evm/dist/esm/binary/*.js` after the build.
2. Minified+gzipped: esbuild the binary entry (`packages/evm/dist/esm/binary/index.js`), `bundle: true`, `minify: true`, `write: false`, `format: 'esm'`, `external` set to the npm dependencies of `@ethereumjs/evm` plus `@ethereumjs/common`, `@ethereumjs/util`, `@ethereumjs/statemanager`. `gzipSync` the entry chunk. Do not write `stats.html`, `ethereumjs-evm-bundle.es.js`, or `bundle-size-analysis/`.

Gate: gzipped binary entry `< 35 * 1024` bytes. If it is over, delete dead code under `packages/evm/src/binary/` only, rebuild, and remeasure. Do not trim the classic interpreter, and do not drop a delegated opcode to make the number. Package-entry growth is recorded and is not a failure by itself (`BinaryInterpreter` is a static import from `evm.ts`, `D-002`).

Add a short **Bundle audit** subsection under §5 of `BINARY-EVM-PROGRESS.md` with the five entry sizes, the raw binary sum, the gzipped binary size, and whether the 35 KiB gate passed. Do not commit script output.

### J. README numbers — `packages/evm/README.md`, `packages/vm/README.md`

After item F, and only then.

**evm.** Under the existing "Where it helps most" table, add one sentence with the Node 22 `binary+wasm` `KECCAK256` 64 B ratio vs the classic baseline. If that ratio sits outside the table's `~1× – 4×` cell, extend that cell so the printed range includes the measured WASM figure and still states the pure-JS range. Leave the compute/memory row and the stateful-call row as they are.

**vm.** Under "Block scenarios & state backends", add one sentence with the Node 22 `binary+wasm runBlock` flat and Merkle ratios vs the classic baselines, and the item A.3 fact that timed samples do not re-run sender recovery.

Do not edit text inside an example fence. `npm run examples:check` from the repo root must exit 0.

### K. Snapshots, TypeDoc, and close-out

1. `node --test --import tsx/esm scripts/public-api-snapshot.spec.mjs` from the repo root. All 17 package snapshots pass. Item B adds no export. If a snapshot fails, stop and fix the export drift. Do not refresh unrelated snapshots.
2. `npm run docs:build` in `packages/evm` and `packages/vm`. Zero broken `{@link ...}` warnings. Commit regenerated `packages/*/docs/` only when the diff is a binary JSDoc fix made in `src/` during this WP. Otherwise revert the doc tree and fix the broken link in `src/`.
3. Finish gates, in this order, from the repo root unless noted:
   - `npm run tsc --workspaces`
   - `npm run lint:diff`
   - `npm run spellcheck`
   - `npm run examples:check`
   - `npm run bench`
   - `packages/util`, `packages/common`: `npm run test:node`
   - `packages/statemanager`: `npm run test:node` and `npm run test:browser`
   - `packages/evm`: `npm run test:node`, `npm run test:node:binary`, `npm run test:browser`, plus the two precompile specs if not already covered by `test:node`
   - `packages/vm`: `npm run test:API`, `npm run test:API:binary`, `npm run test:consensus:smoke`, `npm run test:browser`
4. Ledger, only after those gates are green:
   - `BINARY-EVM-PROGRESS.md`: matrix `WP-06` → `DONE`, §4 touch queue for `evm` and `vm` → Done, §5 WASM column and bundle subsection filled, §6 progress log. `ethy` stays **Deferred**.
   - This file: status `DONE`, §3 filled with the Node version actually used, the gzipped binary size, and any deviation from items A–J.
5. Do not push. Tell the human the branch is ready and repeat the item A.12 label recommendation.

---

## 3. Implementation Notes & Deviations (Implementer — Composer 2.5)

- **Node:** v22.24.0 (Apple M5), same as §5.
- **Binary footprint (gzip):** **7,953 B (~7.8 KiB)** isolated `packages/evm/dist/esm/binary/*.js` (24,770 B minified; 68,950 B raw JS); **23,739 B (~23.2 KiB)** when bundled standalone with shared `@ethereumjs/evm` internals — well under the 35 KiB gate.
- **Deviation B/D bytecode:** Grok §2 `CALLDATACOPY` + `STATICCALL` hex assumed a stack layout that left `inSize = 0` in our interpreter (`popN` gas-on-top). Binary differential tests use the same push order as `binaryDifferential.spec.ts` `call()` + `CALLDATACOPY` (`length`, `offset`, `dest` then `outLen` … `gas`).
- **`createEVM` `bn254`:** single conditional assignment per §2.B; `RustBN254` counting test confirms both engines.
- **Commits:** split across differential/tests vs benches/docs if signing succeeded locally.
