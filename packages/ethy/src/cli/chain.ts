import { findPresetChainConfig } from '@ethereumjs/common'
import { Common } from '@ethereumjs/common'

import type { ChainConfig } from '@ethereumjs/common'

export function resolveNetwork(name: string): { network: string; chainId: bigint } {
  const chain = findPresetChainConfig(name)
  if (chain === undefined) {
    throw new Error(
      `Unknown preset network "${name}". Use a name from @ethereumjs/common presets or pass --genesis <path>.`,
    )
  }
  const key = name.trim().toLowerCase()
  const common = new Common({ chain })
  return { network: key, chainId: common.chainId() }
}

export function chainIdFromConfig(chain: ChainConfig): bigint {
  return new Common({ chain }).chainId()
}
