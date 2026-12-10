import { setPhase } from '../spine/createSpine.ts'
import { seedBalCatchUp } from '../sync/balSync.ts'
import { ONBOARDING_BAL_WINDOW_BLOCKS, onboardingBalStartBlock } from '../sync/blockCalendar.ts'

import type { EthySpine } from '../spine/types.ts'

export function custodyFastPathEnabled(opts: { baseSyncComplete: boolean }): boolean {
  return !opts.baseSyncComplete
}

/** Pivot block for the rolling BAL onboarding window (WP-16d). */
export function custodyOnboardingPivotBlock(
  head: bigint,
  windowBlocks: bigint = ONBOARDING_BAL_WINDOW_BLOCKS,
): bigint {
  const start = onboardingBalStartBlock(head, windowBlocks)
  return start > 0n ? start - 1n : 0n
}

/**
 * After the onboarding pivot is anchored, catch up BALs through the network head
 * and transition toward `HEAD_FOLLOWING` without snap base sync.
 */
export function beginCustodyBalOnboarding(
  spine: EthySpine,
  head: bigint,
  windowBlocks: bigint = ONBOARDING_BAL_WINDOW_BLOCKS,
): void {
  const pivot = spine.pivotBlockNumber
  if (pivot === undefined) return
  const windowStart = onboardingBalStartBlock(head, windowBlocks)
  const minAnchor = windowStart > 0n ? windowStart - 1n : 0n
  const anchor = pivot >= minAnchor ? pivot : minAnchor
  spine.lastVerifiedBlockNumber = anchor
  spine.headBlockNumber = anchor
  spine.headStateRoot = spine.pivotStateRoot
  seedBalCatchUp(spine, head)
  if (spine.phase === 'BAL_CATCHUP') {
    spine.syncTransport = spine.syncTransport === 'unset' ? 'ethy' : spine.syncTransport
    return
  }
  if (spine.phase !== 'HEAD_FOLLOWING') {
    setPhase(spine, 'HEAD_FOLLOWING')
  }
}

/** OR mask of assigned custody buckets for ETHY PEX steering. */
export function desiredCustodyBucketsMask(
  buckets: readonly number[] | undefined,
): number | undefined {
  if (buckets === undefined || buckets.length === 0) return undefined
  let mask = 0
  for (const b of buckets) {
    if (b >= 0 && b <= 15) mask |= 1 << b
  }
  return mask === 0 ? undefined : mask
}
