import { Common, Hardfork, Mainnet } from '@ethereumjs/common'
import { bytesToHex, createAddressFromString, hexToBytes, isDebugEnabled } from '@ethereumjs/util'
import { assert, describe, it } from 'vitest'

import { encodeEIP8024PairImmediate, encodeEIP8024SingleImmediate } from '../../src/eip8024.ts'
import { RETURN_TOP } from '../bytecodeHelpers.ts'

import { enginePair, setupAccounts } from './enginePair.ts'

import type { Address } from '@ethereumjs/util'

const BINARY_ACTIVE = !isDebugEnabled('ethjs')
const amsterdam = () => new Common({ chain: Mainnet, hardfork: Hardfork.Amsterdam })

const CONTRACT = createAddressFromString('0x1000000000000000000000000000000000000001')
const PEER = createAddressFromString('0x2000000000000000000000000000000000000002')

async function runPairCode(
  common: Common,
  code: Uint8Array,
  gasLimit = 500_000n,
  caller?: Address,
) {
  const { classic, binary } = await enginePair(common)
  const opts = { code, gasLimit, caller }
  const classicRes = await classic.runCode(opts)
  const binaryRes = await binary.runCode(opts)
  return { classic: classicRes, binary: binaryRes }
}

function assertEngineParity(
  classic: Awaited<ReturnType<typeof runPairCode>>['classic'],
  binary: Awaited<ReturnType<typeof runPairCode>>['binary'],
  expectBinaryEngine = true,
) {
  assert.strictEqual(binary.exceptionError?.error, classic.exceptionError?.error)
  assert.strictEqual(binary.executionGasUsed, classic.executionGasUsed)
  assert.strictEqual(binary.gas, classic.gas)
  assert.strictEqual(bytesToHex(binary.returnValue), bytesToHex(classic.returnValue))
  if (expectBinaryEngine && BINARY_ACTIVE) {
    assert.isUndefined(binary.runState?.interpreter)
  }
}

