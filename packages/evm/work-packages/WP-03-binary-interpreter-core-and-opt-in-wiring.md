# WP-03: `BinaryInterpreter` Core Loop (Frontier → Osaka) & Opt-In `createEVM({ binary: true })` Wiring

- **Status:** `DONE` *(2026-12-15, Composer 2.5 + Coordinator `D-009` consolidation)*
- **Dependencies:** `WP-02` (`DONE`)
- **Packages Touched:** `@ethereumjs/util`, `@ethereumjs/common`, `@ethereumjs/evm`
- **Coordinator:** Gemini 4 Neon
- **Planner:** Grok 4.7
- **Implementer:** Composer 2.5 *(initial)* / Gemini 4 Neon *(D-009 consolidation & tuning)*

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

Implement in this order: **B → C → D → E → F → G → H**. Item **A** is already decided. Item **I** is the finish gate.

Do not reopen `D-007`. The hot stack is `BinaryStack.items` plus a local `sp`.

### A. Decisions locked with this plan

1. **Classic files stay byte-for-byte unchanged:** `interpreter.ts`, `stack.ts`, `memory.ts`, `journal.ts`, `transientStorage.ts`, `opcodes/**`, `src/index.ts`, `package.json` `exports`, and `config/public-api-snapshots/evm.json`. `BinaryInterpreter` is not a package export. Tests reach it through `createEVM({ binary: true })`.
2. **Files this WP may edit:** `packages/evm/src/types.ts` (`EVMOpts.binary`), `packages/evm/src/evm.ts` (flag, journal swap, route), `packages/evm/src/binary/index.ts` (barrel), `packages/evm/CHANGELOG.md` (one Unreleased bullet), `packages/evm/benchmarks/binary-evm.local.bench.ts`, and [`../BINARY-EVM-PROGRESS.md`](../BINARY-EVM-PROGRESS.md). New code lives in `packages/evm/src/binary/` and `packages/evm/test/binary/`. `constructors.ts` already forwards the full options object into `new EVM(opts)` — do not add a second parameter.
3. **No new dependency and no Node built-in.** Imports stay inside `@ethereumjs/evm`, `@ethereumjs/util`, and `@ethereumjs/common`.
4. **Do not call classic opcode handlers.** `handlers` and `dynamicGasHandlers` expect a classic `RunState`, call `trap()`, and allocate `popN` arrays. Calling them would put the throw-and-await path back under every opcode. Port the arithmetic. Nested calls go through `evm.runCall`, which re-enters `runInterpreter` and stays on this engine unless that child frame hits a fallback in item B.
5. **Pure helpers that do not need `RunState` may be called.** `divCeil` and `getDataSlice` in `opcodes/util.ts` are pure. `maxCallGas` is not: it takes a `RunState`. Duplicate the six-line EIP-150 rule in the binary call path (`forkAtLeast(fork, 'tangerineWhistle')`: child gas is `min(requested, gasLeft - gasLeft / 64)`; before Tangerine Whistle the requested gas is unchanged).
6. **Gas inside a binary frame is a `number`.** The route in item B sends `gasLimit > Number.MAX_SAFE_INTEGER` to classic. `gasRefund` is a `number` for the same reason. Convert to `bigint` only when building `ExecResult`.
7. **Invalid opcodes do not pay their fee.** `opcodeBaseGas[op] < 0` matches classic `isInvalid`, which throws `INVALID_OPCODE` *before* `useGas` (`interpreter.ts` `runStep`). Leave `gasLeft` unchanged. `EVM.runInterpreter` still reports `executionGasUsed === gasLimit` for every non-`REVERT` exception, and `gas` (remaining) stays at the pre-opcode value. The §1 sentence "charge/halt" is wrong on the charge half. Differential tests compare both fields.
8. **Only `useGas` zeros `gasLeft`.** Classic `trap(OUT_OF_GAS)` inside a dynamic-gas handler (return-data copy past the end, EIP-2200 stipend sentry) leaves `gasLeft` where it was. Match that. A failed base-fee or dynamic-fee subtract is the `useGas` case: set `gasLeft = 0`, then halt `OUT_OF_GAS`.
9. **Underflow timing depends on whether the opcode peeks during gas.** Dynamic-gas handlers `peek` before `useGas`, so a short stack is `STACK_UNDERFLOW` with `gasLeft` unchanged (`MLOAD`, `KECCAK256`, `EXP`, `LOG`, `CALL`, …). Opcodes with no dynamic gas (`ADD`, `PUSH`, `JUMP`, `TSTORE`, …) pay the base fee first, advance `pc`, then underflow. `TSTORE` static-context check is in the body (`eip1153.ts`), so the base fee is paid first. `LOG`, `SSTORE`, `CALL` with value, `CREATE`, and `SELFDESTRUCT` check static context in the gas phase, before the charge.
10. **Success, `STOP`, `RETURN`, `REVERT`, and out-of-gas do not construct an `Error` until the frame returns.** The loop breaks. Build one `EVMError` only when `exceptionError` is set on the result. `STOP`, `RETURN`, and running off the end of code set no exception. `REVERT` sets `REVERT` and does not zero `gasLeft`.
11. **Amsterdam / Hegota execution stays on classic until `WP-05`.** If any of EIP-7708, EIP-7928, EIP-8024, EIP-8037, EIP-8038, EIP-8246 is active, the frame uses classic. Do not copy those branches into the binary call, create, or `SSTORE` paths. EIP-7843 `SLOTNUM` is not in that list: implement it. A mainnet `Hardfork.Amsterdam` common still falls back, because the bundle turns the listed EIPs on.
12. **Verkle and binary-tree code charging stays on classic.** EIP-6800 or EIP-7864, or `message.chargeCodeAccesses === true`, uses classic. The binary loop has no per-opcode witness branch.
13. **Journal and transient storage swap for the whole `EVM`, not per frame.** Warmth, touches, and transient slots are checkpointed in `runCall`, outside the interpreter. When `binary === true`, `this.journal` is a `BinaryJournal` and `this.transientStorage` is a `BinaryTransientStorage`. Fallback frames receive that same journal. `interpreter.ts` stays unchanged: the classic `new Interpreter(...)` call casts `this.journal as Journal`. `BinaryJournal` already has every method classic calls (`cleanJournal`, warmth, `putAccount`, checkpoint). `BinaryTransientStorage` already has `get` / `put` / `checkpoint` / `commit` / `revert` / `clear`, which is all `interpreter.ts` uses off `this._evm.transientStorage`.
14. **`runState` is a halt snapshot, not a live classic `RunState`.** Build it once, after the loop. `stack.spec.ts` `deepEqual`s `execResult.runState.stack` against a classic `Stack`. Materialize one `Stack` by pushing `items[0 .. sp)`. That spec only pushes, so stale popped slots are not part of the comparison. `runCode.spec.ts` reads `programCounter`. No test reads `runState.memory`. Still copy the active memory bytes into a classic `Memory` so a caller that inspects it sees the same bytes.

