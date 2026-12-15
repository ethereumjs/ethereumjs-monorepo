import type { EthySyncMode } from '../cli/args.ts'

export const DEFAULT_SNAP_GAP_FILL = true
export const CUSTODY_ETHY_GRACE_MS = 30_000
export const SNAP_GAP_FILL_PREEMPT_FRACTION = 0.05

export type EthySnapPolicy = {
  gapFill: boolean
  immediate: boolean
}

export type CustodyBucketPartition = {
  ethyCovered: number[]
  snapGapFill: number[]
}

export function parseEthySnapPolicy(opts: {
  ethyOnly: boolean
  snapBootstrap: boolean
  syncMode: EthySyncMode
  defaultGapFill?: boolean
}): EthySnapPolicy {
  if (opts.ethyOnly) {
    return { gapFill: false, immediate: false }
  }
  if (opts.snapBootstrap || opts.syncMode === 'snap') {
    return { gapFill: true, immediate: true }
  }
  if (opts.syncMode === 'ethy' || opts.syncMode === 'genesis-bal') {
    return { gapFill: false, immediate: false }
  }
  const gapFill = opts.defaultGapFill ?? DEFAULT_SNAP_GAP_FILL
  return { gapFill, immediate: false }
}

export function validateSnapPolicyFlags(ethyOnly: boolean, snapBootstrap: boolean): void {
  if (ethyOnly && snapBootstrap) {
    throw new Error('--ethy-only cannot be combined with --snap-bootstrap')
  }
}

export function partitionCustodyBuckets(opts: {
  assigned: readonly number[]
  closedMask: number
  seedersPerBucket: (b: number) => number
  gapFill: boolean
  graceElapsed: boolean
  skipGrace?: boolean
  /** Buckets currently being synced by SNAP gap-fill (for 5% preemption protection). */
  activeSnapBuckets?: ReadonlySet<number>
  /** Account completion fraction [0..1] per bucket in SNAP gap-fill. */
  snapProgress?: (b: number) => number
}): CustodyBucketPartition {
  const ethyCovered: number[] = []
  const snapGapFill: number[] = []
  const allowSnap = opts.gapFill && (opts.graceElapsed || opts.skipGrace === true)
  for (const b of opts.assigned) {
    if (b < 0 || b > 15) continue
    if ((opts.closedMask & (1 << b)) !== 0) continue
    const inSnap = opts.activeSnapBuckets?.has(b) === true
    const snapFrac = inSnap ? (opts.snapProgress?.(b) ?? 0) : 0
    if (allowSnap && inSnap && snapFrac >= SNAP_GAP_FILL_PREEMPT_FRACTION) {
      snapGapFill.push(b)
      continue
    }
    const seeders = opts.seedersPerBucket(b)
    if (seeders > 0) {
      ethyCovered.push(b)
      continue
    }
    if (allowSnap) snapGapFill.push(b)
  }
  return { ethyCovered, snapGapFill }
}