describe('[EVM/Binary]: Amsterdam / Hegota parity', () => {
  it('EIP-8024 DUPN depth 17 matches classic', async () => {
    const common = amsterdam()
    const code = hexToBytes(`0x60016000808080808080808080808080808080e6${RETURN_TOP}`)
    const { classic, binary } = await runPairCode(common, code)
    assertEngineParity(classic, binary)
  })

  it('EIP-8024 SWAPN and EXCHANGE match classic', async () => {
    const common = amsterdam()
    const swapImm = encodeEIP8024SingleImmediate(20)
    const swapCode = hexToBytes(
      `0x6001600080808080808080808080808080808080${swapImm.toString(16).padStart(2, '0')}${RETURN_TOP}`,
    )
    const { classic: c1, binary: b1 } = await runPairCode(common, swapCode)
    assertEngineParity(c1, b1)

    const exchImm = encodeEIP8024PairImmediate(2, 3)
    const pad = '808080808080808080808080808080'
    const { classic: c2, binary: b2 } = await runPairCode(
      common,
      hexToBytes(`0x60016000${pad}${exchImm.toString(16).padStart(2, '0')}${RETURN_TOP}`),
    )
    assertEngineParity(c2, b2)
  })

  it('EIP-8024 invalid immediate is INVALID_OPCODE with fee paid', async () => {
    const common = amsterdam()
    const code = hexToBytes('0x5be6')
    const { classic, binary } = await runPairCode(common, code, 50_000n)
    assertEngineParity(classic, binary)
    assert.isDefined(classic.exceptionError)
  })

  it('EIP-8038 EXTCODESIZE code-reading surcharge vs EXTCODEHASH', async () => {
    const common = amsterdam()
    const { classic, binary } = await enginePair(common)
    const code = hexToBytes('0x600a')
    await setupAccounts(classic, [{ address: PEER, code }])
    await setupAccounts(binary, [{ address: PEER, code }])
    const addrWord = BigInt(PEER.toString())
    const sizeCode = hexToBytes(
      `0x7f${addrWord.toString(16).padStart(64, '0')}3b7f${addrWord.toString(16).padStart(64, '0')}3f00`,
    )
    const c = await classic.runCode({ code: sizeCode, gasLimit: 200_000n })
    const b = await binary.runCode({ code: sizeCode, gasLimit: 200_000n })
    assertEngineParity(c, b)
    const cUsed = Number(c.executionGasUsed)
    const bUsed = Number(b.executionGasUsed)
    assert.strictEqual(bUsed, cUsed)
    assert.isTrue(cUsed > 100)
  })

  it('SSTORE first write and clear match classic gas and refund', async () => {
    const common = amsterdam()
    const { classic, binary } = await enginePair(common)
    await setupAccounts(classic, [{ address: CONTRACT, balance: 10n ** 18n }])
    await setupAccounts(binary, [{ address: CONTRACT, balance: 10n ** 18n }])
    const store = hexToBytes(
      '0x60017f000000000000000000000000000000000000000000000000000000000000015500',
    )
    const clear = hexToBytes(
      '0x60007f000000000000000000000000000000000000000000000000000000000000015500',
    )
    const c1 = await classic.runCode({ code: store, gasLimit: 500_000n, address: CONTRACT })
    const b1 = await binary.runCode({ code: store, gasLimit: 500_000n, address: CONTRACT })
    assertEngineParity(c1, b1)
    const c2 = await classic.runCode({ code: clear, gasLimit: 500_000n, address: CONTRACT })
    const b2 = await binary.runCode({ code: clear, gasLimit: 500_000n, address: CONTRACT })
    assertEngineParity(c2, b2)
  })

  it('EIP-8037 state gas on new slot matches classic', async () => {
    const common = amsterdam()
    const { classic, binary } = await enginePair(common)
    await setupAccounts(classic, [{ address: CONTRACT, balance: 10n ** 18n }])
    await setupAccounts(binary, [{ address: CONTRACT, balance: 10n ** 18n }])
    const code = hexToBytes(
      '0x60017f000000000000000000000000000000000000000000000000000000000000015500',
    )
    await classic.runCode({ code, gasLimit: 500_000n, address: CONTRACT })
    await binary.runCode({ code, gasLimit: 500_000n, address: CONTRACT })
    assert.strictEqual(binary.stateGasReservoir, classic.stateGasReservoir)
    assert.strictEqual(binary.executionStateGasUsed, classic.executionStateGasUsed)
    assert.strictEqual(
      binary.createdAccountStateGas.get(CONTRACT.toString()),
      classic.createdAccountStateGas.get(CONTRACT.toString()),
    )
  })

  it('full Amsterdam and Hegota hardforks use the binary engine on STOP (no Amsterdam fallback)', async () => {
    for (const hardfork of [Hardfork.Amsterdam, Hardfork.Hegota] as const) {
      const { binary } = await enginePair(new Common({ chain: Mainnet, hardfork }))
      const res = await binary.runCode({ code: hexToBytes('0x00'), gasLimit: 21_000n })
      if (BINARY_ACTIVE) {
        assert.isUndefined(res.runState?.interpreter, `${hardfork} STOP should stay on binary`)
      }
    }
  })

  it('value-bearing CALL logs match classic with binary parent frame', async () => {
    const common = amsterdam()
    const calleeCode = hexToBytes('0x00')
    const { classic, binary } = await enginePair(common)
    await setupAccounts(classic, [
      { address: CONTRACT, balance: 10n ** 18n },
      { address: PEER, code: calleeCode },
    ])
    await setupAccounts(binary, [
      { address: CONTRACT, balance: 10n ** 18n },
      { address: PEER, code: calleeCode },
    ])
    const callCode = hexToBytes(
      `0x7f${PEER.toString().slice(2).padStart(64, '0')}6000526000600060001861640000f16000f3`,
    )
    const c = await classic.runCode({
      code: callCode,
      gasLimit: 500_000n,
      address: CONTRACT,
      caller: CONTRACT,
    })
    const b = await binary.runCode({
      code: callCode,
      gasLimit: 500_000n,
      address: CONTRACT,
      caller: CONTRACT,
    })
    assertEngineParity(c, b)
    assert.strictEqual(JSON.stringify(b.logs), JSON.stringify(c.logs))
  })
})