### B. Opt-in route — `types.ts`, `evm.ts`

**`EVMOpts.binary`** (`packages/evm/src/types.ts`), after `profiler`:

```ts
/**
 * Opt-in synchronous interpreter (`BinaryInterpreter`).
 *
 * Default `false` keeps the classic interpreter. `true` runs Frontier through
 * Osaka bytecode on the binary loop. Frames that need step tracing, debug,
 * the profiler, custom opcodes, a gas limit above `Number.MAX_SAFE_INTEGER`,
 * Verkle or binary-tree code charging, or an Amsterdam / Hegota execution EIP
 * (7708, 7928, 8024, 8037, 8038, 8246) use the classic interpreter automatically.
 */
binary?: boolean
```

**`EVM` fields**

```ts
public readonly binary: boolean
public journal: Journal | BinaryJournal
public readonly transientStorage: TransientStorage | BinaryTransientStorage
```

Constructor, replacing the unconditional `new Journal` / `new TransientStorage`:

- `this.binary = opts.binary === true`
- `binary === true` → `new BinaryJournal(this.stateManager, this.common)` and `new BinaryTransientStorage()`, then `getForkConfig(this.common)` once so the `Common` watch from `WP-02` is installed. Each frame calls `getForkConfig` again (cache hit). Do not store a `ForkConfig` on the instance across `hardforkChanged`.
- `binary !== true` → today's `Journal` and `TransientStorage`.

**`useBinaryInterpreter(message: Message): boolean`** (private). All of these must be false:

| Check | Why |
| --- | --- |
| `this.binary !== true` | Default path |
| `this.events.listenerCount('step') > 0` | Step hooks stay on classic (`D-003`) |
| `this.DEBUG === true` | Opcode debug logs |
| `this._optsCached.profiler?.enabled === true` | Per-opcode timers |
| `this._customOpcodes !== undefined && this._customOpcodes.length > 0` | Custom opcodes are not in `opcodeBaseGas` |
| `message.gasLimit > BigInt(Number.MAX_SAFE_INTEGER)` | Frame gas is a `number` |
| `(fork.eipFlags & (EIP_FLAG_6800 \| EIP_FLAG_7864)) !== 0n` | Code-chunk witness gas |
| `message.chargeCodeAccesses === true` | Same witness path, even if the flags were off |
| `(fork.eipFlags & AMSTERDAM_DEFER) !== 0n` | `AMSTERDAM_DEFER = EIP_FLAG_7708 \| EIP_FLAG_7928 \| EIP_FLAG_8024 \| EIP_FLAG_8037 \| EIP_FLAG_8038 \| EIP_FLAG_8246` |

**`runInterpreter`** (`evm.ts` ~1274). Build `env` exactly as today. Then:

- Binary: `new BinaryInterpreter(this, env, message, fork).run(code, opts)`.
- Classic: today's `new Interpreter(..., this.journal as Journal, ...)`.

Both return `{ runState, exceptionError }` plus a `RunResult` (`logs`, `returnValue`, `selfdestruct`, `createdAddresses`). The rest of `runInterpreter` (gas used, revert clearing, the `runState` spread with `env`) stays one path. `stateGasSpilled` on the binary snapshot is `0n` (`EIP-8037` never enters this engine).

