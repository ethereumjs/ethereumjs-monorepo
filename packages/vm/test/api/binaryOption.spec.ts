import { Common, Mainnet } from '@ethereumjs/common'
import { assert, describe, it } from 'vitest'

import { createVM } from '../../src/constructors.ts'

import type { EVM } from '@ethereumjs/evm'

const hasProcessEnv = typeof globalThis.process?.env === 'object'

describe('createVM({ binary })', () => {
  it('defaults to classic EVM when BINARY_EVM is unset', async () => {
    const env = globalThis.process?.env
    const previous = env?.BINARY_EVM
    if (env !== undefined) delete env.BINARY_EVM
    try {
      const vm = await createVM({ common: new Common({ chain: Mainnet }) })
      assert.strictEqual((vm.evm as EVM).binary, false)
    } finally {
      if (env !== undefined) {
        if (previous === undefined) delete env.BINARY_EVM
        else env.BINARY_EVM = previous
      }
    }
  })

  it('forwards binary: true', async () => {
    const vm = await createVM({ binary: true })
    assert.strictEqual((vm.evm as EVM).binary, true)
  })

  it('forwards evmOpts.binary', async () => {
    const vm = await createVM({ evmOpts: { binary: true } })
    assert.strictEqual((vm.evm as EVM).binary, true)
  })

  it('top-level binary: false wins over evmOpts.binary', async () => {
    const vm = await createVM({ binary: false, evmOpts: { binary: true } })
    assert.strictEqual((vm.evm as EVM).binary, false)
  })

  it('shallowCopy preserves binary on nested EVM', async () => {
    const vm = await createVM({ binary: true })
    const copy = await vm.shallowCopy()
    assert.strictEqual((copy.evm as EVM).binary, true)
  })
})

describe.skipIf(!hasProcessEnv)('BINARY_EVM environment variable', () => {
  it('enables binary when unset on opts and restores env', async () => {
    const env = globalThis.process.env
    const previous = env.BINARY_EVM
    env.BINARY_EVM = '1'
    try {
      const vm = await createVM()
      assert.strictEqual((vm.evm as EVM).binary, true)
      const forced = await createVM({ binary: false })
      assert.strictEqual((forced.evm as EVM).binary, false)
    } finally {
      if (previous === undefined) delete env.BINARY_EVM
      else env.BINARY_EVM = previous
    }
  })
})
