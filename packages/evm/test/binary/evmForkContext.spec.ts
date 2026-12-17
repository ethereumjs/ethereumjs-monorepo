import { Common, Hardfork, Mainnet } from '@ethereumjs/common'
import { assert, describe, it } from 'vitest'

import { createEVM } from '../../src/constructors.ts'
import { createEVMForkContext } from '../../src/evmFeatureFlags.ts'
import { getOpcodesForHF } from '../../src/opcodes/index.ts'
import { paramsEVM } from '../../src/params.ts'

function withEvmParams(common: Common): Common {
  common.updateParams(paramsEVM)
  return common
}

const HFS = [
  Hardfork.Chainstart,
  Hardfork.Berlin,
  Hardfork.London,
  Hardfork.Shanghai,
  Hardfork.Cancun,
  Hardfork.Prague,
  Hardfork.Osaka,
  Hardfork.Amsterdam,
] as const

describe('[EVM/Binary]: EVMForkContext', () => {
  for (const hardfork of HFS) {
    it(`opcodeBaseGas matches getOpcodesForHF on ${hardfork}`, () => {
      const common = withEvmParams(new Common({ chain: Mainnet, hardfork }))
      const { opcodeMap } = getOpcodesForHF(common)
      const ctx = createEVMForkContext(common, opcodeMap)
      for (let i = 0; i < 256; i++) {
        const entry = opcodeMap[i]
        const expected =
          entry !== undefined && entry.opcodeInfo.isInvalid === false ? entry.opcodeInfo.fee : -1
        assert.strictEqual(ctx.opcodeBaseGas[i], expected)
      }
    })
  }

  it('spot-checks opcode fees and hardfork flags', () => {
    const chainstart = withEvmParams(new Common({ chain: Mainnet, hardfork: Hardfork.Chainstart }))
    const csCtx = createEVMForkContext(chainstart, getOpcodesForHF(chainstart).opcodeMap)
    assert.strictEqual(csCtx.opcodeBaseGas[0x00], 0)
    assert.strictEqual(csCtx.opcodeBaseGas[0x01], 3)
    assert.strictEqual(csCtx.opcodeBaseGas[0x1b], -1)
    assert.strictEqual(csCtx.opcodeBaseGas[0xfe], -1)
    assert.strictEqual(csCtx.isIstanbul, false)
    assert.strictEqual(csCtx.hasEip2929, false)

    const constantinople = withEvmParams(
      new Common({ chain: Mainnet, hardfork: Hardfork.Constantinople }),
    )
    const constCtx = createEVMForkContext(constantinople, getOpcodesForHF(constantinople).opcodeMap)
    assert.strictEqual(constCtx.opcodeBaseGas[0x1b], 3)
    assert.strictEqual(constCtx.isIstanbul, false)

    const berlin = withEvmParams(new Common({ chain: Mainnet, hardfork: Hardfork.Berlin }))
    const berlinCtx = createEVMForkContext(berlin, getOpcodesForHF(berlin).opcodeMap)
    assert.strictEqual(berlinCtx.opcodeBaseGas[0x5f], -1)
    assert.strictEqual(berlinCtx.hasEip2929, true)
    assert.strictEqual(berlinCtx.isIstanbul, true)

    const shanghai = withEvmParams(new Common({ chain: Mainnet, hardfork: Hardfork.Shanghai }))
    const shCtx = createEVMForkContext(shanghai, getOpcodesForHF(shanghai).opcodeMap)
    assert.strictEqual(shCtx.opcodeBaseGas[0x5f], 2)
    assert.strictEqual(shCtx.enforceInitCodeSizeLimit, true)
  })

  it('flat gas constants per hardfork and unsafe integer rejection', () => {
    const chainstart = withEvmParams(new Common({ chain: Mainnet, hardfork: Hardfork.Chainstart }))
    const csCtx = createEVMForkContext(chainstart, getOpcodesForHF(chainstart).opcodeMap)
    assert.strictEqual(csCtx.coldAccountAccessGas, 0)
    assert.strictEqual(csCtx.warmStorageReadGas, 0)

    const prague = withEvmParams(new Common({ chain: Mainnet, hardfork: Hardfork.Prague }))
    const pragueCtx = createEVMForkContext(prague, getOpcodesForHF(prague).opcodeMap)
    assert.strictEqual(pragueCtx.coldAccountAccessGas, 2600)
    assert.strictEqual(pragueCtx.warmStorageReadGas, 100)
    assert.strictEqual(pragueCtx.hasEip7928, false)
    assert.strictEqual(pragueCtx.hasEip8037, false)
    assert.strictEqual(pragueCtx.hasEip8038, false)
    assert.strictEqual(pragueCtx.storageWriteGas, 0)

    const amsterdam = withEvmParams(new Common({ chain: Mainnet, hardfork: Hardfork.Amsterdam }))
    const amCtx = createEVMForkContext(amsterdam, getOpcodesForHF(amsterdam).opcodeMap)
    assert.strictEqual(amCtx.coldAccountAccessGas, 3000)
    assert.strictEqual(amCtx.hasEip8024, true)
    assert.strictEqual(amCtx.hasEip7928, true)
    assert.strictEqual(amCtx.hasEip8037, true)
    assert.strictEqual(amCtx.hasEip8038, true)
    assert.strictEqual(amCtx.storageWriteGas, 10000)

    const huge = withEvmParams(new Common({ chain: Mainnet, hardfork: Hardfork.Prague }))
    huge.updateParams({ 1: { memoryGas: 2 ** 60 } })
    assert.throws(() => createEVMForkContext(huge, getOpcodesForHF(huge).opcodeMap), /safe integer/)
  })

  it('rebuilds evm.getForkContext() automatically when common.configVersion changes', async () => {
    const common = new Common({ chain: Mainnet, hardfork: Hardfork.Berlin })
    const evm = await createEVM({ common })
    const first = evm.getForkContext()
    const second = evm.getForkContext()
    assert.strictEqual(first, second)
    assert.strictEqual(first.hasEip2929, true)
    assert.strictEqual(first.opcodeBaseGas[0x5f], -1)

    common.setHardfork(Hardfork.Shanghai)
    const shCtx = evm.getForkContext()
    assert.notStrictEqual(shCtx, first)
    assert.strictEqual(shCtx.opcodeBaseGas[0x5f], 2)

    common.setHardfork(Hardfork.Chainstart)
    common.setEIPs([3855])
    const push0Ctx = evm.getForkContext()
    assert.strictEqual(push0Ctx.opcodeBaseGas[0x5f], 2)

    const beforeParam = evm.getForkContext()
    common.updateParams({ 1: { addGas: 9 } })
    assert.strictEqual(evm.getForkContext().opcodeBaseGas[0x01], 9)
    assert.strictEqual(beforeParam.opcodeBaseGas[0x01], 3)

    assert.throws(() => common.setHardfork('not-a-fork' as Hardfork))
    assert.strictEqual(evm.getForkContext().opcodeBaseGas[0x01], 9)
  })
})
