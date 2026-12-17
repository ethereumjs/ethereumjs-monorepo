# @ethereumjs/vm `v10`

[![NPM Package][vm-npm-badge]][vm-npm-link]
[![GitHub Issues][vm-issues-badge]][vm-issues-link]
[![Actions Status][vm-actions-badge]][vm-actions-link]
[![Code Coverage][vm-coverage-badge]][vm-coverage-link]
[![Discord][discord-badge]][discord-link]

Ethereum execution engine in TypeScript — run signed transactions, replay or build full blocks, generate receipts, and validate state transitions from Frontier through **Osaka** and **Amsterdam**.

- **Spec-tested consensus execution** — passes official Ethereum execution-spec tests (`tests@v21.0.3`)
- **Full Amsterdam (Glamsterdam) ready** — Block Level Access Lists (EIP-7928), two-dimensional gas + `estimateTxGasDimensions()` (EIP-8037), transfer logs (EIP-7708), and builder requests (EIP-8282)
- **Opt-in Binary EVM (`binary: true`, experimental)** — accelerates bytecode and flat-state workloads with identical receipts, roots, and BAL output
- **Composable & browser-ready** — pair with Merkle, Simple, Flat, or RPC state backends; pure-JS `@noble/*` defaults with opt-in WASM/KZG

Runnable examples live in [`examples/`](./examples/) (offline mainnet block fixtures in [`examples/data/`](./examples/data/)).

## Installation

```shell
npm install @ethereumjs/vm
```

