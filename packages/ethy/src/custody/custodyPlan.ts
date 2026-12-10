import { bytesToUnprefixedHex } from '@ethereumjs/util'
import { keccak_256 } from '@noble/hashes/sha3.js'

export type CustodyPlaneProgress = {
  accounts: boolean
  code: boolean
  storage: boolean
}

export type CustodyActiveMeta = {
  custodyCount?: number
  custodyNodeId?: string
  custodyBuckets?: number[]
  custodyPlanes?: Record<string, CustodyPlaneProgress>
}

const ALL_BUCKETS = Array.from({ length: 16 }, (_, i) => i)

/**
 * Deterministic, publicly verifiable nibble buckets for `--custody <count>` (WP-16d).
 *
 * Uses a top-down Fisher-Yates permutation of `0..15` seeded by `keccak256(publicNodeId)` so:
 * 1. Any peer can verify/predict a custodian's buckets from its public ENR / RLPx `nodeId`.
 * 2. Bucket pairs are independent across the swarm (no fixed `[b, b+8]` failure cohorts).
 * 3. Prefix-monotonic: increasing `--custody` (e.g. `2 -> 4 -> 8`) preserves earlier buckets.
 */
export function selectCustodyBuckets(nodeId: Uint8Array, count: number): number[] {
  if (count >= 16) return [...ALL_BUCKETS]
  if (count < 1 || count > 15) {
    throw new Error(`custody count must be 1..16 (got ${count})`)
  }
  const seed = keccak_256(nodeId)
  const perm = [...ALL_BUCKETS]
  for (let i = 0; i < count; i++) {
    const remaining = 16 - i
    const word = ((seed[i * 2]! << 8) | seed[i * 2 + 1]!) >>> 0
    const j = i + (word % remaining)
    const tmp = perm[i]!
    perm[i] = perm[j]!
    perm[j] = tmp
  }
  return perm.slice(0, count)
}

export function custodyBitmask(buckets: readonly number[]): number {
  let mask = 0
  for (const b of buckets) {
    if (b < 0 || b > 15) continue
    mask |= 1 << b
  }
  return mask
}

export function loadOrAssignCustody(
  active: CustodyActiveMeta | undefined,
  nodeId: Uint8Array,
  count: number,
  opts?: { legacyNodeIdHex?: string },
): { buckets: number[]; count: number; nodeIdHex: string } {
  const nodeIdHex = bytesToUnprefixedHex(nodeId)
  const matchesCurrentOrLegacy =
    active?.custodyNodeId === nodeIdHex ||
    (opts?.legacyNodeIdHex !== undefined && active?.custodyNodeId === opts.legacyNodeIdHex)
  const derived = selectCustodyBuckets(nodeId, count)
  if (
    matchesCurrentOrLegacy &&
    active?.custodyCount === count &&
    active.custodyBuckets !== undefined &&
    active.custodyBuckets.length === count
  ) {
    const saved = [...active.custodyBuckets].sort((a, b) => a - b)
    const derivedSorted = [...derived].sort((a, b) => a - b)
    const same =
      saved.length === derivedSorted.length && saved.every((b, i) => b === derivedSorted[i])
    return { buckets: same ? [...active.custodyBuckets] : derived, count, nodeIdHex }
  }
  return { buckets: derived, count, nodeIdHex }
}

export function closedMaskFromCustodyPlanes(
  planes: Record<string, CustodyPlaneProgress> | undefined,
): number {
  if (planes === undefined) return 0
  let mask = 0
  for (const [hex, row] of Object.entries(planes)) {
    const b = Number.parseInt(hex, 16)
    if (Number.isNaN(b) || b < 0 || b > 15) continue
    if (row.accounts && row.code && row.storage) {
      mask |= 1 << b
    }
  }
  return mask
}

export function defaultPlaneProgress(): CustodyPlaneProgress {
  return { accounts: false, code: false, storage: false }
}
