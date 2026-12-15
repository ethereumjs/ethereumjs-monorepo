# WP-01: Benchmark Harness, `@ethereumjs/util` Binary Primitives & Stack Limb Bake-Off

- **Status:** `DONE`
- **Dependencies:** None
- **Packages Touched:** `@ethereumjs/util`, `@ethereumjs/statemanager` *(nested checkpoint `commit()` bugfix uncovered by `runBlock` bench)*, `@ethereumjs/evm` *(local benchmarks and bake-off only — no production EVM changes)*, `@ethereumjs/vm` *(local `runBlock` bench only)*
- **Coordinator:** Gemini 4 Neon
- **Planner:** Grok 4.7
- **Implementer:** Composer 2.5

---

## 1. Holistic Scope & Architectural Requirements

### Goal
Establish hard, reproducible performance baselines for the classic EVM, eliminate two glaring low-level byte conversion bottlenecks in `@ethereumjs/util` that hurt both classic and binary execution, and run an **empirical V8 bake-off on Node 22** to lock the exact 256-bit stack representation (`D-007`) before building `WP-02`.

### Architectural Boundaries & Invariants
- **Zero new dependencies** (`dependencies.mdc`).
- **Browser-safe production code** (`code-conventions.mdc`): no `node:*` imports in `packages/util/src/`.
- **Offset-aware binary helpers** (`binary-and-scale.mdc`): every new binary word helper takes `(buf: Uint8Array, offset = 0)`.
- **Classic EVM untouched:** No changes to `packages/evm/src/` in this WP.
- **CI benchmark discipline (`benchmarks.mdc`):** Heavy local suites use `*.local.bench.ts` so CI CodSpeed stays lean until `WP-06`.

---

### Track A — Local Binary-EVM Benchmark Suite (`packages/evm/benchmarks/binary-evm.local.bench.ts`)

Build a comprehensive, deterministic, in-memory Vitest benchmark suite (all fixtures constructed at module scope per `benchmarks.mdc`) measuring **five distinct workload shapes** so every later WP has an apples-to-apples scoreboard:

1. **Arithmetic & Bitwise Tight Loop:** Real EVM loop running 1,000+ iterations of `ADD`, `MUL`, `SUB`, `XOR`, `AND`, `SHL`, `SHR`, `LT`, `DUP`, `SWAP`, `JUMPI` (exercises pure interpreter dispatch, gas accounting, and 256-bit stack math).
2. **Memory & ABI Copy Loop:** Real EVM loop exercising `MSTORE`, `MLOAD`, `MSTORE8`, `MCOPY`, `CALLDATALOAD`, `CALLDATACOPY` across 4 KiB–32 KiB of memory (exercises memory expansion and 32-byte word conversions).
3. **`KECCAK256` Hashing Loop:** Real EVM bytecode hashing 64-byte and 1 KiB memory slices repeatedly (separates opcode/memory overhead from pure hashing cost).
4. **State & Multi-`CALL` Contract Workload (ERC-20-style):** Realistic bytecode performing selector dispatch (`PUSH4` + `EQ` + `JUMPI`), multiple `SLOAD` / `SSTORE` reads/writes, `LOG3`, and nested `CALL` / `STATICCALL` frames — benchmarked on **both** `SimpleStateManager` and `FlatStateManager`.
5. **Multi-Transaction Block Execution (`runBlock` / `runTx` loop):** 20 contract-call transactions in sequence on `FlatStateManager` and on `MerkleStateManager` (using `@ethereumjs/vm` or a matching `packages/vm/benchmarks/binary-vm.local.bench.ts` file if `packages/evm` does not depend on `@ethereumjs/vm`).

Record the classic EVM baseline numbers (`ops/s` and mean `ms`) in [`../BINARY-EVM-PROGRESS.md`](../BINARY-EVM-PROGRESS.md) §5.

---

### Track B — `@ethereumjs/util` Zero-Allocation Byte & 32-Byte Word Primitives

**Codebase findings (`packages/util/src/bytes.ts`):**
- `setLength` (`bytes.ts:139-142`) executes `new Uint8Array([...new Uint8Array(length - msg.length), ...msg])`, spreading every byte into a temporary JS Array on every `MSTORE`, `SLOAD`, `SSTORE`, `TLOAD`, `TSTORE`, and `LOG`!
- `bytesToBigInt` (`bytes.ts:59-75`) converts bytes → hex string → `BigInt("0x...")`, and `bigIntToBytes` (`bytes.ts:110-114`) converts bigint → `.toString(16)` → `padToEven` → `hexToBytes`.

Required work (100% backwards-compatible, S0/S2 safe):
1. **Fix `setLength` (`setLengthLeft` / `setLengthRight`) in `packages/util/src/bytes.ts`:**
   - Replace the spread-array construction with `const out = new Uint8Array(length); out.set(msg, right ? 0 : length - msg.length); return out`.
   - Preserve exact error behavior (`allowTruncate` default `false`, truncation via zero-copy slice views, returning `msg` when `msg.length === length`).
