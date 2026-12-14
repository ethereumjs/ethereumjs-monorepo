# WP-03: `BinaryInterpreter` Core Loop (Frontier → Osaka) & Opt-In `createEVM({ binary: true })` Wiring

- **Status:** `SCOPED` *(promotes to `READY_FOR_PLANNING` after `WP-02` is `DONE`)*
- **Dependencies:** `WP-02` (`DONE`)
- **Packages Touched:** `@ethereumjs/evm`
- **Coordinator:** Gemini 4 Neon
- **Planner:** Grok 4.7 *(pending WP-02)*
- **Implementer:** Composer 2.5 *(pending plan)*

---

## 1. Holistic Scope & Architectural Requirements

### Goal
Implement the synchronous `BinaryInterpreter` execution engine covering **Frontier through Osaka** (all active mainnet hardforks) and wire it into `@ethereumjs/evm` behind the opt-in `createEVM({ binary: true })` flag with transparent automatic fallback to the classic `Interpreter` for tracing, debugging, custom opcodes, and Verkle/unimplemented-fork paths.

This is the **first major speedup milestone**: target **≥10×–20× speedup** on compute, memory, and pure-bytecode workloads while passing 100% of `packages/evm` tests in binary mode.

### Architectural Boundaries & Invariants
- **Classic EVM remains default and untouched:** `binary` defaults to `false`; classic `Interpreter`, `Stack`, `Memory`, and `opcodes/*` are not modified.
- **No per-opcode `Promise` / `await` on synchronous instructions:** All ~115 pure CPU/stack/memory/env/jump/log/return opcodes execute inside one flat synchronous `while (pc < codeLen)` `switch (op)` loop!
- **Async boundary isolation:** Only the ~14 genuinely external/nested instructions (`BALANCE`, `EXTCODESIZE`, `EXTCODECOPY`, `EXTCODEHASH`, `BLOCKHASH`, `SLOAD`, `SSTORE`, `CREATE`, `CREATE2`, `CALL`, `CALLCODE`, `DELEGATECALL`, `STATICCALL`, `SELFDESTRUCT`) `await` async helpers.
- **Exact Yellow Paper & EIP gas ordering:** Dynamic gas, memory expansion, static-mode checks (`STATIC_STATE_CHANGE`), stack underflow/overflow, and invalid-opcode errors must fire in the exact same order and produce the exact same `EVMError` types and remaining gas as classic `Interpreter`.

---

### Track A — `BinaryInterpreter` Core (`packages/evm/src/binary/binaryInterpreter.ts`)

