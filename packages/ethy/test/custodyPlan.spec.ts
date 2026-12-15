import { assert, describe, it } from 'vitest'

import {
  custodyBitmask,
  loadOrAssignCustody,
  selectCustodyBuckets,
} from '../src/custody/custodyPlan.ts'

describe('custodyPlan', () => {
  const nodeId = new Uint8Array(64).fill(0xab)

  it('selectCustodyBuckets(2) returns two distinct nibbles', () => {
    const buckets = selectCustodyBuckets(nodeId, 2)
    assert.equal(buckets.length, 2)
    assert.notEqual(buckets[0], buckets[1])
    assert.isTrue(buckets.every((b) => b >= 0 && b <= 15))
  })

  it('selectCustodyBuckets is prefix-monotonic across increasing counts and spreads pairs', () => {
    const b1 = selectCustodyBuckets(nodeId, 1)
    const b2 = selectCustodyBuckets(nodeId, 2)
    const b4 = selectCustodyBuckets(nodeId, 4)
    const b8 = selectCustodyBuckets(nodeId, 8)
    assert.deepEqual(b2.slice(0, 1), b1)
    assert.deepEqual(b4.slice(0, 2), b2)
    assert.deepEqual(b8.slice(0, 4), b4)
    assert.equal(new Set(b8).size, 8)

    // Across 256 random public nodeIds, pairs should span far more than 8 fixed antipodal cohorts
    const distinctPairs = new Set<string>()
    for (let i = 0; i < 256; i++) {
      const id = new Uint8Array(64)
      id[0] = i
      id[63] = (i * 37) & 0xff
      const pair = selectCustodyBuckets(id, 2)
        .slice()
        .sort((a, b) => a - b)
      distinctPairs.add(`${pair[0]},${pair[1]}`)
    }
    assert.isAbove(distinctPairs.size, 40)
  })

  it('selectCustodyBuckets(16) is full set', () => {
    const buckets = selectCustodyBuckets(nodeId, 16)
    assert.deepEqual(
      buckets,
      Array.from({ length: 16 }, (_, i) => i),
    )
  })

  it('loadOrAssignCustody migrates legacy private-key active.json and re-derives buckets from public nodeId', () => {
    const legacyPrivHex = '11'.repeat(32)
    const publicId = new Uint8Array(64).fill(0x22)
    const migrated = loadOrAssignCustody(
      {
        custodyNodeId: legacyPrivHex,
        custodyCount: 2,
        custodyBuckets: [3, 11],
      },
      publicId,
      2,
      { legacyNodeIdHex: legacyPrivHex },
    )
    assert.deepEqual(migrated.buckets, selectCustodyBuckets(publicId, 2))
    assert.equal(migrated.nodeIdHex, '22'.repeat(64))
  })

  it('custodyBitmask sets one bit per bucket', () => {
    assert.equal(custodyBitmask([0, 8]), 0x0101)
  })
})
