import { createBlock } from '@ethereumjs/block'
import { Common, Hardfork, Mainnet } from '@ethereumjs/common'
import { FlatStateManager, MerkleStateManager } from '@ethereumjs/statemanager'
import { createLegacyTx } from '@ethereumjs/tx'
import {
  Account,
  createAddressFromPrivateKey,
  createAddressFromString,
  hexToBytes,
} from '@ethereumjs/util'
import { bench, describe } from 'vitest'

import {
  TOKEN_ADDR,
  TRANSFER_CALLDATA,
  pragueCommon,
  runStable,
  setupContractState,
} from '../../evm/benchmarks/binaryEvmFixtures.ts'
import { wasmCustomCrypto } from '../../evm/benchmarks/wasmCustomCrypto.ts'
import { createVM, runBlock } from '../src/index.ts'
import {
  CONSOLIDATION_REQUEST_SYSTEM_CONTRACT_CODE,
  WITHDRAWAL_REQUEST_SYSTEM_CONTRACT_CODE,
} from '../src/systemContracts.ts'

import type { StateManagerInterface } from '@ethereumjs/common'

const common = pragueCommon()
const privateKey = hexToBytes('0x4646464646464646464646464646464646464646464646464646464646464646')
const sender = createAddressFromPrivateKey(privateKey)

const WITHDRAWAL_REQUEST_ADDR = createAddressFromString(
  '0x00000961EF480EB55E80D19AD83579A64C007002',
)
const CONSOLIDATION_REQUEST_ADDR = createAddressFromString(
  '0x0000BBDDC7CE488642FB579F8B00F3A590007251',
)

async function installPragueRequestContracts(sm: StateManagerInterface): Promise<void> {
  for (const [address, code] of [
    [WITHDRAWAL_REQUEST_ADDR, WITHDRAWAL_REQUEST_SYSTEM_CONTRACT_CODE],
    [CONSOLIDATION_REQUEST_ADDR, CONSOLIDATION_REQUEST_SYSTEM_CONTRACT_CODE],
  ] as const) {
    await sm.putAccount(address, new Account(1n, 0n))
    await sm.putCode(address, code)
  }
}

async function buildVm(sm: FlatStateManager | MerkleStateManager) {
  await setupContractState(sm)
  await installPragueRequestContracts(sm)
  await sm.putAccount(sender, new Account(0n, 10n ** 18n))
  return createVM({ common, stateManager: sm })
}

class FlatBenchStateManager extends FlatStateManager {
  async getStateRoot(): Promise<Uint8Array> {
    return new Uint8Array(32)
  }
}

const flatSm = new FlatBenchStateManager({ common })
const merkleSm = new MerkleStateManager({ common })
const flatVm = await buildVm(flatSm)
const merkleVm = await buildVm(merkleSm)
const flatVmBinary = await createVM({ common, stateManager: flatSm, binary: true })
const merkleVmBinary = await createVM({ common, stateManager: merkleSm, binary: true })

const transactions = Array.from({ length: 20 }, (_, nonce) =>
  createLegacyTx(
    {
      nonce,
      gasPrice: 10n,
      gasLimit: 200_000n,
      to: TOKEN_ADDR,
      value: 0n,
      data: TRANSFER_CALLDATA,
    },
    { common },
  ).sign(privateKey),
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
  { common },
)

async function smokeRunBlock(vm: typeof flatVm): Promise<void> {
  await runStable(vm.stateManager, async () => {
    const res = await runBlock(vm, {
      block,
      skipBlockValidation: true,
      setHardfork: false,
      generate: true,
    })
    if (res.results.length !== 20) {
      throw new Error(`runBlock warmup expected 20 tx results, got ${res.results.length}`)
    }
    for (let i = 0; i < res.results.length; i++) {
      const txRes = res.results[i]!
      if (txRes.execResult.exceptionError !== undefined) {
        throw new Error(`runBlock warmup tx ${i} failed: ${txRes.execResult.exceptionError.error}`)
      }
      if ((txRes.execResult.logs?.length ?? 0) !== 1) {
        throw new Error(`runBlock warmup tx ${i} expected 1 LOG3`)
      }
    }
  })
  let gasA = 0n
  let gasB = 0n
  await runStable(vm.stateManager, async () => {
    gasA = (
      await runBlock(vm, { block, skipBlockValidation: true, setHardfork: false, generate: true })
    ).gasUsed
  })
  await runStable(vm.stateManager, async () => {
    gasB = (
      await runBlock(vm, { block, skipBlockValidation: true, setHardfork: false, generate: true })
    ).gasUsed
  })
  if (gasA !== gasB || gasA <= 100_000n) {
    throw new Error(`runBlock smoke failed gas=${gasA} vs ${gasB}`)
  }
}

await smokeRunBlock(flatVm)
await smokeRunBlock(merkleVm)

describe('binary-vm classic baseline', () => {
  bench('classic runBlock 20tx flat', async () => {
    await runStable(flatVm.stateManager, async () => {
      await runBlock(flatVm, {
        block,
        skipBlockValidation: true,
        setHardfork: false,
        generate: true,
      })
    })
  })

  bench('classic runBlock 20tx merkle', async () => {
    await runStable(merkleVm.stateManager, async () => {
      await runBlock(merkleVm, {
        block,
        skipBlockValidation: true,
        setHardfork: false,
        generate: true,
      })
    })
  })
})

