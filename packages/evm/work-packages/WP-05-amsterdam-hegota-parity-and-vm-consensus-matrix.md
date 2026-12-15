# WP-05: Amsterdam / Hegota Parity & Full `@ethereumjs/vm` / EST Consensus Matrix

- **Status:** `DONE` *(2026-12-15 — implemented by Composer 2.5, reviewed & EST-verified by Gemini 4 Neon)*
- **Dependencies:** `WP-04` (`DONE`)
- **Packages Touched:** `@ethereumjs/evm`, `@ethereumjs/vm`
- **Coordinator:** Gemini 4 Neon
- **Planner:** Grok 4.7
- **Implementer:** Composer 2.5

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
   - Record address accesses, storage reads, and storage writes (with pre-tx original no-op detection) via `this.evm.blockLevelAccessList` on hot leaf opcodes (`BALANCE`, `EXTCODESIZE`, `EXTCODECOPY`, `EXTCODEHASH`, `SLOAD`, Istanbul+ `SSTORE`) when EIP-7928 is active (gated on a single `fork.hasEip7928` boolean; `CALL`/`CREATE` post-target OOG already delegates canonically).
4. **EIP-8037 & EIP-8038 (Multidimensional State Gas & Updated Access Pricing):**
   - Implement `stateGasSpilled` / `SSTORE` state-gas charges & clears (`createdAccountStateGas`) on Istanbul+ `SSTORE` and sync `stateGasSpilled` across `delegateClassicStep` + `snapshot()` (`CALL`/`CREATE`/`SELFDESTRUCT` state gas already delegates canonically).
   - Match EIP-8038 cold/warm access costs on hot leaf opcodes (`BALANCE`, `EXTCODESIZE`, `EXTCODECOPY`, `EXTCODEHASH`, `SLOAD`, `SSTORE`).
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

Implement in this order: **B → C → D → E → F → G → H → I → J**. Item **A** is already decided. Item **K** is the finish gate.

`Hegota` in `@ethereumjs/common` has an empty EIP list and inherits Amsterdam. There is no Hegota-only opcode on this branch. Removing the fallback is what puts Hegota on `BinaryInterpreter`. Do not add a Hegota opcode table.

### A. Decisions locked with this plan

