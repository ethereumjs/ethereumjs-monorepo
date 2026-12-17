import { Common, Hardfork, Mainnet } from '@ethereumjs/common'
import { createAccessList2930Tx, createLegacyTx } from '@ethereumjs/tx'
import {
  createAccount,
  createAddressFromPrivateKey,
  createAddressFromString,
  hexToBytes,
} from '@ethereumjs/util'
import { assert, describe, it } from 'vitest'

import { createAccessList, createVM, estimateGas, runTx } from '../../src/index.ts'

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

  it('estimateGas() preserves revert returnValue on execution failure', async () => {
    const { common, vm } = await setup()
    // PUSH4 0xdeadbeef PUSH1 0x00 MSTORE PUSH1 0x04 PUSH1 0x1c REVERT
    await vm.stateManager.putAccount(recipient, createAccount({ nonce: 1n }))
    await vm.stateManager.putCode(recipient, hexToBytes('0x63deadbeef6000526004601cfd'))
    const tx = createLegacyTx({ gasLimit: 100_000n, gasPrice: 1n, to: recipient }, { common }).sign(
      privateKey,
    )
    try {
      await estimateGas(vm, { tx })
      assert.fail('expected revert')
    } catch (err: unknown) {
      const revertErr = err as Error & { returnValue?: Uint8Array }
      assert.equal(revertErr.message, 'revert')
      assert.deepEqual(revertErr.returnValue, hexToBytes('0xdeadbeef'))
    }
  })

  it('estimateGas() returns the minimal limit when it exceeds gas used (SSTORE refund)', async () => {
    const { common, vm } = await setup()
    // PUSH1 0x00 PUSH1 0x00 SSTORE STOP: clears slot 0 and earns a refund, so the gas
    // needed to execute is higher than the gas reported as used afterwards.
    await vm.stateManager.putAccount(recipient, createAccount({ nonce: 1n }))
    await vm.stateManager.putCode(recipient, hexToBytes('0x600060005500'))
    await vm.stateManager.putStorage(recipient, new Uint8Array(32), hexToBytes('0x01'))

    const estimate = await estimateGas(vm, {
      tx: createLegacyTx({ gasLimit: 100_000n, gasPrice: 1n, to: recipient }, { common }),
      sender: createAddressFromPrivateKey(privateKey),
    })

    const runAt = async (gasLimit: bigint) => {
      const tx = createLegacyTx({ gasLimit, gasPrice: 1n, to: recipient }, { common }).sign(
        privateKey,
      )
      await vm.stateManager.checkpoint()
      try {
        return await runTx(vm, { tx })
      } finally {
        await vm.stateManager.revert()
      }
    }
    const atEstimate = await runAt(estimate)
    assert.isUndefined(atEstimate.execResult.exceptionError)
    assert.isTrue(atEstimate.totalGasSpent < estimate, 'refund makes gas used lower')
    const below = await runAt(estimate - 1n)
    assert.isDefined(below.execResult.exceptionError, 'one below the estimate must fail')
  })

  it('estimateGas() and createAccessList() reject unsigned txs without a sender', async () => {
    const { common, vm } = await setup()
    const tx = createLegacyTx({ gasLimit: 50_000n, gasPrice: 1n, to: recipient }, { common })
    let thrown = false
    try {
      await estimateGas(vm, { tx })
    } catch {
      thrown = true
    }
    assert.isTrue(thrown)
    const result = await createAccessList(vm, { tx })
    assert.isDefined(result.error)

    const withSender = await createAccessList(vm, {
      tx,
      sender: createAddressFromPrivateKey(privateKey),
    })
    assert.isUndefined(withSender.error)
    assert.equal(withSender.gasUsed, 21_000n)
  })

  it('estimateGas() handles unsigned EIP-2780 self-transfers on Amsterdam', async () => {
    const common = new Common({ chain: Mainnet, hardfork: Hardfork.Amsterdam })
    const vm = await createVM({ common })
    const sender = createAddressFromPrivateKey(privateKey)
    await vm.stateManager.putAccount(sender, createAccount({ balance: 10n ** 18n }))

    const unsignedSelfSend = createLegacyTx(
      { gasLimit: 12_000n, gasPrice: 10n, to: sender, value: 1n },
      { common },
    )
    const estimate = await estimateGas(vm, {
      tx: unsignedSelfSend,
      sender,
      gasCap: 12_000n,
    })
    assert.equal(estimate, 12_000n)
  })
})
