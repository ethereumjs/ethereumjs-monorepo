import {
  type ResolvedEthyNetwork,
  presetGenesisHash,
  resolvePresetNetwork,
} from './networkConfig.ts'

import type { ThreadedEthStatusFields } from '@ethereumjs/devp2p'

/** Genesis hash for on-disk chain guard (`networks/<name>/chain.json`). */
export function networkGenesisHash(network: string): string {
  return presetGenesisHash(network)
}

function withHonestEarliest(fields: ThreadedEthStatusFields): ThreadedEthStatusFields {
  const latest = fields.latestBlock ?? '0x00'
  return {
    ...fields,
    latestBlock: latest,
    earliestBlock: fields.earliestBlock ?? latest,
  }
}

export function genesisStatusFieldsFor(resolved: ResolvedEthyNetwork): ThreadedEthStatusFields {
  return withHonestEarliest({
    td: '0x00',
    bestHash: resolved.genesisHash,
    genesisHash: resolved.genesisHash,
    latestBlock: '0x00',
    earliestBlock: '0x00',
  })
}

/** Minimal STATUS fields for threaded devp2p worker init at genesis. */
export function genesisStatusFields(network: string): ThreadedEthStatusFields {
  return genesisStatusFieldsFor(resolvePresetNetwork(network))
}

/** Honest STATUS at chain genesis for preset networks. */
export function p2pHandshakeStatusFields(network: string): ThreadedEthStatusFields {
  return genesisStatusFields(network)
}