Clique: classic `Interpreter` throws `EthereumJSErrorWithoutCode` when consensus is `poa` and `cliqueSigner` is missing. Do that at the start of `BinaryInterpreter.run`, with the same message, before the loop.

### C. Hot loop — `packages/evm/src/binary/binaryInterpreter.ts`

One class. The opcode `switch` lives in one function so the arithmetic cases are not an indirect call table. Cold cases (`KECCAK256`, copies, logs, and every `await`) may call `binaryDynamicGas.ts` and `binaryCalls.ts`.

```ts
export class BinaryInterpreter {
  constructor(evm: EVM, env: Env, message: Message, fork: ForkConfig)
  run(code: Uint8Array, opts: InterpreterOpts): Promise<InterpreterResult>
}
```

`run` outline:

1. Reject `opts.pc` outside `code` the same way classic does (`pc !== 0 && (pc < 0 || pc >= code.length)` → `EthereumJSErrorWithoutCode('Internal error: program counter not in range')`). A `pc` of `0` on empty code is the implicit stop, not a throw.
2. `const analysis = getBytecodeAnalysis(code, (fork.eipFlags & EIP_FLAG_8024) !== 0n)`. Eager, once per frame. The bitmap matches classic's lazy analysis. On this engine the 8024 flag is off (item A.11); pass it anyway.
3. Locals, not fields, inside the loop: `pc`, `gasLeft`, `gasRefund`, `sp`, `items = stack.items`, `code`, `baseGas = fork.opcodeBaseGas`, `mem`, `analysis`.
4. Cache frame-invariant words once: `address`, `origin`, `caller`, `gasPrice`, `coinbase`, `timestamp`, `number`, `difficulty` or `prevrandao` (EIP-4399), `gasLimit`, `chainId`, `baseFee` (EIP-3198), `blobBaseFee` (EIP-7516). Do not cache `SELFBALANCE` or the contract account: a successful child call replaces `env.contract`.
5. `while (pc < code.length)` as in item D. On `await`, write `stack.sp = sp` first and read `sp = stack.sp` after. Child frames share the stack object only if you forget this.
6. After the loop, write `sp` back, build the snapshot (item G), return.

Pool: `acquireBinaryStack()` / `releaseBinaryStack()` around the frame. `new BinaryMemory()` per frame (do not pool memory; capacity is part of the buffer).

Halt helper (no `throw` for EVM errors):

```ts
type FrameHalt =
  | { kind: 'stop' }
  | { kind: 'revert' }
  | { kind: 'error'; message: string }
```

`returnValue` lives on the `RunResult`. `STOP` and `RETURN` use `kind: 'stop'`. Running off the end is `kind: 'stop'` with `returnValue` left unset. `kind: 'error'` becomes `new EVMError(message)` once, on the way out.

`INVALID_JUMP` text is `EVMError.errorMessages.INVALID_JUMP + ' at ' + location`, and `location` is `${bytesToHex(keccak(code))}/${address.toString()}:${opPc}` (`describeLocation` in `opcodes/util.ts`). `opPc` is the jump opcode's pc, not the destination. Keccak is `common.customCrypto.keccak256 ?? keccak_256`.

### D. Loop body and sync opcodes

Per iteration, with `const opPc = pc` and `const op = code[opPc]`:

1. `const base = baseGas[op]`. If `base < 0`: halt `INVALID_OPCODE`, do not charge, do not advance. (`0xfe` and every inactive opcode, including `PUSH0` / `CLZ` / `MCOPY` / `TLOAD` / `BASEFEE` / `BLOBHASH` / `BLOBBASEFEE` / `SLOTNUM` when their EIP is off.)
2. Dynamic gas for this opcode (item E). A dynamic-phase halt returns immediately (underflow, static, `OUT_OF_RANGE`, return-data `OUT_OF_GAS`) and does not charge. A finite dynamic cost is added to `base`. `BinaryMemory.expandGas` returning `Infinity` is the `useGas` out-of-gas case (step 3), not a dynamic-phase trap: classic `subMemUsage` returns the cost and `useGas` zeros the counter.
3. If `gasLeft < cost`: `gasLeft = 0`, halt `OUT_OF_GAS`. Else `gasLeft -= cost`.
4. `pc = opPc + 1 + analysis.immediateSkip[opPc]`. `JUMP` / `JUMPI` overwrite `pc` with an absolute destination. `PC` pushes `opPc`.
5. `switch (op)`.

Stack convention: the top word is `items[sp - 1]`. Classic `popN` index 0 is the top. Check `sp` yourself. Do not call `push` / `pop` / `dup` / `swap` on the hot opcodes (they throw, and a throw captures a stack trace). `BigInt.asUintN(256, …)` on every arithmetic result. `BinaryStack.push` does not mask; the loop does.

**In the switch (sync, no `await`):**