2. **Optimize `bytesToBigInt` and `bigIntToBytes` (or add verified fast paths) without hex-string intermediate allocations:**
   - Use `DataView` / big-endian 64-bit (`getBigUint64`) or 32-bit chunk accumulation for `bytesToBigInt` (preserving `littleEndian = true` and `BIGINT_CACHE` for 0–2 bytes, plus `assertIsBytes` check).
   - Use `DataView` / 64-bit shifts for `bigIntToBytes` / `bigIntToUnpaddedBytes` (verify exact parity on `0n`, 1-byte, 8-byte, 20-byte, 32-byte, and >32-byte `bigint` values, and negative/error edge cases).
3. **Add offset-aware 32-byte word helpers (`packages/util/src/bytes.ts`, exported from `index.ts`):**
   - `readBigIntFromBytes32(buf: Uint8Array, offset = 0): bigint` — reads a 32-byte big-endian unsigned 256-bit word via 4 × 64-bit reads (bounds-checked, zero hex allocations).
   - `writeBigIntToBytes32(value: bigint, target: Uint8Array, offset = 0): void` — writes a 256-bit unsigned integer (`0 <= value < 2^256`) in big-endian directly into `target[offset .. offset + 32]` with zero temporary allocations (throws if out of range or `offset + 32 > target.length`).
4. **Tests & API Snapshot:**
   - Add thorough unit + fuzz/round-trip tests in `packages/util/test/bytes.spec.ts` covering `0n`, `1n`, `2^64 - 1`, `2^128`, `2^256 - 1`, non-zero offsets, out-of-bounds, and negative inputs.
   - Update `config/public-api-snapshots/util.json` if required by snapshot tests.

---

### Track C — Empirical 256-Bit Stack Limb Bake-Off (Locking ADR `D-007`)

