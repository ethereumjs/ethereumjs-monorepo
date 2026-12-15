# WP-02: Binary EVM Core Data Structures (`packages/evm/src/binary/`)

- **Status:** `DONE` *(2026-12-15, Composer 2.5)*
- **Dependencies:** `WP-01` (`DONE`)
- **Packages Touched:** `@ethereumjs/evm` *(strictly additive under `packages/evm/src/binary/` and `packages/evm/test/binary/` — zero edits to classic EVM files)*
- **Coordinator:** Gemini 4 Neon
- **Planner:** Grok 4.7
- **Implementer:** Composer 2.5 *(2026-12-15)*

---

## 1. Holistic Scope & Architectural Requirements

### Goal
Build and differentially unit-test the six foundational low-level data structures for the Binary EVM under `packages/evm/src/binary/` so `WP-03` can focus purely on the synchronous opcode execution loop without mixing data-structure bugs and interpreter semantics.

### Architectural Boundaries & Invariants
- **Zero edits to classic EVM files:** `interpreter.ts`, `stack.ts`, `memory.ts`, `journal.ts`, `transientStorage.ts`, `opcodes/*`, and `evm.ts` remain untouched in `WP-02`.
- **Browser-safe pure JS/TS** (`code-conventions.mdc`): no `node:*` imports, no external dependencies.
- **Zero per-op heap allocations on hot paths:** Typed arrays, flat undo-logs, `DataView`, and `Int32Array` tables replace Maps-of-Sets, hex-string keys, and per-call object graphs.
- **Match classic consensus semantics bit-for-bit:** Every structure must have differential unit tests proving identical behavior against its classic counterpart across edge cases.

---

### Component 1 — `BinaryStack` (`packages/evm/src/binary/binaryStack.ts`)

Implements the 1024-word EVM stack using the representation locked by **ADR `D-007`** in `WP-01` (**Candidate C: pre-sized `bigint[]` (1024 slots) + integer `sp`**):
- Fixed `maxHeight = 1024` (configurable in constructor for parity with classic `Stack`), pre-allocated once with `0n` entries so hot operations never resize the backing array.
- Explicit integer stack pointer `sp` (`0..1024`), throwing `EVMError(STACK_OVERFLOW)` / `EVMError(STACK_UNDERFLOW)` identically to classic `Stack`.
- Zero-allocation operations for:
  - `push` / `pop` / `peek` / `dup(n)` (`1..16`, plus general `dupN(n)` for EIP-8024) / `swap(n)` (`1..16`, plus `swapN(n)`) / `exchange(n, m)` (no `popN()` temporary array allocations!).
  - Direct top-of-stack helper access (`items: bigint[]`, `sp: number`, or inline methods) so `WP-03`'s synchronous opcode loop can perform 256-bit `BigInt` math (`BigInt.asUintN(256, …)`) directly on `items[sp - 1]` / `items[sp - 2]` with zero intermediate array allocations.
  - Direct 32-byte big-endian read/write helpers bridging top-of-stack `bigint` and `(buf: Uint8Array, offset: number)` slices (reusing `readBigIntFromBytes32` / `writeBigIntToBytes32` or cached `DataView` on `BinaryMemory`).
  - `toBigIntArray(): bigint[]` boundary export (`items.slice(0, sp)`) for `RunState` inspection / error parity.
- Optional **stack array pooling** (reusable pool of 16–32 pre-allocated `bigint[1024]` arrays across sequential call frames so nested `CALL`s avoid allocating a new 1024-slot array per frame; released on frame exit with `sp = 0` reset).

---

### Component 2 — `BinaryMemory` (`packages/evm/src/binary/binaryMemory.ts`)

Replaces classic `Memory` (`concatBytes` + 8 KiB linear growth + hex-based word reads/writes):
- Backed by a single `Uint8Array` + cached `DataView` with **geometric `2×` growth** (initial 4 KiB or 8 KiB, rounding up to next power-of-two ≥ required word-aligned size), eliminating quadratic `concatBytes` copies as memory grows.
- Tracks `wordCount: number` and `highestCost: number` as 53-bit JS numbers (avoiding `bigint` math on every `MLOAD`/`MSTORE`!).
- Provides `expandGas(offset: number, size: number, memGas: number, quadDiv: number): number` computing exact Yellow Paper quadratic memory cost `3 * words + floor(words^2 / 512) - highestCost` in pure integer math (with an explicit safe-integer guard for huge offsets that must trigger `OUT_OF_GAS` before overflowing 53 bits!).
- Direct typed operations:
  - `readWord32` / `writeWord32` (direct stack ↔ `DataView`, zero intermediate `Uint8Array`)
  - `writeByte(offset, byte)` (for `MSTORE8`, zero buffer allocation)
  - `copyWithin(dst, src, len)` (for EIP-5656 `MCOPY`, directly via `Uint8Array.prototype.copyWithin`)
  - `writeSlice(offset, src, srcOffset, len)` (zero-pad tail in place for `CALLDATACOPY` / `CODECOPY` / `RETURNDATACOPY` / `EXTCODECOPY`)
  - `readSliceCopy(offset, len)` and `readSliceView(offset, len)` (matching classic `avoidCopy` semantics).

---

### Component 3 — `BytecodeAnalysis` Cache (`packages/evm/src/binary/bytecodeAnalysis.ts`)

Replaces classic per-frame `_getValidJumpDestinations(code)` (`interpreter.ts:581`):
- Single linear pass over `code: Uint8Array` producing an immutable `BytecodeAnalysis` object:
  - `validJumps: Uint8Array` — **bit-packed bitmap** (`(code.length + 7) >>> 3` bytes, 8× smaller than classic `Uint8Array(code.length)`), checked inline via `(validJumps[dest >>> 3] & (1 << (dest & 7))) !== 0`.
  - Pre-decoded `PUSH1..PUSH32` immediates stored in a compact flat slab indexed cleanly (e.g., direct lookup or pre-parsed array for `PUSH` fast path, handling truncated trailing `PUSH` at EOF with right zero-padding exactly like classic).
  - Hardfork-aware immediate skipping for **EIP-8024** (`0xe6` `DUPN`, `0xe7` `SWAPN`, `0xe8` `EXCHANGE` valid immediate ranges via `isEIP8024SingleImmediateValid` / `isEIP8024PairImmediateValid`).