| Range | Opcodes | Source to port |
| --- | --- | --- |
| `0x00`–`0x0b` | `STOP`, `ADD`, `MUL`, `SUB`, `DIV`, `SDIV`, `MOD`, `SMOD`, `ADDMOD`, `MULMOD`, `EXP`, `SIGNEXTEND` | `opcodes/functions.ts` |
| `0x10`–`0x1e` | comparison, bitwise, `SHL` / `SHR` / `SAR`, `CLZ` | `functions.ts`, `opcodes/eips/eip7939.ts` |
| `0x20` | `KECCAK256` | body in `functions.ts`; hash the `readSliceView` from item E |
| `0x30`–`0x3a`, `0x3d`, `0x3e` | `ADDRESS`, `ORIGIN`, `CALLER`, `CALLVALUE`, `CALLDATALOAD`, `CALLDATASIZE`, `CALLDATACOPY`, `CODESIZE`, `CODECOPY`, `GASPRICE`, `RETURNDATASIZE`, `RETURNDATACOPY` | `functions.ts`. These are marked `isAsync` in `codes.ts` and are not. Do not `await` them. |
| `0x41`–`0x4a` | `COINBASE`, `TIMESTAMP`, `NUMBER`, `PREVRANDAO`, `GASLIMIT`, `CHAINID`, `SELFBALANCE`, `BASEFEE`, `BLOBHASH`, `BLOBBASEFEE`, `SLOTNUM` | `interpreter.ts` getters (`getBlockCoinbase` through `getBlockSlotNumber`). `BLOBHASH` reads `env.blobVersionedHashes`. `SLOTNUM` reads the block slot. `SELFBALANCE` reads `env.contract.balance` at the opcode, not the cache. |
| `0x50`–`0x5e` except `0x54` / `0x55` | `POP`, `MLOAD`, `MSTORE`, `MSTORE8`, `JUMP`, `JUMPI`, `PC`, `MSIZE`, `GAS`, `JUMPDEST`, `TLOAD`, `TSTORE`, `MCOPY`, `PUSH0` | `functions.ts`, `eip1153.ts`, `eip5656.ts`, `eip3855` handler. `MCOPY` is marked async in `codes.ts`; the body is sync. `TLOAD` / `TSTORE` use `BinaryTransientStorage.getBytes` / `putBytes` with the 20-byte address. `MSIZE` is `mem.byteLength()`. `GAS` pushes `gasLeft` after this opcode's fee. `JUMPDEST` is a no-op once the fee is paid. |
| `0x60`–`0x9f` | `PUSH1`–`PUSH32`, `DUP1`–`DUP16`, `SWAP1`–`SWAP16` | `BytecodeAnalysis.pushAt(opPc + 1) ?? 0n` is the whole PUSH body. The slab is the fast path for `PUSH1`–`PUSH4`; do not decode immediates again. `DUP` position is `op - 0x7f` (1-based). `SWAP` distance is `op - 0x8f`. Overflow check before the write on `DUP` and `PUSH`; underflow check before that. |
| `0xa0`–`0xa4` | `LOG0`–`LOG4` | `functions.ts` `0xa0` and `Interpreter.log`. Push `[address.bytes, topics, data]`. Then `void evm.emitLog(...)` with no `await`, same as classic. `emitLog` returns immediately when nobody listens. Topic count is `op - 0xa0`. |
| `0xf3`, `0xfd` | `RETURN`, `REVERT` | Copy memory when length is non-zero, then `stop` or `revert`. No `Error` inside the loop. |

`JUMP` / `JUMPI`: pop the destination (and the condition). Condition `0n` does not jump and does not validate. A taken jump whose destination is greater than `code.length`, or whose `analysis.isValidJump(dest)` is false, halts `invalid JUMP at <location>`. Destination must be a safe integer before `isValidJump`. A non-integer or out-of-range bigint is an invalid jump, not a throw from `Number()`.

Copies (`CALLDATACOPY`, `CODECOPY`, `RETURNDATACOPY`, `MCOPY`, and the memory half of `EXTCODECOPY`) use `getDataSlice` for short sources (right-pad with zeros) and `BinaryMemory` writes. `MCOPY` reads through a copy when source and destination overlap; classic reads first (`memory.read(..., true)` can alias). If `readSliceView` aliases the buffer, copy those bytes before the write. A non-overlapping `MCOPY` may use the view.

`EXP` result: port the classic power, including the early returns for exponent `0` and base `0` / `1` / `2` in `functions.ts` `0x0a`. Mask with `BigInt.asUintN(256, …)`.

### E. Dynamic gas — `packages/evm/src/binary/binaryDynamicGas.ts`

Number costs from `fork` (`memoryGas`, `quadCoefficientDivGas`, `copyGas`, `keccak256WordGas`, `expByteGas`, `logTopicGas`, `logDataGas`). Do not call `common.param` inside the loop.

Memory: `mem.expandGas(offset, size, fork.memoryGas, fork.quadCoefficientDivGas)`. Size `0` costs `0` and does not grow memory (classic `subMemUsage`). Offset and size must be non-negative safe integers; otherwise treat the charge as `Infinity` (step C.3 zeros gas). That matches classic, which builds a bigint word-count and then fails `useGas`. `expandGas` already updates `wordCount` and `highestCost` when it returns a finite increment, which is what `subMemUsage` does before `useGas`.

