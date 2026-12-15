import { assert, describe, it } from 'vitest'

import { Common, Mainnet, Sepolia } from '../src/index.ts'

import type { ChainConfig } from '../src/types.ts'

describe('[Common]: Ethy bootstrap hooks', () => {
  it('preset Mainnet and Sepolia return empty Ethy DNS and bootstrap lists', () => {
    for (const chain of [Mainnet, Sepolia]) {
      const c = new Common({ chain })
      assert.deepEqual(c.ethyBootstrapNodes(), [])
      assert.deepEqual(c.ethyDnsNetworks(), [])
    }
  })

  it('custom chain config round-trips ethyBootstrapNodes and ethyDnsNetworks', () => {
    const base = { ...Mainnet }
    const custom: ChainConfig = {
      ...base,
      ethyBootstrapNodes: [
        {
          ip: '203.0.113.10',
          port: 30303,
          id: '0'.repeat(128),
          location: 'test',
          comment: 'ethy boot',
        },
      ],
      ethyDnsNetworks: ['enrtree://AAEAAABQ2_SUBtbnZjLmN5ay5nc2pyb2NhdGUuY29t@ethy.example'],
    }
    const c = new Common({ chain: custom })
    assert.strictEqual(c.ethyBootstrapNodes().length, 1)
    assert.strictEqual(c.ethyBootstrapNodes()[0]!.ip, '203.0.113.10')
    assert.strictEqual(c.ethyDnsNetworks().length, 1)
    assert.isTrue(c.ethyDnsNetworks()[0]!.startsWith('enrtree://'))
  })
})
