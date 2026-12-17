/**
 * Compare Classic vs Binary VM across three realistic `runBlock` scenarios:
 *
 * 1. Compute-heavy contract block (Osaka, MerkleStateManager):
 *    EVM execution dominates -> large speedup, identical state & receipts roots.
 * 2. Plain ETH transfer block (Osaka, MerkleStateManager):
 *    Zero contract bytecode -> MPT hashing & pure-JS ecrecover dominate (~1x).
 * 3. Experimental Amsterdam block (EIP-7928 BAL + EIP-8037 gas dimensions):
 *    Verifies identical stateRoot, gasUsed, and blockAccessListHash.
 */
import { createBlock } from '@ethereumjs/block'
import { Common, Hardfork, Mainnet } from '@ethereumjs/common'
import { MerkleStateManager } from '@ethereumjs/statemanager'
import { createLegacyTx } from '@ethereumjs/tx'
import {
  Account,
  bytesToHex,
  createAddressFromPrivateKey,
  createAddressFromString,
  hexToBytes,
} from '@ethereumjs/util'
import { createVM, runBlock } from '@ethereumjs/vm'

// Bytecode: run 1,200 arithmetic + memory iterations, then store final value in slot 0.
function buildHeavyContract(): Uint8Array {
  return Uint8Array.from([
    0x61,
    0x04,
    0xb0, // PUSH2 1200        [count]
    0x60,
    0x01, // PUSH1 1           [acc=1, count]
    0x5b, // JUMPDEST (pc=5)   [acc, count]
    0x81, // DUP2
    0x15, // ISZERO
    0x60,
    0x21, // PUSH1 33 (done)
    0x57, // JUMPI
    0x60,
    0x03, // PUSH1 3
    0x02, // MUL
    0x81, // DUP2
    0x18, // XOR
    0x80, // DUP1
    0x60,
    0x00, // PUSH1 0
    0x52, // MSTORE
    0x50, // POP
    0x60,
    0x00, // PUSH1 0
    0x51, // MLOAD
    0x90, // SWAP1
    0x60,
    0x01, // PUSH1 1
    0x90, // SWAP1
    0x03, // SUB
    0x90, // SWAP1
    0x60,
    0x05, // PUSH1 5 (loop)
    0x56, // JUMP
    0x5b, // JUMPDEST (pc=33)  [acc, 0]
    0x60,
    0x00, // PUSH1 0
    0x55, // SSTORE
    0x00, // STOP
  ])
}

const senderKey = hexToBytes(`0x${'20'.repeat(32)}`)
const sender = createAddressFromPrivateKey(senderKey)
const contract = createAddressFromString('0x00000000000000000000000000000000000000c0')
const recipient = createAddressFromString('0x00000000000000000000000000000000000000aa')

async function runBlockPair(
  label: string,
  hardfork: Hardfork,
  txCount: number,
  callContract: boolean,
) {
  const common = new Common({ chain: Mainnet, hardfork })
  const code = buildHeavyContract()

  const transactions = Array.from({ length: txCount }, (_, nonce) =>
    createLegacyTx(
      {
        nonce,
        gasPrice: 10n,
        gasLimit: callContract ? 1_000_000n : 300_000n,
        value: callContract ? 0n : 1n,
        to: callContract ? contract : recipient,
      },
      { common },
    ).sign(senderKey),
  )

  const block = createBlock(
    {
      header: {
        number: 1n,
        gasLimit: 30_000_000n,
        baseFeePerGas: 1n,
        timestamp: 0n,
        parentBeaconBlockRoot: new Uint8Array(32),
      },
      transactions,
      withdrawals: [],
    },
    { common, skipConsensusFormatValidation: true },
  )

  const execute = async (binary: boolean) => {
    const stateManager = new MerkleStateManager({ common })
    await stateManager.putAccount(sender, new Account(0n, 10n ** 18n))
    if (callContract) {
      await stateManager.putAccount(contract, new Account(1n, 0n))
      await stateManager.putCode(contract, code)
    }
    const vm = await createVM({ common, stateManager, binary })
    const start = performance.now()
    const res = await runBlock(vm, {
      block,
      generate: true,
      skipBlockValidation: true,
      setHardfork: false,
    })
    for (const txRes of res.results) {
      if (txRes.execResult.exceptionError !== undefined) {
        throw txRes.execResult.exceptionError
      }
    }
    return { res, elapsedMs: performance.now() - start }
  }

  // Warm up once
  await execute(false)
  await execute(true)

  const classic = await execute(false)
  const binary = await execute(true)

  const stateMatch = bytesToHex(classic.res.stateRoot) === bytesToHex(binary.res.stateRoot)
  const receiptMatch = bytesToHex(classic.res.receiptsRoot) === bytesToHex(binary.res.receiptsRoot)
  const gasMatch = classic.res.gasUsed === binary.res.gasUsed

  console.log(`\n[${label}]`)
  console.log(
    `  Gas used      : ${binary.res.gasUsed} (match: ${gasMatch}, stateRoot: ${stateMatch}, receiptsRoot: ${receiptMatch})`,
  )
  if (binary.res.blockLevelAccessList !== undefined) {
    const balMatch =
      bytesToHex(classic.res.blockLevelAccessList!.hash()) ===
      bytesToHex(binary.res.blockLevelAccessList.hash())
    const tx0 = binary.res.results[0]!
    console.log(
      `  Amsterdam BAL : ${bytesToHex(binary.res.blockLevelAccessList.hash())} (match: ${balMatch})`,
    )
    console.log(`  Tx[0] 8037 gas: regular=${tx0.txRegularGas}, state=${tx0.txStateGas}`)
  }
  console.log(`  Classic VM    : ${classic.elapsedMs.toFixed(1)} ms`)
  console.log(
    `  Binary VM     : ${binary.elapsedMs.toFixed(1)} ms -> ${(classic.elapsedMs / binary.elapsedMs).toFixed(1)}x faster`,
  )
}

const main = async () => {
  await runBlockPair(
    'Osaka — 20 compute-heavy contract txs (MerkleStateManager)',
    Hardfork.Osaka,
    20,
    true,
  )
  await runBlockPair(
    'Osaka — 20 plain ETH transfers (MerkleStateManager)',
    Hardfork.Osaka,
    20,
    false,
  )
  await runBlockPair(
    'Amsterdam — 10 contract txs + EIP-7928 BAL + EIP-8037',
    Hardfork.Amsterdam,
    10,
    true,
  )
}

void main()
