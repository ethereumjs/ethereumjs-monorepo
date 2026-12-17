import { EthereumJSErrorWithoutCode } from '@ethereumjs/util'

import type { Common } from '@ethereumjs/common'

/** Conservative PoS weak-subjectivity floor (~14 days at 32 slots × 12 s per epoch). */
export const DEFAULT_WEAK_SUBJECTIVITY_PERIOD_EPOCHS = 3_150

export type WeakSubjectivityStatus = 'fresh' | 'expiring_soon' | 'expired'

export class WeakSubjectivityExpiredError extends Error {
  readonly finalizedSlot: number
  readonly currentSlot: number
  readonly ageEpochs: number
  readonly maxEpochs: number

  constructor(opts: {
    finalizedSlot: number
    currentSlot: number
    ageEpochs: number
    maxEpochs: number
  }) {
    super(
      `beacon light client checkpoint expired (${opts.ageEpochs} epochs old, max ${opts.maxEpochs}). Pass an explicit trusted checkpoint root to re-bootstrap.`,
    )
    this.name = 'WeakSubjectivityExpiredError'
    this.finalizedSlot = opts.finalizedSlot
    this.currentSlot = opts.currentSlot
    this.ageEpochs = opts.ageEpochs
    this.maxEpochs = opts.maxEpochs
  }
}

/**
 * Compare finalized header age against the weak-subjectivity period for this chain.
 *
 * Returns `expired` when the client must re-bootstrap from a fresh trusted checkpoint root.
 */
export function checkWeakSubjectivity(opts: {
  finalizedSlot: number
  currentSlot: number
  common: Common
  weakSubjectivityPeriodEpochs?: number
}): {
  status: WeakSubjectivityStatus
  ageSlots: number
  ageEpochs: number
  agePeriods: number
  maxEpochs: number
} {
  const maxEpochs = opts.weakSubjectivityPeriodEpochs ?? DEFAULT_WEAK_SUBJECTIVITY_PERIOD_EPOCHS
  const blc = opts.common.beaconLightClient()
  if (blc === undefined) {
    throw EthereumJSErrorWithoutCode('beaconLightClient config not available for this chain')
  }
  const slotsPerEpoch = blc.slotsPerEpoch
  const epochsPerSyncCommitteePeriod = blc.epochsPerSyncCommitteePeriod ?? 256

  const ageSlots =
    opts.currentSlot < opts.finalizedSlot ? 0 : Math.max(0, opts.currentSlot - opts.finalizedSlot)
  const ageEpochs = Math.floor(ageSlots / slotsPerEpoch)
  const agePeriods = Math.floor(ageEpochs / epochsPerSyncCommitteePeriod)

  let status: WeakSubjectivityStatus = 'fresh'
  if (ageEpochs >= maxEpochs) {
    status = 'expired'
  } else if (ageEpochs * 4 >= maxEpochs * 3) {
    status = 'expiring_soon'
  }

  return { status, ageSlots, ageEpochs, agePeriods, maxEpochs }
}
