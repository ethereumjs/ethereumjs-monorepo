# WP-05: Amsterdam / Hegota Parity & Full `@ethereumjs/vm` / EST Consensus Matrix

- **Status:** `READY_FOR_PLANNING` *(2026-12-15 — next active WP for Grok 4.7 after `WP-04` `DONE`)*
- **Dependencies:** `WP-04` (`DONE`)
- **Packages Touched:** `@ethereumjs/evm`, `@ethereumjs/vm`
- **Coordinator:** Gemini 4 Neon
- **Planner:** Grok 4.7 *(next)*
- **Implementer:** Composer 2.5 *(pending plan)*

---

## 1. Holistic Scope & Architectural Requirements

### Goal
Bring `BinaryInterpreter` to **100% hardfork parity** through **Amsterdam and Hegota** (removing the temporary WP-03 Amsterdam/Hegota fallback exclusions), wire `binary: true` cleanly through `@ethereumjs/vm`, and prove consensus equivalence against the official **Execution Spec Tests (EST)** across `Prague`, `Osaka`, and `Amsterdam` with **zero differential mismatches** against classic EVM.

### Architectural Boundaries & Invariants
- **Zero consensus compromises (`security.mdc` S1):** Never skip, relax, or edit EST fixtures or expected hashes. Every mismatch between classic and binary execution must be diagnosed and fixed in `packages/evm/src/binary/`.
- **Leave `@ethereumjs/tx` untouched (`D-005`).**
- **Share consensus helpers where practical:** Reuse existing pure-logic helpers (`eip7708.ts`, `eip8024.ts`, `eip8037.ts`, `accessGasSchedule.ts`, `balRecorder.ts`, `stateGasAccountant.ts`) from `packages/evm/src/` rather than copy-pasting complex EIP formulas.

---

### Track A — Amsterdam & Hegota Execution Parity in `BinaryInterpreter` (`packages/evm/src/binary/`)

*(Note from `D-009`: `BLOCKHASH`, `CREATE`, `CREATE2`, `SELFDESTRUCT`, `CALL`, `CALLCODE`, `DELEGATECALL`, `STATICCALL`, and pre-Istanbul `SSTORE` already delegate directly to canonical `Interpreter.runStep`, so they inherit Amsterdam/Hegota EIP-7708, EIP-7928 post-target OOG, EIP-8037 call/create state-gas reservoir/spill/LIFO refunds, EIP-8038, and EIP-8246 semantics automatically! Track A focuses solely on the lean hot opcodes handled natively by `BinaryInterpreter` / `binaryCalls.ts`.)*

1. **EIP-8024 (`DUPN` `0xe6`, `SWAPN` `0xe7`, `EXCHANGE` `0xe8`):**
   - Implement direct inline opcode handlers using `isEIP8024SingleImmediateValid` / `isEIP8024PairImmediateValid` and `decodeEIP8024*` helpers against unified `Stack.dup` / `swap` / `exchange`.
   - `BytecodeAnalysis` (`packages/evm/src/bytecodeAnalysis.ts`) already skips valid EIP-8024 immediate bytes during `JUMPDEST` scanning when `fork.hasEip8024` is active.
2. **EIP-7708 & EIP-8246 (ETH Transfer & Selfdestruct Logs):**
   - Already handled canonically (`CALL`/`CREATE`/`SELFDESTRUCT` delegate; `BinaryInterpreter` already preserves `env.initialLogs` on `this.result.logs`). Verify with dedicated binary-mode tests.
3. **EIP-7928 (Block-Level Access List — BAL Recording):**
   - Record address accesses, storage reads, and storage writes (with pre-tx original no-op detection) via `this.evm.blockLevelAccessList` on hot leaf opcodes (`BALANCE`, `EXTCODE*`, `SLOAD`, Istanbul+ `SSTORE`) when EIP-7928 is active (gated on a single `fork.hasEip7928` boolean; `CALL`/`CREATE` post-target OOG already delegates canonically).