1. **Hot Loop Architecture:**
   - Single `async run(code, opts)` entry point containing a synchronous `while (pc < codeLen)` loop with local primitive variables (`let pc`, `let gasLeft: number`, `const code`, `const baseGas = fork.opcodeBaseGas`, `const stack`, `const mem`, `const validJumps`).
   - On every iteration:
     1. `const op = code[pc]`
     2. `const fee = baseGas[op]` — if `fee < 0`, charge/halt with `INVALID_OPCODE` (matching classic's `opInfo.isInvalid` check before `useGas` — verify exact `INVALID` gas consumption!).
     3. Subtract `fee` from `gasLeft`; if `gasLeft < 0`, set `gasLeft = 0` and exit with `OUT_OF_GAS` (no exception throw needed inside the hot loop — return directly or break to halt handler, avoiding V8 stack-trace capture overhead on `STOP` / `RETURN` / `REVERT` / `OOG`!).
     4. Advance `pc++` and dispatch via giant `switch (op)`.
   - **Critical V8 optimization:** Classic `Interpreter` throws `new EVMError(STOP)` on **every single `STOP` and `RETURN`** (capturing a full JS stack trace!). `BinaryInterpreter` must handle `STOP`, `RETURN`, and `REVERT` via normal loop `break` / `return` with **zero `Error` instantiation** on normal halts!
2. **Full Opcode Coverage (Frontier → Osaka):**
   - **Arithmetic (`0x00`–`0x0b`):** `STOP`, `ADD`, `MUL`, `SUB`, `DIV`, `SDIV`, `MOD`, `SMOD`, `ADDMOD`, `MULMOD`, `EXP` (inline dynamic byte-length gas without `.toString(2)`!), `SIGNEXTEND`.
   - **Comparison & Bitwise (`0x10`–`0x1e`):** `LT`, `GT`, `SLT`, `SGT`, `EQ`, `ISZERO`, `AND`, `OR`, `XOR`, `NOT`, `BYTE`, `SHL`, `SHR`, `SAR`, `CLZ` (EIP-7939 Osaka).
   - **Crypto (`0x20`):** `KECCAK256` (inline dynamic memory + word gas; uses `common.customCrypto.keccak256 ?? keccak_256` directly on zero-copy memory view `mem.readSliceView(offset, length)`!).
   - **Environment (`0x30`–`0x3f`):** `ADDRESS`, `BALANCE`, `ORIGIN`, `CALLER`, `CALLVALUE`, `CALLDATALOAD`, `CALLDATASIZE`, `CALLDATACOPY`, `CODESIZE`, `CODECOPY`, `GASPRICE`, `EXTCODESIZE`, `EXTCODECOPY`, `RETURNDATASIZE`, `RETURNDATACOPY`, `EXTCODEHASH`. *(Cache frame-invariant `ADDRESS`, `ORIGIN`, `CALLER`, `COINBASE`, `PREVRANDAO` as pre-decoded stack words once per frame instead of re-running `bytesToBigInt` on every opcode!)*
   - **Block (`0x40`–`0x4a`):** `BLOCKHASH`, `COINBASE` (Clique signer aware), `TIMESTAMP`, `NUMBER`, `DIFFICULTY`/`PREVRANDAO` (EIP-4399), `GASLIMIT`, `CHAINID`, `SELFBALANCE`, `BASEFEE` (EIP-3198), `BLOBHASH` (EIP-4844), `BLOBBASEFEE` (EIP-7516), `SLOTNUM` (EIP-7843).
   - **Stack, Memory, Storage & Flow (`0x50`–`0x5f`):** `POP`, `MLOAD`, `MSTORE`, `MSTORE8`, `SLOAD`, `SSTORE` (all hardfork gas schedules: Frontier, EIP-1283, EIP-2200, EIP-2929, EIP-3529), `JUMP`, `JUMPI`, `PC`, `MSIZE`, `GAS`, `JUMPDEST`, `TLOAD`, `TSTORE` (EIP-1153), `MCOPY` (EIP-5656), `PUSH0` (EIP-3855).
   - **`PUSH1`–`PUSH32` (`0x60`–`0x7f`), `DUP1`–`DUP16` (`0x80`–`0x8f`), `SWAP1`–`SWAP16` (`0x90`–`0x9f`):** Handled directly against `BytecodeAnalysis` pre-decoded immediates and `BinaryStack` (specialized fast paths for `PUSH1`–`PUSH4`, general path for `PUSH5`–`PUSH32`).
   - **Logs (`0xa0`–`0xa4`):** `LOG0`–`LOG4` (static-mode guard, inline memory + topic + data gas, direct 32-byte topic extraction, `evm.emitLog` only when listeners exist).
   - **System (`0xf0`–`0xff`):** `CREATE`, `CALL`, `CALLCODE`, `RETURN`, `DELEGATECALL`, `CREATE2`, `STATICCALL`, `REVERT`, `INVALID`, `SELFDESTRUCT` (EIP-6780 same-tx creation rules, EIP-2929 warm/cold, EIP-150 63/64 rule, EIP-3860 initcode limit & word gas, EIP-7702 delegation resolution gas & warming!).
3. **Synchronous `runState` Compatibility:**
   - Produce an `ExecResult` matching classic `EVM.runInterpreter` (`executionGasUsed`, `gas`, `gasRefund`, `returnValue`, `logs`, `selfdestruct`, `createdAddresses`, `exceptionError`).
   - Populate `execResult.runState` lazily or with a lightweight compatible snapshot when callers inspect `result.execResult.runState` (audit existing `packages/evm/test/` usages of `execResult.runState` during planning!).

---

### Track B — Opt-In API & Transparent Fallback (`packages/evm/src/types.ts`, `evm.ts`, `constructors.ts`)

1. Add `binary?: boolean` (default `false`) to `EVMOpts` with clear TypeDoc JSDoc explaining the opt-in fast path and automatic fallback behavior.
2. In `EVM` constructor:
   - Store `public readonly binary: boolean = opts.binary === true`.
   - When `this.binary` is enabled, initialize compiled `ForkConfig` (subscribing to `common.on('hardforkChanged', ...)` to recompile automatically), `BytecodeAnalysisCache`, and `BinaryJournal` / `BinaryTransientStorage` (or cleanly wrap/swap journal & transient storage when `binary: true`).
3. In `EVM.runInterpreter(...)`:
   - Route to `BinaryInterpreter` when `this.binary === true` **and** none of the fallback conditions hold:
     - `this.events.listenerCount('step') > 0`
     - `this.DEBUG === true`
     - `this._optsCached.profiler?.enabled === true`
     - `this._customOpcodes !== undefined && this._customOpcodes.length > 0`
     - `message.gasLimit > BigInt(Number.MAX_SAFE_INTEGER)`
     - `fork.hasVerkleOrBinaryTree` (EIP-6800 / EIP-7864 `chargeCodeAccesses`)
     - *(Temporary until `WP-05`)* Amsterdam/Hegota execution EIPs active (`7708`, `7928`, `8024`, `8037`, `8038`, `8246`).
   - Otherwise delegate seamlessly to classic `Interpreter`!

---

### Track C — Differential Verification & Benchmark Milestone 1

1. **Differential EVM Test Suite (`packages/evm/test/binary/binaryDifferential.spec.ts`):**
   - Run a broad matrix of EVM opcodes, hardforks (Frontier → Osaka), error paths (`OOG`, `STACK_OVERFLOW`, `STACK_UNDERFLOW`, `INVALID_JUMP`, `INVALID_OPCODE`, `STATIC_STATE_CHANGE`, `REVERT`, `INITCODE_SIZE_VIOLATION`, `CREATE_COLLISION`), EIP-7702 delegations, EIP-1153 transient storage, EIP-5656 `MCOPY`, EIP-7939 `CLZ`, and nested `CALL`/`CREATE`/`SELFDESTRUCT` trees through **both** `createEVM({ binary: false })` and `createEVM({ binary: true })`, asserting identical `executionGasUsed`, `gasRefund`, `returnValue`, `logs`, `exceptionError?.error`, and post-state.
2. **Existing `packages/evm` Test Suite in Binary Mode:**
   - Run existing `packages/evm/test/` suites against `binary: true` (e.g. via a test helper or dedicated spec running the core opcode/call/precompile/hardfork suites) to surface any subtle divergences immediately.
3. **Benchmark Milestone 1:**
   - Run `packages/evm/benchmarks/binary-evm.local.bench.ts` comparing classic vs `binary: true` and update [`../BINARY-EVM-PROGRESS.md`](../BINARY-EVM-PROGRESS.md) §5.
   - **Go/No-Go Target:** ≥10× speedup on pure compute & memory loops before moving to `WP-04`.

---

### Acceptance Criteria & Quality Gates
1. `packages/evm` classic tests pass 100% with zero regressions.
2. Differential tests + binary-mode EVM suite pass 100%.
3. Fallback tests prove `step` listeners, `DEBUG`, `profiler`, `customOpcodes`, and `gasLimit > MAX_SAFE_INTEGER` transparently fall back to classic `Interpreter`.
4. `npm run tsc`, `npm run lint:diff`, and `npm run spellcheck` pass with zero errors.
5. Benchmark Milestone 1 recorded in `BINARY-EVM-PROGRESS.md`.

---

## 2. Concrete Implementation Plan (Planner — Grok 4.7)

*(To be filled by Grok 4.7 once `WP-02` is `DONE` and `WP-03` is promoted to `READY_FOR_PLANNING`.)*

---

## 3. Implementation Notes & Deviations (Implementer — Composer 2.5)

*(To be filled by Composer 2.5 upon completing `WP-03`.)*
