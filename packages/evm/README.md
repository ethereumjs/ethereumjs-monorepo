# @ethereumjs/evm `v10`

[![NPM Package][evm-npm-badge]][evm-npm-link]
[![GitHub Issues][evm-issues-badge]][evm-issues-link]
[![Actions Status][evm-actions-badge]][evm-actions-link]
[![Code Coverage][evm-coverage-badge]][evm-coverage-link]
[![Discord][discord-badge]][discord-link]

TypeScript implementation of the Ethereum Virtual Machine — execute raw bytecode or message calls, plug in custom opcodes and precompiles, or opt into the synchronous **Binary EVM** fast interpreter.

- **Full hardfork coverage** — Frontier through **Osaka** (mainnet) and **Amsterdam** (14 EIPs, `tests@v21.0.3`)
- **Opt-in Binary EVM (`binary: true`, experimental)** — synchronous interpreter delivering **2×–13×** speedups on compute and flat-state workloads with automatic classic fallback
- **Extensible by design** — custom opcodes, custom precompiles, per-step tracing, live `log` events, and built-in opcode profiling
- **Pure JS by default** — audited `@noble/*` crypto, browser-ready; optional WASM accelerators (`@awasm/noble`, `mcl-wasm`, `rustbn-wasm`, KZG)

Runnable examples live in [`examples/`](./examples/) (including [`opcodes/`](./examples/opcodes/) and [`precompiles/`](./examples/precompiles/)).

## Installation

```shell
npm install @ethereumjs/evm
```