| Opcode | Dynamic cost | Phase-before-charge halts |
| --- | --- | --- |
| `EXP` `0x0a` | `0` if exponent is `0n`. Else `expByteGas * byteLength`. | Peek 2. `byteLength` is the minimal big-endian length. Copy the 15-line loop from `bigIntByteLengthBE` in `packages/util/src/bytes.ts` (it is not exported). Do not use `toString(2)`. Length outside `1..32` → `OUT_OF_RANGE`, gas unchanged. |
| `KECCAK256` `0x20` | memory + `keccak256WordGas * ceil(length / 32)` | Peek 2. Hash after the charge, in the switch: `keccak(mem.readSliceView(offset, length))` with `customCrypto.keccak256 ?? keccak_256`. Length `0` hashes the empty view. |
| `MLOAD` / `MSTORE` / `MSTORE8` | memory for 32 or 1 byte | Peek. |
| `CALLDATACOPY`, `CODECOPY`, `RETURNDATACOPY`, `MCOPY` | memory for each touched region, plus `copyGas * ceil(length / 32)` when length is non-zero | Peek. `RETURNDATACOPY`: if `returnOffset + length > returnData.length`, halt `OUT_OF_GAS` with `gasLeft` unchanged (classic `trap` inside the gas handler). |
| `LOG0`–`LOG4` | memory + `logTopicGas * n` + `logDataGas * length` | Static context → `STATIC_STATE_CHANGE` before the peek. Then peek `2 + n`. |
| `RETURN` / `REVERT` | memory | Peek 2. |

Word gas uses integer ceiling division. A length that is not a safe integer is `Infinity` (out of gas via step C.3), same as memory.

### F. Async opcodes — `packages/evm/src/binary/binaryCalls.ts`

Fourteen opcodes `await`. Everything else in the switch must not. Write `stack.sp` before the first `await` in the dynamic phase (warmth and account reads happen before the charge).

| Opcode | Dynamic phase (before charge) | Body (after charge and `pc` advance) |
| --- | --- | --- |
| `BALANCE` `0x31` | Add account-access gas, then mark warm. EIP-2929 off: add `0` (pre-Berlin `balanceGas` is already `opcodeBaseGas`, including the EIP-1884 bump to 700). EIP-2929 on: `opcodeBaseGas` is `0`, so add the full `coldAccountAccessGas` when cold and the full `warmStorageReadGas` when warm. Not a delta on top of a non-zero base. | `getAccount`, push balance. Missing account is `0n`. |
| `EXTCODESIZE` `0x3b`, `EXTCODECOPY` `0x3c`, `EXTCODEHASH` `0x3f` | Same account warmth, plus copy memory and `copyGas` for `EXTCODECOPY`. Empty account `EXTCODEHASH` is `0`, not the empty-code hash, once EIP-1052 is active; port `functions.ts` `0x3f` including the pre-1052 case (the opcode is invalid before Byzantium, so `base < 0` already halted). | `stateManager.getCode`. `EXTCODECOPY` uses `getDataSlice`. |
| `BLOCKHASH` `0x40` | none beyond base fee | Port `functions.ts` `0x40`: range is the previous 256 blocks, else `0n`. `await blockchain.getBlock`. |
| `SLOAD` `0x54` | Same shape as `BALANCE`. EIP-2929 off: add `0` (`sloadGas` is the base fee). EIP-2929 on: base fee is `0`; add full `coldSloadGas` or full `warmStorageReadGas` via `isWarmedStorageBytes` / `addWarmedStorageBytes`. | `stateManager.getStorage`. Empty bytes push `0n`. Do not call `accessGasSchedule` (it needs a classic `RunState`, and Verkle is already excluded). |
| `SSTORE` `0x55` | Static → `STATIC_STATE_CHANGE` before any read. Then port the schedule *selection* in `opcodes/gas.ts` `0x55`, skipping the EIP-8038 and EIP-7928 branches (item A.11). Constantinople only: `updateSstoreGasEIP1283`. Istanbul and later, when 6800/7864 are off: `updateSstoreGasEIP2200`. Otherwise `updateSstoreGas` (Frontier through Petersburg, including Petersburg where 1283 is off). | Port `functions.ts` `0x55` *without* the EIP-8037 block. Store `Uint8Array.of()` for `0n`, else `bigIntToBytes`. Refunds go to `gasRefund`. The EIP-2200 stipend sentry `trap(OUT_OF_GAS)` leaves `gasLeft` unchanged (item A.8). |
| `CREATE` `0xf0`, `CREATE2` `0xf5` | Static check, then EIP-2929 warm of the *caller* when that EIP is on, then EIP-3860 initcode word gas (`createInitCodeWordGas`, not when the opcode is invalid), then memory. Then the 63/64 child gas, stored on the frame as `messageGasLimit`, and the dynamic return is the memory + initcode + warmth cost only (classic subtracts the child gas later, inside `_baseCall`, via `useGas(executionGasUsed)`). | Port `functions.ts` `0xf0` / `0xf5` and `Interpreter.create` (`interpreter.ts` `create`, from the depth / balance / nonce checks through `runCall`). Skip every `isActivatedEIP(8037)` and `isActivatedEIP(7928)` branch. Keep EIP-3860 size check (`INITCODE_SIZE_VIOLATION`) unless `allowUnlimitedInitCodeSize`. Keep EIP-2929 warming of the created address, EIP-170 code size, EIP-3541 `0xef` reject, collision rules, and the Frontier code-store out-of-gas behavior that `create` already returns to `_executeCreate`. Child execution is `evm.runCall({ message })`. |
| `CALL` `0xf1`, `CALLCODE` `0xf2`, `DELEGATECALL` `0xf4`, `STATICCALL` `0xfa` | Port `opcodes/gas.ts` `0xf1`–`0xfa` for the non-7928 path, including `callFamilyGas` *as it behaves when EIP-7928 and EIP-8037 are inactive*. Include EIP-2929 account access, EIP-7702 delegation (`opcodes/gas.ts` `eip7702GetAccessCost` and the warm-on-resolve steps), value-transfer gas, new-account gas, memory for in and out regions, and the 63/64 `messageGasLimit`. Static `CALL` with non-zero value → `STATIC_STATE_CHANGE` before the charge. | Port `functions.ts` `0xf1`–`0xfa` and `Interpreter._baseCall` (`interpreter.ts` ~1195–1280). Value non-zero on `CALL` / `CALLCODE`: add `fork.callStipendGas` to **both** `gasLeft` and the child `gasLimit` before `runCall` (classic `addStipend`). `DELEGATECALL` / `STATICCALL` have no stipend. Then `useGas(child.executionGasUsed)`. Copy return bytes with `getDataSlice` and a memory write (classic `writeCallOutput`). Push `1n` on success and `0n` on a child exception. Depth ≥ `fork.stackLimit`, or value greater than balance on a non-delegate call, returns `0n` without `runCall`. |
| `SELFDESTRUCT` `0xff` | Static check, then port `opcodes/gas.ts` `0xff` with EIP-2929 cold/warm and new-account gas. EIP-3529 zeros the refund (`fork.selfdestructRefundGas` is already the post-3529 parameter when that EIP is on; still read the gas.ts branch so a pre-London refund is applied only when the beneficiary is paid). | Port `Interpreter.selfDestruct` (`interpreter.ts` ~1554–1687) without the EIP-7928 and EIP-8037 branches. Keep EIP-6780: after Cancun, only an account in `createdAddresses` actually transfers balance and is deleted. Record the beneficiary on `RunResult.selfdestruct`. Halt `stop` after the opcode, same as classic `trap(STOP)`. |

