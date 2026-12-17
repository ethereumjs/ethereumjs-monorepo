import { Common, Hardfork, Mainnet } from '@ethereumjs/common'
import { FlatStateManager } from '@ethereumjs/statemanager'
import { createLegacyTx } from '@ethereumjs/tx'
import {
  Account,
  createAddressFromPrivateKey,
  createAddressFromString,
  hexToBytes,
} from '@ethereumjs/util'
import { createVM, runTx } from '@ethereumjs/vm'

// Bytecode: run 600 arithmetic iterations, store the result in slot 0, and return it.
function buildContractCode(): Uint8Array {
  return Uint8Array.from([
    0x61,
    0x02,
    0x58, // PUSH2 600         [count]
    0x60,
    0x01, // PUSH1 1           [acc=1, count]
    0x5b, // JUMPDEST (pc=5)   [acc, count]
    0x81, // DUP2
    0x15, // ISZERO
    0x60,
    0x19, // PUSH1 25 (done)
    0x57, // JUMPI
    0x60,
    0x03, // PUSH1 3
    0x02, // MUL
    0x81, // DUP2
    0x01, // ADD
    0x90, // SWAP1
    0x60,
    0x01, // PUSH1 1
    0x90, // SWAP1
    0x03, // SUB
    0x90, // SWAP1
    0x60,
    0x05, // PUSH1 5 (loop)
    0x56, // JUMP
    0x5b, // JUMPDEST (pc=25)  [acc, 0]
    0x80, // DUP1
    0x60,
    0x00, // PUSH1 0
    0x55, // SSTORE            storage[0] = acc
    0x60,
    0x00, // PUSH1 0
    0x52, // MSTORE
    0x60,
    0x20, // PUSH1 32
    0x60,
    0x00, // PUSH1 0
    0xf3, // RETURN
  ])
}

const main = async () => {
  const common = new Common({ chain: Mainnet, hardfork: Hardfork.Osaka })
  const senderKey = hexToBytes(`0x${'20'.repeat(32)}`)
  const sender = createAddressFromPrivateKey(senderKey)
  const contract = createAddressFromString('0x00000000000000000000000000000000000000c0')
  const code = buildContractCode()

  const txs = Array.from({ length: 20 }, (_, nonce) =>
    createLegacyTx({ nonce, gasLimit: 500_000n, gasPrice: 10n, to: contract }, { common }).sign(
      senderKey,
    ),
  )

  const runBatch = async (binary: boolean) => {
    const stateManager = new FlatStateManager({ common })
    await stateManager.putAccount(sender, new Account(0n, 10n ** 18n))
    await stateManager.putAccount(contract, new Account(1n, 0n))
    await stateManager.putCode(contract, code)

    const vm = await createVM({ common, stateManager, binary })
    const start = performance.now()
    let totalGas = 0n
    for (const tx of txs) {
      const res = await runTx(vm, { tx })
      if (res.execResult.exceptionError !== undefined) {
        throw res.execResult.exceptionError
      }
      totalGas += res.totalGasSpent
    }
    return { totalGas, elapsedMs: performance.now() - start }
  }

  // Warm up once, then compare Classic vs Binary VM
  await runBatch(false)
  await runBatch(true)
  const classic = await runBatch(false)
  const binary = await runBatch(true)

  console.log(`Total gas   : ${binary.totalGas} (match: ${classic.totalGas === binary.totalGas})`)
  console.log(`Classic VM  : ${classic.elapsedMs.toFixed(1)} ms (${txs.length} signed txs)`)
  console.log(
    `Binary VM   : ${binary.elapsedMs.toFixed(1)} ms (${txs.length} signed txs) -> ${(classic.elapsedMs / binary.elapsedMs).toFixed(1)}x faster`,
  )
}

void main()
