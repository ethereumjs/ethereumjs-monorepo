import { Common, Hardfork, Mainnet } from '@ethereumjs/common'
import { assert, describe, it } from 'vitest'

import {
  EIP_FLAG_2929,
  EIP_FLAG_3855,
  EIP_FLAG_8024,
  compileForkConfig,
  forkAtLeast,
  getForkConfig,
} from '../../src/binary/forkConfig.ts'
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

describe('[EVM/Binary]: ForkConfig', () => {
  for (const hardfork of HFS) {
    it(`opcodeBaseGas matches getOpcodesForHF on ${hardfork}`, () => {
      const common = withEvmParams(new Common({ chain: Mainnet, hardfork }))
      const config = compileForkConfig(common)
      const { opcodeMap } = getOpcodesForHF(common)
      for (let i = 0; i < 256; i++) {
        const entry = opcodeMap[i]
        const expected =
          entry !== undefined && entry.opcodeInfo.isInvalid === false ? entry.opcodeInfo.fee : -1
        assert.strictEqual(config.opcodeBaseGas[i], expected)
      }
    })
  }

  it('spot-check fees and forkAtLeast', () => {
    const chainstart = new Common({ chain: Mainnet, hardfork: Hardfork.Chainstart })
    const cfg = compileForkConfig(chainstart)
    assert.strictEqual(cfg.opcodeBaseGas[0x00], 0)
    assert.strictEqual(cfg.opcodeBaseGas[0x01], 3)
    assert.strictEqual(cfg.opcodeBaseGas[0x1b], -1)
    const constantinople = new Common({
      chain: Mainnet,
      hardfork: Hardfork.Constantinople,
    })
    assert.strictEqual(compileForkConfig(constantinople).opcodeBaseGas[0x1b], 3)
    assert.strictEqual(cfg.opcodeBaseGas[0xfe], -1)
    const berlin = new Common({ chain: Mainnet, hardfork: Hardfork.Berlin })
    assert.strictEqual(compileForkConfig(berlin).opcodeBaseGas[0x5f], -1)
    const shanghai = new Common({ chain: Mainnet, hardfork: Hardfork.Shanghai })
    assert.strictEqual(compileForkConfig(shanghai).opcodeBaseGas[0x5f], 2)
    assert.strictEqual(forkAtLeast(cfg, 'berlin'), false)
    assert.strictEqual(forkAtLeast(compileForkConfig(berlin), 'berlin'), true)
    assert.strictEqual(forkAtLeast(cfg, 'homestead'), false)
  })

  it('flat gas constants per hardfork and unsafe integer rejection', () => {
    const chainstart = compileForkConfig(
      new Common({ chain: Mainnet, hardfork: Hardfork.Chainstart }),
    )
    assert.strictEqual(chainstart.createInitCodeWordGas, 0)
    assert.strictEqual(chainstart.coldAccountAccessGas, 0)
    const shanghai = compileForkConfig(new Common({ chain: Mainnet, hardfork: Hardfork.Shanghai }))
    assert.strictEqual(shanghai.createInitCodeWordGas, 2)
    const prague = compileForkConfig(new Common({ chain: Mainnet, hardfork: Hardfork.Prague }))
    assert.strictEqual(prague.coldAccountAccessGas, 2600)
    assert.strictEqual(prague.warmStorageReadGas, 100)
    const amsterdam = new Common({ chain: Mainnet, hardfork: Hardfork.Amsterdam })
    const amCfg = compileForkConfig(amsterdam)
    assert.strictEqual(amCfg.coldAccountAccessGas, Number(amsterdam.param('coldaccountaccessGas')))

    const huge = withEvmParams(new Common({ chain: Mainnet, hardfork: Hardfork.Prague }))
    huge.updateParams({ 1: { memoryGas: 2 ** 60 } })
    assert.throws(() => compileForkConfig(huge), /not a safe integer/)
  })

  it('eipFlags and cache invalidation', () => {
    const berlin = new Common({ chain: Mainnet, hardfork: Hardfork.Berlin })
    const istanbul = new Common({ chain: Mainnet, hardfork: Hardfork.Istanbul })
    assert.notStrictEqual(compileForkConfig(berlin).eipFlags & EIP_FLAG_2929, 0n)
    assert.strictEqual(compileForkConfig(istanbul).eipFlags & EIP_FLAG_2929, 0n)
    const shanghai = new Common({ chain: Mainnet, hardfork: Hardfork.Shanghai })
    assert.notStrictEqual(compileForkConfig(shanghai).eipFlags & EIP_FLAG_3855, 0n)
    const prague = new Common({ chain: Mainnet, hardfork: Hardfork.Prague })
    assert.strictEqual(compileForkConfig(prague).eipFlags & EIP_FLAG_8024, 0n)
    const amsterdam = new Common({ chain: Mainnet, hardfork: Hardfork.Amsterdam })
    assert.notStrictEqual(compileForkConfig(amsterdam).eipFlags & EIP_FLAG_8024, 0n)

    const common = new Common({ chain: Mainnet, hardfork: Hardfork.Berlin })
    const first = getForkConfig(common)
    const second = getForkConfig(common)
    assert.strictEqual(first, second)
    common.setHardfork(Hardfork.Shanghai)
    const shCfg = getForkConfig(common)
    assert.notStrictEqual(shCfg, first)
    assert.strictEqual(shCfg.opcodeBaseGas[0x5f], 2)

    const frontier = new Common({ chain: Mainnet, hardfork: Hardfork.Chainstart })
    frontier.setEIPs([3855])
    const push0 = getForkConfig(frontier)
    assert.strictEqual(push0.opcodeBaseGas[0x5f], 2)

    const paramCommon = withEvmParams(new Common({ chain: Mainnet, hardfork: Hardfork.Chainstart }))
    const before = getForkConfig(paramCommon)
    paramCommon.updateParams({ 1: { addGas: 9 } })
    assert.strictEqual(getForkConfig(paramCommon).opcodeBaseGas[0x01], 9)
    assert.throws(() => paramCommon.setHardfork('not-a-fork' as Hardfork))
    assert.strictEqual(getForkConfig(paramCommon).opcodeBaseGas[0x01], 9)
    assert.strictEqual(before.opcodeBaseGas[0x01], 3)
  })
})