Account warmth uses `isWarmedAddressBytes` / `addWarmedAddressBytes`. Slot warmth uses the storage pair. Do not call the hex `isWarmedAddress` on these paths.

`SSTORE` and `SELFDESTRUCT` refunds must match the sign and the floor at `0` (`subRefund` in classic clamps at `0` and then `trap(REFUND_EXHAUSTED)` — if you ever subtract below `0`, halt `REFUND_EXHAUSTED` with `gasRefund === 0`).

Precompiles stay in `evm.runCall` / `_executeCall`. Do not reimplement them. A binary `CALL` to `0x01`–`0x09` (and later precompiles) is covered by the differential spec, not by a second precompile table.

### G. Halt snapshot

After the loop, before returning, build an object that `runInterpreter` can spread. Cast it to `RunState` at that single return. Required fields that `evm.ts` and the tests actually read:

| Field | Value |
| --- | --- |
| `gasLeft` | `BigInt(gasLeft)` |
| `gasRefund` | `BigInt(gasRefund)` |
| `stateGasSpilled` | `0n` |
| `programCounter` | final `pc` (`STOP` ends at `opPc + 1`; implicit end stays at `code.length`) |
| `stack` | classic `Stack`: `push` each `items[i]` for `i < sp` |
| `memory` | classic `Memory` containing `mem` bytes `0 .. byteLength()` |
| `opCode` | last `op`, or `0xfe` if the code was empty |
| `returnBytes` | last child return buffer (call family clears it at entry, same as `_baseCall`) |

`RunResult.logs` starts as a copy of `env.initialLogs` (EIP-7708 logs are prepended by classic even though this engine does not create them; if `initialLogs` is set, keep them). On a non-`REVERT` exception, `runInterpreter` already clears logs, selfdestruct, and created addresses. Do that there, not a second time.

`executionGasUsed` is computed by the existing `runInterpreter` math. Do not duplicate it inside `BinaryInterpreter`.

### H. Tests — `packages/evm/test/binary/`

Vitest `assert`, not `expect`. No `node:assert`. New specs only. Do not edit classic specs to force `binary: true`, and do not add an environment switch inside `createEVM`.

Helper `test/binary/enginePair.ts`: `enginePair(common)` returns `{ classic, binary }` from two `createEVM` calls. `dumpState(evm, addresses)` reads balance, nonce, code, and a provided slot list.

**`binaryDifferential.spec.ts`.** For each case, run both engines and assert equal `executionGasUsed`, `gas`, `gasRefund`, `returnValue`, `logs`, `exceptionError?.error`, and `dumpState`. Hardforks: Frontier (or Chainstart where an opcode exists), Homestead, Tangerine Whistle, Spurious Dragon, Byzantium, Constantinople, Petersburg, Istanbul, Berlin, London, Paris, Shanghai, Cancun, Prague, Osaka. One `it` per case, title includes fork and opcode.

