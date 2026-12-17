/**
 * Compare Classic vs Binary EVM on a stateful contract (`runCall`) across
 * `SimpleStateManager` and `FlatStateManager`.
 *
 * Both state managers expose synchronous storage hooks (`getStorageSync` /
 * `putStorageSync`) that keep hot `SLOAD` and `SSTORE` opcodes inside the
 * synchronous `BinaryInterpreter` loop.
 */
import { Common, Hardfork, Mainnet } from '@ethereumjs/common'
import { createEVM } from '@ethereumjs/evm'
import { FlatStateManager, SimpleStateManager } from '@ethereumjs/statemanager'
import { Account, bytesToBigInt, bytesToHex, createAddressFromString } from '@ethereumjs/util'

import type { StateManagerInterface } from '@ethereumjs/common'

// Bytecode: update `slots` storage keys (SLOAD -> ADD -> SSTORE), emit LOG1, RETURN total.
function buildStorageLoop(slots: number): Uint8Array {
  return Uint8Array.from([
    0x60,
    slots, // PUSH1 slots        [i=slots]
    0x60,
    0x00, // PUSH1 0            [sum=0, i]
    0x5b, // JUMPDEST (pc=4)    [sum, i]
    0x81, // DUP2               [i, sum, i]
    0x15, // ISZERO
    0x60,
    0x1c, // PUSH1 28 (done)
    0x57, // JUMPI
    0x81, // DUP2               [i, sum, i]
    0x54, // SLOAD              [val, sum, i]
    0x60,
    0x05, // PUSH1 5            [5, val, sum, i]
    0x01, // ADD                [val+5, sum, i]
    0x80, // DUP1               [val+5, val+5, sum, i]
    0x83, // DUP4               [i, val+5, val+5, sum, i]
    0x55, // SSTORE             storage[i] = val+5; stack: [val+5, sum, i]
    0x01, // ADD                [sum', i]
    0x90, // SWAP1              [i, sum']
    0x60,
    0x01, // PUSH1 1
    0x90, // SWAP1
    0x03, // SUB                [i-1, sum']
    0x90, // SWAP1              [sum', i-1]
    0x60,
    0x04, // PUSH1 4 (loop)
    0x56, // JUMP
    0x5b, // JUMPDEST (pc=28)   [sum, 0]
    0x60,
    0x00, // PUSH1 0
    0x52, // MSTORE             mem[0] = sum
    0x60,
    0x01, // PUSH1 1 (topic)
    0x60,
    0x20, // PUSH1 32
    0x60,
    0x00, // PUSH1 0
    0xa1, // LOG1
    0x60,
    0x20, // PUSH1 32
    0x60,
    0x00, // PUSH1 0
    0xf3, // RETURN
  ])
}

async function runScenario(label: string, createState: () => StateManagerInterface) {
  const common = new Common({ chain: Mainnet, hardfork: Hardfork.Osaka })
  const caller = createAddressFromString('0x00000000000000000000000000000000000000ee')
  const contract = createAddressFromString('0x00000000000000000000000000000000000000c0')
  const code = buildStorageLoop(120)

  const setup = async (binary: boolean) => {
    const stateManager = createState()
    await stateManager.putAccount(caller, new Account(0n, 10n ** 18n))
    await stateManager.putAccount(contract, new Account(1n, 0n))
    await stateManager.putCode(contract, code)
    return createEVM({ common, stateManager, binary })
  }

  const classicEvm = await setup(false)
  const binaryEvm = await setup(true)
  const callOpts = { caller, to: contract, gasLimit: 10_000_000n }

  const runOnce = async (evm: typeof classicEvm) => {
    await evm.stateManager.checkpoint()
    const res = await evm.runCall(callOpts)
    await evm.stateManager.revert()
    return res
  }

  // Warm up
  await runOnce(classicEvm)
  await runOnce(binaryEvm)

  const runs = 15
  let t0 = performance.now()
  let classicRes = await runOnce(classicEvm)
  for (let i = 1; i < runs; i++) classicRes = await runOnce(classicEvm)
  const classicMs = performance.now() - t0

  t0 = performance.now()
  let binaryRes = await runOnce(binaryEvm)
  for (let i = 1; i < runs; i++) binaryRes = await runOnce(binaryEvm)
  const binaryMs = performance.now() - t0

  if (
    classicRes.execResult.exceptionError !== undefined ||
    binaryRes.execResult.exceptionError !== undefined
  ) {
    throw classicRes.execResult.exceptionError ?? binaryRes.execResult.exceptionError
  }

  const match =
    classicRes.execResult.executionGasUsed === binaryRes.execResult.executionGasUsed &&
    bytesToHex(classicRes.execResult.returnValue) ===
      bytesToHex(binaryRes.execResult.returnValue) &&
    (classicRes.execResult.logs?.length ?? 0) === (binaryRes.execResult.logs?.length ?? 0)

  console.log(`\n[${label}] (120 SLOAD + 120 SSTORE + LOG1 x ${runs} calls)`)
  console.log(
    `  Return : ${bytesToBigInt(binaryRes.execResult.returnValue)} | Logs: ${binaryRes.execResult.logs?.length ?? 0} | Gas: ${binaryRes.execResult.executionGasUsed} (match: ${match})`,
  )
  console.log(`  Classic: ${classicMs.toFixed(1)} ms`)
  console.log(
    `  Binary : ${binaryMs.toFixed(1)} ms -> ${(classicMs / binaryMs).toFixed(1)}x faster`,
  )
}

const main = async () => {
  await runScenario('SimpleStateManager', () => new SimpleStateManager())
  await runScenario('FlatStateManager', () => new FlatStateManager())
}

void main()
