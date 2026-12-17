import { ChainGenesis } from '@ethereumjs/common'
import { genesisMPTStateRoot } from '@ethereumjs/mpt'

import type { Chain, Common, GenesisState } from '@ethereumjs/common'

/**
 * Compute the Merkle Patricia trie root of a custom genesis state.
 */
export async function genGenesisStateRoot(
  genesisState: GenesisState,
  common: Common,
): Promise<Uint8Array> {
  const genCommon = common.copy()
  genCommon.setHardforkBy({
    blockNumber: 0,
    timestamp: genCommon.genesis().timestamp,
  })
  return genesisMPTStateRoot(genesisState)
}

/**
 * Resolve a genesis state root from {@link @ethereumjs/common!ChainGenesis} when known,
 * otherwise compute the root of an empty genesis allocation.
 */
export async function getGenesisStateRoot(chainId: Chain, common: Common): Promise<Uint8Array> {
  const chainGenesis = ChainGenesis[chainId]
  return chainGenesis !== undefined ? chainGenesis.stateRoot : genGenesisStateRoot({}, common)
}
