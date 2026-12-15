import { EthereumJSErrorWithoutCode } from '@ethereumjs/util'

import type { Common } from '@ethereumjs/common'

/** Generalized index of `BeaconBlockBody.execution_payload` (Capella..Osaka). */
export const EXECUTION_PAYLOAD_GINDEX = 25
/** Generalized index of `execution_block_hash` in `BeaconBlockBody` (Amsterdam / EIP-7732 ePBS). */
export const AMSTERDAM_EXECUTION_BLOCK_HASH_GINDEX = 2856

export type ProofLayout = {
  currentSyncCommitteeGindex: number
  nextSyncCommitteeGindex: number
  finalizedRootGindex: number
  executionPayloadGindex: number
}

const PRE_ELECTRA: ProofLayout = {
  currentSyncCommitteeGindex: 54,
  nextSyncCommitteeGindex: 55,
  finalizedRootGindex: 105,
  executionPayloadGindex: EXECUTION_PAYLOAD_GINDEX,
}

const ELECTRA_AND_LATER: ProofLayout = {
  currentSyncCommitteeGindex: 86,
  nextSyncCommitteeGindex: 87,
  finalizedRootGindex: 169,
  executionPayloadGindex: EXECUTION_PAYLOAD_GINDEX,
}

const AMSTERDAM_AND_LATER: ProofLayout = {
  currentSyncCommitteeGindex: 2945,
  nextSyncCommitteeGindex: 2946,
  finalizedRootGindex: 735,
  executionPayloadGindex: AMSTERDAM_EXECUTION_BLOCK_HASH_GINDEX,
}

export class UnsupportedConsensusForkError extends Error {
  readonly forkName?: string
  readonly epoch?: number

  constructor(message: string, opts?: { forkName?: string; epoch?: number }) {
    super(message)
    this.name = 'UnsupportedConsensusForkError'
    this.forkName = opts?.forkName
    this.epoch = opts?.epoch
  }
}

/** Known CL fork names → Merkle proof layout (unknown future forks must fail loudly). */
export const KNOWN_CL_PROOF_LAYOUTS: Readonly<Record<string, ProofLayout>> = {
  phase0: PRE_ELECTRA,
  altair: PRE_ELECTRA,
  bellatrix: PRE_ELECTRA,
  capella: PRE_ELECTRA,
  deneb: PRE_ELECTRA,
  electra: ELECTRA_AND_LATER,
  osaka: ELECTRA_AND_LATER,
  fulu: ELECTRA_AND_LATER,
  amsterdam: AMSTERDAM_AND_LATER,
  gloas: AMSTERDAM_AND_LATER,
}

export function assertKnownConsensusForkVersion(version: string): void {
  const key = version.toLowerCase()
  if (!(key in KNOWN_CL_PROOF_LAYOUTS)) {
    throw new UnsupportedConsensusForkError(
      `unsupported consensus fork version "${version}" — upgrade @ethereumjs/beacon-light`,
      { forkName: version },
    )
  }
}

export function proofLayoutForForkName(name: string): ProofLayout {
  const key = name.toLowerCase()
  const layout = KNOWN_CL_PROOF_LAYOUTS[key]
  if (layout === undefined) {
    throw new UnsupportedConsensusForkError(
      `unsupported consensus fork "${name}" — upgrade @ethereumjs/beacon-light`,
      { forkName: name },
    )
  }
  return layout
}

function forkAtEpoch(common: Common, epoch: number): { name: string; epoch: number } {
  const forks = common.beaconLightClient()?.forks
  if (forks === undefined || forks.length === 0) {
    throw EthereumJSErrorWithoutCode('beaconLightClient config not available for this chain')
  }
  let best: { name: string; epoch: number } | undefined
  for (const row of forks) {
    if (row.epoch <= epoch && (best === undefined || row.epoch >= best.epoch)) {
      best = row
    }
  }
  if (best === undefined) {
    throw EthereumJSErrorWithoutCode(`no beacon fork applies at epoch ${epoch}`)
  }
  return best
}

export function amsterdamActivationEpoch(common: Common): number {
  const forks = common.beaconLightClient()?.forks
  const row = forks?.find((f) => f.name === 'amsterdam')
  return row?.epoch ?? Number.MAX_SAFE_INTEGER
}

/** Fork-aware generalized indices for light-client Merkle proofs. */
export function proofLayoutAtEpoch(common: Common, epoch: number): ProofLayout {
  const fork = forkAtEpoch(common, epoch)
  try {
    return proofLayoutForForkName(fork.name)
  } catch (e) {
    if (e instanceof UnsupportedConsensusForkError) {
      throw new UnsupportedConsensusForkError(e.message, { forkName: fork.name, epoch })
    }
    throw e
  }
}

export function epochAtSlot(slot: number, common: Common): number {
  const slotsPerEpoch = common.beaconLightClient()?.slotsPerEpoch
  if (slotsPerEpoch === undefined) {
    throw EthereumJSErrorWithoutCode('beaconLightClient config not available for this chain')
  }
  return Math.floor(slot / slotsPerEpoch)
}

export function capellaActivationEpoch(common: Common): number {
  const forks = common.beaconLightClient()?.forks
  const row = forks?.find((f) => f.name === 'capella')
  return row?.epoch ?? Number.MAX_SAFE_INTEGER
}