4. **EIP-8037 & EIP-8038 (Multidimensional State Gas & Updated Access Pricing):**
   - Implement `stateGasSpilled` / `SSTORE` state-gas charges & clears (`createdAccountStateGas`) on Istanbul+ `SSTORE` and sync `stateGasSpilled` across `delegateClassicStep` + `snapshot()` (`CALL`/`CREATE`/`SELFDESTRUCT` state gas already delegates canonically).
   - Match EIP-8038 cold/warm access costs on hot leaf opcodes (`BALANCE`, `EXTCODE*`, `SLOAD`, `SSTORE`).
5. **Remove Temporary Fallback Exclusion:**
   - Remove `hasAmsterdamExecutionEips` from `EVMForkContext` and `EVM.useBinaryInterpreter` so `BinaryInterpreter` handles all hardforks from Chainstart through Amsterdam and Hegota (retaining fallback only for `step` listeners, `DEBUG`, `profiler`, `customOpcodes`, `gasLimit > MAX_SAFE_INTEGER`, and EIP-6800/7864 Verkle witnesses).

---

### Track B — `@ethereumjs/vm` Integration (`packages/vm`)

1. **Public Option Forwarding (`packages/vm/src/types.ts`, `constructors.ts`, `vm.ts`):**
   - Add `binary?: boolean` to `VMOpts` (default `false`), forwarding into `evmOpts.binary` inside `createVM` and preserving it across `vm.shallowCopy()`.
2. **Low-Risk Hot-Path Cleanup in `runTx` / `runBlock`:**
   - Because state caching lives strictly in `@ethereumjs/statemanager` (`D-009`), `runTx` needs **no** overlay flush or special binary state lifecycle coupling!
   - Optionally avoid unnecessary redundant account re-fetches in `runTx` when optional sync state hooks are present (strictly preserving every `beforeTx` / `afterTx` / `beforeBlock` / `afterBlock` event payload!).

---

### Track C — Full VM API & EST Consensus Differential Verification

1. **VM API Suite in Binary Mode:**
   - Verify `packages/vm` `npm run test:API` passes 100% with both classic (default) and `binary: true`.
2. **Consensus Smoke & EST Fork Matrix (`Prague`, `Osaka`, `Amsterdam`):**
   - Add a `--binary` (or `BINARY_EVM=1`) option to `packages/vm/test/consensus/` runner so any EST consensus run can execute in binary mode (and add a targeted differential test running representative state/blockchain vectors through both classic and binary VMs, asserting exact match on `stateRoot`, `gasUsed`, `receiptsRoot`, `logsBloom`, `blockAccessListHash`, and `returnValue`).
   - Run `npm run test:consensus:smoke` in binary mode (and local targeted EST forks `Prague`, `Osaka`, `Amsterdam` if fixtures are present locally; note `AGENTS.md` rule: do not trigger a ~1 GB download unless already cached or explicitly requested by the human — coordinate with human before full fixture fetch!).
3. **Update Benchmark Table (`BINARY-EVM-PROGRESS.md` §5):**
   - Record `runBlock` 20-tx block benchmarks on both `FlatStateManager` and `MerkleStateManager` with `binary: true`.

---

### Acceptance Criteria & Quality Gates
1. `packages/evm` and `packages/vm` API suites pass 100% in both classic and binary modes.
2. Amsterdam/Hegota EIP tests (`7708`, `7928`, `8024`, `8037`, `8038`, `8246`) pass 100% in binary mode with **0 fallback bypasses** (explicitly assert binary engine executed, not fallback!).
3. Consensus smoke + differential EST checks pass with **0 mismatches**.
4. `npm run tsc`, `npm run lint:diff`, and `npm run spellcheck` pass across `evm` and `vm`.

---

## 2. Concrete Implementation Plan (Planner — Grok 4.7)

*(To be filled by Grok 4.7 once `WP-04` is `DONE` and `WP-05` is promoted to `READY_FOR_PLANNING`.)*

---

## 3. Implementation Notes & Deviations (Implementer — Composer 2.5)

*(To be filled by Composer 2.5 upon completing `WP-05`.)*
