import type { PeerTelemetry } from '../spine/types.ts'

export type CustodyCoveragePeer = {
  id?: string
  ethySession?: boolean
  bucketsBitmask: number
}

export type CustodyCoverageInput = {
  closedBucketsMask: number
  peers: readonly CustodyCoveragePeer[]
}

export type CustodyCoverageResult = {
  connectedSwarmBucketsMask: number
  uncoveredBucketsMask: number
  lowRedundancyMask: number
  desiredEthyBucketsMask: number
  hopBuckets: number
  minRedundancy: number
}

function parseMask(raw: string): number {
  if (raw.startsWith('0x')) return Number.parseInt(raw, 16) & 0xffff
  const n = Number.parseInt(raw, 10)
  return Number.isFinite(n) ? n & 0xffff : 0
}

function peerMask(p: CustodyCoveragePeer): number {
  if (p.ethySession !== true) return 0
  return p.bucketsBitmask & 0xffff
}

function countBits16(mask: number): number {
  let n = 0
  for (let i = 0; i < 16; i++) {
    if ((mask >> i) & 1) n++
  }
  return n
}

/** Per-bucket custodian count from connected ETHY peers plus local closed buckets. */
export function evaluateCustodyCoverage(input: CustodyCoverageInput): CustodyCoverageResult {
  const closed = input.closedBucketsMask & 0xffff
  let connectedSwarmBucketsMask = 0
  const peerCounts = new Uint8Array(16)
  for (const p of input.peers) {
    const mask = peerMask(p)
    if (mask === 0) continue
    connectedSwarmBucketsMask |= mask
    for (let b = 0; b < 16; b++) {
      if ((mask >> b) & 1) peerCounts[b]!++
    }
  }
  for (let b = 0; b < 16; b++) {
    if ((closed >> b) & 1) peerCounts[b]!++
  }
  const hopBuckets = countBits16(closed | connectedSwarmBucketsMask)
  const uncoveredBucketsMask = 0xffff & ~(closed | connectedSwarmBucketsMask)
  let lowRedundancyMask = 0
  let minRedundancy = 255
  for (let b = 0; b < 16; b++) {
    const c = peerCounts[b]!
    if (c < minRedundancy) minRedundancy = c
    if (c < 2) lowRedundancyMask |= 1 << b
  }
  if (minRedundancy === 255) minRedundancy = 0
  const desiredEthyBucketsMask =
    uncoveredBucketsMask !== 0 ? uncoveredBucketsMask : lowRedundancyMask & 0xffff
  return {
    connectedSwarmBucketsMask,
    uncoveredBucketsMask,
    lowRedundancyMask,
    desiredEthyBucketsMask,
    hopBuckets,
    minRedundancy,
  }
}

/** Map spine peer telemetry into coverage rows. */
export function custodyPeersFromSpine(peers: Iterable<PeerTelemetry>): CustodyCoveragePeer[] {
  const out: CustodyCoveragePeer[] = []
  for (const p of peers) {
    if (p.ethySession !== true || p.ethyStatus === undefined) continue
    out.push({
      id: p.id,
      ethySession: true,
      bucketsBitmask: parseMask(p.ethyStatus.bucketsBitmask),
    })
  }
  return out
}

export function custodyBitmask(buckets: readonly number[]): number {
  let mask = 0
  for (const b of buckets) {
    if (b >= 0 && b <= 15) mask |= 1 << b
  }
  return mask
}

/** True when every assigned nibble is closed locally. */
export function assignedBucketsClosed(assignedMask: number, closedMask: number): boolean {
  return assignedMask !== 0 && (assignedMask & ~closedMask) === 0
}

/**
 * Pick at most one connected ETHY peer to disconnect when at `maxPeers` and
 * `desiredEthyBucketsMask !== 0`: never evict a peer overlapping `desired`,
 * and never evict the sole remaining custodian of any bucket (Law 1).
 */
export function pickRedundantEthyPeerToRotate(input: {
  closedBucketsMask: number
  desiredEthyBucketsMask: number
  peers: readonly CustodyCoveragePeer[]
  /** When true, allows rotating a purely surplus peer (all buckets >= 3x) even when desired === 0. */
  allowSurplusWhenSatisfied?: boolean
}): string | undefined {
  const desired = input.desiredEthyBucketsMask & 0xffff
  if (desired === 0 && input.allowSurplusWhenSatisfied !== true) return undefined
  const closed = input.closedBucketsMask & 0xffff
  const counts = new Uint8Array(16)
  for (let b = 0; b < 16; b++) {
    if ((closed >> b) & 1) counts[b]!++
  }
  for (const p of input.peers) {
    const m = peerMask(p)
    for (let b = 0; b < 16; b++) {
      if ((m >> b) & 1) counts[b]!++
    }
  }
  let hasUncovered = false
  for (let b = 0; b < 16; b++) {
    if (((desired >> b) & 1) !== 0 && counts[b]! === 0) {
      hasUncovered = true
      break
    }
  }
  let bestId: string | undefined
  let bestAtTwo = Number.POSITIVE_INFINITY
  let bestMinCount = -1
  let bestSumCount = -1
  let bestBits = Number.POSITIVE_INFINITY
  for (const p of input.peers) {
    if (p.ethySession !== true || p.id === undefined) continue
    const m = peerMask(p)
    if ((m & desired) !== 0) continue
    let soleCustodian = false
    let atTwoCount = 0
    let minBucketCount = Number.POSITIVE_INFINITY
    let sumBucketCount = 0
    for (let b = 0; b < 16; b++) {
      if (((m >> b) & 1) !== 0) {
        const c = counts[b]!
        if (c <= 1) {
          soleCustodian = true
          break
        }
        if (c === 2) atTwoCount++
        if (c < minBucketCount) minBucketCount = c
        sumBucketCount += c
      }
    }
    if (soleCustodian) continue
    // In satisfied surplus-rotation mode (desired === 0), only evict pure surplus peers (all buckets >= 3x).
    if (desired === 0 && atTwoCount > 0) continue
    // When all 16 buckets are already covered and we seek 2x redundancy, avoid evicting a peer
    // where ALL of its buckets are at 2 (strictly prefer atTwoCount === 0, then atTwoCount === 1).
    const bits = countBits16(m)
    if (!hasUncovered && bits > 0 && atTwoCount >= bits) continue
    const effectiveMin = minBucketCount === Number.POSITIVE_INFINITY ? 100 : minBucketCount
    if (
      atTwoCount < bestAtTwo ||
      (atTwoCount === bestAtTwo && effectiveMin > bestMinCount) ||
      (atTwoCount === bestAtTwo &&
        effectiveMin === bestMinCount &&
        sumBucketCount > bestSumCount) ||
      (atTwoCount === bestAtTwo &&
        effectiveMin === bestMinCount &&
        sumBucketCount === bestSumCount &&
        bits < bestBits)
    ) {
      bestAtTwo = atTwoCount
      bestMinCount = effectiveMin
      bestSumCount = sumBucketCount
      bestBits = bits
      bestId = p.id
    }
  }
  return bestId
}