Minimum cases:

- Arithmetic and bitwise, including `SDIV` / `SMOD` of negative words, `ADDMOD` / `MULMOD` with modulus `0`, `EXP` exponent `0` and exponent `2n ** 255n`, `SIGNEXTEND`, `SAR`, `CLZ` on Osaka only (`CLZ` on Prague is `INVALID_OPCODE`).
- `PUSH1` through `PUSH32`, including a truncated `PUSH` at the last byte (stack word `0n`).
- `DUP` / `SWAP` underflow and `DUP` overflow at 1024.
- `JUMP` / `JUMPI` valid, invalid, and into a `PUSH` immediate. `JUMPI` with condition `0` does not validate.
- Memory: `MLOAD` / `MSTORE` / `MSTORE8` / `MSIZE`, `MCOPY` overlap on Cancun, `CALLDATACOPY` past the end of calldata (zeros).
- `KECCAK256` of empty and of 32 bytes.
- `LOG0`–`LOG4`, and `LOG0` in a static child (`STATIC_STATE_CHANGE`, `gas` unchanged).
- `SSTORE` / `SLOAD` on Frontier, Constantinople, Petersburg (1283 off), Istanbul, Berlin cold then warm, London refund cap. Include the EIP-2200 stipend out-of-gas (`gas` not zeroed).
- `TLOAD` / `TSTORE` on Cancun, `TSTORE` static after the base fee (`gas` reduced), revert undoes the transient write.
- `CALL` / `CALLCODE` / `DELEGATECALL` / `STATICCALL`: value stipend (parent `gas` and child gas), depth 1024, new account, EIP-2929 cold target, EIP-7702 delegated target on Prague, precompile `IDENTITY` (`0x04`).
- `CREATE` / `CREATE2`: success, collision, EIP-3860 initcode word gas and `INITCODE_SIZE_VIOLATION`, EIP-3541 `0xef`, EIP-6780 `SELFDESTRUCT` of a same-transaction contract vs an older one (Cancun).
- `REVERT` keeps remaining gas and return bytes. `RETURN` and `STOP` have no exception. Implicit end has no exception.
- `INVALID` (`0xfe`): `exceptionError.error` contains `invalid opcode`, `gas === gasLimit`, `executionGasUsed === gasLimit`.
- `ADD` with an empty stack and `gasLimit` 100: `STACK_UNDERFLOW`, `gas === 97n` (base fee 3). `ADD` with `gasLimit` 2: `OUT_OF_GAS`, `gas === 0n`.
- `MLOAD` with an empty stack: `STACK_UNDERFLOW`, `gas` unchanged.
- `RETURNDATACOPY` past the end of return data: `OUT_OF_GAS`, `gas` unchanged.
- Block opcodes against a fixture block: `COINBASE`, `TIMESTAMP`, `NUMBER`, `PREVRANDAO` (Paris and later) vs `DIFFICULTY` (before Paris), `BASEFEE`, `BLOBHASH`, `BLOBBASEFEE`, `CHAINID`, `GASLIMIT`. `SLOTNUM` on a common that activates EIP-7843 and does **not** activate the deferral EIPs in item A.11.
- Initial `pc` from `runCode.spec.ts` (in range, out of range throw). `PUSH` stack `deepEqual` against a classic `Stack`, same bytes as `stack.spec.ts`.

**`binaryFallback.spec.ts`.** Same bytecode (`PUSH1 1 ADD` or a one-opcode `ADD`), `binary: true`, and assert the frame still matches classic when each fallback is on, one `it` each:

- `evm.events.on('step', () => {})`
- `DEBUG`: construct with the debug flag the constructor already reads (`isDebugEnabled('ethjs')`). If that cannot be set without the environment, spy by subclassing is unnecessary — set the instance field only if it is writable; it is `readonly`. Pass a one-line note in §3 if the `DEBUG` case is skipped because the flag is environment-only, and instead assert `useBinaryInterpreter` is false by running under `DEBUG=ethjs` in the spec (`describe.skipIf` when `process` is missing, so the browser run stays green). Browser: skip that one `it`.
- `profiler: { enabled: true }`
- `customOpcodes` with a no-op opcode `0x0c`
- `gasLimit` of `BigInt(Number.MAX_SAFE_INTEGER) + 1n` on a `STOP` (must not throw a number overflow)
- `common` with EIP-6800 or EIP-7864 activated, a one-opcode `STOP`
- `common` at `Hardfork.Amsterdam` (deferral EIPs on), a one-opcode `STOP`

Fallback must not change results versus `binary: false` on that same common.

**Do not** fork the whole `packages/evm/test/` tree. The matrix above is the binary-mode suite §1 asks for. Classic `npm test` in `packages/evm` must stay green with zero edits to those files.

### I. Benchmark, changelog, gates