1. **Classic execution files stay unchanged.** Do not edit `packages/evm/src/interpreter.ts`, `packages/evm/src/opcodes/**`, `packages/evm/src/stack.ts`, `packages/evm/src/bytecodeAnalysis.ts`, `packages/evm/src/eip8024.ts`, `packages/evm/src/eip8037.ts`, `packages/evm/src/eip7708.ts`, `packages/evm/src/accessGasSchedule.ts`, `packages/evm/src/balRecorder.ts`, or `packages/evm/src/stateGasAccountant.ts`. Do not edit `@ethereumjs/tx`. The binary loop calls the pure EIP-8024 predicates and decoders, and it calls `evm.blockLevelAccessList` / `evm.stateGasAccountant` / `evm.createdAccountStateGas` that already exist.
2. **Do not call classic gas or opcode handlers from the hot loop.** `updateSstoreGasEIP8038`, `chargeSstoreAccessEIP8038`, `chargeStateGas`, and `creditStateGasRefund` take a classic `RunState` and `trap()`. Port the numeric rules onto the binary frame (items D and F). `CALL`, `CREATE`, `CREATE2`, `SELFDESTRUCT`, and the other delegated opcodes stay on `delegateClassicStep`.
3. **EIP-7708 and EIP-8246 get tests, not new hot-path code.** Value-transfer logs and selfdestruct logs are produced inside delegated `CALL` / `CREATE` / `SELFDESTRUCT`. `BinaryInterpreter` already copies `env.initialLogs` onto `result.logs`. Item J asserts those logs match classic while the parent frame stayed on the binary engine.
4. **`runTx` / `runBlock` account loads stay.** §1 Track B item 2 is optional and is **out of this plan**. A sync `getAccount` shortcut there can skip a cold trie read and can change `beforeTx` / `afterTx` payloads. State caching remains inside `@ethereumjs/statemanager`.
5. **`balRecorder` is not the storage API.** It only has `addAddress` plus checkpoint/commit/revert, and `EVM` already uses it for those. Storage reads and writes stay on `evm.blockLevelAccessList`, which is what classic `SLOAD` / `SSTORE` call. Gate every new call with `fork.hasEip7928` and optional chaining (`?.`), so a missing list is a no-op.
6. **Address strings are `bytesToHex` of the 20 bytes** (`0x` plus lowercase hex). That is `Address.toString()`. Do not use `frame.addressHex` (no `0x` prefix) as a BAL key or as a `createdAccountStateGas` key. `SELFDESTRUCT` looks the storage key up later on the classic path.
7. **One `stateGasSpilled` bigint on the binary frame, synced both ways around `delegateClassicStep`.** `snapshot()` today hardcodes `0n`, so a delegated `CALL` / `CREATE` spill is dropped on the floor. Item F fixes that before the Amsterdam fallback comes off. Gas inside the frame stays a `number` (`gasLeft`, `gasRefund`). Spill amounts that fit in `gasLeft` fit in a safe integer; store the spill as `bigint` anyway because `RunState.stateGasSpilled` is a `bigint`.
8. **EIP-8038 replaces EIP-2200 SSTORE metering when `hasEip8038` is set.** It does not stack on top of `sstoreGas2200Words`. Pre-Istanbul `SSTORE` still returns `PENDING_ASYNC` and delegates (Constantinople EIP-1283 included). EIP-2929 warmth math for `BALANCE`, `EXTCODESIZE`, `EXTCODECOPY`, `EXTCODEHASH`, and `SLOAD` stays, with the Amsterdam parameter values already coming from `Common` (`coldaccountaccessGas` 3000 on the 8038 param block). The extra code-reading fee is only the item D surcharge.
9. **No new runtime dependency, no Node built-in in `src/`.** The consensus CLI may keep using `node:util` `parseArgs`. `createVM` may read `globalThis.process?.env?.BINARY_EVM` (item H). That read must be absent-safe in the browser.
10. **Do not download execution-spec fixtures.** Item I runs the checked-in sample plus `npm run test:consensus:smoke`. A full `Prague` / `Osaka` / `Amsterdam` run happens only when that fork is already under the local EST cache (`~/.cache/ethereumjs/est-fixtures` or `EST_FIXTURES_CACHE`) and only with `--skip-fetch`. Never pass `--auto-fetch`. If the cache is missing, say so in §3 and stop. Do not edit fixtures, expected hashes, or skip lists.

### B. Fork flags — `packages/evm/src/evmFeatureFlags.ts`

Delete `hasAmsterdamExecutionEips` from `EVMForkContext` and from the object `createEVMForkContext` returns. Add:

| Field | Value |
| --- | --- |
| `hasEip7928` | `common.isActivatedEIP(7928)` |
| `hasEip8037` | `common.isActivatedEIP(8037)` |
| `hasEip8038` | `common.isActivatedEIP(8038)` |
| `storageWriteGas` | `optionalParamNumber(common, 'storageWriteGas')` |
| `refundStorageClearGas` | `optionalParamNumber(common, 'refundStorageClearGas')` |
| `stateBytesPerStorageSet` | `optionalParamNumber(common, 'stateBytesPerStorageSet')` |

`hasEip8024` stays. `coldAccountAccessGas` / `warmStorageReadGas` / `coldSloadGas` / `sstoreReentryGasEIP2200` stay. Missing params stay `0` via `optionalParamNumber`; the new SSTORE path only reads `storageWriteGas` and `refundStorageClearGas` when `hasEip8038` is true.

Update `packages/evm/test/binary/evmForkContext.spec.ts`: drop the two `hasAmsterdamExecutionEips` assertions. Assert the three new booleans are false on Prague and true on `Hardfork.Amsterdam`. Assert `storageWriteGas === 10000` and `coldAccountAccessGas === 3000` on Amsterdam, and `storageWriteGas === 0` on Prague.

### C. EIP-8024 in the sync loop — `packages/evm/src/binary/binaryInterpreter.ts`

`0xe6` / `0xe7` / `0xe8` stay **`OP_STATIC`**. When the EIP is off, `opcodeBaseGas` is already `-1`, so the loop halts `INVALID_OPCODE` with `gasLeft` unchanged. When it is on, the base fee is paid and `pc` becomes `opPc + 1` before the `switch`, which is the immediate byte. Handle all three in one `case` fall-through **after** that advance:

