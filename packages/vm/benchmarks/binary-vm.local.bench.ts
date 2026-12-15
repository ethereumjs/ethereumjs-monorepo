import { createBlock } from '@ethereumjs/block'
import { FlatStateManager, MerkleStateManager } from '@ethereumjs/statemanager'
import { createLegacyTx } from '@ethereumjs/tx'
import {
  Account,
  bigIntToBytes,
  bytesToHex,
  createAddressFromPrivateKey,
  createAddressFromString,
  hexToBytes,
  setLengthLeft,
} from '@ethereumjs/util'
import { bench, describe } from 'vitest'

import {
  TOKEN_ADDR,
  TRANSFER_CALLDATA,
  pragueCommon,
  runStable,
  setupContractState,
} from '../../evm/benchmarks/binaryEvmFixtures.ts'
import { createVM, runBlock } from '../src/index.ts'
import {
  CONSOLIDATION_REQUEST_SYSTEM_CONTRACT_CODE,
  WITHDRAWAL_REQUEST_SYSTEM_CONTRACT_CODE,
} from '../src/systemContracts.ts'

import type { Common, StateManagerInterface } from '@ethereumjs/common'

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

async function resetSender(sm: StateManagerInterface): Promise<void> {
  await sm.putAccount(sender, new Account(0n, 10n ** 18n))
}

async function smokeRunBlock(vm: typeof flatVm): Promise<void> {
  await runStable(vm.stateManager, async () => {
    await resetSender(vm.stateManager)
    await runBlock(vm, { block, skipBlockValidation: true, setHardfork: false, generate: true })
  })
  let gasA = 0n
  let gasB = 0n
  await runStable(vm.stateManager, async () => {
    await resetSender(vm.stateManager)
    gasA = (
      await runBlock(vm, { block, skipBlockValidation: true, setHardfork: false, generate: true })
    ).gasUsed
  })
  await runStable(vm.stateManager, async () => {
    await resetSender(vm.stateManager)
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
      await resetSender(flatVm.stateManager)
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
      await resetSender(merkleVm.stateManager)
      await runBlock(merkleVm, {
        block,
        skipBlockValidation: true,
        setHardfork: false,
        generate: true,
      })
    })
  })
})
