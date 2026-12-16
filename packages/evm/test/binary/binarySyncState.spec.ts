import { Common, Hardfork, Mainnet } from '@ethereumjs/common'
import {
  Caches,
  FlatStateManager,
  MerkleStateManager,
  SimpleStateManager,
} from '@ethereumjs/statemanager'
import {
  bigIntToBytes,
  bytesToBigInt,
  createAccount,
  createAddressFromString,
  equalsBytes,
  hexToBytes,
  setLengthLeft,
} from '@ethereumjs/util'
import { assert, describe, it } from 'vitest'

import { createEVM } from '../../src/index.ts'

import type { StateManagerInterface } from '@ethereumjs/common'
import type { EVMRunCallOpts } from '../../src/types.ts'

const CONTRACT = createAddressFromString('0x1000000000000000000000000000000000000001')
const OTHER = createAddressFromString('0x2000000000000000000000000000000000000002')
const ABSENT = createAddressFromString('0x3000000000000000000000000000000000000003')

type ManagerFactory = { name: string; create: (common: Common) => StateManagerInterface }

const MANAGERS: ManagerFactory[] = [
  { name: 'SimpleStateManager', create: (c) => new SimpleStateManager({ common: c }) },
  { name: 'FlatStateManager', create: (c) => new FlatStateManager({ common: c }) },
  {
    name: 'MerkleStateManager (cached)',
    create: (c) => new MerkleStateManager({ common: c, caches: new Caches() }),
  },
]

async function setupWorld(
  sm: StateManagerInterface,
  contractCode: Uint8Array,
  otherCode: Uint8Array,
  storage: [bigint, bigint][],
) {
  await sm.putAccount(CONTRACT, createAccount({ balance: 1_000n, nonce: 1n }))
  await sm.putCode(CONTRACT, contractCode)
  await sm.putAccount(OTHER, createAccount({ balance: 500n, nonce: 1n }))
  if (otherCode.length > 0) {
    await sm.putCode(OTHER, otherCode)
  }
  for (const [key, value] of storage) {
    await sm.putStorage(
      CONTRACT,
      setLengthLeft(bigIntToBytes(key), 32),
      value === 0n ? new Uint8Array() : bigIntToBytes(value),
    )
  }
}

