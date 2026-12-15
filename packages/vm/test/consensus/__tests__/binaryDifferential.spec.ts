import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Common, Hardfork, Mainnet } from '@ethereumjs/common'
import { Account, createAddressFromString, hexToBytes, isDebugEnabled } from '@ethereumjs/util'
import { assert, describe, it } from 'vitest'

import { createVM } from '../../../src/constructors.ts'
import { loadEstFixtures } from '../fixtureLoader.ts'

import type { EVM } from '@ethereumjs/evm'

const sampleRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '../sample/fixtures')
const BINARY_ACTIVE = !isDebugEnabled('ethjs')
const CONTRACT = createAddressFromString('0x1000000000000000000000000000000000000001')

describe('consensus binary differential', () => {
  it('Osaka sample fixture loads and classic/binary runCode agree', async () => {
    const cases = loadEstFixtures(sampleRoot, 'state_tests')
    assert.isTrue(cases.length > 0)
    assert.strictEqual(cases[0]?.fork, 'Osaka')

    const common = new Common({ chain: Mainnet, hardfork: Hardfork.Osaka })
    const classic = await createVM({ common: common.copy() })
    const binary = await createVM({ common: common.copy(), binary: true })
    assert.strictEqual((binary.evm as EVM).binary, true)

    const code = hexToBytes('0x60016001016000526020526040f3')
    const gasLimit = 100_000n
    const c = await classic.evm.runCode({ code, gasLimit })
    const b = await binary.evm.runCode({ code, gasLimit })
    assert.isUndefined(b.runState?.interpreter)
    assert.strictEqual(b.executionGasUsed, c.executionGasUsed)
    assert.deepEqual(b.returnValue, c.returnValue)
  })

  it('hand-built Amsterdam SSTORE matches classic gas on binary engine', async () => {
    if (!BINARY_ACTIVE) {
      assert.fail('DEBUG=ethjs forces classic fallback; unset DEBUG for binary differential')
    }
    const common = new Common({ chain: Mainnet, hardfork: Hardfork.Amsterdam })
    const classic = await createVM({ common: common.copy() })
    const binary = await createVM({ common: common.copy(), binary: true })
    const code = hexToBytes(
      '0x60017f000000000000000000000000000000000000000000000000000000000000015500',
    )
    await classic.evm.stateManager.putAccount(CONTRACT, new Account(0n, 10n ** 18n))
    await binary.evm.stateManager.putAccount(CONTRACT, new Account(0n, 10n ** 18n))

    const gasLimit = 500_000n
    const runOpts = { code, gasLimit, address: CONTRACT }
    const c = await classic.evm.runCode(runOpts)
    const b = await binary.evm.runCode(runOpts)
    assert.isUndefined(b.runState?.interpreter)
    assert.strictEqual(b.executionGasUsed, c.executionGasUsed)
  })
})
