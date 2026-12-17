import { createBlock } from '@ethereumjs/block'
import { Common, Hardfork, Mainnet } from '@ethereumjs/common'
import {
  Account,
  CLRequestType,
  bigIntToBytes,
  bytesToBigInt,
  bytesToHex,
  createAddressFromString,
  createZeroAddress,
  hexToBytes,
  setLengthLeft,
} from '@ethereumjs/util'
import { assert, describe, it } from 'vitest'

import { createVM, runBlock } from '../../../src/index.ts'

const common = new Common({ chain: Mainnet, hardfork: Hardfork.Amsterdam })

function paramAddress(
  vm: Awaited<ReturnType<typeof createVM>>,
  name: 'builderDepositContractAddress' | 'builderExitContractAddress',
) {
  return bytesToHex(setLengthLeft(bigIntToBytes(vm.common.param(name)), 20))
}

describe('[VM/EIP-8282]: builder request addresses (Amsterdam)', () => {
  it('uses the glamsterdam-devnet v7 mined deposit and exit addresses', async () => {
    const vm = await createVM({ common })
    assert.strictEqual(
      paramAddress(vm, 'builderDepositContractAddress').toLowerCase(),
      '0x0000bff46984e3725691fa540a8c7589300d8282',
    )
    assert.strictEqual(
      paramAddress(vm, 'builderExitContractAddress').toLowerCase(),
      '0x000064d678505ad48f8ccb093bc65613800e8282',
    )
  })

  it('passes block context (SLOTNUM) into EIP-8282 builder request system calls', async () => {
    const vm = await createVM({ common })
    const depositAddr = createAddressFromString(paramAddress(vm, 'builderDepositContractAddress'))
    const exitAddr = createAddressFromString(paramAddress(vm, 'builderExitContractAddress'))
    // SLOTNUM (0x4b) PUSH1 0x00 MSTORE PUSH1 0x20 PUSH1 0x00 RETURN
    const returnSlotCode = hexToBytes('0x4b60005260206000f3')

    const block = createBlock(
      {
        header: {
          number: 1n,
          gasLimit: 30_000_000n,
          baseFeePerGas: 1n,
          slotNumber: 77n,
        },
      },
      { common, skipConsensusFormatValidation: true },
    )

    await vm.stateManager.putAccount(depositAddr, new Account(1n, 0n))
    await vm.stateManager.putCode(depositAddr, returnSlotCode)
    await vm.stateManager.putAccount(exitAddr, new Account(1n, 0n))
    await vm.stateManager.putCode(exitAddr, hexToBytes('0x00'))

    const res = await runBlock(vm, {
      block,
      generate: true,
      skipBlockValidation: true,
      skipHeaderValidation: true,
    })
    const builderDeposit = res.requests?.find((r) => r.type === CLRequestType.BuilderDeposit)
    assert.isDefined(builderDeposit)
    assert.strictEqual(bytesToBigInt(builderDeposit!.data), 77n)
  })

  it('does not install Amsterdam builder stubs on pre-Amsterdam forks when preinstallSystemContracts is true', async () => {
    const pragueCommon = new Common({ chain: Mainnet, hardfork: Hardfork.Prague })
    const vm = await createVM({ common: pragueCommon, preinstallSystemContracts: true })
    const block = createBlock(
      {
        header: {
          number: 1n,
          gasLimit: 30_000_000n,
          baseFeePerGas: 1n,
        },
      },
      { common: pragueCommon, skipConsensusFormatValidation: true },
    )
    await runBlock(vm, {
      block,
      generate: true,
      skipBlockValidation: true,
      skipHeaderValidation: true,
    })
    const zeroCode = await vm.stateManager.getCode(createZeroAddress())
    assert.strictEqual(zeroCode.length, 0)
  })
})
