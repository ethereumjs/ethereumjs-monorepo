import { assert, describe, it } from 'vitest'

import { parseEthySnapPolicy, partitionCustodyBuckets } from '../src/sync/custodyGapFill.ts'

describe('custodyGapFill', () => {
  it('partitionCustodyBuckets respects grace and seeders', () => {
    const closed = 1 << 2
    const assigned = [2, 10]
    const noGrace = partitionCustodyBuckets({
      assigned,
      closedMask: closed,
      seedersPerBucket: (b) => (b === 10 ? 1 : 0),
      gapFill: true,
      graceElapsed: false,
    })
    assert.deepEqual(noGrace.ethyCovered, [10])
    assert.deepEqual(noGrace.snapGapFill, [])
    const withGrace = partitionCustodyBuckets({
      assigned,
      closedMask: closed,
      seedersPerBucket: () => 0,
      gapFill: true,
      graceElapsed: true,
    })
    assert.deepEqual(withGrace.snapGapFill, [10])
  })

  it('parseEthySnapPolicy maps CLI modes', () => {
    assert.deepEqual(
      parseEthySnapPolicy({ ethyOnly: true, snapBootstrap: false, syncMode: 'auto' }),
      {
        gapFill: false,
        immediate: false,
      },
    )
    assert.deepEqual(
      parseEthySnapPolicy({ ethyOnly: false, snapBootstrap: true, syncMode: 'auto' }),
      {
        gapFill: true,
        immediate: true,
      },
    )
  })
})