1. `const immediate = code[pc] ?? 0`, then `pc++`. A missing byte is `0`. `0` is a valid single immediate and a valid pair immediate. Do not invent a truncation error.
2. `0xe8`: `isEIP8024PairImmediateValid`. On failure, `HALT_INVALID_OPCODE` (fee already paid, `gasLeft` not forced to `0`). On success, `decodeEIP8024PairImmediate` and exchange those two distances with the same indexing as `Stack.exchange` (`0` would be the top; decoded `n` is at least `1`): index `(sp - 1) - n`.
3. `0xe6` / `0xe7`: `isEIP8024SingleImmediateValid`, else the same invalid halt. `decodeEIP8024SingleImmediate` returns the integer classic passes straight through:
   - `DUPN` uses it as `Stack.dup`'s **one-based** depth: underflow when `sp < depth`, overflow when `sp >= 1024`, else `items[sp] = items[sp - depth]; sp++`.
   - `SWAPN` uses it as `Stack.swap`'s **zero-based** distance: underflow when `sp <= depth`, else swap `items[sp - 1]` with `items[sp - 1 - depth]`.
4. **Inline the stack edits.** Do not call `stack.dup` / `swap` / `exchange`. Those throw, and `runSync` has no `try/catch`, so a throw would skip the halt snapshot.
5. Underflow and overflow happen **after** the base fee, matching every other static opcode (`ADD`, `DUP1`). Invalid immediates are `INVALID_OPCODE`, not underflow.

Do not edit `bytecodeAnalysis.ts`. It already skips a valid immediate while scanning `JUMPDEST`s.

Import the four functions from `../eip8024.ts`.

### D. EIP-8038 fees on hot leaves — `packages/evm/src/binary/binaryCalls.ts`

`accountAccessGas` already uses `fork.coldAccountAccessGas` / `warmStorageReadGas`, so Amsterdam's 3000 cold account fee falls out of item B. Two extra rules:

**Code-reading surcharge.** After the account-access fee, add `fork.warmStorageReadGas` when `fork.hasEip8038` for **`EXTCODESIZE` `0x3b` and `EXTCODECOPY` `0x3c` only**. Not `BALANCE` `0x31`. Not `EXTCODEHASH` `0x3f` (classic `gas.ts` does not add the code-reading surcharge for `0x3f`). Apply it on both `trySyncLeaf` and the async helpers, as part of the cost passed to `charge`.

**SSTORE when `fork.hasEip8038`.** Do not call `sstoreGas2200Words`. New helper next to it, shared by `trySyncLeaf` and async `sstore`:

