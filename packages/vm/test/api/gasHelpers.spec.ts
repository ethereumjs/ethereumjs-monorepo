import { Common, Hardfork, Mainnet } from '@ethereumjs/common'
import { createAccessList2930Tx, createLegacyTx } from '@ethereumjs/tx'
import {
  createAccount,
  createAddressFromPrivateKey,
  createAddressFromString,
  hexToBytes,
} from '@ethereumjs/util'
import { assert, describe, it } from 'vitest'

import { createAccessList, createVM, estimateGas } from '../../src/index.ts'

const privateKey = hexToBytes(`0x${'11'.repeat(32)}`)
const recipient = createAddressFromString('0x0000000000000000000000000000000000000022')

async function setup() {
  const common = new Common({ chain: Mainnet, hardfork: Hardfork.Berlin })
  const vm = await createVM({ common })
  const sender = createAddressFromPrivateKey(privateKey)
  await vm.stateManager.putAccount(sender, createAccount({ balance: 10n ** 18n }))
  const tx = createLegacyTx(
    { gasLimit: 50_000n, gasPrice: 1n, to: recipient, value: 1n },
    { common },
  ).sign(privateKey)
  return { common, vm, tx }
}

describe('[VM/gasHelpers]: transaction probes', () => {
  it('estimateGas() finds the transfer minimum without changing state', async () => {
    const { vm, tx } = await setup()
    assert.equal(await estimateGas(vm, { tx }), 21_000n)
    assert.isUndefined(await vm.stateManager.getAccount(recipient))
  })

  it('createAccessList() reports gas and reverts execution', async () => {
    const { common, vm } = await setup()
    const tx = createAccessList2930Tx(
      { gasLimit: 50_000n, gasPrice: 1n, to: recipient, value: 1n, accessList: [] },
      { common },
    ).sign(privateKey)
    const result = await createAccessList(vm, { tx })
    assert.isUndefined(result.error)
    assert.equal(result.gasUsed, 21_000n)
    assert.deepEqual(result.accessList, [])
    assert.isUndefined(await vm.stateManager.getAccount(recipient))
  })
})