> **Note:** From Cancun onward, the EIP-4844 point-evaluation precompile (`0x0a`) requires an opt-in KZG library — see [KZG setup](../tx/README.md#kzg-setup).

## Choose your entry point

Use `@ethereumjs/evm` for raw bytecode or message calls without full transaction/block rules. For signed transactions, receipts, and block assembly, use [`@ethereumjs/vm`](../vm/README.md).

| API | Use when |
| --- | --- |
| `evm.runCode()` | Executing standalone bytecode (tests, sandboxes, opcode probes) |
| `evm.runCall()` | Full message path: checkpoints, value transfer, contract calls/creates, logs |

## Quick start

`createEVM()` ships with a default `SimpleStateManager` and mock blockchain:

```ts
// ./examples/runBytecode.ts

import { createEVM } from '@ethereumjs/evm'
import { hexToBytes } from '@ethereumjs/util'

const main = async () => {
  const evm = await createEVM()
  const res = await evm.runCode({ code: hexToBytes('0x6001') }) // PUSH1 01 -- simple bytecode to push 1 onto the stack
  console.log(res.executionGasUsed) // 3n
}

void main()
```

### Message calls with state (`runCall`)

```ts
// ./examples/runCallWithState.ts

import { createEVM } from '@ethereumjs/evm'
import { Account, bytesToHex, createAddressFromString, hexToBytes } from '@ethereumjs/util'

const main = async () => {
  const evm = await createEVM()
  const caller = createAddressFromString('0x00000000000000000000000000000000000000ee')
  const contract = createAddressFromString('0x00000000000000000000000000000000000000c0')

  // PUSH1 03 PUSH1 05 ADD — store 8 at memory[0], RETURN 32 bytes
  const code = hexToBytes('0x600360050160005260206000F3')
  await evm.stateManager.putCode(contract, code)
  await evm.stateManager.putAccount(caller, new Account(0n, 1_000_000_000_000n))

  const result = await evm.runCall({
    caller,
    to: contract,
    gasLimit: 100_000n,
  })

  console.log(`Return value: ${bytesToHex(result.execResult.returnValue)}`)
  console.log(`Gas used: ${result.execResult.executionGasUsed}`)
}

void main()
```

Pin a hardfork or toggle individual EIPs via `Common`:

```ts
import { Common, Hardfork, Mainnet } from '@ethereumjs/common'
import { createEVM } from '@ethereumjs/evm'

const common = new Common({ chain: Mainnet, hardfork: Hardfork.Amsterdam })
const evm = await createEVM({ common })
```

See [`examples/withBlockchain.ts`](./examples/withBlockchain.ts) for `MerkleStateManager` + `Blockchain` wiring and [`examples/activateEIP7702.ts`](./examples/activateEIP7702.ts) for single-EIP activation.

## Binary EVM (experimental)

> **Experimental:** The classic `Interpreter` remains the default production path. Binary EVM (`binary: true`) passes the full Prague, Osaka, and Amsterdam execution-spec test suites, but its API and internals may evolve across releases — evaluate carefully before production use.

`BinaryInterpreter` runs Frontier through Amsterdam bytecode in a synchronous inner loop with integer gas accounting, cached fork flags, pre-decoded jump analysis, and synchronous storage/account hooks on `SimpleStateManager` and `FlatStateManager`.

```ts
import { Common, Hardfork, Mainnet } from '@ethereumjs/common'
import { createEVM } from '@ethereumjs/evm'
import { hexToBytes } from '@ethereumjs/util'

const common = new Common({ chain: Mainnet, hardfork: Hardfork.Osaka })
const evm = await createEVM({ common, binary: true }) // or set BINARY_EVM=1 in Node

const res = await evm.runCode({ code: hexToBytes('0x600360050160005260206000f3'), gasLimit: 100_000n })
```

Explicit `binary: false` always overrides `BINARY_EVM=1`. Full runnable benchmarks and comparisons: [`examples/binaryEvm.ts`](./examples/binaryEvm.ts) (compute loop + fallback demo), [`examples/binaryEvmStateComparison.ts`](./examples/binaryEvmStateComparison.ts) (`SimpleStateManager` vs `FlatStateManager`), and [`@ethereumjs/vm` Binary EVM](../vm/README.md#binary-evm-experimental).

### Where it helps most

| Workload | Typical pure-JS speedup | Why |
| --- | --- | --- |
| Compute & memory loops (`ADD`/`MUL`/`MLOAD`/`MSTORE`/`MCOPY`) | **~6× – 13×** | Synchronous loop removes per-step promises and closures |
| Stateful contract calls (`FlatStateManager` / `SimpleStateManager`) | **~2× – 7×** | Sync state hooks keep hot `SLOAD`/`SSTORE` off the async queue |
| `KECCAK256` / precompile / full MPT `runBlock` | **~1× – 4×** pure JS (**up to ~11×** with WASM crypto) | Pure-JS crypto and trie hashing dominate; pair with opt-in `@awasm/noble` / `mcl-wasm` / `rustbn-wasm` |

### Automatic fallback

Any frame that needs features outside the synchronous fast loop transparently falls back to the classic `Interpreter` for that frame and resumes binary execution afterward:

| Trigger | Behavior |
| --- | --- |
| `step` event listeners attached | Runs classic while attached; resumes binary once removed |
| `DEBUG=ethjs` enabled | Runs classic so opcode/gas debug logs stay intact |
| `profiler: { enabled: true }` | Runs classic for per-opcode timing |
| `customOpcodes` configured | Runs classic so custom handlers run unchanged |
| `gasLimit` or `gasRefund` > `Number.MAX_SAFE_INTEGER` | Runs classic for arbitrary-precision `bigint` gas |
| EIP-6800 / EIP-7864 code-access witness charging | Runs classic for per-chunk witness accounting |

## Amsterdam

Full 14-EIP `Hardfork.Amsterdam` support aligned with `tests@v21.0.3` (Sepolia & Hoodi active, Mainnet scheduled Jan 26, 2027). Release ↔ spec tracking lives in [`@ethereumjs/vm` Amsterdam hardfork](../vm/README.md#amsterdam-hardfork).

| EIP | EVM-layer behavior | Reference |
| --- | --- | --- |
| [8024](https://eips.ethereum.org/EIPS/eip-8024) | `DUPN` (`0xe6`), `SWAPN` (`0xe7`), `EXCHANGE` (`0xe8`) stack opcodes + immediate helpers | [details ↓](#eip-8024-stack-opcodes-amsterdam) |
| [7843](https://eips.ethereum.org/EIPS/eip-7843) | `SLOTNUM` (`0x4b`) opcode reading block header `slotNumber` | [details ↓](#eip-7843-slotnum-opcode-amsterdam) |
| [7954](https://eips.ethereum.org/EIPS/eip-7954) | `maxCodeSize` 24 → 64 KiB; `maxInitCodeSize` 48 → 128 KiB | [details ↓](#eip-7954-contract-and-initcode-size-limits-amsterdam) |
| [7708](https://eips.ethereum.org/EIPS/eip-7708) | System-address `Transfer` logs on value-bearing `CALL`/`CREATE` | [details ↓](#eip-7708-eth-transfer-logs-amsterdam) |
| [8037](https://eips.ethereum.org/EIPS/eip-8037) / [8038](https://eips.ethereum.org/EIPS/eip-8038) | Two-dimensional state gas reservoir + repriced state access | [details ↓](#eip-8037-state-creation-gas-amsterdam) |
| [7928](https://eips.ethereum.org/EIPS/eip-7928) / [8246](https://eips.ethereum.org/EIPS/eip-8246) / [8282](https://eips.ethereum.org/EIPS/eip-8282) | `evm.blockLevelAccessList` accumulation · no-burn `SELFDESTRUCT` · builder requests | [`@ethereumjs/vm`](../vm/README.md#amsterdam-hardfork) |

### EIP-8024 stack opcodes (Amsterdam)

Adds `DUPN` (`0xe6`), `SWAPN` (`0xe7`), and `EXCHANGE` (`0xe8`), each taking a 1-byte immediate validated at decode time (invalid immediates halt as invalid opcodes). Exported helpers for assembly and disassembly: `encodeEIP8024SingleImmediate` / `decodeEIP8024SingleImmediate` (`n` in `17..235`), `encodeEIP8024PairImmediate` / `decodeEIP8024PairImmediate` (`1 <= n < m`, `n + m <= 30`), plus `isEIP8024SingleImmediateValid` / `isEIP8024PairImmediateValid`. Walkthrough: [`examples/opcodes/eip8024StackOpcodes.ts`](./examples/opcodes/eip8024StackOpcodes.ts).

### EIP-7843 SLOTNUM opcode (Amsterdam)

`SLOTNUM` (`0x4b`) pushes the block header's consensus `slotNumber` (defaults to `0n` when `runCode()` runs without a block). Walkthrough: [`examples/opcodes/eip7843SlotnumOpcode.ts`](./examples/opcodes/eip7843SlotnumOpcode.ts); header setup: [`@ethereumjs/block`](../block/README.md#amsterdam-header-fields-eip-7843--eip-7928).

### EIP-7954 contract and initcode size limits (Amsterdam)

Raises `maxCodeSize` from 24 KiB to **64 KiB** (`65536`) and `maxInitCodeSize` from 48 KiB to **128 KiB** (`131072`) automatically on `Hardfork.Amsterdam`. Read via `evm.common.param('maxCodeSize')`. Walkthrough: [`examples/eip7954MaxCodeSize.ts`](./examples/eip7954MaxCodeSize.ts).

### EIP-7708 ETH transfer logs (Amsterdam)

Value-bearing `CALL`/`CREATE` emits a system-address `Transfer(address,address,uint256)` log on `execResult.logs` even when the recipient has no code; filter them with `decodeEIP7708TransferLog(log)`. Because Amsterdam also activates EIP-8246, self-selfdestruct keeps its balance and emits no `Burn` log. Full walkthrough: [`examples/eip7708TransferLog.ts`](./examples/eip7708TransferLog.ts).

### EIP-8037 state-creation gas (Amsterdam)

Splits gas into **regular** and **state** dimensions. State-creating opcodes draw from `evm.stateGasReservoir` first and spill into `gas_left`; `runTx()` sizes the reservoir automatically, while standalone `runCall()` starts at `0` unless you set it. Exported helpers: `computeIntrinsicGasDimensions8037()`, `txExceedsAvailableBlockGas8037()`, `activeCostPerStateByte()`. Under EIP-8038, `SSTORE` charges access cost before the implicit storage read (`max(access cost, stipend + 1)`). Transaction-level dimensions & wallet `gasLimit` guidance: [`@ethereumjs/vm` EIP-8037](../vm/README.md#eip-8037-state-creation-gas-cost-increase-amsterdam).

## Customizing the EVM

Configure extensions through `createEVM(opts)`:

| Option | Purpose |
| --- | --- |
| `customOpcodes` | Add, override, or delete (`{ opcode: 0x01 }`) opcodes |
| `customPrecompiles` | Add, override, or delete (`{ address: '0x...' }`) precompiles; inspect via `evm.getPrecompile()` |
| `stateManager` / `blockchain` | Swap in any `StateManagerInterface` or `Blockchain` |
| `common` / `params` | Select fork/EIPs or override gas parameters (`paramsEVM`) |
| `bls` / `bn254` | Plug in optional WASM precompile backends (`MCLBLS` with `mcl-wasm`, `RustBN254` with `rustbn-wasm`) |

```ts
// ./examples/customOpcode.ts

import { createEVM } from '@ethereumjs/evm'
import { hexToBytes } from '@ethereumjs/util'

const main = async () => {
  const evm = await createEVM({
    customOpcodes: [
      {
        opcode: 0x21,
        opcodeName: 'PUSH_ONE',
        baseFee: 3,
        gasFunction(_runState, gas) {
          return gas
        },
        logicFunction(runState) {
          runState.stack.push(1n)
        },
      },
    ],
  })

  const res = await evm.runCode({
    code: hexToBytes('0x21'),
    gasLimit: 100_000n,
  })

  const [top] = res.runState!.stack.peek(1)
  console.log(`Stack top after custom opcode: ${top}`)
  console.log(`Gas used: ${res.executionGasUsed}`)
}

void main()
```

More customization examples: [`examples/precompiles/customPrecompile.ts`](./examples/precompiles/customPrecompile.ts) and [`examples/decodeOpcodes.ts`](./examples/decodeOpcodes.ts) (`getOpcodesForHF()`).

## Precompiles & optional WASM backends

All Ethereum precompiles through Osaka/Amsterdam are built in using audited pure-JS `@noble/curves` / `@noble/hashes` (including EIP-2537 BLS12-381, EIP-7823/7883 MODEXP, and EIP-7951 `secp256r1` P256VERIFY). Runnable demos live in [`examples/precompiles/`](./examples/precompiles/) (`bls12G1AddPrecompile.ts`, `modexpPrecompile.ts`, `p256VerifyPrecompile.ts`).

For pairing-heavy workloads, swap in `mcl-wasm` for BLS12-381 (or `rustbn-wasm` via `RustBN254` for BN254):

```ts
import { Common, Hardfork, Mainnet } from '@ethereumjs/common'
import { MCLBLS, createEVM } from '@ethereumjs/evm'
import * as mcl from 'mcl-wasm'

const common = new Common({ chain: Mainnet, hardfork: Hardfork.Prague })
await mcl.init(mcl.BLS12_381)
const bls = new MCLBLS(mcl)
bls.init()
const evm = await createEVM({ common, bls })
```

For WASM `keccak256`/`sha256` (`@awasm/noble`), configure `customCrypto` on [`@ethereumjs/common`](../common/README.md#custom-cryptography-wasm--kzg).

## Observability

### Events

`evm.events` ([EventEmitter3](https://github.com/primus/eventemitter3)) emits `beforeMessage`, `afterMessage`, `step`, `newContract`, and `log`. Async listeners receive a `resolve` callback that **must** be invoked (and must not throw, or state may be left inconsistent):

```ts
// ./examples/eventListener.ts

import { createEVM } from '@ethereumjs/evm'
import { createAddressFromString, hexToBytes } from '@ethereumjs/util'

const main = async () => {
  const evm = await createEVM()

  evm.events.on('beforeMessage', (event) => {
    console.log('synchronous listener to beforeMessage', event)
  })
  evm.events.on('afterMessage', (event, resolve) => {
    console.log('asynchronous listener to afterMessage', event)
    // we need to call resolve() to avoid the event listener hanging
    resolve?.()
  })
  const res = await evm.runCall({
    to: createAddressFromString('0x0000000000000000000000000000000000000000'),
    value: 0n,
    data: hexToBytes('0x6001'), // PUSH1 01 -- simple bytecode to push 1 onto the stack
  })
  console.log(res.execResult.executionGasUsed) // 0n
}

void main()
```

### Event Logs

Logs use a compact tuple across `@ethereumjs/evm` and `@ethereumjs/vm`:

```ts
type Log = [address: Uint8Array, topics: Uint8Array[], data: Uint8Array]
```

Bytecode `LOG*` demo: [`examples/emitLogs.ts`](./examples/emitLogs.ts).

#### Live tracing with the `log` event

Subscribe to `evm.events.on('log')` to observe both `LOG*` opcode logs and EIP-7708 synthetic transfer/burn logs (`origin: 'opcode' | 'callTransfer' | 'createTransfer' | 'selfdestructTransfer' | 'selfdestructBurn' | 'finalizationBurn'`). Note that events fire at emission time and are **not** retracted if an enclosing frame later reverts — correlate with `afterMessage` / `exceptionError` when you need committed logs only.

### Debug logging & profiling

- **Debug logs:** run with `DEBUG=ethjs,evm` (or finer filters: `evm:evm`, `evm:gas`, `evm:precompiles`, `evm:journal`, `evm:ops`, `evm:ops:sstore`). `ethjs` must be present to enable output.
- **Opcode profiler:** pass `profiler: { enabled: true }` to `createEVM()` to collect per-opcode and precompile timing (note: checkpoint commit cost is not attributed to individual `SSTORE` steps).

## Supported Hardforks

All Ethereum hardforks from `chainstart` (Frontier) through **Osaka** and **Amsterdam** (`DEFAULT_HARDFORK` is `prague` when omitted). Pass `hardfork` on `Common` to pin any fork.

## Supported EIPs

<details>
<summary>Full hardfork &amp; EIP index (Shanghai through Amsterdam + experimental)</summary>

- **Shanghai / Merge:** EIP-3651, EIP-3675, EIP-3855 (`PUSH0`), EIP-3860, EIP-4399, EIP-4895
- **Cancun:** EIP-1153 (`TLOAD`/`TSTORE`), EIP-4788, EIP-4844, EIP-5656 (`MCOPY`), EIP-6780, EIP-7516 (`BLOBBASEFEE`)
- **Prague:** EIP-2537 (BLS12-381), EIP-2935, EIP-6110, EIP-7002, EIP-7251, EIP-7623, EIP-7685, EIP-7691, EIP-7702
- **Osaka:** EIP-7594 (PeerDAS), EIP-7823, EIP-7825, EIP-7883, EIP-7918, EIP-7934, EIP-7939 (`CLZ`), EIP-7951 (`secp256r1`)
- **Amsterdam:** EIP-2780, EIP-7708, EIP-7778, EIP-7843 (`SLOTNUM`), EIP-7928 (BAL), EIP-7954, EIP-7976, EIP-7981, EIP-7997, EIP-8024, EIP-8037, EIP-8038, EIP-8246, EIP-8282 — canonical details in [`@ethereumjs/vm`](../vm/README.md#amsterdam-hardfork)
- **Experimental:** EIP-7709, EIP-7864 (unified binary tree)

</details>

## Architecture & API

| Area | Role |
| --- | --- |
| `evm.ts` / `journal.ts` | Message dispatch (`runCall`, `runCode`), checkpoints, precompile dispatch |
| `interpreter.ts` / `binary/` | Classic `Interpreter` and opt-in synchronous `BinaryInterpreter` |
| `bytecodeAnalysis.ts` | Shared jump-destination and `PUSH` immediate cache |
| `opcodes/` / `precompiles/` | Hardfork-gated opcode and precompile tables |

- Generated TypeDoc: [Documentation](./docs/README.md)
- Dual ESM/CJS builds (`dist/esm/`, `dist/cjs/`) · pure-JS browser-ready ([`examples/browser.html`](./examples/browser.html)) · Node.js ≥ 22
- Monorepo architecture & developer docs: [ARCHITECTURE.md](../../ARCHITECTURE.md) · [DEVELOPER.md](../../DEVELOPER.md)

## License

[MPL-2.0](<https://tldrlegal.com/license/mozilla-public-license-2.0-(mpl-2)>)

[discord-badge]: https://img.shields.io/static/v1?logo=discord&label=discord&message=Join&color=blue
[discord-link]: https://discord.gg/TNwARpR
[evm-npm-badge]: https://img.shields.io/npm/v/@ethereumjs/evm.svg
[evm-npm-link]: https://www.npmjs.com/package/@ethereumjs/evm
[evm-issues-badge]: https://img.shields.io/github/issues/ethereumjs/ethereumjs-monorepo/package:%20evm?label=issues
[evm-issues-link]: https://github.com/ethereumjs/ethereumjs-monorepo/issues?q=is%3Aopen+is%3Aissue+label%3A"package%3A+evm"
[evm-actions-badge]: https://github.com/ethereumjs/ethereumjs-monorepo/actions/workflows/build.yml/badge.svg?branch=master
[evm-actions-link]: https://github.com/ethereumjs/ethereumjs-monorepo/actions/workflows/build.yml
[evm-coverage-badge]: https://codecov.io/gh/ethereumjs/ethereumjs-monorepo/branch/master/graph/badge.svg?flag=evm
[evm-coverage-link]: https://codecov.io/gh/ethereumjs/ethereumjs-monorepo/tree/master/packages/evm
