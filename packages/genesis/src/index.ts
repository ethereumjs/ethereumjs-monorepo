import { Chain } from '@ethereumjs/common'

import { holeskyGenesis } from './genesisStates/holesky.ts'
import { hoodiGenesis } from './genesisStates/hoodi.ts'
import { mainnetGenesis } from './genesisStates/mainnet.ts'
import { sepoliaGenesis } from './genesisStates/sepolia.ts'

import type { GenesisState } from '@ethereumjs/common'

/**
 * Built-in genesis allocation for Mainnet, Sepolia, Holesky, or Hoodi.
 *
 * Keys are `0x`-prefixed addresses; values follow {@link @ethereumjs/common!GenesisState} (balance hex or account tuple).
 * Pass the same numeric IDs as {@link @ethereumjs/common!Chain} (`Chain.Mainnet`, `Chain.Sepolia`, …).
 *
 * Returns a shared module singleton; shallow-copy or clone before mutating entries.
 *
 * @param chainId EL chain ID (e.g. `1` for mainnet)
 * @returns Allocation map, or `undefined` when no bundled genesis exists for `chainId`
 */
export function getGenesis(chainId: number): GenesisState | undefined {
  switch (chainId) {
    case Chain.Mainnet:
      return mainnetGenesis
    case Chain.Sepolia:
      return sepoliaGenesis
    case Chain.Holesky:
      return holeskyGenesis
    case Chain.Hoodi:
      return hoodiGenesis

    default:
      return undefined
  }
}