**Why this matters:** The single biggest architectural fork in `WP-02` and `WP-03` is how `BinaryStack` represents 256-bit EVM words in V8:
- **Candidate A — `Uint32Array` (8 × 32-bit limbs):** Flat `Uint32Array(1024 * 8)` (32 KiB). Zero heap allocations for `ADD`, `SUB`, `MUL` (32-bit multiply), `AND`, `OR`, `XOR`, `NOT`, `SHL`, `SHR`, `SAR`, `LT`, `GT`, `EQ`, `ISZERO`, `PUSH`, `DUP`, `SWAP`, `MLOAD`, `MSTORE`. Bridges to `BigInt` only for rare ops (`DIV`, `SDIV`, `MOD`, `SMOD`, `ADDMOD`, `MULMOD`, `EXP`, `SIGNEXTEND`).
- **Candidate B — `BigUint64Array` (4 × 64-bit limbs):** Flat `BigUint64Array(1024 * 4)` (32 KiB). Simpler carry math (4 limbs instead of 8), but V8 may allocate boxed `BigInt` objects on typed-array element loads/stores.
- **Candidate C — Flat `bigint[]` with integer `sp` + `BigInt.asUintN(256, ...)`:** Pre-sized `Array<bigint>(1024)`, zero `popN()` allocations, direct V8 `BigInt` operators (relying on V8's internal BigInt fast paths).

Required deliverable:
1. Add a self-contained local benchmark file `packages/evm/benchmarks/stack-bakeoff.local.bench.ts` implementing the core hot operations (`PUSH`, `DUP`, `SWAP`, `POP`, `ADD`, `SUB`, `MUL`, `AND`/`OR`/`XOR`, `LT`/`EQ`, `SHL`/`SHR`, `DIV`/`MOD`, `MLOAD`/`MSTORE` round-trip into a `Uint8Array` memory buffer) for all three candidates with identical correctness assertions.
2. Run the bake-off on Node 22 and record a clear results table (ops/sec + relative speedup + complexity trade-off) in [`../BINARY-EVM-PROGRESS.md`](../BINARY-EVM-PROGRESS.md) under **ADR `D-007`**.
3. Recommend and lock the winning candidate for `WP-02` (preferring the faster representation unless the gap is `< 15%` and the simpler design substantially reduces consensus bug surface).

---

### Acceptance Criteria & Quality Gates
1. `packages/util` tests pass 100%, `npm run tsc` passes in `util` and `evm`.
2. `packages/evm/benchmarks/binary-evm.local.bench.ts` and `stack-bakeoff.local.bench.ts` execute cleanly via Vitest bench mode.
3. Classic baseline numbers and `D-007` bake-off results are recorded in `packages/evm/BINARY-EVM-PROGRESS.md`.
4. `npm run lint:diff` and `npm run spellcheck` pass with zero errors.
5. `WP-02` status is ready to be promoted to `READY_FOR_PLANNING` by the Coordinator.

---

## 2. Concrete Implementation Plan (Planner — Grok 4.7)

Implement in this order: **B → C → D → E** (util is green), then **F → G → H → I** (bench files), then **J → K** (Node 22 numbers into the ledger). Item **A** is already decided. Item **L** is the finish gate.

`packages/util/src/index.ts` already does `export * from './bytes.ts'`. New helpers need no barrel edit. `packages/evm/src/**` stays as it is. Benchmarks sit outside each package `tsconfig.json` `include`, so `npm run tsc` does not see them; the Vitest bench command is their typecheck.

### A. Decisions locked with this plan

1. **Fork.** Every workload uses `new Common({ chain: Mainnet, hardfork: Hardfork.Prague })`. `runBlock` is called with `setHardfork: false`. A block number of `1` with hardfork re-resolution would leave Prague and reject `MCOPY`.
2. **Where the files live.** `@ethereumjs/evm` has no `@ethereumjs/vm` dependency and must not gain one. Workloads 1–4 and the stack bake-off stay under `packages/evm/benchmarks/`. Workload 5 is `packages/vm/benchmarks/binary-vm.local.bench.ts`. The vm bench imports the shared fixture with a relative path (`../../evm/benchmarks/binaryEvmFixtures.ts`). Package `exports` do not expose that file. No new dependency.
3. **When to measure.** Record §5 after the util fixes land. Both engines will share those helpers, so the classic column must already include them.
4. **Repeatable samples.** Vitest bench has no `beforeAll`. Build every VM, contract, and block at module scope. The `bench()` callback is only the hot path.
   - Stateless workloads (arithmetic, memory, keccak): one discarded run, then two runs whose `executionGasUsed` match, `exceptionError === undefined`, and gas above the floor in item G.
   - Stateful workloads (contract, `runBlock`): wrapper below. One discarded run, then two runs whose gas matches. `runBlock` commits its inner journal checkpoint, so a second sample would otherwise keep going on a spent nonce.
   - EIP-2929 warmth on the long-lived journal may stay warm after the discarded run. That is the steady state later WPs must copy. `originalStorageCache.clear()` inside the wrapper keeps EIP-2200 storage gas on the same footing every sample.
5. **Limb layout used by the bake-off** (the winner is still `D-007`, filled in item K). Little-endian limbs: limb 0 is the least-significant limb. `Uint32Array` index is `sp * 8 + limb` for limb `0..7`. `BigUint64Array` index is `sp * 4 + limb` for limb `0..3`. Memory byte order stays big-endian. Conversion happens only in `PUSH`, `MLOAD`, `MSTORE`, `DIV`, and `MOD`.
6. **Node 22.** `D-006` and the CodSpeed job both measure Node 22. This machine's version manager currently has v20.20.2, v24.15.0, and v26.11.1. Install 22 for the measurement commands only (`nvm install 22` when `nvm ls 22` is empty, then `nvm exec 22 …`). Leave the default alias where it is. If `process.version` does not start with `v22.`, leave `D-007` empty.

```ts
export async function runStable(
  stateManager: StateManagerInterface,
  body: () => Promise<void>,
): Promise<void> {
  await stateManager.checkpoint()
  stateManager.originalStorageCache.clear()
  try {
    await body()
  } finally {
    await stateManager.revert()
  }
}
```

### B. `setLength` (`packages/util/src/bytes.ts`)

Replace the spread-array branch inside the existing private `setLength` (lines 124–144). Keep the signature, the `allowTruncate` default, the error string, and the `msg.length === length` return of the same reference.

```ts
if (msg.length < length) {
  const out = new Uint8Array(length)
  out.set(msg, right ? 0 : length - msg.length)
  return out
}
return msg
```

Keep the overflow branch as it is today: `right ? msg.subarray(0, length) : msg.subarray(-length)`. That preserves two current edges:

- Left truncate to length `0` uses `subarray(-0)`, which is `subarray(0)`, so the view is the whole buffer.
- Right truncate to length `0` uses `subarray(0, 0)`, an empty view.

`setLengthLeft` / `setLengthRight` stay thin wrappers. A negative `length` still throws from `new Uint8Array(length)` the same way the spread path did.

### C. Hex-free `bytesToBigInt` and `bigIntToBytes`

Stay in `packages/util/src/bytes.ts`. Keep `assertIsBytes`, `littleEndian = false`, and `BIGINT_CACHE` for one- and two-byte values.

`bytesToBigInt`:

- Length `0` returns `BIGINT_0`.
- Big-endian length 1: `BIGINT_CACHE[bytes[0]]`. Length 2: `BIGINT_CACHE[bytes[0] * 256 + bytes[1]]`.
- Little-endian length 1: same cache slot. Length 2: `BIGINT_CACHE[bytes[1] * 256 + bytes[0]]`. Today's code reverses into a copy and then uses the big-endian cache formula; these slots match that result. `[0x01, 0x02, 0x03]` little-endian stays `0x030201n`.
- Longer inputs: one `DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)`. Big-endian: fold a `length % 8` prefix one byte at a time, then `getBigUint64(i, false)` and `<< 64n`. Little-endian: `getBigUint64(i, true)` from the start with a running shift, then the tail bytes. Do not `slice()` or `reverse()` the caller's buffer.

`bigIntToBytes`:

- `num < 0n` throws `EthereumJSErrorWithoutCode` with `Cannot convert negative bigint to Uint8Array. Given: ${num}` (same text as `toBytes`). No test locks the old hex-parser message.
- `0n` returns `Uint8Array.of(0)` for both byte orders. `bigIntToUnpaddedBytes(0n)` stays the empty array because it still calls `unpadBytes`. This is the RLP canonical-zero split. Leave that split in place.
- Otherwise write the minimal big-endian length with 64-bit stores: count bytes, allocate once, `setBigUint64` on each aligned chunk from the right, then the leading leftover bytes. `DataView` is on that new buffer. `littleEndian === true` finishes with `out.reverse()` on the new buffer only.
- Values wider than 32 bytes stay supported (`2n ** 256n` is 33 bytes).

`bigIntToUnpaddedBytes` stays `unpadBytes(bigIntToBytes(value))`. `bytesToInt` stays a `Number(bytesToBigInt(...))` wrapper and still throws above 53 bits.

### D. 32-byte word helpers, changelog, snapshot

Add these next to the other `DataView` helpers in `bytes.ts`. Both take `(buf, offset = 0)`. Build the view with `new DataView(buf.buffer, buf.byteOffset + offset, 32)` so a `subarray` works. Call `assertIsBytes` first.

```ts
const WORD_BYTES = 32
const WORD_LIMIT = 1n << 256n

export function readBigIntFromBytes32(buf: Uint8Array, offset = 0): bigint
export function writeBigIntToBytes32(value: bigint, target: Uint8Array, offset = 0): void
```

- `readBigIntFromBytes32` reads four big-endian `getBigUint64` slots at 0, 8, 16, and 24, shifted by `192n`, `128n`, `64n`, and `0n`. It does not pad a short buffer.
- `writeBigIntToBytes32` throws when `value < 0n` or `value >= WORD_LIMIT`. It stores `(value >> 192n) & 0xffffffffffffffffn` and the three lower limbs with `setBigUint64`. `0n` clears all 32 bytes. Return type is `void`.
- Offset checks: `Number.isInteger(offset) && offset >= 0 && offset + 32 <= buf.length`. Otherwise throw `EthereumJSErrorWithoutCode`. Suggested text: `readBigIntFromBytes32 out of range: offset ${offset}, length ${buf.length}` and the matching `writeBigIntToBytes32` sentences for bounds and for `value out of range`.
- JSDoc: one-line summary, `@param` for `offset` (default `0`, byte index into `buf`), `@throws` for the range checks. No `{Type}` tags.

`packages/util/CHANGELOG.md`, under `## Unreleased` / `### @ethereumjs/util`, one bullet: faster `setLengthLeft` / `setLengthRight` and hex-free `bytesToBigInt` / `bigIntToBytes`; new `readBigIntFromBytes32` and `writeBigIntToBytes32`.

Regenerate `config/public-api-snapshots/util.json` with `node --import tsx/esm scripts/regenerate-public-api-snapshots.mjs`. The diff is those two names only: `readBigIntFromBytes32` immediately before `readResponseBytesWithLimit`, `writeBigIntToBytes32` immediately after `withdrawalToBytesArray`. Then `node --import tsx/esm --test scripts/public-api-snapshot.spec.mjs`.

### E. Util tests

Vitest `assert`, titles in present tense, unique inside the file. Extend the files that already own these functions. New export surface gets its own file (`api-tests.mdc`).

`packages/util/test/bytes/padding.spec.ts`

- `returns the same Uint8Array when the length already matches` (`assert.strictEqual` on the reference).
- `pads without mutating the input`.
- `left truncate with allowTruncate shares the tail bytes` (write through the view, the source tail changes).
- `right truncate with allowTruncate shares the head bytes`.
- `left truncate to length 0 with allowTruncate keeps the full view`.
- `right truncate to length 0 with allowTruncate returns an empty view`.

`packages/util/test/bytes/bigint.spec.ts`

Keep the existing cases. Add:

- `bigIntToBytes(0n) is a single zero byte`, including `littleEndian: true`.
- `bigIntToBytes() rejects a negative bigint` matching `/Cannot convert negative bigint/`.
- Round-trip `0n`, `1n`, `2n ** 64n - 1n`, a 20-byte value, `2n ** 256n - 1n`, and `2n ** 256n` through `bytesToBigInt(bigIntToBytes(n))`.
- `bigIntToBytes(0x1234n, true)` deep-equals `Uint8Array.of(0x34, 0x12)`.
- A `subarray` view: parent `[0xaa, 0x01, 0x02, 0x03, 0xbb]`, view bytes `[0x01, 0x02, 0x03]`, result `0x010203n`. This fails if `DataView` ignores `byteOffset`.
- Little-endian 9-byte input is not mutated (extend the existing 3-byte case).
- One fuzz `it`. Oracle stays in the test file and still uses `bytesToHex` / `BigInt('0x…')` / `hexToBytes`, with empty hex mapping to `0n` and `0n` mapping to a single `0x00` byte. Lengths `0, 1, 2, 3, 7, 8, 9, 15, 16, 20, 31, 32, 33, 64`, bytes `(i * 17 + 3) & 0xff`, both byte orders, plus `[0x00, 0x00, 0x01]`. Put the length and byte order in the assert message.

`packages/util/test/bytes/word.spec.ts` (`[Util/Bytes]: readBigIntFromBytes32` and `writeBigIntToBytes32`)

- Round-trip `0n`, `1n`, `2n ** 64n - 1n`, `2n ** 128n`, `(2n ** 256n) - 1n` at offset `0` and offset `4` on a 40-byte buffer.
- Surrounding bytes stay `0xa5` when the write starts at offset `4` (`buf[3]` and `buf[36]`).
- `readBigIntFromBytes32(buf.subarray(4, 36), 0)` matches the write at offset `4`.
- `writeBigIntToBytes32(0n, …)` yields 32 zero bytes.
- Throws on offset `0` with length `31`, offset `-1`, offset `1.5`, value `-1n`, value `1n << 256n`.
- A non-`Uint8Array` throws `/This method only supports Uint8Array/`.

### F. Shared bytecode fixture

`packages/evm/benchmarks/binaryEvmFixtures.ts` (not a `*.bench.ts`, so Vitest will not treat it as a suite).

`assemble(source: string): Uint8Array`

- One instruction per line. `//` comments and blank lines ignored.
- A label is a token ending in `:` on its own line or as a prefix (`loop:` then `JUMPDEST`).
- `PUSH1` / `PUSH2` / `PUSH4` / `PUSH20` immediates are `0x…` hex or a decimal. `PUSH2 @name` is a 2-byte big-endian label address. Throw if the address does not fit in 16 bits or the opcode is unknown.
- Two passes: sizes first, then encode. First instruction of every jump target is `JUMPDEST`.
- Module-scope check: `assemble('PUSH1 0x01\nPUSH1 0x01\nADD\nSTOP')` equals `hexToBytes('0x600160010100')`.

Programs (assemble these strings; do not hand-patch offsets):

**Arithmetic, 4096 iterations.** Stack on entry to the loop is `[acc, counter]` with the counter on top. Body is `SWAP`, `MUL 3`, `SUB 1`, `AND 0xff`, `SHL 1`, `SHR 1`, `XOR 7`, `SWAP`, `ADD 1`, `JUMP`.

```
PUSH1 0x01
PUSH1 0x00
loop:
JUMPDEST
DUP1
PUSH2 0x1000
LT
ISZERO
PUSH2 @end
JUMPI
SWAP1
PUSH1 0x03
MUL
PUSH1 0x01
SUB
PUSH1 0xff
AND
PUSH1 0x01
SHL
PUSH1 0x01
SHR
PUSH1 0x07
XOR
SWAP1
PUSH1 0x01
ADD
PUSH2 @loop
JUMP
end:
JUMPDEST
STOP
```

**Memory copy.** Countdown of 256. Expansion immediate is `0x0FE0` for 4 KiB (4096 − 32) and `0x7FE0` for 32 KiB (32768 − 32). Jump offsets stay valid because both immediates are `PUSH2`. Call data is 128 bytes of `0x11`.

```
PUSH1 0x01
PUSH2 0x7FE0
MSTORE
PUSH2 0x0100
loop:
JUMPDEST
PUSH1 0xab
PUSH1 0x20
MSTORE8
PUSH1 0x40
MLOAD
PUSH1 0x60
MSTORE
PUSH1 0x20
PUSH1 0x80
PUSH1 0xa0
MCOPY
PUSH1 0x00
CALLDATALOAD
PUSH1 0xc0
MSTORE
PUSH1 0x20
PUSH1 0x00
PUSH1 0xe0
CALLDATACOPY
PUSH1 0x01
SWAP1
SUB
DUP1
PUSH2 @loop
JUMPI
POP
STOP
```

**Keccak.** 64 iterations. 64-byte case: `MSTORE` at `0x20`, then `PUSH1 0x40` / `PUSH1 0x00` / `KECCAK256`. 1 KiB case: `MSTORE` at `0x03E0` (1024 − 32), then `PUSH2 0x0400` / `PUSH1 0x00` / `KECCAK256`. `KECCAK256` pops offset then length, so push the length first. `POP` the hash.

```
PUSH1 0x01
PUSH2 0x03E0
MSTORE
PUSH2 0x0040
loop:
JUMPDEST
PUSH2 0x0400
PUSH1 0x00
KECCAK256
POP
PUSH1 0x01
SWAP1
SUB
DUP1
PUSH2 @loop
JUMPI
POP
STOP
```

**Contract pair.** Addresses match the existing evm bench style: token `0xcc` × 20, callee `0xdd` × 20, caller `0xee` × 20 via `createAddressFromString`.

Token dispatcher shifts `CALLDATALOAD` of byte 0 by 224, compares `PUSH4 0xa9059cbb` (`transfer`) and `PUSH4 0x70a08231` (`balanceOf`). Miss path is `PUSH1 0` / `PUSH1 0` / `REVERT`.

`transfer` (selector on the stack already consumed):

- `call data[36] + SLOAD slot 0`, then `SSTORE` slot 0. Push the sum, then the key (`SSTORE` pops the key first).
- `SLOAD slot 1 + 1`, `SSTORE` slot 1. Same push order.
- `MSTORE` the amount at 0. `LOG3` push order: topic3 `0`, topic2 `0`, topic1 `CALLER`, size `32`, offset `0`.
- Left-align `0x70a08231` with `SHL 224` and `MSTORE` it at offset 32.
- `CALL` the callee. Push order: retSize `0`, retOffset `0`, argsSize `4`, argsOffset `32`, value `0`, address `PUSH20` of the callee, gas `PUSH2 0xffff`. `POP` the success flag. `STOP`.

`balanceOf`: `SLOAD` slot 0, `MSTORE` at 0, `RETURN` 32 bytes.

Callee:

- `MSTORE` the same left-aligned selector at 0.
- `STATICCALL` the token. Push order: retSize `32`, retOffset `32`, argsSize `4`, argsOffset `0`, value `0`, `PUSH20` of the token, gas `PUSH2 0xffff`. `POP`.
- `SLOAD slot 0 + 1`, `SSTORE` slot 0. `STOP`.

If the smoke run reverts on out-of-gas inside `CALL` / `STATICCALL`, raise that gas immediate. Keep the opcode mix.

`setupContractState(stateManager)`:

- Caller account, balance `10n ** 18n`, nonce `0n`.
- Token and callee accounts, nonce `1n`, balance `0n`, code from the assembler.
- Token slot `0` (32 zero bytes) value `setLengthLeft(bigIntToBytes(1000n), 32)`. `putAccount` before `putCode` / `putStorage`.

Transfer call data is 68 bytes: `a9059cbb`, then 32 bytes with a trailing `0x01` address word, then 32 bytes with a trailing `0x01` amount.

Export `runStable`, `pragueCommon()`, the code constants, the addresses, both call-data buffers, and `setupContractState`.

### G. Classic evm benches

`packages/evm/benchmarks/binary-evm.local.bench.ts`

Follow `packages/evm/benchmarks/evm.bench.ts`: top-level `await createEVM`, `bench` / `describe` from `vitest`. One simple EVM (`createEVM({ common })`, default `SimpleStateManager`) and one flat EVM (`new FlatStateManager({ common })` with no resident cap, passed as `stateManager`).

| `bench` name | Code | `gasLimit` | Floor after the discarded run |
| --- | --- | --- | --- |
| `classic arithmetic loop` | arithmetic | `2_000_000n` | `executionGasUsed > 10_000n` |
| `classic memory copy 4kib` | memory, `0x0FE0` | `5_000_000n` | `> 5_000n` |
| `classic memory copy 32kib` | memory, `0x7FE0` | `5_000_000n` | `> 5_000n` |
| `classic keccak256 64b` | keccak 64 | `3_000_000n` | `> 5_000n` |
| `classic keccak256 1kib` | keccak 1 KiB | `3_000_000n` | `> 5_000n` |
| `classic erc20 simple` | token `runCode` on the simple EVM | `2_000_000n` | `> 5_000n` |
| `classic erc20 flat` | same `runCode` on the flat EVM | `2_000_000n` | `> 5_000n` |

`runCode` fields: `code` is the token runtime for the contract benches (the account also has that code), `data` is the transfer call data, `to` is the token, `caller` is the funded caller, `gasLimit` from the table. Contract benches call `runStable`. The others call `runCode` directly.

Module-scope smoke, before `describe`: discarded run, then two runs, `exceptionError === undefined`, equal `executionGasUsed`, floor from the table. A failed smoke means the bytecode or the wrapper is wrong; fix that before timing.

### H. Classic `runBlock` benches

`packages/vm/benchmarks/binary-vm.local.bench.ts`

Two VMs, one block, two benches: `classic runBlock 20tx flat` and `classic runBlock 20tx merkle`.

- `new FlatStateManager({ common })` and `new MerkleStateManager({ common })` (in-memory trie, no custom DB). `await setupContractState` on each. `createVM({ common, stateManager })`.
- Sender key: the 32-byte `0x46` key already used in `packages/vm/benchmarks/vm.bench.ts`. `privateToAddress`. Put that account at nonce `0` with balance `10n ** 18n` inside `setupContractState` only if the sender equals the fixture caller; otherwise fund this sender as well. Twenty `createLegacyTx(...).sign(privateKey)` with nonces `0..19`, `gasPrice: 10n`, `gasLimit: 200_000n`, `to: token`, `value: 0n`, `data: transfer call data`, `{ common }`.
- `createBlock({ header: { number: 1n, gasLimit: 30_000_000n, baseFeePerGas: 1n, timestamp: 0n, parentBeaconBlockRoot: new Uint8Array(32) }, transactions, withdrawals: [] }, { common })`. `gasPrice` is above `baseFeePerGas`. `skipBlockValidation: true` skips the transactions-trie check.
- Each sample: `runStable(vm.stateManager, () => runBlock(vm, { block, skipBlockValidation: true, setHardfork: false }))`.
- Smoke: discarded run, then two runs, equal `result.gasUsed`, `gasUsed > 100_000n`. `runBlock` does not call `blockchain.putBlock` (only `buildBlock` does), so the same block object is safe to repeat once state is reverted.

### I. Stack bake-off

`packages/evm/benchmarks/stack-bakeoff.local.bench.ts`

Three machines, same program, same memory length (256). `run()` starts with `memory.fill(0)` and `sp = 0`.

| Id | Storage |
| --- | --- |
| C, oracle | `Array<bigint>(1024)` filled with `0n` once at construction. Ops write `stack[sp]` / `stack[sp - 1]` and change `sp`. No `push` / `pop` that resizes the array. |
| A | `Uint32Array(1024 * 8)` |
| B | `BigUint64Array(1024 * 4)` |

Hot ops read and write the typed-array element in place. Do not stage a limb op through a temporary `bigint[]` except `PUSH`, `DIV`, and `MOD`.

Pool (immutable), index fits in one byte:

`0n, 1n, 2n, 3n, 7n, 8n, 31n, 32n, 63n, 64n, 128n, 255n, 256n, 0xffn, 2^32-1, 2^64-1, 2^128, 2^256-1`.

Program bytecode, module scope: opcode byte, plus one immediate byte for `PUSH` / `MLOAD` / `MSTORE`.

| Byte | Op | Effect |
| --- | --- | --- |
| 1 | `PUSH` | push `pool[imm]`, already in `0 .. 2^256-1` |
| 2 | `POP` | `sp--` |
| 3 | `DUP1` | copy `sp - 1` |
| 4 | `SWAP1` | swap the top two |
| 5–12 | `ADD SUB MUL AND OR XOR LT EQ` | pop two, push one. `LT` / `EQ` push `1n` or `0n`. `SUB` and `MUL` wrap with `BigInt.asUintN(256, …)` on C. |
| 13–14 | `SHL SHR` | top is the shift, next is the value. If the shift is `>= 256`, the result is `0`. `BigInt.asUintN(256, value << shift)` is wrong for a shift of 256 or more: it keeps the low 256 bits. |
| 15–16 | `DIV MOD` | divisor `0` yields `0` (EVM). A and B pack limbs to a `bigint`, divide, and unpack. |
| 17–18 | `MLOAD MSTORE` | immediate is a pool index whose value is the byte offset (`0`, `32`, `64`, or `128` only). `MSTORE` pops the value. `MLOAD` pushes. C calls `writeBigIntToBytes32` / `readBigIntFromBytes32`. A uses eight `setUint32` / `getUint32`. B uses four `setBigUint64` / `getBigUint64`. Limb 0 is the least-significant limb, so it sits at the right end of the 32 bytes. |

`MUL` on A uses 16-bit partial products, not a 32×32→32 multiply. Each partial product of two 16-bit halves fits in a safe integer. Accumulate an 8×8 long multiplication and keep the low 8 limbs. `ADD` on A is an 8-step carry with `>>> 0`. `SHL` / `SHR` on A: if any limb above limb 0 is non-zero, or limb 0 is `>= 256`, write zeros; otherwise shift across the 8 limbs.

Build three programs:

- **mixed** (decision metric): 256 repeats of `PUSH a, PUSH b, ADD, DUP1, PUSH c, MUL, SUB, PUSH mask, AND, PUSH mask, OR, XOR, PUSH 1, LT, EQ, PUSH shift, SHL, PUSH shift, SHR, DUP1, SWAP1, PUSH offset, MSTORE, PUSH offset, MLOAD, PUSH d, DIV, PUSH 0, MOD, POP`, with pool indexes rotating by the repeat index. Include at least one `SHL` by `256n` and one divisor of `0n`.
- **arithmetic:** the same bundle with the `DIV`, `MOD`, `MLOAD`, and `MSTORE` steps removed.
- **memory:** `PUSH value, MSTORE, MLOAD, POP` on the four offsets, 256 repeats.

At module load, step all three machines in lockstep against C for the mixed program. Throw `Error` with the step index and opcode on the first mismatch of `sp`, of any live word, or of any memory byte. A machine that cannot match C is disqualified; do not time it.

`bench` names: `stack bigint mixed`, `stack uint32 mixed`, `stack uint64 mixed`, and the same three prefixes for `arithmetic` and `memory`. The callback calls `run()` once.

Winner, from **mixed** ops/sec only. Let `gap(fast, slow) = (ops(fast) - ops(slow)) / ops(slow)`. Simpler means less consensus-bug surface: C, then B, then A.

1. If C is fastest, lock C.
2. Otherwise let `fast` be the faster of A and B. If `gap(fast, C) < 0.15`, lock C.
3. Otherwise if `gap` between A and B is under `0.15` in both directions, lock B.
4. Otherwise lock `fast`.

Show that arithmetic in the `D-007` note. Arithmetic-only and memory-only columns are context, not a second vote.

### J. How to run the local suites

`config/vitest-bench.mts` excludes `**/*.local.bench.ts` on both `test.exclude` and `test.benchmark.exclude`. Leave that file as it is so CodSpeed stays lean.

Add `config/vitest-bench-local.mts` that imports the base config and drops only the `**/*.local.bench.ts` exclude entry from both lists. CI never passes this config.

From the repo root, on Node 22:

```sh
nvm exec 22 npx vitest bench --run -c ./config/vitest-bench-local.mts \
  packages/evm/benchmarks/binary-evm.local.bench.ts \
  packages/evm/benchmarks/stack-bakeoff.local.bench.ts \
  packages/vm/benchmarks/binary-vm.local.bench.ts
```

Copy ops/sec and mean time from that table. Also record Node 22 `process.version`, `process.versions.v8`, and the model string of the first CPU from `node:os`.

### K. What to write back into the ledger

`packages/evm/BINARY-EVM-PROGRESS.md`

- §5 cells, shape `12_345 ops/s (0.081 ms)`:
  - Arithmetic row ← `classic arithmetic loop`
  - Memory row ← `classic memory copy 32kib`
  - Keccak row ← `classic keccak256 1kib`
  - ERC-20 simple ← `classic erc20 simple`
  - ERC-20 flat ← `classic erc20 flat`
  - `runBlock` flat ← `classic runBlock 20tx flat`
  - `runBlock` merkle ← `classic runBlock 20tx merkle`
- Under the table, one machine line: Node version, V8 version, CPU model.
- One sentence for the steady-state wrapper (`checkpoint`, `originalStorageCache.clear()`, body, `revert`) and the sibling numbers that do not have their own row (`classic memory copy 4kib`, `classic keccak256 64b`).
- New ADR row **`D-007`**: the locked candidate, the 15% arithmetic, and a 3×3 table (C / A / B by mixed / arithmetic / memory) with ops/sec. Date it. `WP-02` reads this row for `BinaryStack`.
- Chronological log entry once the gates in item L are green. Set `WP-01` to `DONE` only then. Leave `WP-02` at `SCOPED`; the coordinator promotes it.
- Cross-package touch queue: `@ethereumjs/util` → done, with the commit subject once there is a commit. This plan does not ask for a commit.

### L. Gates

From the repo root unless noted:

1. `cd packages/util && npm run test:node && npm run tsc`
2. `cd packages/evm && npm run tsc` (source is unchanged; this is the regression check)
3. `npm run lint:diff`
4. `npm run spellcheck`
5. The public-API snapshot test from item D
6. The Node 22 bench command from item J, smokes included (a smoke throw fails the file at load)

Out of scope for this WP: `packages/evm/src/**`, classic `Interpreter` / `Stack` / `Memory`, any `createEVM({ binary: true })` option, EST fixtures, new dependencies, WASM, and editing `config/vitest-bench.mts`. Do not fill `D-007` from Node 24 or Node 26 output.

---

## 3. Implementation Notes & Deviations (Implementer — Composer 2.5 + Coordinator Review)

- **Stack bake-off (Coordinator rewrite):** The initial Composer implementation routed `Uint32Array` and `BigUint64Array` ops through `new Uint8Array(32)` + `BigInt` pack/unpack and had stack-underflow/immediate-misalignment bugs in the test programs. Rewritten with genuine in-place zero-allocation `Uint32Array` (16-bit half-limb `MUL`, carry/borrow `ADD`/`SUB`, bitwise/shifts, 8× `DataView` `getUint32`/`setUint32`) and `BigUint64Array` limb loops, balanced programs exercising `shift >= 256` and `DIV`/`MOD` by `0`, and strict step-by-step lockstep verification against Candidate C. On Node v22.24.0, **Candidate C** still wins **mixed** by **1.56×** (14,997 vs 9,619 vs 9,618 ops/s) and **arithmetic** by **1.18×**, confirming `D-007`.
- **Contract fixture & smoke assertions (Coordinator fix):** Restored missing `LOG3` in `TOKEN_SOURCE`, fixed selector `DUP1` (so `balanceOf` no longer underflows), fixed 6-argument `STATICCALL` + selector `MSTORE` in `CALLEE_SOURCE`, added revert-on-call-failure guards, restored the `5_000n` memory gas floor (measured ~23.2k–27.9k), and verified `exceptionError === undefined` + `logs.length === 1` across `binary-evm` and all 20 `runBlock` txs in `binary-vm`.
- **`FlatStateManager.commit()` nested checkpoint bugfix (Coordinator fix):** `binary-vm.local.bench.ts` exposed that `FlatStateManager.commit()` dropped inner delta frames instead of merging them into the parent frame, causing outer `revert()` to miss inner-committed writes (and requiring an artificial `resetSender` workaround). Fixed `commitDeltaStack()` in `packages/statemanager/src/flatStateManager.ts` with regression coverage in `packages/statemanager/test/flatStateManager.spec.ts` and removed `resetSender`.
- **`@ethereumjs/util` polish (Coordinator fix):** Added a 32-byte big-endian fast path and `length < 8` no-`DataView` branch in `bytesToBigInt`, replaced the 32-step byte-length loop in `bigIntByteLengthBE` with 64-bit chunks + `Math.clz32`, delegated `toBytes(bigint)` to `bigIntToBytes`, and added write-bounds and byte-length-boundary tests.
- **VM bench:** Prague system contracts for `runBlock` receipts are installed manually; `generate: true` on block creation; `runStable` now cleanly reverts all 20 tx nonces and storage mutations on both `FlatStateManager` and `MerkleStateManager`.