> **Note:** From Cancun onward, the EIP-4844 point-evaluation precompile (`0x0a`) requires an opt-in KZG library — see [KZG setup](../tx/README.md#kzg-setup).

## Choose your entry point

Use `@ethereumjs/vm` for transaction rules, receipts, gas accounting, and block transitions. For raw bytecode or message calls without tx rules, use [`@ethereumjs/evm`](../evm/README.md) (or access `vm.evm` directly).

| API | Use when |
| --- | --- |
| `runTx(vm, opts)` | Execute a single signed transaction (validation, gas, refunds, receipt) |
| `runBlock(vm, opts)` | Replay or validate a full block (txs, withdrawals, requests, BAL, roots) |
| `buildBlock(vm, opts)` | Incrementally add transactions and assemble a valid block header |

## Quick start

```ts
// ./examples/runTx.ts

import { Common, Hardfork, Mainnet } from '@ethereumjs/common'
import { createLegacyTx } from '@ethereumjs/tx'
import {
  createAccount,
  createAddressFromPrivateKey,
  createZeroAddress,
  hexToBytes,
} from '@ethereumjs/util'
import { createVM, runTx } from '@ethereumjs/vm'

const main = async () => {
  const common = new Common({ chain: Mainnet, hardfork: Hardfork.Prague })
  const vm = await createVM({ common })

  const senderKey = hexToBytes(`0x${'20'.repeat(32)}`)
  const sender = createAddressFromPrivateKey(senderKey)
  await vm.stateManager.putAccount(sender, createAccount({ nonce: 0n, balance: BigInt(1e18) }))

  const tx = createLegacyTx({
    gasLimit: 21000n,
    gasPrice: 1_000_000_000n,
    value: 1n,
    to: createZeroAddress(),
  }).sign(senderKey)

  const res = await runTx(vm, { tx })
  console.log(res.totalGasSpent) // 21000n - gas cost for simple ETH transfer
}

void main()
```

### Run or build blocks

```ts
// ./examples/runPoABlockFromTestdata.ts

/**
 * Offline block replay from bundled @ethereumjs/testdata fixtures (no RPC).
 */
import { createBlock } from '@ethereumjs/block'
import { Common, Mainnet } from '@ethereumjs/common'
import { mainnetBlocks } from '@ethereumjs/testdata'
import { bytesToHex } from '@ethereumjs/util'
import { createVM, runBlock } from '@ethereumjs/vm'

const main = async () => {
  const common = new Common({ chain: Mainnet, hardfork: 'chainstart' })
  const vm = await createVM({ common })

  const block = createBlock(mainnetBlocks[0], { common })
  const result = await runBlock(vm, { block, generate: true, skipHeaderValidation: true }) // we skip header validation since we are running a block without the full Ethereum history available
  console.log(`The state root for the block is ${bytesToHex(result.stateRoot)}`)
}

void main()
```

More block workflows: [`examples/buildBlock.ts`](./examples/buildBlock.ts) (incremental `buildBlock()`), [`examples/runBlockchain.ts`](./examples/runBlockchain.ts) (multi-block chain), [`examples/vmWithGenesisState.ts`](./examples/vmWithGenesisState.ts) (`@ethereumjs/genesis`), [`examples/runSolidityContract.ts`](./examples/runSolidityContract.ts).

## Binary EVM (experimental)

> **Experimental:** Classic EVM remains the default. Binary EVM's API and internals may evolve across releases; evaluate carefully before production use.

Opt in via `createVM({ binary: true })`, `createVM({ evmOpts: { binary: true } })`, or `BINARY_EVM=1` in Node (`binary: false` overrides the env var; `vm.shallowCopy()` preserves the setting).

```ts
import { Common, Hardfork, Mainnet } from '@ethereumjs/common'
import { FlatStateManager } from '@ethereumjs/statemanager'
import { createVM, runTx } from '@ethereumjs/vm'

const common = new Common({ chain: Mainnet, hardfork: Hardfork.Osaka })
const stateManager = new FlatStateManager({ common })
const vm = await createVM({ common, stateManager, binary: true })
// Run transactions with identical gas, receipts, roots, and BAL output
```

- **Where it shines:** compute-heavy contract batches on `FlatStateManager` / `SimpleStateManager` see **~3×–6×+** speedups; transfer-heavy blocks on `MerkleStateManager` are dominated by trie `keccak256` and `ecrecover` (pair with opt-in `@awasm/noble` via [`@ethereumjs/common`](../common/README.md#custom-cryptography-wasm--kzg) when hashing is the bottleneck).
- **Automatic fallback:** `step` listeners, `DEBUG=ethjs`, profiler, and `customOpcodes` transparently fall back to the classic interpreter — see the [fallback table in `@ethereumjs/evm`](../evm/README.md#binary-evm-experimental).
- **Runnable comparisons:** [`examples/binaryVm.ts`](./examples/binaryVm.ts), [`examples/binaryVmBlockScenarios.ts`](./examples/binaryVmBlockScenarios.ts) (Osaka + Amsterdam `stateRoot` / `receiptsRoot` / `blockAccessListHash` verification), or replay a bundled mainnet block with `BINARY_EVM=1 npx tsx examples/runMainnetBlock.ts 24476000`.

## Amsterdam hardfork

This section is the **canonical overview** for Amsterdam (Glamsterdam) support across EthereumJS. Full 14-EIP `Hardfork.Amsterdam` support ships with activation timestamps and fork hashes configured in `@ethereumjs/common` for **Sepolia** (active Oct 6, 2026), **Hoodi** (active Dec 15, 2026), and **Mainnet** (scheduled Jan 26, 2027, epoch `505600`).

**Release ↔ spec tracking**

| Release | Summary | EST fixtures | Date | Testnet |
| --- | --- | --- | --- | --- |
| `v10.1.2` (npm) | First experimental Amsterdam release: 9-EIP bundle, BAL APIs (7928), 2D block gas (8037). | [tests-bal@v7.1.0](https://github.com/ethereum/execution-specs/releases/tag/tests-bal@v7.1.0) | 2026-05-13 | [BAL devnet-7](https://notes.ethereum.org/@ethpandaops/bal-devnet-7) |
| `v10.1.3` (npm) | Close-to-ready Amsterdam preview: full 14-EIP bundle, builder requests (8282), `consumeBAL()`. | [tests-glamsterdam-devnet@v8.1.0](https://github.com/ethereum/execution-specs/releases/tag/tests-glamsterdam-devnet%40v8.1.0) | 2026-08-21 | glamsterdam-devnet-8 |
| `v10.2.0` (upcoming) | Full Amsterdam support aligned with `tests@v21.0.3` (Classic + Binary EVM passing Amsterdam & BPO transition suites), Sepolia/Hoodi/Mainnet activation timestamps & fork hashes, BAL fixes for rolled-back 7702 auths and reverted no-op writes. | [tests@v21.0.3](https://github.com/ethereum/execution-specs/releases/tag/tests%40v21.0.3) | 2026-12 | Sepolia, Hoodi, Mainnet (Jan 26, 2027) |

**Activate the full bundle:** `new Common({ chain: Mainnet, hardfork: Hardfork.Amsterdam })`.

| EIP | Summary | Documentation |
| --- | --- | --- |
| [2780](https://eips.ethereum.org/EIPS/eip-2780) | Intrinsic includes recipient/value extras; floor anchored on that base | [`@ethereumjs/tx`](../tx/README.md#amsterdam-validation) |
| [7708](https://eips.ethereum.org/EIPS/eip-7708) | ETH transfers and burns emit system logs | [below ↓](#eip-7708-eth-transfer-and-burn-logs-amsterdam) |
| [7778](https://eips.ethereum.org/EIPS/eip-7778) | Block gas accounting without refund subtraction | [below ↓](#eip-7778-block-gas-accounting-amsterdam) |
| [7843](https://eips.ethereum.org/EIPS/eip-7843) | `SLOTNUM` opcode + `slotNumber` header field | [`@ethereumjs/block`](../block/README.md#amsterdam-header-fields-eip-7843--eip-7928) |
| [7928](https://eips.ethereum.org/EIPS/eip-7928) | Block Level Access Lists (`blockAccessListHash`) | [below ↓](#eip-7928-block-level-access-lists-amsterdam) |
| [7954](https://eips.ethereum.org/EIPS/eip-7954) | Max contract / initcode size raised to 64 / 128 KiB | [`@ethereumjs/evm`](../evm/README.md#eip-7954-contract-and-initcode-size-limits-amsterdam) |
| [7976](https://eips.ethereum.org/EIPS/eip-7976) / [7981](https://eips.ethereum.org/EIPS/eip-7981) | Uniform calldata floor & access-list byte floor pricing | [`@ethereumjs/tx`](../tx/README.md#amsterdam-validation) |
| [7997](https://eips.ethereum.org/EIPS/eip-7997) | Deterministic CREATE2 factory (`0x4e59…956c`) | [below ↓](#eip-7997-deterministic-create2-factory-amsterdam) |
| [8024](https://eips.ethereum.org/EIPS/eip-8024) | `DUPN`, `SWAPN`, `EXCHANGE` stack opcodes | [`@ethereumjs/evm`](../evm/README.md#eip-8024-stack-opcodes-amsterdam) |
| [8037](https://eips.ethereum.org/EIPS/eip-8037) / [8038](https://eips.ethereum.org/EIPS/eip-8038) | Two-dimensional state gas + repriced state access | [below ↓](#eip-8037-state-creation-gas-cost-increase-amsterdam) |
| [8246](https://eips.ethereum.org/EIPS/eip-8246) | `SELFDESTRUCT` no longer burns ETH | EVM journal; suppresses EIP-7708 burn logs |
| [8282](https://eips.ethereum.org/EIPS/eip-8282) | Builder deposit/exit execution requests | [below ↓](#eip-8282-builder-execution-requests-amsterdam) |

### EIP-8037 State creation gas cost increase (Amsterdam)

EIP-8037 splits block gas into **regular** and **state** dimensions; header `gasUsed = max(block_regular_gas, block_state_gas)`.

> **Wallet gotcha:** A 1-wei transfer to a fresh account still costs 21,000 regular gas **plus ~183,600 state gas** (`120 × 1530`). Wallets assuming `gasLimit: 21_000` will OOG on first-touch recipients. Call `estimateTxGasDimensions(vm, tx)` to get `recommendedGasLimit` without executing:

```ts
const estimate = await estimateTxGasDimensions(vm, tx)
// { minimumGasLimit, estimatedStateGas, recommendedGasLimit }

const res = await runTx(vm, { tx, block })
// res.txRegularGas, res.txStateGas, res.blockGasSpent, res.totalGasSpent
```

| `RunTxResult` field | Meaning |
| --- | --- |
| `txRegularGas` | Regular-dimension total (`max(raw_regular, calldata_floor)`) |
| `txStateGas` | State-dimension total (net of create / selfdestruct refunds) |
| `blockGasSpent` | Amount counted toward block gas (EIP-7778, no tx refund subtraction) |
| `totalGasSpent` | Amount paid by the sender (refunds subtracted) |

Full runnable walkthrough: [`examples/runTxGasDimensions.ts`](./examples/runTxGasDimensions.ts). Opcode reservoir details: [`@ethereumjs/evm` EIP-8037](../evm/README.md#eip-8037-state-creation-gas-amsterdam). Requires EIP-7825 (`maxTransactionGasLimit`, active on Amsterdam).

### EIP-7928 Block Level Access Lists (Amsterdam)

When EIP-7928 is active, `runBlock()`, `runTx()`, and `buildBlock()` accumulate state accesses into a `BlockLevelAccessList` automatically:

- **Build (`generate: true` or `buildBlock()`):** read `result.blockLevelAccessList`; the header gets `blockAccessListHash = bal.hash()` (and `buildBlock()` defaults `slotNumber` from parent when omitted). Walkthrough: [`examples/runBlockBALGenerate.ts`](./examples/runBlockBALGenerate.ts), [`examples/buildBlockBAL.ts`](./examples/buildBlockBAL.ts).
- **Validate:** pass the execution payload's BAL via `RunBlockOpts.blockAccessList` (JSON, RLP bytes, or `BlockLevelAccessList`). Walkthrough: [`examples/runBlockBALValidate.ts`](./examples/runBlockBALValidate.ts).
- **Apply without execution:** `stateManager.consumeBAL(bal)` in [`@ethereumjs/statemanager`](../statemanager/README.md); offline parsing/validation in [`@ethereumjs/util`](../util/README.md#protocol-helpers-at-a-glance).

### EIP-7778 Block gas accounting (Amsterdam)

`RunTxResult.totalGasSpent` remains what the sender pays (after refunds). `RunTxResult.blockGasSpent` is what counts toward block `gasUsed` and **does not** subtract tx-level refunds (`blockGasSpent = max(totalGasSpent, floorCost)`). Receipt `cumulativeGasUsed` preserves pre-7778 refund semantics.

### EIP-7708 ETH transfer and burn logs (Amsterdam)

Value-bearing calls/creates emit system-address (`0xfff…fff`) `Transfer(address,address,uint256)` logs into `RunTxResult.receipt.logs` automatically. Walkthrough: [`examples/runTxTransferLogs.ts`](./examples/runTxTransferLogs.ts).

### EIP-8282 Builder execution requests (Amsterdam)

Appends builder deposit (`CLRequestType = 3`) and exit (`4`) CL requests via checked system calls during `accumulateRequests()`. Validating blocks fail if the system contracts are missing or revert; building (`generate: true`) yields empty requests. Custom Amsterdam pre-states must seed both contracts (a `STOP` stub suffices for local demos). Walkthrough: [`examples/eip8282BuilderRequests.ts`](./examples/eip8282BuilderRequests.ts).

### EIP-7997 Deterministic CREATE2 factory (Amsterdam)

Catalogues Nick's deployer at `0x4e59b44847b379578588920ca78fbf26c0b4956c` (`salt (32 B) || initcode`). Per the EIP, the VM **does not** auto-deploy it at the fork boundary — seed `nonce: 1` + runtime code in genesis/pre-state yourself. Walkthrough: [`examples/eip7997Create2Factory.ts`](./examples/eip7997Create2Factory.ts).

## Receipts and Event Logs

Logs use the same `Log` tuple (`[address, topics, data]`) as `@ethereumjs/evm`. Read them from `result.receipt.logs` (`runTx`) or `result.receipts[i].logs` + `result.logsBloom` (`runBlock`). Reverted transactions return empty receipt logs; for live observation including reverted frames, subscribe to `vm.evm.events.on('log')`.

## Block replay (RPC & offline fixtures)

```shell
npx tsx examples/runMainnetBlock.ts [blockNumber]             # offline fixtures: 24476000..24476009
npx tsx examples/runBlockWithRPC.ts <providerUrl> <blockNum>  # live RPC via RPCStateManager
```

> **Note:** Replaying recent mainnet blocks via `RPCStateManager` triggers thousands of RPC requests — watch provider rate limits.

## Observability & EIP activation

- **Lifecycle events:** `vm.events` emits `beforeBlock`, `afterBlock`, `beforeTx`, and `afterTx` (async listeners must call `resolve?.()`). Example: [`examples/eventListener.ts`](./examples/eventListener.ts). EVM-level `step`/`log` events live on `vm.evm.events`.
- **Debug logging:** `DEBUG=ethjs,vm:tx` (loggers: `vm:block`, `vm:tx`, `vm:tx:gas`, `vm:state` — `ethjs` must be included).
- **Single-EIP activation:** toggle EIPs on top of any fork via `new Common({ chain, hardfork, eips: [7702] })` — see [`examples/vmWithEIPs.ts`](./examples/vmWithEIPs.ts).

## Architecture & API

The VM is a thin orchestration layer with free-standing functions (`runTx(vm, opts)`, `runBlock(vm, opts)`, `buildBlock(vm, opts)`) over `evm`, `stateManager`, `blockchain`, and `common`:

| Module | Role |
| --- | --- |
| `vm.ts` / `constructors.ts` | Holds `evm`, `stateManager`, `blockchain`, `common`, `events`; `createVM()` |
| `runBlock.ts` / `buildBlock.ts` | Block replay, validation, withdrawals, EIP-7685/8282 requests, BAL, post-state |
| `runTx.ts` | Tx validation, intrinsic & 2D gas, `vm.evm.runCall`, refunds, receipts |

- Generated TypeDoc: [Documentation](./docs/README.md)
- Dual ESM/CJS builds (`dist/esm/`, `dist/cjs/`) · pure-JS browser-ready ([`examples/browser.html`](./examples/browser.html)) · Node.js ≥ 22
- VM consensus testing & internals: [packages/vm/DEVELOPER.md](./DEVELOPER.md) · [ARCHITECTURE.md](../../ARCHITECTURE.md) · [DEVELOPER.md](../../DEVELOPER.md)

## License

[MPL-2.0](<https://tldrlegal.com/license/mozilla-public-license-2.0-(mpl-2)>)

[discord-badge]: https://img.shields.io/static/v1?logo=discord&label=discord&message=Join&color=blue
[discord-link]: https://discord.gg/TNwARpR
[vm-npm-badge]: https://img.shields.io/npm/v/@ethereumjs/vm.svg
[vm-npm-link]: https://www.npmjs.com/package/@ethereumjs/vm
[vm-issues-badge]: https://img.shields.io/github/issues/ethereumjs/ethereumjs-monorepo/package:%20vm?label=issues
[vm-issues-link]: https://github.com/ethereumjs/ethereumjs-monorepo/issues?q=is%3Aopen+is%3Aissue+label%3A"package%3A+vm"
[vm-actions-badge]: https://github.com/ethereumjs/ethereumjs-monorepo/actions/workflows/build.yml/badge.svg?branch=master
[vm-actions-link]: https://github.com/ethereumjs/ethereumjs-monorepo/actions/workflows/build.yml
[vm-coverage-badge]: https://codecov.io/gh/ethereumjs/ethereumjs-monorepo/branch/master/graph/badge.svg?flag=vm
[vm-coverage-link]: https://codecov.io/gh/ethereumjs/ethereumjs-monorepo/tree/master/packages/vm
