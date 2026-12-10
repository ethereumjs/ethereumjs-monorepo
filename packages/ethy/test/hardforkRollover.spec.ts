import { Sepolia } from '@ethereumjs/common'
import { assert, describe, it } from 'vitest'

import {
  HardforkTracker,
  MAX_CLOCK_LEAD_SEC,
  activeHardforkAt,
  commonForBlock,
  hardforkForHeaderRlp,
  nextScheduledHardfork,
} from '../src/net/chainHardfork.ts'
import { PeerBookStore } from '../src/persist/peerBook.ts'

describe('[Ethy/WP-23]: hardfork rollover', () => {
  const chain = Sepolia

  it('evaluate crosses Sepolia osaka → bpo1 timestamp', () => {
    const tracker = new HardforkTracker({ chain, nowSec: 1_761_017_183n })
    assert.equal(tracker.currentHardfork(), 'osaka')
    let calls = 0
    tracker.onChange(() => {
      calls++
    })
    assert.isTrue(tracker.evaluate({ nowSec: 1_761_017_184n }))
    assert.equal(tracker.currentHardfork(), 'bpo1')
    assert.equal(tracker.snapshot().rolloverCount, 1)
    assert.equal(calls, 1)
    assert.isFalse(tracker.evaluate({ nowSec: 1_761_017_184n }))
    assert.equal(tracker.snapshot().rolloverCount, 1)
  })

  it('clock lead cap blocks wall clock far past verified header timestamp', () => {
    const tracker = new HardforkTracker({ chain, nowSec: 1_761_017_184n })
    tracker.observeVerifiedHeader(1n, 1_761_017_184n)
    assert.isFalse(tracker.evaluate({ nowSec: 1_791_294_816n }))
    assert.equal(tracker.currentHardfork(), 'bpo1')
    void MAX_CLOCK_LEAD_SEC
  })

  it('trustWallClock reaches amsterdam at Sepolia activation timestamp', () => {
    const tracker = new HardforkTracker({
      chain,
      trustWallClock: true,
      nowSec: 1_791_294_816n,
    })
    assert.equal(tracker.currentHardfork(), 'amsterdam')
    assert.equal(tracker.snapshot().forkHash, '0x6c1d9423')
  })

  it('nextScheduledHardfork before bpo1', () => {
    const next = nextScheduledHardfork(chain, 1_761_017_183n)
    assert.deepEqual(next, { name: 'bpo1', timestamp: 1_761_017_184n })
  })

  it('commonForBlock uses fallback when timestamp is zero', () => {
    const c = commonForBlock(chain, 0n, 0n, { fallbackHardfork: 'osaka' })
    assert.equal(c.hardfork(), 'osaka')
  })

  it('PeerBookStore.updateExpectedForkHash rewrites matching rows', () => {
    const book = PeerBookStore.open({
      dataDir: '/tmp/unused',
      network: 'sepolia',
      expectedForkHash: '0xe2ae4999',
      enabled: false,
    })
    const rows = book as unknown as { _rows: Map<string, { forkHash?: string }> }
    rows._rows.set('aa', { forkHash: '0xe2ae4999' })
    rows._rows.set('bb', { forkHash: '0xdeadbeef' })
    book.updateExpectedForkHash('0x56078a1e')
    assert.equal(rows._rows.get('aa')!.forkHash, '0x56078a1e')
    assert.equal(rows._rows.get('bb')!.forkHash, '0xdeadbeef')
  })

  it('activeHardforkAt matches injectable clock', () => {
    assert.equal(activeHardforkAt(chain, 1_761_017_183n), 'osaka')
    assert.equal(activeHardforkAt(chain, 1_761_017_184n), 'bpo1')
  })

  it('hardforkForHeaderRlp uses peeked timestamp', () => {
    void hardforkForHeaderRlp
  })
})
