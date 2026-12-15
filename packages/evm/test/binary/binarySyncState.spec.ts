import { Hardfork, Mainnet, createCustomCommon } from '@ethereumjs/common'
import { SimpleStateManager } from '@ethereumjs/statemanager'
import {
  bigIntToBytes,
  bytesToBigInt,
  createAccount,
  createAddressFromString,
  hexToBytes,
  setLengthLeft,
} from '@ethereumjs/util'
import { assert, describe, it } from 'vitest'

import { createEVM } from '../../src/index.ts'

import type { EVMRunCallOpts } from '../../src/types.ts'

const CONTRACT = createAddressFromString('0x1000000000000000000000000000000000000001')
const OTHER = createAddressFromString('0x2000000000000000000000000000000000000002')

async function setupContract(
  sm: SimpleStateManager,
  code: Uint8Array,
  storage: [bigint, bigint][],
) {
  await sm.putAccount(CONTRACT, createAccount({}))
  await sm.putCode(CONTRACT, code)
  for (const [key, value] of storage) {
    await sm.putStorage(
      CONTRACT,
      setLengthLeft(bigIntToBytes(key), 32),
      value === 0n ? new Uint8Array() : bigIntToBytes(value),
    )
  }
}

describe('[EVM/Binary]: sync state hooks', () => {
  const common = createCustomCommon(Mainnet, { hardfork: Hardfork.Prague })

  it('SLOAD matches classic when SimpleStateManager sync path hits', async () => {
    const code = hexToBytes('0x600154600055')
    const smClassic = new SimpleStateManager({ common: common.copy() })
    const smBinary = new SimpleStateManager({ common: common.copy() })
    await setupContract(smClassic, code, [[1n, 7n]])
    await setupContract(smBinary, code, [[1n, 7n]])
    const classic = await createEVM({ common: common.copy(), stateManager: smClassic })
    const binary = await createEVM({ common: common.copy(), stateManager: smBinary, binary: true })
    const opts: EVMRunCallOpts = { caller: OTHER, to: CONTRACT, data: code, gasLimit: 500_000n }
    const classicRes = await classic.runCall(opts)
    const binaryRes = await binary.runCall(opts)
    assert.strictEqual(
      classicRes.execResult.executionGasUsed,
      binaryRes.execResult.executionGasUsed,
    )
    const slot = setLengthLeft(hexToBytes('0x00'), 32)
    const stored = await smBinary.getStorage(CONTRACT, slot)
    assert.strictEqual(bytesToBigInt(stored), 7n)
  })

  it('async fallback when getStorageSync is stripped still matches classic', async () => {
    const code = hexToBytes('0x600154')
    const smClassic = new SimpleStateManager({ common: common.copy() })
    const smBinary = new SimpleStateManager({ common: common.copy() })
    smBinary.getStorageSync = undefined
    await setupContract(smClassic, code, [[1n, 2n]])
    await setupContract(smBinary, code, [[1n, 2n]])
    const classic = await createEVM({ common: common.copy(), stateManager: smClassic })
    const binary = await createEVM({ common: common.copy(), stateManager: smBinary, binary: true })
    const opts: EVMRunCallOpts = { caller: OTHER, to: CONTRACT, data: code, gasLimit: 500_000n }
    const classicRes = await classic.runCall(opts)
    const binaryRes = await binary.runCall(opts)
    assert.strictEqual(
      classicRes.execResult.executionGasUsed,
      binaryRes.execResult.executionGasUsed,
    )
  })
})
