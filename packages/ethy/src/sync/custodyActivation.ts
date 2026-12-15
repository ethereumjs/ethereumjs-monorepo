import { bytesToUnprefixedHex } from '@ethereumjs/util'

import { ethyKeccak256 } from '../crypto/keccak.ts'

import type { EthySpine } from '../spine/types.ts'

export type CustodyBucketProgress = {
  bucket: number
  accountsDone: boolean
  codeDone: boolean
  storageDone: boolean
  loadedAccounts: number
}

function bucketProgress(spine: EthySpine, bucket: number): CustodyBucketProgress {
  const row = spine.snapBuckets[bucket]
  const mask = spine.closedBucketsMask ?? 0
  const closed = (mask & (1 << bucket)) !== 0
  return {
    bucket,
    accountsDone: row?.status === 'done',
    codeDone: closed,
    storageDone: closed,
    loadedAccounts: row?.accountsLoaded ?? 0,
  }
}

function bucketIncompleteScore(p: CustodyBucketProgress): number {
  let score = 0
  if (!p.accountsDone) score += 1000
  if (!p.codeDone) score += 100
  if (!p.storageDone) score += 10
  if (p.loadedAccounts > 0) score -= Math.min(p.loadedAccounts, 500)
  return score
}

/** Ordered custody buckets: resume partial first, then rarest-first tie-break. */
export function orderCustodyBuckets(
  assigned: readonly number[],
  spine: EthySpine,
  seedersPerBucket: (b: number) => number,
  nodeId?: Uint8Array,
): number[] {
  const nodeHex = nodeId !== undefined ? bytesToUnprefixedHex(nodeId) : '00'
  return [...assigned].sort((a, b) => {
    const pa = bucketProgress(spine, a)
    const pb = bucketProgress(spine, b)
    const sa = bucketIncompleteScore(pa)
    const sb = bucketIncompleteScore(pb)
    if (sa !== sb) return sa - sb
    const ra = seedersPerBucket(a)
    const rb = seedersPerBucket(b)
    if (ra !== rb) return ra - rb
    const tieA = ethyKeccak256(new TextEncoder().encode(`${nodeHex}:${a}`))
    const tieB = ethyKeccak256(new TextEncoder().encode(`${nodeHex}:${b}`))
    return bytesToUnprefixedHex(tieA).localeCompare(bytesToUnprefixedHex(tieB))
  })
}

export function primaryCustodyBucket(
  assigned: readonly number[],
  spine: EthySpine,
  seedersPerBucket: (b: number) => number,
  nodeId?: Uint8Array,
): number | undefined {
  const ordered = orderCustodyBuckets(assigned, spine, seedersPerBucket, nodeId)
  for (const b of ordered) {
    const p = bucketProgress(spine, b)
    if (!p.accountsDone || !p.codeDone || !p.storageDone) return b
  }
  return ordered[0]
}

export function bucketFullyClosed(spine: EthySpine, bucket: number): boolean {
  const p = bucketProgress(spine, bucket)
  return p.accountsDone && p.codeDone && p.storageDone
}
