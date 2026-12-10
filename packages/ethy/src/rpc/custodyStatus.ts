import { custodyPeersFromSpine, evaluateCustodyCoverage } from '../custody/custodyCoverage.ts'
import { localVerifiedBlock, resolveChainHeadClock } from '../spine/chainHead.ts'

import type { EthySpine } from '../spine/types.ts'

function countMaskBits16(mask: number): number {
  let n = mask & 0xffff
  let c = 0
  while (n !== 0) {
    c += n & 1
    n >>>= 1
  }
  return c
}

function maskHex(mask: number): string {
  return `0x${(mask & 0xffff).toString(16)}`
}

/** JSON-RPC custody telemetry shared by `ethy_custodyStatus` and `ethy_status`. */
export function custodyStatusPayload(spine: EthySpine): Record<string, unknown> {
  const assigned = spine.custodyBuckets ?? []
  let custodyBucketsMask = 0
  for (const b of assigned) {
    if (b >= 0 && b <= 15) custodyBucketsMask |= 1 << b
  }
  const closed = spine.closedBucketsMask ?? 0
  const fallbackCov =
    spine.machine?.uncoveredBucketsMask === undefined
      ? evaluateCustodyCoverage({
          closedBucketsMask: closed,
          peers: custodyPeersFromSpine(spine.peers.values()),
        })
      : undefined
  const uncovered =
    spine.machine?.uncoveredBucketsMask ?? fallbackCov?.uncoveredBucketsMask ?? 0xffff & ~closed
  const swarmReachable = (closed | (~uncovered & 0xffff)) & 0xffff
  const hopBuckets =
    spine.machine?.hopBuckets ?? fallbackCov?.hopBuckets ?? countMaskBits16(swarmReachable)
  const localHead = localVerifiedBlock(spine)
  const clock = resolveChainHeadClock(spine)
  const closedBucketsCount = countMaskBits16(closed)
  const openBucketsCount = 16 - closedBucketsCount
  const resolve = spine.custodyResolve
  return {
    custodyCount: spine.custodyDialCount ?? assigned.length,
    custodyBucketsMask: maskHex(custodyBucketsMask),
    closedBucketsMask: maskHex(closed),
    trieBucketsMask:
      spine.ethyTrieBucketsBitmask !== undefined
        ? maskHex(spine.ethyTrieBucketsBitmask)
        : undefined,
    swarmReachableBucketsMask: maskHex(swarmReachable),
    privateBucketsCount: closedBucketsCount,
    closedBucketsCount,
    openBucketsCount,
    latestProofAnchorBlock: spine.latestProofAnchorBlock ?? null,
    privacy: {
      closedBucketsCount,
      openBucketsCount,
      custodianRotation: {
        rotatedQueries: resolve?.rotatedQueries ?? 0,
        distinctCustodiansQueried: resolve?.distinctCustodiansQueried ?? 0,
      },
      clPrivacy: spine.clPrivacy ?? null,
    },
    hopBuckets,
    balHorizon: {
      localVerifiedBlock: localHead?.toString(),
      chainHeadBlock: clock?.chainHeadBlock.toString(),
      bestPeerHead: spine.bestPeerHead?.toString(),
    },
    resolutionStats: spine.custodyResolve,
  }
}
