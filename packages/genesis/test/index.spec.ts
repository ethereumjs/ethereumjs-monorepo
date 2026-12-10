import { ChainGenesis } from '@ethereumjs/common'
import { assert, describe, it } from 'vitest'

import { getGenesis } from '../src/index.ts'

import type { Chain } from '@ethereumjs/common'

describe('[Genesis]: ChainGenesis parity', () => {
  it('getGenesis() returns state for every ChainGenesis chainId', async () => {
    const chainIds = Object.keys(ChainGenesis)
    for (const chainId of chainIds) {
      const { name } = ChainGenesis[chainId as unknown as Chain]

      const genesisState = getGenesis(Number(chainId))
      assert.isDefined(genesisState, `network=${name} chainId=${chainId} genesis should be found`)
    }
  })
})