describe('binary-vm binary interpreter', () => {
  bench('binary runBlock 20tx flat', async () => {
    await runStable(flatVmBinary.stateManager, async () => {
      await runBlock(flatVmBinary, {
        block,
        skipBlockValidation: true,
        setHardfork: false,
        generate: true,
      })
    })
  })

  bench('binary runBlock 20tx merkle', async () => {
    await runStable(merkleVmBinary.stateManager, async () => {
      await runBlock(merkleVmBinary, {
        block,
        skipBlockValidation: true,
        setHardfork: false,
        generate: true,
      })
    })
  })
})

async function buildWasmVmPair() {
  const wasmCustom = await wasmCustomCrypto()
  const wasmCommon = new Common({
    chain: Mainnet,
    hardfork: Hardfork.Prague,
    customCrypto: wasmCustom,
  })
  const wasmFlatSm = new FlatBenchStateManager({ common: wasmCommon })
  const wasmMerkleSm = new MerkleStateManager({ common: wasmCommon })
  await setupContractState(wasmFlatSm)
  await setupContractState(wasmMerkleSm)
  await installPragueRequestContracts(wasmFlatSm)
  await installPragueRequestContracts(wasmMerkleSm)
  await wasmFlatSm.putAccount(sender, new Account(0n, 10n ** 18n))
  await wasmMerkleSm.putAccount(sender, new Account(0n, 10n ** 18n))

  const wasmTransactions = Array.from({ length: 20 }, (_, nonce) =>
    createLegacyTx(
      {
        nonce,
        gasPrice: 10n,
        gasLimit: 200_000n,
        to: TOKEN_ADDR,
        value: 0n,
        data: TRANSFER_CALLDATA,
      },
      { common: wasmCommon },
    ).sign(privateKey),
  )
  const wasmBlock = createBlock(
    {
      header: {
        number: 1n,
        gasLimit: 30_000_000n,
        baseFeePerGas: 1n,
        timestamp: 0n,
        parentBeaconBlockRoot: new Uint8Array(32),
      },
      transactions: wasmTransactions,
      withdrawals: [],
    },
    { common: wasmCommon },
  )

  const wasmFlatVm = await createVM({
    common: wasmCommon,
    stateManager: wasmFlatSm,
    binary: true,
  })
  const wasmMerkleVm = await createVM({
    common: wasmCommon,
    stateManager: wasmMerkleSm,
    binary: true,
  })
  return { wasmFlatVm, wasmMerkleVm, wasmBlock }
}

const { wasmFlatVm, wasmMerkleVm, wasmBlock } = await buildWasmVmPair()

{
  const recovered = wasmBlock.transactions[0]!.getSenderAddress()
  if (recovered.toString() !== sender.toString()) {
    throw new Error(`wasm tx sender mismatch: ${recovered} vs ${sender}`)
  }
}

await smokeRunBlock(flatVmBinary)
await smokeRunBlock(merkleVmBinary)
let pureJsFlatGas = 0n
let pureJsMerkleGas = 0n
await runStable(flatVmBinary.stateManager, async () => {
  pureJsFlatGas = (
    await runBlock(flatVmBinary, {
      block,
      skipBlockValidation: true,
      setHardfork: false,
      generate: true,
    })
  ).gasUsed
})
await runStable(merkleVmBinary.stateManager, async () => {
  pureJsMerkleGas = (
    await runBlock(merkleVmBinary, {
      block,
      skipBlockValidation: true,
      setHardfork: false,
      generate: true,
    })
  ).gasUsed
})
await smokeRunBlock(wasmFlatVm)
await runStable(wasmFlatVm.stateManager, async () => {
  const gasUsed = (
    await runBlock(wasmFlatVm, {
      block: wasmBlock,
      skipBlockValidation: true,
      setHardfork: false,
      generate: true,
    })
  ).gasUsed
  if (gasUsed !== pureJsFlatGas) {
    throw new Error(`wasm flat smoke gas ${gasUsed} vs ${pureJsFlatGas}`)
  }
})
await smokeRunBlock(wasmMerkleVm)
await runStable(wasmMerkleVm.stateManager, async () => {
  const gasUsed = (
    await runBlock(wasmMerkleVm, {
      block: wasmBlock,
      skipBlockValidation: true,
      setHardfork: false,
      generate: true,
    })
  ).gasUsed
  if (gasUsed !== pureJsMerkleGas) {
    throw new Error(`wasm merkle smoke gas ${gasUsed} vs ${pureJsMerkleGas}`)
  }
})

describe('binary-vm wasm pairing', () => {
  bench('binary+wasm runBlock 20tx flat', async () => {
    await runStable(wasmFlatVm.stateManager, async () => {
      await runBlock(wasmFlatVm, {
        block: wasmBlock,
        skipBlockValidation: true,
        setHardfork: false,
        generate: true,
      })
    })
  })

  bench('binary+wasm runBlock 20tx merkle', async () => {
    await runStable(wasmMerkleVm.stateManager, async () => {
      await runBlock(wasmMerkleVm, {
        block: wasmBlock,
        skipBlockValidation: true,
        setHardfork: false,
        generate: true,
      })
    })
  })
})