describe('[EVM/Binary]: sync state hooks', () => {
  const prague = new Common({ chain: Mainnet, hardfork: Hardfork.Prague })

  for (const { name, create } of MANAGERS) {
    it(`${name}: SLOAD, Istanbul SSTORE (refunds), BALANCE, EXTCODE* match classic`, async () => {
      // Exercises:
      // 1. SLOAD(1) -> 7, SSTORE(0, 7), SSTORE(0, 0) [warm reset refund], SSTORE(2, 0) [zeroing refund]
      // 2. BALANCE(self), BALANCE(OTHER), BALANCE(ABSENT)
      // 3. EXTCODESIZE(OTHER), EXTCODESIZE(ABSENT)
      // 4. EXTCODEHASH(OTHER), EXTCODEHASH(ABSENT)
      // 5. EXTCODECOPY(OTHER, mem=0x00, off=0, len=4), EXTCODECOPY(ABSENT, mem=0x20, off=0, len=0)
      // 6. Packs results into memory and RETURNS 0xe0 bytes
      const otherHex = OTHER.toString().slice(2)
      const absentHex = ABSENT.toString().slice(2)
      const code = hexToBytes(
        `0x60015460005560006000556000600255303160205273${otherHex}3160405273${absentHex}3160605273${otherHex}3b60805273${otherHex}3f60a05273${absentHex}3f60c05260046000600073${otherHex}3c60006000602073${absentHex}3c60e06000f3`,
      )
      const otherCode = hexToBytes('0x60aa60bb0100')
      const cClassic = prague.copy()
      const cBinary = prague.copy()
      const smClassic = create(cClassic)
      const smBinary = create(cBinary)
      await setupWorld(smClassic, code, otherCode, [
        [1n, 7n],
        [2n, 99n],
      ])
      await setupWorld(smBinary, code, otherCode, [
        [1n, 7n],
        [2n, 99n],
      ])
      const classic = await createEVM({ common: cClassic, stateManager: smClassic, binary: false })
      const binary = await createEVM({ common: cBinary, stateManager: smBinary, binary: true })
      const opts: EVMRunCallOpts = { caller: OTHER, to: CONTRACT, gasLimit: 1_000_000n }
      const classicRes = await classic.runCall(opts)
      const binaryRes = await binary.runCall(opts)

      assert.isUndefined(classicRes.execResult.exceptionError)
      assert.isUndefined(binaryRes.execResult.exceptionError)
      assert.strictEqual(
        binaryRes.execResult.executionGasUsed,
        classicRes.execResult.executionGasUsed,
      )
      assert.strictEqual(binaryRes.execResult.gasRefund, classicRes.execResult.gasRefund)
      assert.isTrue(
        equalsBytes(binaryRes.execResult.returnValue, classicRes.execResult.returnValue),
      )
      // Verify EXTCODESIZE(OTHER) == 6 in return word 4 (bytes 0x80..0xa0)
      assert.strictEqual(bytesToBigInt(binaryRes.execResult.returnValue.subarray(0x80, 0xa0)), 6n)
      // Verify EXTCODECOPY copied first 4 bytes of otherCode at 0x00..0x04
      assert.isTrue(
        equalsBytes(binaryRes.execResult.returnValue.subarray(0, 4), otherCode.subarray(0, 4)),
      )
      // Verify slot 2 was cleared
      const slot2 = setLengthLeft(hexToBytes('0x02'), 32)
      assert.strictEqual((await smBinary.getStorage(CONTRACT, slot2)).length, 0)
    })
  }

  it('nested CALL with value transfer and SSTORE that REVERTS restores both balance and storage', async () => {
    // Child writes slot 0 = 0x99 then REVERTs
    const childCode = hexToBytes('0x609960005560006000fd')
    const otherHex = OTHER.toString().slice(2)
    // Parent writes slot 0 = 0x42, CALLs OTHER with value=100 (reverts), then reads SLOAD(0) + BALANCE(self)
    const parentCode = hexToBytes(
      `0x60426000556000600060006000606473${otherHex}61fffff1600052600054602052303160405260606000f3`,
    )
    for (const { create } of MANAGERS.slice(0, 2)) {
      const cClassic = prague.copy()
      const cBinary = prague.copy()
      const smClassic = create(cClassic)
      const smBinary = create(cBinary)
      await setupWorld(smClassic, parentCode, childCode, [[0n, 1n]])
      await setupWorld(smBinary, parentCode, childCode, [[0n, 1n]])
      const classic = await createEVM({ common: cClassic, stateManager: smClassic, binary: false })
      const binary = await createEVM({ common: cBinary, stateManager: smBinary, binary: true })
      const opts: EVMRunCallOpts = { caller: ABSENT, to: CONTRACT, gasLimit: 1_000_000n }
      const classicRes = await classic.runCall(opts)
      const binaryRes = await binary.runCall(opts)

      assert.strictEqual(
        binaryRes.execResult.executionGasUsed,
        classicRes.execResult.executionGasUsed,
      )
      assert.isTrue(
        equalsBytes(binaryRes.execResult.returnValue, classicRes.execResult.returnValue),
      )
      // CALL returned 0 (reverted), slot 0 == 0x42, balance restored to 1000n
      assert.strictEqual(bytesToBigInt(binaryRes.execResult.returnValue.subarray(0, 32)), 0n)
      assert.strictEqual(bytesToBigInt(binaryRes.execResult.returnValue.subarray(32, 64)), 0x42n)
      assert.strictEqual(bytesToBigInt(binaryRes.execResult.returnValue.subarray(64, 96)), 1_000n)
    }
  })

  it('EXTCODECOPY cold miss leaves journal warmth untouched before async fallback', async () => {
    const otherHex = OTHER.toString().slice(2)
    // EXTCODECOPY(OTHER, mem=0, off=0, len=4) on a cold address whose getCodeSync returns undefined
    const code = hexToBytes(`0x60046000600073${otherHex}3c60046000f3`)
    const otherCode = hexToBytes('0x60aa60bb0100')
    const smClassic = new SimpleStateManager({ common: prague.copy() })
    const smBinary: StateManagerInterface = new SimpleStateManager({ common: prague.copy() })
    await setupWorld(smClassic, code, otherCode, [])
    await setupWorld(smBinary, code, otherCode, [])
    // Force sync miss on OTHER's code so trySyncLeaf must fall back to runAsyncOpcode
    smBinary.getCodeSync = () => undefined
    const classic = await createEVM({
      common: prague.copy(),
      stateManager: smClassic,
      binary: false,
    })
    const binary = await createEVM({ common: prague.copy(), stateManager: smBinary, binary: true })
    const opts: EVMRunCallOpts = { caller: ABSENT, to: CONTRACT, gasLimit: 500_000n }
    const classicRes = await classic.runCall(opts)
    const binaryRes = await binary.runCall(opts)
    assert.strictEqual(
      binaryRes.execResult.executionGasUsed,
      classicRes.execResult.executionGasUsed,
    )
    assert.isTrue(equalsBytes(binaryRes.execResult.returnValue, classicRes.execResult.returnValue))
  })

  it('SELFDESTRUCT after sync SSTORE matches classic', async () => {
    const otherHex = OTHER.toString().slice(2)
    // SSTORE(0, 0x55) then SELFDESTRUCT(OTHER)
    const code = hexToBytes(`0x605560005573${otherHex}ff`)
    const smClassic = new SimpleStateManager({ common: prague.copy() })
    const smBinary = new SimpleStateManager({ common: prague.copy() })
    await setupWorld(smClassic, code, new Uint8Array(), [])
    await setupWorld(smBinary, code, new Uint8Array(), [])
    const classic = await createEVM({
      common: prague.copy(),
      stateManager: smClassic,
      binary: false,
    })
    const binary = await createEVM({ common: prague.copy(), stateManager: smBinary, binary: true })
    const opts: EVMRunCallOpts = { caller: OTHER, to: CONTRACT, gasLimit: 500_000n }
    const classicRes = await classic.runCall(opts)
    const binaryRes = await binary.runCall(opts)
    assert.strictEqual(
      binaryRes.execResult.executionGasUsed,
      classicRes.execResult.executionGasUsed,
    )
    assert.strictEqual((await smBinary.getAccount(OTHER))?.balance, 1_500n)
    const slot0 = setLengthLeft(hexToBytes('0x00'), 32)
    assert.strictEqual(bytesToBigInt(await smBinary.getStorage(CONTRACT, slot0)), 0x55n)
  })

  it('async fallback when getStorageSync is stripped still matches classic', async () => {
    const code = hexToBytes('0x600154')
    const smClassic = new SimpleStateManager({ common: prague.copy() })
    const smBinary: StateManagerInterface = new SimpleStateManager({ common: prague.copy() })
    smBinary.getStorageSync = undefined
    await setupWorld(smClassic, code, new Uint8Array(), [[1n, 2n]])
    await setupWorld(smBinary, code, new Uint8Array(), [[1n, 2n]])
    const classic = await createEVM({
      common: prague.copy(),
      stateManager: smClassic,
      binary: false,
    })
    const binary = await createEVM({ common: prague.copy(), stateManager: smBinary, binary: true })
    const opts: EVMRunCallOpts = { caller: OTHER, to: CONTRACT, data: code, gasLimit: 500_000n }
    const classicRes = await classic.runCall(opts)
    const binaryRes = await binary.runCall(opts)
    assert.strictEqual(
      classicRes.execResult.executionGasUsed,
      binaryRes.execResult.executionGasUsed,
    )
  })

  it('pre-Istanbul SSTORE falls through to classic delegate and matches classic', async () => {
    const petersburg = new Common({ chain: Mainnet, hardfork: Hardfork.Petersburg })
    const code = hexToBytes('0x60076000556000600055')
    const smClassic = new SimpleStateManager({ common: petersburg.copy() })
    const smBinary = new SimpleStateManager({ common: petersburg.copy() })
    await setupWorld(smClassic, code, new Uint8Array(), [[0n, 1n]])
    await setupWorld(smBinary, code, new Uint8Array(), [[0n, 1n]])
    const classic = await createEVM({
      common: petersburg.copy(),
      stateManager: smClassic,
      binary: false,
    })
    const binary = await createEVM({
      common: petersburg.copy(),
      stateManager: smBinary,
      binary: true,
    })
    const opts: EVMRunCallOpts = { caller: OTHER, to: CONTRACT, gasLimit: 500_000n }
    const classicRes = await classic.runCall(opts)
    const binaryRes = await binary.runCall(opts)
    assert.strictEqual(
      binaryRes.execResult.executionGasUsed,
      classicRes.execResult.executionGasUsed,
    )
    assert.strictEqual(binaryRes.execResult.gasRefund, classicRes.execResult.gasRefund)
  })
})