- **Two-tier cache:**
  - `WeakMap<Uint8Array, BytecodeAnalysis>` (split by `eip8024Active: boolean`, zero memory leaks when transient initcode is GC'd) for `O(1)` identity hits across repeated calls to the same contract code buffer.
  - Optional bounded LRU cache (e.g. 512 entries) keyed by `codeHash` hex/bytes for state managers that return fresh `Uint8Array` copies per `getCode`.

---

### Component 4 — `ForkConfig` (`packages/evm/src/binary/forkConfig.ts`)

Eliminates repeated `common.isActivatedEIP(...)`, `common.gteHardfork(...)`, and `common.param(...)` lookups inside the opcode loop:
- `compileForkConfig(common: Common): ForkConfig` builds a frozen, monomorphic object once per hardfork (cached on `EVM` and automatically refreshed when `common` emits `hardforkChanged` or `updateParams` is called):
  - **Bitmask flags (`eipFlags` + `hfRank`):** Covers every fork/EIP branch needed by the interpreter (Homestead, TangerineWhistle, SpuriousDragon, Byzantium, Constantinople, Petersburg, Istanbul, Berlin, London, Paris, Shanghai, Cancun, Prague, Osaka, Amsterdam, Hegota, plus individual EIPs: `145`, `150`, `161`, `170`, `1014`, `1052`, `1153`, `1283`, `1344`, `1884`, `2200`, `2929`, `3198`, `3529`, `3541`, `3651`, `3855`, `3860`, `4399`, `4844`, `5656`, `6780`, `6800`, `7516`, `7610`, `7702`, `7708`, `7843`, `7864`, `7928`, `7939`, `8024`, `8037`, `8038`, `8246`).
  - **`opcodeBaseGas: Int32Array(256)`:** Exact base gas fee for each opcode (`0x00..0xff`), with `-1` marking invalid or inactive opcodes in the current hardfork (so validity + base gas is a single `Int32Array` lookup!).
  - **Flat numeric gas & limit constants:** `memoryGas`, `quadCoefficientDivGas`, `copyGas`, `keccak256WordGas`, `expByteGas`, `logTopicGas`, `logDataGas`, `coldAccountAccessGas`, `coldSloadGas`, `warmStorageReadGas`, `sstoreSetGas`, `sstoreResetGas`, `sstoreClearRefundGas`, `sstoreInitGasEIP2200`, `sstoreCleanGasEIP2200`, `sstoreDirtyGasEIP2200`, `sstoreClearRefundEIP2200`, `sstoreNoopGasEIP2200`, `sstoreReentryGasEIP2200`, `callValueTransferGas`, `callNewAccountGas`, `callStipendGas`, `createInitCodeWordGas`, `maxInitCodeSize`, `maxCodeSize`, `stackLimit`, `selfdestructRefundGas`, `selfdestructNewAccountGas`, etc.

---

### Component 5 — `BinaryJournal` (`packages/evm/src/binary/binaryJournal.ts`)

Replaces classic `Journal`'s per-checkpoint `new Set(), new Map(), new Set()` allocations and repeated hex conversions:
- **Flat append-only undo-log architecture:**
  - `checkpoint()`: pushes current undo-log length (`this._checkpoints.push(this._undoLen)`) — **zero object allocations**!
  - `commit()`: pops the top checkpoint mark (`this._checkpoints.pop()`) — **zero object allocations**!
  - `revert()`: replays undo records backward from `this._undoLen` down to the popped mark, deleting only newly warmed addresses/slots and newly touched accounts (strictly preserving the `RIPEMD160_ADDRESS_STRING` EIP-161 rule from classic `Journal`!).
- **Fast warm-address & warm-slot tables:**
  - Maintain a flat `Map<string, number>` (or packed numeric ID table) mapping 20-byte addresses to compact integer IDs per transaction so warm-slot lookups avoid allocating `${addr}:${slot}` string concatenations on every `SLOAD`/`SSTORE`.
  - Support both `Uint8Array` (20-byte / 32-byte) fast-path methods and classic `Journal`-compatible methods (`putAccount`, `deleteAccount`, `addAlwaysWarmAddress`, `addAlwaysWarmSlot`, `isWarmedAddress`, `addWarmedAddress`, `isWarmedStorage`, `addWarmedStorage`, `cleanup`, `cleanJournal`, `startReportingAccessList`, `startReportingPreimages`).

---

### Component 6 — `BinaryTransientStorage` (`packages/evm/src/binary/binaryTransientStorage.ts`)

- Implements `TransientStorageInterface` plus raw `Uint8Array` fast-path methods (`getBytes(addrBytes, keyBytes32)`, `putBytes(addrBytes, keyBytes32, valBytes32)`).
- Flat append-only undo-log for `checkpoint()` / `commit()` / `revert()` (zero allocations on checkpoint/commit), returning a shared immutable zero-32-byte constant on read misses instead of allocating `new Uint8Array(32)` on every empty `TLOAD`.

---

### Acceptance Criteria & Quality Gates
1. All six modules implemented under `packages/evm/src/binary/` with clean TypeScript types and zero edits to classic EVM files.
2. Differential unit test suites under `packages/evm/test/binary/` verifying bit-for-bit parity against classic `Stack`, `Memory`, `_getValidJumpDestinations`, `Journal`, and `TransientStorage` (including fuzz tests on random operation sequences, nested checkpoints/reverts, memory expansion edge cases, and EIP-8024 jump analysis).
3. `npm run tsc`, `npm run lint:diff`, `npm run test:node`, and `npm run spellcheck` pass in `packages/evm`.

---

## 2. Concrete Implementation Plan (Planner — Grok 4.7)

Implement one module and its spec together, in this order: **B → C → D → E → F → G**. Item **A** is already decided. Item **H** is the barrel. Item **I** is the finish gate.

`D-007` locks `BinaryStack` to Candidate C. Do not reopen the limb bake-off.

### A. Decisions locked with this plan

1. **Files.** New code lives only in `packages/evm/src/binary/` and `packages/evm/test/binary/`. Leave these files byte-for-byte unchanged: `interpreter.ts`, `stack.ts`, `memory.ts`, `journal.ts`, `transientStorage.ts`, `opcodes/**`, `evm.ts`, `src/index.ts`, `package.json` `exports`, `CHANGELOG.md`, and `config/public-api-snapshots/evm.json`. The six types stay internal until `WP-03` wires `createEVM({ binary: true })`. Tests import them with a relative `.ts` path.
2. **No new dependency and no Node built-in.** Imports stay inside `@ethereumjs/evm`, `@ethereumjs/util`, and `@ethereumjs/common`. `BinaryJournal` may construct `@ethereumjs/statemanager`'s `SimpleStateManager` only from tests (the package already depends on it).
3. **Stack words are not masked inside `push`.** Classic `Stack.push` stores the bigint it is given. `WP-03` applies `BigInt.asUintN(256, …)` on arithmetic results. Masking here would hide a caller bug.
4. **`popN` is omitted.** Classic `popN` allocates a result array on every `ADD`. `WP-03` will read `items[sp - 1]` directly. `peek(n)` still exists and still allocates, for differential tests only. The hot path uses `peekAt`.
5. **Physical memory capacity is not consensus.** Classic `Memory._store.length` grows in 8192-byte steps and starts at 8192, while `RunState.memoryWordCount` starts at 0. `BinaryMemory` starts `wordCount` at 0 and grows a power-of-two buffer (initial 4096). Differential tests compare bytes returned by reads, `wordCount`, and expansion gas. They do not compare buffer length.
6. **Opcode base gas comes from `getOpcodesForHF`.** Copy `opcodeMap[i].opcodeInfo.fee` once at compile time. A second hand-written fee table will drift (PUSH vs `pushGas`, LOG vs `logGas`, the INVALID alias). `0xfe` and every inactive opcode stay `-1` because classic throws `INVALID_OPCODE` before `useGas` (`interpreter.ts` `runStep`). `STOP` stays `0`.
7. **`ForkConfig` is cached beside `Common`, and `evm.ts` stays untouched.** `getForkConfig(common)` is what `WP-03` will call from the `EVM` constructor. `Common` emits `hardforkChanged` only. `updateParams`, `resetParams`, and `setEIPs` rebuild params and emit nothing (`common.ts`). The cache watches those three by shadowing the methods on that instance, once.
8. **Journal and transient checkpoint models follow the callers the EVM actually uses.** Warmth undo is a flat log, as §1 specifies. Balanced `checkpoint` / `commit` / `revert` must match classic observable warmth, touched-set, access lists, and account deletes. See items F and G for the root-mark difference: `Journal` starts at height 0 with no user checkpoint; `TransientStorage` starts with `_indices = [0]`.
9. **Address-key trap.** `Journal` stores unprefixed hex (`address.toString().slice(2)`, `bytesToUnprefixedHex`). `TransientStorage.get` stores `Address.toString()` (`0x` plus 40 hex chars). Use the same strings or `toJSON()` and access-list diffs will fail while the bytes are right.

### B. `BinaryStack` — `packages/evm/src/binary/binaryStack.ts`

Candidate C: one `bigint[]` of length `maxHeight`, filled with `0n` in the constructor, plus an integer `sp`.

```ts
const STACK_POOL_MAX = 32
const DEFAULT_HEIGHT = 1024

export class BinaryStack {
  readonly items: bigint[]
  readonly maxHeight: number
  sp: number

  constructor(maxHeight?: number, backing?: bigint[])

  get length(): number // sp

  push(value: bigint): void
  pop(): bigint
  peekAt(depthFromTop: number): bigint // 0 = top; throws STACK_UNDERFLOW; no array
  peek(num?: number): bigint[] // classic order: index 0 is the top; default 1
  dup(position: number): void // 1-based, same as classic Stack.dup; any depth >= 1
  swap(position: number): void // distance from the top; 0 is a self-swap; SWAP1 calls swap(1)
  exchange(swap1: number, swap2: number): void // classic index math, both distances from the top
  toBigIntArray(): bigint[] // items.slice(0, sp)

  pushBytes32(buf: Uint8Array, offset?: number): void // readBigIntFromBytes32, then push
  popBytes32(target: Uint8Array, offset?: number): void // pop, then writeBigIntToBytes32
}

export function acquireBinaryStack(maxHeight?: number): BinaryStack
export function releaseBinaryStack(stack: BinaryStack): void
```

Behavior, matching `packages/evm/src/stack.ts`:

- `push` throws `EVMError` with `EVMError.errorMessages.STACK_OVERFLOW` when `sp >= maxHeight`, before the write.
- `pop` throws `STACK_UNDERFLOW` when `sp < 1`. Decrement `sp` and return `items[sp]`. Leave the slot in place (classic does not delete it).
- `peek(num)` walks from the top. `peek(0)` returns `[]`. A short stack throws `STACK_UNDERFLOW` from inside the loop, same as classic.
- `peekAt(0)` is the top. `peekAt` throws when `sp - 1 - depthFromTop < 0`.
- `dup(position)` checks underflow (`sp < position`) before overflow (`sp >= maxHeight`). Then `items[sp] = items[sp - position]; sp++`. There is no separate `dupN`. Depths `17..235` use this same method (EIP-8024 `decodeEIP8024SingleImmediate` already returns that depth and classic calls `stack.dup(toDup)`).
- `swap(position)` throws when `sp <= position`. It swaps index `sp - 1` with index `sp - 1 - position`. `swap(0)` is a no-op that still requires `sp >= 1`. Opcode `0x90` uses `swap(1)`, because `functions.ts` passes `opCode - 0x8f`.
- `exchange(swap1, swap2)` uses classic indexes: `head = sp - 1`, then `head - swap1` and `head - swap2`. Either index `< 0` throws `STACK_UNDERFLOW`. EIP-8024 `EXCHANGE` passes the decoded pair straight through (`eip8024.ts` handler calls `stack.exchange(x, y)`). Do not subtract 1 again. The decoded pair is a distance below the top (`1` is the first slot under the top), and classic `exchange` already treats the argument that way.
- `pushBytes32` / `popBytes32` delegate range checks to `readBigIntFromBytes32` / `writeBigIntToBytes32` in `@ethereumjs/util`. One `DataView` per call is acceptable here. `MLOAD` / `MSTORE` in `WP-03` use `BinaryMemory` (item C), which keeps a cached view.

Pool:

- Module-level `bigint[][]`, cap 32, only `maxHeight === 1024`.
- `acquireBinaryStack(1024)` pops a backing array when one is waiting and constructs with `sp = 0`. Otherwise it allocates `Array.from({ length: maxHeight }, () => 0n)`.
- `releaseBinaryStack` sets `sp = 0` and pushes `items` when the pool is under the cap and `maxHeight === 1024`. It does not zero the 1024 slots. The next `acquire` trusts `sp`. After `release`, the caller drops the instance.
- A custom `maxHeight` is never pooled.

`EVMError` does not extend `Error`. Tests read `.error`, they do not match `Error.message`.

### C. `BinaryMemory` — `packages/evm/src/binary/binaryMemory.ts`

```ts
const INITIAL_CAPACITY = 4096

export class BinaryMemory {
  wordCount: number // logical 32-byte words; starts at 0
  highestCost: number // last full memory-cost total; starts at 0

  constructor()

  expandGas(offset: number, size: number, memGas: number, quadDiv: number): number

  readWord32(offset: number): bigint
  writeWord32(offset: number, value: bigint): void
  writeByte(offset: number, byte: number): void
  copyWithin(dst: number, src: number, len: number): void
  writeSlice(offset: number, src: Uint8Array, srcOffset: number, len: number): void
  readSliceCopy(offset: number, len: number): Uint8Array
  readSliceView(offset: number, len: number): Uint8Array

  write(offset: number, size: number, value: Uint8Array): void // classic Memory.write
  read(offset: number, size: number, avoidCopy?: boolean): Uint8Array
}
```

Logical size and gas (`expandGas`), matching `subMemUsage` in `packages/evm/src/opcodes/util.ts`:

- `size === 0` returns `0` and leaves `wordCount` and `highestCost` alone. A zero-length access does not extend memory (Yellow Paper).
- `newWords = Math.ceil((offset + size) / 32)`. When `newWords <= wordCount`, return `0`.
- Otherwise `cost = newWords * memGas + Math.floor((newWords * newWords) / quadDiv)`. When `cost > highestCost`, the return value is `cost - highestCost` and `highestCost` becomes `cost`. When `cost <= highestCost`, the return value is `cost` and `highestCost` stays. In both branches set `wordCount = newWords`. That is the classic branch, including the unusual `<=` arm.
- `expandGas` does not grow the byte buffer. Classic `subMemUsage` only updates `memoryWordCount` and `highestMemCost`. Reads and writes grow the buffer.
- Safe-integer guard, before any multiply: reject when `offset` or `size` is not a non-negative integer, when `offset + size` is not a safe integer, or when `newWords > 2 ** 26` (`newWords ** 2` would leave the 53-bit range). Return `Number.POSITIVE_INFINITY`, and leave `wordCount` and `highestCost` unchanged. A dead frame does not need a huge `wordCount`. `WP-03` treats a non-finite result as out of gas.
- Negative or non-integer `offset` / `size` on `expandGas`, `read`, `write`, `copyWithin`, and `writeSlice` throw `EthereumJSErrorWithoutCode`. The message starts with `BinaryMemory offset out of range`. Classic `Memory` is only ever called after the interpreter has coerced a stack word; the binary helpers fail closed.

Physical buffer:

- One `Uint8Array`, initial length 4096, plus one `DataView` over that buffer. Rebuild the view whenever the buffer is replaced.
- `ensure(end)` word-aligns `end` up to a multiple of 32 when `end > 0`, then grows to the next power of two that is `>= max(4096, alignedEnd)`. Copy the old bytes to the front. The new tail is already zero.
- Cap: a needed capacity above `2 ** 30` throws `EthereumJSErrorWithoutCode` (`BinaryMemory capacity exceeded`). Block gas cannot reach that size. This keeps the `<<= 1` growth from overflowing.

Copies:

- `read` / `readSliceCopy` match classic `Memory.read`: `ensure`, then a fresh `Uint8Array` of `size`. `read(offset, size, true)` and `readSliceView` return `subarray` (classic `avoidCopy`). The view is stale after a later grow. Say so in the JSDoc.
- `write` matches classic: `size === 0` returns before the length check; otherwise throw `Invalid value size` when `value.length !== size`, then `ensure` and `set`.
- `writeSlice` is the zero-pad path for `CALLDATACOPY` / `CODECOPY` / `RETURNDATACOPY` / `EXTCODECOPY`. `ensure(offset + len)`. Copy `min(len, max(0, src.length - srcOffset))` bytes via `set` on a subarray. `fill(0, …)` the tail in place. `len === 0` returns.
- `writeByte` stores `byte & 0xff` at `offset` after `ensure(offset + 1)`. No temporary buffer.
- `readWord32` / `writeWord32` use the cached `DataView` (`getBigUint64` / `setBigUint64` at byte offsets 0, 8, 16, 24, big-endian) after `ensure(offset + 32)`. `writeWord32` rejects `value < 0n` or `value >= 2n ** 256n` with the same idea as `writeBigIntToBytes32` (`BinaryMemory word out of range`). Do not allocate a 32-byte temporary.
- `copyWithin(dst, src, len)` is EIP-5656 `MCOPY`. `len === 0` returns. Otherwise `ensure` once to `max(dst + len, src + len)`, then `Uint8Array.prototype.copyWithin`. Overlap matches classic `Memory.read(..., true)` plus `Memory.write`: `TypedArray.prototype.set` and `copyWithin` both behave as if they copied through a temporary. One grow is enough, because a second classic grow only appends zeros the first grow already appended.

`MSIZE` for `WP-03` is `wordCount * 32`. Expose that as `byteLength()` returning `wordCount * 32`, so nobody reads the physical capacity by mistake.

### D. `BytecodeAnalysis` — `packages/evm/src/binary/bytecodeAnalysis.ts`

One linear pass. Same control flow as `Interpreter._getValidJumpDestinations` (`interpreter.ts` around the `jumps` / `pushes` loop):

- `opcode <= 0x7f` and `opcode >= 0x60`: width `opcode - 0x5f`. Take `code.subarray(i + 1, i + 1 + width)`. When the slice is shorter than `width`, right-pad with `setLengthRight` (trailing `PUSH` at EOF). Value is `bytesToBigInt` of those bytes. Store it under the immediate pc (`i + 1`), which is what classic stores and what the PUSH handler reads after `programCounter++`. Then `i += width`.
- `opcode === 0x5b`: set the jump bit at `i`.
- When `eip8024Active` and opcode is `0xe6`, `0xe7`, or `0xe8`: read `code[i + 1]`. A missing byte (EOF) does not skip. `0xe8` skips one byte only when `isEIP8024PairImmediateValid` is true. `0xe6` and `0xe7` skip one byte only when `isEIP8024SingleImmediateValid` is true. An invalid immediate stays in the stream, so a `0x5b` there is still a `JUMPDEST`. Import the predicates from `../eip8024.ts`. Do not re-implement the ranges.

```ts
export type BytecodeAnalysis = {
  readonly codeLength: number
  readonly eip8024Active: boolean
  readonly validJumps: Uint8Array // (codeLength + 7) >>> 3 bytes
  readonly pushIndex: Int32Array // length codeLength, -1 when this pc is not a PUSH immediate
  readonly pushValues: readonly bigint[]
  readonly immediateSkip: Uint8Array // length codeLength; extra bytes after this opcode
  isValidJump(dest: number): boolean
  pushAt(immediatePc: number): bigint | undefined
}

export function analyzeBytecode(code: Uint8Array, eip8024Active: boolean): BytecodeAnalysis
export function getBytecodeAnalysis(code: Uint8Array, eip8024Active: boolean): BytecodeAnalysis
export function getBytecodeAnalysisByHash(
  codeHash: Uint8Array,
  code: Uint8Array,
  eip8024Active: boolean,
): BytecodeAnalysis
```

Bitmap: bit `dest & 7` of byte `dest >>> 3`, least-significant bit is the lowest pc in that byte. `isValidJump` is false when `dest` is not an integer, `dest < 0`, or `dest >= codeLength`. The check expression in §1 is the body for an in-range dest: `(validJumps[dest >>> 3] & (1 << (dest & 7))) !== 0`.

`pushIndex[immediatePc] = slabIndex`, elsewhere `-1` (fill `-1` up front). `pushAt` returns `undefined` when the index is `-1`, and `pushValues[ix]` otherwise. `immediateSkip[opcodePc]` is the PUSH width, or `1` for a skipped EIP-8024 immediate, or `0`. `WP-03` can advance `pc += 1 + immediateSkip[pc]` and load `pushAt(pc + 1)` after consuming the opcode byte. Classic keys `cachedPushes` by the immediate pc, so `pushAt(opcodePc + 1)` must equal that map.

Caches, both split by `eip8024Active` (two `WeakMap`s, two LRU maps):

- `getBytecodeAnalysis` returns the `WeakMap` hit for that exact `Uint8Array` reference. A miss analyzes and stores the result in the `WeakMap` only.
- `getBytecodeAnalysisByHash` looks up `bytesToUnprefixedHex(codeHash) + (eip8024Active ? ':1' : ':0')` in a `Map` capped at 512. A hit deletes and re-sets the key so the entry becomes newest. A miss analyzes, stores in the LRU, and also stores in the `WeakMap` for this buffer. When `size > 512`, delete the oldest key (`map.keys().next().value`). Same hash and flag with a different buffer returns the first analysis (a code hash names one bytecode). Tests use a 32-byte hash; the helper does not require that length.

Empty code: `validJumps` length 0, `pushValues` empty, `isValidJump(0) === false`.

Do not store classic `opcodesCached`. `WP-03` uses `ForkConfig.opcodeBaseGas` for that.

### E. `ForkConfig` — `packages/evm/src/binary/forkConfig.ts`

```ts
export type ForkConfig = {
  readonly hardfork: string
  readonly hfRank: number
  readonly hfRankOf: Readonly<Record<ForkRankName, number>>
  readonly eipFlags: bigint
  readonly opcodeBaseGas: Int32Array // length 256, -1 = invalid or inactive
  readonly memoryGas: number
  readonly quadCoefficientDivGas: number
  readonly copyGas: number
  readonly keccak256WordGas: number
  readonly expByteGas: number
  readonly logTopicGas: number
  readonly logDataGas: number
  readonly coldAccountAccessGas: number
  readonly coldSloadGas: number
  readonly warmStorageReadGas: number
  readonly sstoreSetGas: number
  readonly sstoreResetGas: number
  readonly sstoreClearRefundGas: number
  readonly sstoreInitGasEIP2200: number
  readonly sstoreCleanGasEIP2200: number
  readonly sstoreDirtyGasEIP2200: number
  readonly sstoreClearRefundEIP2200: number
  readonly sstoreNoopGasEIP2200: number
  readonly sstoreReentryGasEIP2200: number
  readonly callValueTransferGas: number
  readonly callNewAccountGas: number
  readonly callStipendGas: number
  readonly createInitCodeWordGas: number
  readonly maxInitCodeSize: number
  readonly maxCodeSize: number
  readonly stackLimit: number
  readonly selfdestructRefundGas: number
  readonly selfdestructNewAccountGas: number
  readonly createGas: number
  readonly create2Gas: number
  readonly maxRefundQuotient: number
}

export type ForkRankName =
  | 'homestead'
  | 'tangerineWhistle'
  | 'spuriousDragon'
  | 'byzantium'
  | 'constantinople'
  | 'petersburg'
  | 'istanbul'
  | 'berlin'
  | 'london'
  | 'paris'
  | 'shanghai'
  | 'cancun'
  | 'prague'
  | 'osaka'
  | 'amsterdam'
  | 'hegota'

export function compileForkConfig(common: Common): ForkConfig
export function getForkConfig(common: Common): ForkConfig
export function forkAtLeast(config: ForkConfig, name: ForkRankName): boolean
```

`eipFlags` bits, low bit first, in this EIP order (the §1 list): `145, 150, 161, 170, 1014, 1052, 1153, 1283, 1344, 1884, 2200, 2929, 3198, 3529, 3541, 3651, 3855, 3860, 4399, 4844, 5656, 6780, 6800, 7516, 7610, 7702, 7708, 7843, 7864, 7928, 7939, 8024, 8037, 8038, 8246`.

Export one constant per bit: `EIP_FLAG_145 = 1n << 0n`, then `<< 1n`, through `EIP_FLAG_8246 = 1n << 35n`. Set the bit when `common.isActivatedEIP(n)` is true. `forkAtLeast` is `config.hfRank >= config.hfRankOf[name]`.

Ranks:

- Walk `common.hardforks()` once. `hfRank` is the index of `common.hardfork()`. `hfRankOf[name]` is that chain's index for the name.
- A name the chain does not list gets `Number.MAX_SAFE_INTEGER`, so `forkAtLeast` is false. A missing Berlin must not look like "always after Berlin".

Gas numbers:

- `paramNumber(common, name)` returns `Number(common.param(name))` when the key exists. When `param` throws (`Missing parameter value`), store `0`. That covers Chainstart reading `initCodeWordGas` / `coldaccountaccessGas` / `create2Gas` before those EIPs exist. The earliest mainnet hardfork id is `Hardfork.Chainstart` (there is no `Frontier` enum).
- Throw at compile time when `Number(value)` is not a safe integer. Do not truncate.
- Name map, classic param string on the right:

| Field | `common.param` |
| --- | --- |
| `memoryGas` | `memoryGas` |
| `quadCoefficientDivGas` | `quadCoefficientDivGas` |
| `copyGas` | `copyGas` |
| `keccak256WordGas` | `keccak256WordGas` |
| `expByteGas` | `expByteGas` |
| `logTopicGas` | `logTopicGas` |
| `logDataGas` | `logDataGas` |
| `coldAccountAccessGas` | `coldaccountaccessGas` |
| `coldSloadGas` | `coldsloadGas` |
| `warmStorageReadGas` | `warmstoragereadGas` |
| `sstoreSetGas` | `sstoreSetGas` |
| `sstoreResetGas` | `sstoreResetGas` |
| `sstoreClearRefundGas` | `sstoreRefundGas` |
| `sstoreInitGasEIP2200` | `sstoreInitEIP2200Gas` |
| `sstoreCleanGasEIP2200` | `sstoreCleanEIP2200Gas` |
| `sstoreDirtyGasEIP2200` | `sstoreDirtyEIP2200Gas` |
| `sstoreClearRefundEIP2200` | `sstoreClearRefundEIP2200Gas` |
| `sstoreNoopGasEIP2200` | `sstoreNoopEIP2200Gas` |
| `sstoreReentryGasEIP2200` | `sstoreSentryEIP2200Gas` |
| `callValueTransferGas` | `callValueTransferGas` |
| `callNewAccountGas` | `callNewAccountGas` |
| `callStipendGas` | `callStipendGas` |
| `createInitCodeWordGas` | `initCodeWordGas` |
| `maxInitCodeSize` | `maxInitCodeSize` |
| `maxCodeSize` | `maxCodeSize` |
| `stackLimit` | `stackLimit` |
| `selfdestructRefundGas` | `selfdestructRefundGas` |
| `selfdestructNewAccountGas` | `callNewAccountGas` |
| `createGas` | `createGas` |
| `create2Gas` | `create2Gas` |
| `maxRefundQuotient` | `maxRefundQuotient` |

`selfdestructNewAccountGas` is the same parameter classic charges for a new-account selfdestruct (`callNewAccountGas`). Keep the field so `WP-03` does not call `common.param` for it.

`opcodeBaseGas`: `getOpcodesForHF(common)` with no custom opcodes. `Int32Array(256)` filled with `-1`. For `i` in `0..255`, when `opcodeMap[i].opcodeInfo.isInvalid === false`, store `opcodeInfo.fee`. Custom opcodes stay out. `WP-03` falls back to the classic interpreter when the caller passed any.

`Object.freeze` the config object. Leave the `Int32Array` writable at the engine level and treat it as immutable in JSDoc.

Cache (`WeakMap<Common, ForkConfig>`):

- `compileForkConfig` always returns a fresh object and does not touch the cache.
- `getForkConfig` calls `watch(common)` then returns the cached object.
- `watch` runs once per `Common` (`WeakSet`). `common.events.on('hardforkChanged', () => cache.delete(common))`. Replace `updateParams`, `resetParams`, and `setEIPs` with wrappers that `call` the original and then `cache.delete(common)`. A throw from the original leaves the old config in place.
- Do not edit `@ethereumjs/common`.

### F. `BinaryJournal` — `packages/evm/src/binary/binaryJournal.ts`

Constructor `(stateManager: StateManagerInterface, common: Common)`, same as classic `Journal`. No `debug` import and no per-op `DEBUG` branch.

Warmth and touch use unprefixed hex keys, interned to a dense id:

- `Map<string, number>` plus `string[]` (`id` → hex). First sight of an address allocates the id. Later warmth ops on that id do not build a new address string when the caller already passed the hex, and the `Uint8Array` methods hex once per call (same allocation classic pays).
- Warm addresses: `Uint8Array` flag per id, grown by doubling. `0` cold, `1` warm.
- Warm slots: `Map<number, Map<string, 1>>` keyed by address id, then unprefixed slot hex. This is the nested table classic already uses. Do not build `` `${addr}:${slot}` ``.
- Always-warm addresses and slots live in a second structure that undo never touches (`addAlwaysWarmAddress` / `addAlwaysWarmSlot`).
- Touched ids: a `Set<number>` plus undo.

Undo records are a flat array of tagged numbers, not objects:

- kind `0`: drop warm address `id` (also drop its slot map)
- kind `1`: drop warm slot (`id`, slot hex) — slot hex is the one already stored in the slot map, not a new concatenation
- kind `2`: drop touched `id`

`checkpoint()` pushes `undo.length` and `await stateManager.checkpoint()`. `commit()` pops one mark and `await stateManager.commit()`. The undo records stay, so they now belong to the parent frame. `revert()` pops one mark, walks records from the end down to that mark, applies them, truncates the array, and `await stateManager.revert()`.

Root behavior (classic `Journal` does not throw here): when the mark stack is empty, `commit()` and `revert()` still call the state manager and leave warmth alone. They do not throw. The EVM only reverts a frame it checkpointed (`evm.ts` `runCall`). Differential fuzz stays balanced. One explicit test covers the empty-stack call so a later edit does not start throwing `Nothing to commit`.

`addWarmedAddress` / `addWarmedStorage` journal a record only on the cold → warm transition, matching classic. `addWarmedStorage` warms the address first when it is cold (classic calls `addWarmedAddress` in that branch). `isWarmedAddress` is true for a journal warm address or an always-warm address. `isWarmedStorage` checks the journal slot set, then the always-warm slot set.

RIPEMD-160: on kind `2` replay, skip the id whose hex equals `RIPEMD160_ADDRESS_STRING` from `@ethereumjs/util` (`0000000000000000000000000000000000000003`, no `0x`). Cleanup still deletes that account when it is empty and the fork is at least Spurious Dragon. The exception is revert-only, which is what `journal.ts` does.

`putAccount` / `deleteAccount`: touch, then delegate. Touch key is `address.toString().slice(2)`. Preimages, when reporting is on: same `getAppliedKey` requirement and same throw text as classic (`touchAccount: stateManager.getAppliedKey can not be undefined if preimage storing is enabled`). Store `bytesToHex(hashedKey)` → raw address bytes.

`cleanup`: when `common.gteHardfork(Hardfork.SpuriousDragon)`, delete each touched account that is missing or `account.isEmpty()`. Then reset warmth, touch, undo, marks, access list, and preimages the way `cleanJournal` plus `delete this.accessList` / `delete this.preimages` does. Before Spurious Dragon, `cleanup` still resets the journal and does not delete accounts.

`startReportingAccessList` and `startReportingPreimages` allocate the maps classic allocates. Warm adds copy into the access list with the same unprefixed keys. Always-warm adds copy only when the boolean argument is true.

Public methods to implement, so a differential driver can call the same names on both classes: `putAccount`, `deleteAccount`, `checkpoint`, `commit`, `revert`, `cleanup`, `cleanJournal`, `addAlwaysWarmAddress`, `addAlwaysWarmSlot`, `isWarmedAddress`, `addWarmedAddress`, `isWarmedStorage`, `addWarmedStorage`, `startReportingAccessList`, `startReportingPreimages`. Keep `accessList` and `preimages` public optional fields.

Fast paths for `WP-03`, thin wrappers that hex once and call the id table: `isWarmedAddressBytes`, `addWarmedAddressBytes`, `isWarmedStorageBytes`, `addWarmedStorageBytes`. They must agree with the hex methods on every case.

### G. `BinaryTransientStorage` — `packages/evm/src/binary/binaryTransientStorage.ts`

Implements `TransientStorageInterface` from `../types.ts`, plus:

```ts
getBytes(addr: Uint8Array, key: Uint8Array): Uint8Array
putBytes(addr: Uint8Array, key: Uint8Array, value: Uint8Array): void
```

- Map key for an address is `0x` plus 40 lowercase hex chars, i.e. `Address.toString()` / `bytesToHex` on 20 bytes. Slot key is `bytesToHex(key)` (prefixed), because classic `toJSON` uses `bytesToHex` for the slot. `get` / `put` on `Address` and `getBytes` / `putBytes` on raw bytes must hit the same slot.
- One module-level `Uint8Array(32)` named as the miss value. `get` and `getBytes` return that same reference when the address or the slot is absent. Callers must not write into it. Byte equality with classic is the consensus check. Reference equality of two misses is a binary-only property and gets its own assertion.
- `put` throws the classic strings: `Transient storage key must be 32 bytes long`, `Transient storage value cannot be longer than 32 bytes`. Store the value array as given, including a short value. Do not pad and do not copy. Classic does not.
- Undo entries: `{ addrKey, slotKey, prev }`. `prev` is the previous reference, or the shared zero when the slot was absent. `checkpoint` pushes `undo.length`. `commit` pops a mark and throws `Nothing to commit` when the mark stack is empty. `revert` pops, writes `prev` back, truncates, and throws `Nothing to revert` when empty.
- Start with one root mark at `0`, matching `_indices = [0]`. The first `commit()` succeeds and pops that root. The first `revert()` undoes every change since construction. A second `revert()` throws.
- `clear()` replaces the storage map and the undo array, and leaves the mark stack as it is. Classic `clear` does not touch `_indices`. Match that, and lock it with a test.
- `toJSON()` returns the same shape as classic: address string → slot hex → `bytesToHex(value)`.

`checkpoint` and `commit` allocate nothing besides the integer pushed or popped. `put` on a slot that already has an entry still pushes one undo record (classic journals every `put`).

### H. Barrel — `packages/evm/src/binary/index.ts`

Re-export the classes and functions above with relative `.ts` specifiers. Do not export the barrel from `src/index.ts`.

### I. Tests and finish gate

Vitest `assert`, present tense, titles unique inside the file. Area tag `[EVM/Binary]`. One spec per module. A deterministic generator lives in `packages/evm/test/binary/rng.ts` (32-bit multiply-and-add, seed in, integer out). Specs do not export helpers.

`test/binary/binaryStack.spec.ts`

- Empty `pop` and `peekAt(0)` throw `STACK_UNDERFLOW` (`.error`).
- `push` / `pop` round-trip; `pop` does not shrink `items.length` (`items.length === maxHeight` after pop).
- Overflow at 1024, and at a custom `maxHeight` of 3.
- `dup` underflow before overflow: a full stack of 2 with `maxHeight` 2, `dup(3)` throws underflow; `dup(1)` throws overflow.
- `swap(0)` keeps the only item; `swap(1)` exchanges the top two; `swap(2)` on a stack of 2 throws underflow.
- `exchange(1, 2)` on `[1n, 2n, 3n, 4n]` (4n on top) yields `[1n, 3n, 2n, 4n]`. Distances are below the top, so the top stays and the two slots under it swap. This is the EIP-8024 pair shape. Also `exchange(0, 1)` matches classic `Stack.exchange(0, 1)` on the same pushes (same calls on both classes).
- `toBigIntArray()` deep-equals classic `getStack()` after a mixed script, and does not share the backing store (`array.push` does not change `sp`).
- `pushBytes32` / `popBytes32` round-trip `0n`, `1n`, and `2n ** 256n - 1n` at offset 4 inside a 40-byte buffer. Neighbor bytes stay `0xa5`.
- Pool: `release` then `acquire` returns a stack with `length === 0` whose `items` reference is the released one. 33 releases at the cap leave the pool at 32 (the 33rd array is dropped). A `maxHeight` of 8 is not reused.
- Fuzz, 200 steps, seed `0x0202`: random `push` / `pop` / `dup` / `swap` / `exchange` / `peek` on a classic `Stack(32)` and a `BinaryStack(32)`, same arguments. On throw, both sides throw the same `.error` and the surviving `getStack()` / `toBigIntArray()` match.

`test/binary/binaryMemory.spec.ts`

- Fresh `wordCount === 0`, `byteLength() === 0`, `read(0, 3)` is three zero bytes.
- `write` then `read` matches classic `Memory` for: 3 bytes at offset 29, a write at offset 4096, a write that crosses a power-of-two boundary (offset 4090, length 32). Compare bytes, not `_store.length`.
- `size === 0` write and read leave `wordCount` at 0.
- `write` with a mismatched length throws `/size/`.
- `expandGas(0, 64, 3, 512)` returns `6`, `wordCount === 2`, `highestCost === 6`. A second call `(0, 96, 3, 512)` returns `3`, `wordCount === 3`, `highestCost === 9`. Formula check: `words * 3 + floor(words * words / 512)`.
- `expandGas(0, 0, 3, 512)` returns `0` and leaves `wordCount` at 0.
- `expandGas(2 ** 40, 32, 3, 512)` is not finite and leaves `wordCount` at 0.
- `readWord32` / `writeWord32` round-trip the same three values as the stack word test, including a word that starts at offset 31 (crosses 32).
- `writeByte(1, 0x1ab)` stores `0xab` and leaves neighbors 0.
- `writeSlice` past the end of a 2-byte source zero-pads. `CALLDATACOPY` shape: offset 0, src length 2, `len` 4 → `src[0], src[1], 0, 0`.
- `copyWithin` overlap: memory bytes `01 02 03 04`, copy dst 1, src 0, len 3 → `01 01 02 03`. And the grow case: `copyWithin(4090, 0, 16)` on a buffer whose first 16 bytes are `0x11` matches classic `read` + `write` of that range.
- `readSliceView` equals `read(..., true)` contents. Mutating the copy from `readSliceCopy` does not change a later read.

`test/binary/bytecodeAnalysis.spec.ts`

Oracle in the spec: the PUSH / `JUMPDEST` / EIP-8024 loop from `Interpreter._getValidJumpDestinations`, using `bytesToBigInt`, `setLengthRight`, and the real `isEIP8024*ImmediateValid` helpers. For each fixture, every classic `jumps[i] === 1` bit is set, every other in-range pc is clear, and `pushAt(pc)` equals `cachedPushes[pc]` (including `undefined`).

Fixtures, both `eip8024Active` false and true:

- Empty code.
- A lone `JUMPDEST` (`0x5b`) at 0, and one at the last byte.
- `JUMPDEST` hidden inside `PUSH2 0x5b5b` (must not be a dest). The byte after the PUSH is a dest.
- Truncated `PUSH2` with a single trailing `0xff` → `pushAt(1) === 0xff00n`. Truncated `PUSH1` at EOF stores nothing (no immediate byte) and does not throw.
- `PUSH32` of 32 `0xff` bytes, and `PUSH32` with 31 trailing bytes (right-pad one zero).
- EIP-8024: `0xe6` plus a valid immediate (`encodeEIP8024SingleImmediate(17)`), then `0x5b`. With the flag on, that `0x5b` is a dest and the immediate byte is not. With the flag off, the immediate byte is scanned as an opcode. Repeat for `0xe7` and for `0xe8` with `encodeEIP8024PairImmediate(1, 2)`.
- Invalid immediate `0x5b` after `0xe6`: the `0x5b` is a `JUMPDEST` even when the flag is on.
- `0xe6` as the last byte (no immediate): no throw, no skip.

Cache:

- Two `getBytecodeAnalysis` calls on the same reference return the same object.
- A one-byte-longer copy is a different analysis.
- `getBytecodeAnalysisByHash` on two distinct buffers with the same 32-byte hash and flag returns the same object. The 513th distinct hash evicts the oldest: the first hash misses afterward, the second still hits. The `:0` and `:1` flags do not share an entry.

`test/binary/forkConfig.spec.ts`

Build `Common` with `Mainnet` and an explicit hardfork.

- For Chainstart, Berlin, London, Shanghai, Cancun, Prague, Osaka, and Amsterdam: every `opcodeBaseGas[i]` equals `getOpcodesForHF(common).opcodeMap[i].opcodeInfo.fee` when `isInvalid` is false, otherwise `-1`. Spot-check `0x00 === 0` (STOP), `0x01 === 3` on Chainstart (ADD), `0x1b === -1` on Chainstart (SHL) and `3` on Constantinople, `0xfe === -1`, `0x5f === -1` on Berlin and `2` on Shanghai (PUSH0).
- `forkAtLeast(chainstart, 'berlin')` is false. `forkAtLeast(berlin, 'berlin')` is true. `forkAtLeast(chainstart, 'homestead')` is false.
- Chainstart `createInitCodeWordGas === 0` and `coldAccountAccessGas === 0` (missing params). Shanghai `createInitCodeWordGas === 2`. Prague `coldAccountAccessGas === 2600` and `warmStorageReadGas === 100`. Amsterdam `coldAccountAccessGas` equals `Number(common.param('coldaccountaccessGas'))` (EIP-8038 changes it; do not hard-code the new number).
- `eipFlags` has `EIP_FLAG_2929` set on Berlin and clear on Istanbul. `EIP_FLAG_3855` set on Shanghai. `EIP_FLAG_8024` set on Amsterdam and clear on Prague. Build each `Common` with `new Common({ chain: Mainnet, hardfork })`.
- Cache: two `getForkConfig` calls return the same reference. `setHardfork(Shanghai)` from Berlin returns a different object whose PUSH0 fee is `2`. `setEIPs([3855])` on a fresh Frontier `Common` (3855's minimum hardfork is chainstart) makes `0x5f` cost `2` on the next `getForkConfig`. `updateParams({ 1: { addGas: 9 } })` makes opcode `0x01` cost `9`. A thrown `setHardfork('not-a-fork')` leaves the cached fees unchanged.

`test/binary/binaryJournal.spec.ts`

Use two `SimpleStateManager` instances and two journals (`Journal` and `BinaryJournal`) on `Mainnet` / Spurious Dragon unless a case names another fork. Drive both with the same calls. Compare `isWarmedAddress`, `isWarmedStorage`, `accessList` entries, and `getAccount` after `cleanup`.

- Warm an address once: second `addWarmedAddress` does not change revert behavior (revert still drops it). A slot warm warms the address too.
- Always-warm address and slot survive `revert`. A normal warm address does not.
- Nested `checkpoint`, warm A, `checkpoint`, warm B, `revert`: A stays, B is gone. Then `commit` of the outer frame and a parent `revert`: A is gone too (commit keeps the child undo records).
- `commit` / `revert` with no prior `checkpoint` do not throw and do not change warmth.
- RIPEMD-160: create an empty account at another address before the checkpoint, `putAccount` the precompile inside the checkpoint, `revert`. After `cleanup` on Spurious Dragon the precompile is deleted (it stayed touched) and the other account remains. On Homestead, `cleanup` deletes neither.
- Access list: after `startReportingAccessList`, a warmed address and slot appear as unprefixed hex. An address warmed before reporting starts is absent.
- Preimages: a stub cast to `StateManagerInterface` whose `getAppliedKey` returns `keccak256(addressBytes)`. `startReportingPreimages` then `putAccount` stores `bytesToHex(hash)` → the raw address. A stub with no `getAppliedKey` throws `/preimage/`.
- Fuzz, 150 steps, seed `0x0206`, max depth 8: `checkpoint`, `commit`, `revert` (only when depth allows), `addWarmedAddress`, `addWarmedStorage`, `addAlwaysWarmAddress`. Compare warmth after every step. Use 4 distinct addresses and 4 slots.

`test/binary/binaryTransientStorage.spec.ts`

- `put` / `get` byte-equal classic `TransientStorage` for a 32-byte value, a short value, a missing address, and a missing slot.
- Two missing `getBytes` calls return the same reference. Classic returns fresh arrays; compare classic with `deepEqual` only.
- Bad key length and a 33-byte value throw the classic messages.
- Root mark: `put`, `commit`, value remains, second `commit` throws `/Nothing to commit/`. Fresh store: `put`, `revert`, value is zero, second `revert` throws `/Nothing to revert/`.
- Nested checkpoint: inner `put`, `revert` restores the outer value; outer `commit` then parent `revert` restores the value from before the outer checkpoint.
- `clear()` wipes values and leaves the mark stack: `checkpoint`, `put`, `clear`, `revert` throws or no-ops the same way classic does (classic will try to restore into a missing map — assert both throw, or both return, the same way). Do not "fix" classic.
- `toJSON()` deep-equals classic after two addresses and two slots.
- `getBytes` sees a `put(Address, …)` and the reverse.

Finish, from `packages/evm`:

1. `npm run tsc`
2. `npm run test:node` (the new specs run inside this; do not add a config entry)
3. `npm run lint:diff`
4. `npm run spellcheck`
5. Fill §3 with anything that diverged, and set this file plus `BINARY-EVM-PROGRESS.md` to `DONE` only when those four commands are green. Until then the implementer sets the status to `IN_PROGRESS` while working.

`WP-03` can assume: `acquireBinaryStack` / `releaseBinaryStack`, `BinaryMemory.expandGas` + word helpers, `getBytecodeAnalysis` / `getBytecodeAnalysisByHash`, `getForkConfig` / `forkAtLeast` / `EIP_FLAG_*`, and the byte warmth helpers on `BinaryJournal` and `BinaryTransientStorage`. It will attach the fork cache inside `EVM` and will not redo these structures.

---

## 3. Implementation Notes & Deviations (Implementer — Composer 2.5 + Coordinator Review)

1. **`BinaryJournal` (Coordinator rewrite):** Composer's initial implementation had copied classic `Journal`'s per-checkpoint `Set`/`Map` diff allocations. Rewritten to the planned flat append-only undo log (`_undoKind`/`_undoId`/`_undoSlot` parallel arrays, dense integer address IDs, `Uint8Array` warm flags, lazy slot sets) with zero allocations on `checkpoint()`/`commit()`/`revert()`/`addWarmedAddress()`, verified bit-for-bit against classic `Journal` across 150-step fuzz, 3-level nested commit/revert, RIPEMD-160 EIP-161 rules, access list reporting, and preimages.
2. **`BinaryMemory` (Coordinator fix):** Guarded `need > MAX_CAPACITY` (`2^30`) before `nextPowerOfTwo(need)` to eliminate a signed 32-bit `<<=` infinite loop on oversized requests, and added a zero-length early return on `read(offset, 0)` so zero-byte reads at huge offsets never expand the backing buffer.
3. **`BytecodeAnalysis` (Coordinator fix):** Sized `pushIndex` to `codeLength + 1` so a truncated `PUSH` at the final byte of code stores `0n` at `immediatePc === codeLength`, matching classic `cachedPushes[code.length]`. Fixed the 513-hash LRU eviction test so all 513 keys are distinct (`h[30]` + `h[31]`).
4. **`ForkConfig` (Coordinator fix):** Moved the `Number.isSafeInteger` assertion outside the missing-param `try/catch` in `paramNumber` so out-of-range numeric params throw instead of silently returning `0`. `compileForkConfig` loads `paramsEVM` on demand when `getOpcodesForHF` requires them.
5. **Browser-safe specs (Coordinator fix):** Replaced `import assert from 'node:assert'` with Vitest `assert` across all six `packages/evm/test/binary/*.spec.ts` files per `api-tests.mdc`.
6. **`BinaryTransientStorage`:** Shared `ZERO_32` miss buffer; `clear()` matches classic (mark stack untouched).