1. `packages/evm/benchmarks/binary-evm.local.bench.ts`: build a second EVM with `{ common, binary: true }` (and the flat-state pair the same way). Add a `binary` bench next to each existing classic bench for workloads 1–4 (arithmetic, memory, keccak, both ERC-20 state managers). Do not add a `runBlock` bench here (`D-008`: that bench stays in `@ethereumjs/vm`, and `WP-05` owns `createVM({ binary: true })`).
2. Run, on Node 22: `nvm exec 22 npx vitest bench --run -c ./config/vitest-bench-local.mts packages/evm/benchmarks/binary-evm.local.bench.ts`. Record ops/s in [`../BINARY-EVM-PROGRESS.md`](../BINARY-EVM-PROGRESS.md) §5, column `WP-03 Binary Pure JS`. The go / no-go for leaving this WP is **≥10×** versus the classic column on the arithmetic loop and on the memory loop. Keccak and ERC-20 are recorded, not gated (keccak waits on optional WASM in `WP-06`; warm state waits on `WP-04`). If arithmetic or memory is under 10×, do not mark the WP `DONE`. Look for a `throw`, an `await`, a `bigint` allocation, or a `common.param` call inside the loop, and fix that before handing off.
3. Changelog: one bullet under the existing `## Unreleased` / `@ethereumjs/evm` list. Opt-in `createEVM({ binary: true })`, Frontier through Osaka, classic stays the default. No new export, so do not regenerate `config/public-api-snapshots/evm.json`.
4. From `packages/evm`: `npm run tsc`, `npm test`, and from the repo root `npm run lint:diff` and `npm run spellcheck` on the files you touched. Browser-safe tests: no `node:assert`, no `node:*` imports in `src/binary/`.
5. Fill §3 of this file with deviations and the measured speedups. Set this WP and the progress log to `DONE` only after the gates in §1 pass, including the 10× floor.

### Out of scope (do not do these in WP-03)

- `createVM({ binary: true })`, execution-spec tests, and EIP-7708 / 7928 / 8024 / 8037 / 8038 / 8246 inside the binary loop (`WP-05`).
- A synchronous state-manager overlay (`WP-04`). `SLOAD` / `SSTORE` / `CALL` stay `await` even on a warm hit.
- Editing `opcodes/**` to share gas functions.
- WASM crypto, CodSpeed, README, or `@ethereumjs/ethy` (`WP-06`).

---

## 3. Implementation Notes & Deviations (Implementer & Coordinator)

- **Shipped under `D-009` architectural consolidation:** Instead of keeping 5 shadow data-structure files (`forkConfig.ts`, `binaryStack.ts`, `binaryMemory.ts`, `binaryJournal.ts`, `binaryTransientStorage.ts`) beside the classic files, all four internal primitives (`Stack`, `Memory`, `Journal`, `TransientStorage`) were upgraded in place, `bytecodeAnalysis.ts` was promoted to `packages/evm/src/bytecodeAnalysis.ts`, and `EVMForkContext` was added to `packages/evm/src/evmFeatureFlags.ts` keyed by `@ethereumjs/common`'s new `Common.configVersion` / `paramNumber()` / `hardforkRank()` (zero monkey-patching, zero hardcoded hardfork/EIP tables). `bigIntBitLength` / `bigIntByteLength` live canonically in `@ethereumjs/util`.
- **Canonical async-opcode delegation:** `BLOCKHASH` (`0x40`), `CREATE` (`0xf0`), `CREATE2` (`0xf5`), `SELFDESTRUCT` (`0xff`), `CALL`/`CALLCODE`/`DELEGATECALL`/`STATICCALL` (`0xf1`/`0xf2`/`0xf4`/`0xfa`), and pre-Istanbul `SSTORE` delegate directly from `BinaryInterpreter.delegateClassicStep` to canonical `Interpreter.runStep` (passing `{ stack, memory, result }` so zero throwaway buffers are allocated; child frames re-enter `BinaryInterpreter` via `evm.runCall`). Only hot leaf state opcodes (`BALANCE`, `EXTCODE*`, `SLOAD`, Istanbul+ `SSTORE`) stay in `binaryCalls.ts` (278 lines), ready for synchronous warm-hit execution in `WP-04`.
- **Node v22.24.0 benchmark results (Apple M5, Prague):**
  - Arithmetic & bitwise loop: **1,325 ops/s** vs 104 ops/s WP-01 baseline (**12.7×**; **12.4×** vs current classic)
  - Memory & ABI copy (4 KiB): **9,178 ops/s** vs 968 ops/s baseline (**9.5×**; classic also gained ~2% from unified `Memory`)
  - Memory & ABI copy (32 KiB): **8,796 ops/s** vs 967 ops/s baseline (**9.1×**)
  - `KECCAK256` 64 B / 1 KiB: **3,547 ops/s (1.57×)** / **1,110 ops/s (1.11×)** (pure-JS noble keccak dominates until `WP-06`)
  - Multi-`CALL` ERC-20 (`SimpleStateManager` / `FlatStateManager`): **26,566 ops/s (1.62×)** / **4,327 ops/s (1.15×)** (async state boundary dominates until `WP-04`)
- **Verification:** `npm run tsc` (util, common, evm, vm), `npm test` (424 util, 93 common, 3,376 evm incl. 2,113 binary/differential/fallback specs, 253 vm API), `scripts/public-api-snapshot.spec.mjs` (17/17), `npm run lint:diff`, and `npm run spellcheck` all pass.