1. Static context and a stack shorter than 2 are unchanged (`HALT_STATIC_STATE_CHANGE` / `HALT_STACK_UNDERFLOW`, `gasLeft` unchanged).
2. Access fee is `coldSloadGas` when the slot is cold, else `warmStorageReadGas`. Gate is `max(accessFee, sstoreReentryGasEIP2200 + 1)`. Comparison is **`gasLeft < gate`** (strict), not the EIP-2200 `<= stipend` check. On failure return `HALT_OUT_OF_GAS` and **leave `gasLeft` as it was**. Do not warm, do not record a BAL read, do not touch refunds.
3. On the sync path, if `getStorageSync` or `getOriginalStorageSync` returns `undefined`, return `PENDING_ASYNC` **before** step 2's warming. The async path then runs the whole helper. A failed fast-path probe must not warm the slot.
4. After the gate passes: warm a cold slot, then compute the write fee from the bigint values (empty storage is `0n`, same as today's `bytesToBigInt` of an empty buffer):
   - First change in the transaction (`original === current` and `current !== value`): add `storageWriteGas`.
   - Clearing a slot that was originally non-zero and is currently non-zero (`original !== 0n && current !== 0n && value === 0n`): `gasRefund += refundStorageClearGas`.
   - Recreating a slot that is currently zero and was originally non-zero (`original !== 0n && current === 0n && value !== 0n`): subtract `refundStorageClearGas`. If the refund goes negative, set it to `0` and return `HALT_REFUND_EXHAUSTED` (same shape as `sstoreGas2200Words`, including the `-halt` convention if you fold it into that return style).
   - Restoring the original value (`value === original` and this is not a no-op, i.e. `current !== value`): `gasRefund += storageWriteGas`.
   - A pure no-op (`current === value`) adds no write fee and no refund.
5. `charge(frame, base + accessFee + writeFee, opPc)`. A failed `charge` sets `gasLeft = 0` (`useGas` semantics). That is a different failure from the gate in step 2.
6. Then `putStorageSync` / `putStorage` exactly as today. The sync path still does **not** re-read the account. The async path still does.

Keep the existing EIP-2200 function for `isIstanbul && !hasEip8038`.

### E. EIP-7928 on those same leaves — `binaryCalls.ts`

Record only after the step that classic records in, and only when `fork.hasEip7928`:

| Opcode | When | Call |
| --- | --- | --- |
| `BALANCE`, `EXTCODESIZE`, `EXTCODECOPY`, `EXTCODEHASH` | after `charge` succeeds, before the stack write | `blockLevelAccessList?.addAddress(bytesToHex(addressScratch))` |
| `SLOAD` | after `charge` succeeds | `addStorageRead(bytesToHex(addressBytes), slotScratch)` |
| `SSTORE` | after the 8038 gate or the 2200 stipend check has succeeded, **before** `putStorage` | `addStorageRead(...)` |
| `SSTORE` | after `putStorage` succeeds | `addStorageWrite(address, slot, valueBytes, list.blockAccessIndex, originalRaw)` |

`addStorageWrite` already turns a write of the pre-transaction value into a read. Pass the original bytes you already loaded (sync: `originalRaw`; async: the `originalStorageCache` bytes). Do not pass `frame.addressHex`.

Do not record on the `PENDING_ASYNC` return, on the 8038 gate failure, or on the EIP-2200 stipend failure. Those returns happen before the record.

`CALL` / `CREATE` post-target out-of-gas stays inside the delegated classic step. Do not copy `opcodes/EIP7928.ts` into the binary loop.

### F. EIP-8037 spill on Istanbul+ `SSTORE`, and spill sync — `binaryCalls.ts`, `binaryInterpreter.ts`

Add `stateGasSpilled: bigint` to `BinaryFrame`, initialized to `0n` in the constructor.

**Charge and credit** (private functions in `binaryCalls.ts`, used only when `fork.hasEip8037`):

After a successful `SSTORE` `put`, if `original === 0n`:

- `amount = BigInt(fork.stateBytesPerStorageSet) * evm.stateGasAccountant.costPerStateByte(env.block.header.gasLimit)`.
- `current === 0n && value !== 0n`: charge. Draw `evm.stateGasReservoir` first. Any remainder spills into `gasLeft`. If `gasLeft` cannot cover the spill, set `gasLeft = 0`, return `HALT_OUT_OF_GAS`, and do **not** add the spill onto `stateGasSpilled` and do **not** add `amount` onto `executionStateGasUsed`. The reservoir reduction before that failure matches `Interpreter.chargeStateGas` (`useGas` throws before those two updates). `runCall` restores the reservoir from its frame snapshot when the message reverts.
- When the spill fits: subtract it from `gasLeft`, add it to `stateGasSpilled`, add `amount` to `evm.executionStateGasUsed`, and add `amount` to `evm.createdAccountStateGas` under `bytesToHex(addressBytes)` (sum with the previous entry).
- `current !== 0n && value === 0n`: credit. `fromGasLeft = min(amount, stateGasSpilled)`, add `fromGasLeft` to `gasLeft`, subtract it from `stateGasSpilled`, add the rest to `stateGasReservoir`, subtract `amount` from `executionStateGasUsed`, and subtract `amount` from the same `createdAccountStateGas` entry (floor at `0n`).
- Every other `(original, current, value)` triple: no state-gas edit.

This runs for both the 2200 and the 8038 SSTORE bodies. Amsterdam has both EIPs. A Prague common has neither flag.

**Sync with the classic delegate** in `delegateClassicStep`:

- Before `runStep`: `rs.stateGasSpilled = this.stateGasSpilled` (and keep the existing `gasLeft` / `gasRefund` copies).
- In the `finally`: `this.stateGasSpilled = rs.stateGasSpilled`.

`snapshot()` writes that field into `runState.stateGasSpilled` instead of `0n`. `EVM.runInterpreter` already copies `interpreterRes.runState.stateGasSpilled` onto the exec result. Do not change `evm.ts` spill arithmetic.

A binary `SSTORE` that spills, followed by a delegated `CALL`, must see the spill already on the classic `RunState` so `creditStateGasRefund` / `repayStateGasSpillFromReservoir` inside that `CALL` use the right LIFO balance. Item J locks this with one differential case.

### G. Remove the Amsterdam fallback — `packages/evm/src/evm.ts`, `packages/evm/src/types.ts`

In `useBinaryInterpreter`, delete the `fork.hasAmsterdamExecutionEips` check. Leave the other guards: `binary !== true`, `step` listeners, `DEBUG`, profiler, custom opcodes, `gasLimit` / `gasRefund` above `BINARY_MAX_GAS`, `fork.chargeCodeAccesses`.

Rewrite the `EVMOpts.binary` comment so it no longer says Amsterdam or Hegota execution EIPs force the classic interpreter. The remaining fallback list is the one in the paragraph above. Update the class comment on `BinaryInterpreter` from "Frontier through Osaka" to "Frontier through Hegota".

Flip `packages/evm/test/binary/binaryFallback.spec.ts` test `Amsterdam common`: a `STOP` on `Hardfork.Amsterdam` must take the binary engine (`runState.interpreter` undefined), same assertion as `binary engine runs when no fallback applies`. Add the same assertion for `Hardfork.Hegota`. Keep the step-listener, profiler, custom-opcode, huge-gas, and EIP-7864 cases on the classic interpreter.

### H. `createVM({ binary: true })` — `packages/vm/src/types.ts`, `packages/vm/src/constructors.ts`

Add `binary?: boolean` on `VMOpts`, documented as forwarded to the nested EVM. Default `false`.

In `createVM`, when `opts.evm` is undefined, build the nested EVM as today and then apply binary **after** the `evmOpts` spread:

- `opts.binary === true` or `opts.binary === false` wins over `evmOpts.binary`.
- Otherwise use `evmOpts.binary`.
- Otherwise use `globalThis.process?.env?.BINARY_EVM === '1'`.

An explicit `false` must win over the environment variable, so one test can still force classic. A passed-in `opts.evm` is used as-is: do not throw, and do not rewrite that EVM's `binary` flag. `VM.shallowCopy` already spreads `evm._optsCached` into the next `createEVM`, which includes `binary`. Do not add a second flag on the `VM` class. Do not change `runTx` or `runBlock`.

JSDoc: one line that `BINARY_EVM=1` is the test-process switch for `npm run test:API` and the consensus CLI. Callers should pass `binary`.

### I. Consensus runner `--binary` — `packages/vm/test/consensus/`

1. `cli.ts`: add `--binary` to `RUNNER_KNOWN_LONG_FLAGS` and to `parseArgs` (`type: 'boolean', default: false`). Set `options.binary` true when the flag is set **or** `process.env.BINARY_EVM === '1'`. Extend `packages/vm/test/consensus/__tests__/cli.spec.ts` with one parse case. Do not treat an unknown flag as success.
2. Thread `options.binary` through `run.ts` → `runCasePool` → worker `workerData` → `runCases` → `runStateTestCase`, `runBlockchainTestCase`, and `runLegacyBlockchainTest`. Each `createVM({...})` gains `binary: options.binary === true`. Legacy already passes `evmOpts` for BLS; add top-level `binary` beside it, not inside `evmOpts`, so item H's precedence stays obvious.
3. `--profile` turns the VM profiler on, and the profiler is a binary fallback. Do not document `--binary --profile` as a binary run. The differential test must not set the profiler.
4. **Always-on differential, no fixture download.** New `packages/vm/test/consensus/__tests__/binaryDifferential.spec.ts` (Vitest `assert`, not `expect`, except you may leave the existing cli spec on `expect`):
   - Load the checked-in sample under `test/consensus/sample/fixtures` the way `smoke.spec.ts` finds it. Run that Osaka state case twice, `createVM({ common })` and `createVM({ common, binary: true })`, the same pre-state. Assert equal `stateRoot`. Assert `binaryVm.evm.binary === true`.
   - One hand-built `runTx` on `Hardfork.Amsterdam` (a contract `SSTORE` plus a value call is enough) through classic and binary VMs. Assert equal `gasUsed`, receipt logs, and `blockAccessListHash` when the helper that produces it is already on the receipt or block result. If the tx result does not expose the hash, compare `evm.blockLevelAccessList` RLP bytes after `runTx` instead. Assert the binary run's call frame was not the classic interpreter (a `STOP` or the SSTORE program's `runState.interpreter` is undefined). If `evm.DEBUG` is true, fail with a message that `DEBUG=ethjs` forces the classic fallback — do not skip into a green classic run.
