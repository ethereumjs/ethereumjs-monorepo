import { assert, describe, it } from 'vitest'

import { createSpine } from '../src/spine/createSpine.ts'
import { orderCustodyBuckets, primaryCustodyBucket } from '../src/sync/custodyActivation.ts'

describe('[Ethy/CustodyActivation]', () => {
  it('primaryCustodyBucket() focuses the least-finished assigned bucket', () => {
    const spine = createSpine('sepolia', 11155111n)
    const assigned = [3, 7, 11]
    for (const b of assigned) {
      spine.snapBuckets[b] = {
        index: b,
        prefix: b.toString(16),
        status: 'syncing',
        accountsLoaded: 0,
        startHash: new Uint8Array(32),
        currentLastHash: new Uint8Array(32),
        limitHash: new Uint8Array(32),
      }
    }
    spine.snapBuckets[3]!.accountsLoaded = 100
    const primary = primaryCustodyBucket(assigned, spine, () => 1)
    assert.equal(primary, 3)
  })

  it('orderCustodyBuckets() prefers partial progress then rarest seeders', () => {
    const spine = createSpine('sepolia', 11155111n)
    const assigned = [0, 1, 2]
    for (const b of assigned) {
      spine.snapBuckets[b] = {
        index: b,
        prefix: b.toString(16),
        status: b === 1 ? 'done' : 'syncing',
        accountsLoaded: 0,
        startHash: new Uint8Array(32),
        currentLastHash: new Uint8Array(32),
        limitHash: new Uint8Array(32),
      }
    }
    spine.closedBucketsMask = 1 << 1
    const ordered = orderCustodyBuckets(assigned, spine, (b) => (b === 2 ? 1 : 5))
    assert.isTrue(ordered.indexOf(2) < ordered.indexOf(0))
    assert.equal(ordered.length, 3)
  })
})