5. **Cached forks only.** If `select.ts`'s cache already has `Prague`, `Osaka`, or `Amsterdam`, run `npm run test:consensus -- --source tests --fork <Fork> --binary --skip-fetch` for each present fork. Zero failures. If a fork is absent, do not fetch it. Write which forks ran in §3.
6. One short paragraph in `packages/vm/DEVELOPER.md` under the consensus runner: `--binary` / `BINARY_EVM=1` runs that invocation on `BinaryInterpreter`, and it does not change the default CI job. No package README edits (those are `WP-06`).

`npm run test:consensus:smoke` is the Vitest suite in `test/consensus/__tests__/`, not the fixture matrix. Run it once plainly and once with `BINARY_EVM=1`. Unset `DEBUG` for the binary run.

### J. Tests that prove the engine, not the fallback

New `packages/evm/test/binary/amsterdamParity.spec.ts`. Each case builds two EVMs through the existing `enginePair` helper (or the same `common.copy()` pair), runs the same code, and asserts equal `exceptionError?.error`, `executionGasUsed`, `gas`, and return bytes. On the success cases, also assert `binary.runState?.interpreter` is undefined. Cover:

- `DUPN` / `SWAPN` / `EXCHANGE` happy path (depth 17 and one deeper pair), invalid immediate, stack underflow, `DUPN` stack overflow. Gas and the returned word match classic.
- Cold and warm `BALANCE`, `EXTCODESIZE`, `EXTCODECOPY`, `EXTCODEHASH`, `SLOAD` on an Amsterdam common. The code-reading surcharge is visible as a gas delta on `EXTCODESIZE` / `EXTCODECOPY` only.
- `SSTORE` first write, second write, restore-to-original, clear, and no-op, against classic gas and `gasRefund`.
- EIP-8037: reservoir `0n`, one new slot, `stateGasSpilled` and `executionGasUsed` match classic; a later clear credits the spill; `createdAccountStateGas` for `bytesToHex(address)` matches classic.
- EIP-7928: `SLOAD` records a storage read; a real `SSTORE` records a write and not a leftover read; a no-op `SSTORE` records a read. Compare RLP (or the list's JSON) to the classic EVM's list.
- EIP-7708: a value-bearing `CALL` log list matches classic, parent frame is binary.
- EIP-8246: `SELFDESTRUCT` log list matches classic, parent frame is binary.
- Each of 7708, 7928, 8024, 8037, 8038, 8246 turned on **alone** via `common.setEIPs([...])` still takes the binary engine (a `STOP` is enough). This is the "0 fallback bypasses" gate.

`packages/evm/test/binary/binaryDifferential.spec.ts` stays the Prague/Osaka regression. Do not weaken it.

New `packages/vm/test/api/binaryOption.spec.ts`:

- `createVM()` → `evm.binary === false`.
- `createVM({ binary: true })` → true.
- `createVM({ evmOpts: { binary: true } })` → true.
- `createVM({ binary: false, evmOpts: { binary: true } })` → false.
- `(await vm.shallowCopy()).evm.binary === true` when the source was constructed with `binary: true`.
- With `BINARY_EVM=1` and no `binary` field, `createVM()` is true. Restore `process.env.BINARY_EVM` in a `finally`. With `binary: false` and the variable set, the result is false.

Run `npm run test:API` in `packages/vm` with the variable unset, then again with `BINARY_EVM=1` and `DEBUG` unset. Both must be green. A coverage run that sets `DEBUG=ethjs` is not this gate.

### K. Finish gate

1. `packages/evm`: `npm run test` (or the package's API/test script the other binary specs use), `npm run tsc`.
2. `packages/vm`: `npm run test:API`, `BINARY_EVM=1 npm run test:API`, `npm run test:consensus:smoke`, `BINARY_EVM=1 npm run test:consensus:smoke`, `npm run tsc`.
3. From the repo root, after the code edits: `npm run lint:diff` and `npm run spellcheck` (or the `:md` / `:ts` scripts for the files touched). Fix by rewording. Do not add dictionary words for this WP.
4. Benchmarks, Node 22 when `~/.nvm/versions/node/v22.24.0` exists, otherwise the Node you actually ran, named in the table note. Do not invent a v22 number from a newer Node. Command shape is the one already in `BINARY-EVM-PROGRESS.md` §5, pointed at `packages/vm/benchmarks/binary-vm.local.bench.ts`. Add two benches next to the classic ones: `createVM({ common, stateManager, binary: true })` for flat and for Merkle, same block, same `setHardfork: false`. Do not add a `runBlock` bench under `packages/evm`. Write the binary ops/s into §5's `runBlock` rows (the WP-03 / WP-04 columns stay as they are).
5. `CHANGELOG.md` in `packages/evm` and `packages/vm`: one Unreleased bullet each. EVM: Amsterdam and Hegota execution on `binary: true`. VM: `createVM({ binary: true })`.
6. Fill §3 of this file. Set this WP and the progress matrix to `DONE` only after the gates above are green. Leave `WP-06` `SCOPED`.
7. Public API snapshot: run `node --import tsx/esm --test scripts/public-api-snapshot.spec.mjs` if a touched package exports a new name. Adding an optional field on `VMOpts` should not change the snapshot. If it does, the field was exported wrong — fix the export, do not refresh the snapshot to hide a new root export.
8. When this later becomes a pull request, the diff can change an execution-spec result, so the PR needs the existing label `test: consensus`. Do not add that label in this WP unless you are opening the PR.

---

## 3. Implementation Notes & Deviations (Implementer — Composer 2.5)

- **Gates:** `packages/evm` full Node suite, `packages/vm` `npm run test:API` and `BINARY_EVM=1 npm run test:API`, `npm run test:consensus:smoke` (plain and `BINARY_EVM=1`), `npm run tsc`, `npm run lint:diff`, `npm run spellcheck`, and `public-api-snapshot.spec.mjs` — all green on 2026-12-15.
- **EST fork matrix (Coordinator verified, local `tests@v21.0.1` cache, `--binary --skip-fetch`):**
  - `Prague`: **30,824 / 30,824 passed · 0 failed** (206.1 s)
  - `Osaka`: **32,258 / 32,258 passed · 0 failed** (138.9 s)
  - `Amsterdam`: **43,337 / 43,337 passed · 0 failed** (191.9 s)
  - **Total:** **106,419 / 106,419 official EST cases passed · 0 failed**.
- **Benchmarks (Node v22.24.0, idle side-by-side):** `runBlock` 20-tx — **273 ops/s** binary flat (vs 195 ops/s classic / 100 ops/s WP-01 baseline = **2.73×**), **52.8 ops/s** binary merkle (vs 50.2 ops/s classic = **1.05×**; MPT hashing + pure-JS crypto dominate until `WP-06` WASM pairing).
- **Coordinator Review Fixes:** Reverted unintended edit to `stack_overflow.json` (`security.mdc` S1), synced `eip8037BurnLeftoverAfterCreateHaltOntoAlive` in `BinaryInterpreter.run()`, hardened `applySstoreStateGas8037` (`BigInt` comparison + zero guard) and `trySyncLeaf` `SSTORE` pop order, fixed broken/missing tests in `amsterdamParity.spec.ts` (EIP-8024/8038/8037/7928/7708/8246), and upgraded `binaryDifferential.spec.ts` to run real `runTx` (Osaka sample) and `runBlock` (Amsterdam BAL + receipts + stateRoot).
- **Deviations:** None from §2 plan; `runTx` account-load shortcut remains out of scope per item A.4.
