import { createBlockHeader } from '@ethereumjs/block'
import { Common, Hardfork, Sepolia } from '@ethereumjs/common'
import { RLP } from '@ethereumjs/rlp'
import { KECCAK256_RLP, SHA256_NULL } from '@ethereumjs/util'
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
import { RpcBlockWindowStore } from '../src/rpc/blockWindowStore.ts'
import { formatRpcBlock } from '../src/rpc/formatBlock.ts'
import { headFieldsFromHeaderRlp } from '../src/sync/blockBundle.ts'
import { verifyBundleRoots } from '../src/sync/verifyBundleRoots.ts'

describe('[Ethy/WP-23]: hardfork rollover', () => {
  const chain = Sepolia

  it('evaluate crosses Sepolia osaka → bpo1 timestamp', () => {
    const tracker = new HardforkTracker({ chain, nowSec: 1_761_017_183n })
    assert.equal(tracker.currentHardfork(), 'osaka')
    let calls = 0
    let lastPrev = ''
    let lastNext = ''
    tracker.onChange((prev, next) => {
      calls++
      lastPrev = prev.hardfork
      lastNext = next.hardfork
    })
    assert.isTrue(tracker.evaluate({ nowSec: 1_761_017_184n }))
    assert.equal(tracker.currentHardfork(), 'bpo1')
    assert.equal(lastPrev, 'osaka')
    assert.equal(lastNext, 'bpo1')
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
    assert.equal(MAX_CLOCK_LEAD_SEC, 60)
  })

  it('observeVerifiedHeader crossing bpo1 → amsterdam computes next relative to header timestamp', () => {
    const tracker = new HardforkTracker({ chain, nowSec: 1_761_017_184n })
    assert.equal(tracker.currentHardfork(), 'bpo1')
    assert.isTrue(tracker.observeVerifiedHeader(10_000_000n, 1_791_294_816n))
    assert.equal(tracker.currentHardfork(), 'amsterdam')
    assert.equal(tracker.snapshot().forkHash, '0x6c1d9423')
    // No later timestamped fork on Sepolia after amsterdam.
    assert.isNull(tracker.snapshot().next)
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

  it('commonForBlock uses fallback when timestamp is zero and does not poison cache with customCrypto', () => {
    const c = commonForBlock(chain, 0n, 0n, { fallbackHardfork: 'osaka' })
    assert.equal(c.hardfork(), 'osaka')

    const customFn = (_d: Uint8Array) => new Uint8Array(32).fill(0x55)
    const customCommon = commonForBlock(chain, 100n, 1_791_294_816n, {
      customCrypto: { keccak256: customFn },
    })
    const defaultCommon = commonForBlock(chain, 100n, 1_791_294_816n)
    assert.strictEqual(customCommon.customCrypto.keccak256, customFn)
    assert.notStrictEqual(defaultCommon.customCrypto.keccak256, customFn)
  })

  it('decodes and verifies mixed pre-fork (osaka) and post-fork (amsterdam) blocks in one run', async () => {
    const osakaCommon = new Common({ chain, hardfork: Hardfork.Osaka })
    const amsterdamCommon = new Common({ chain, hardfork: Hardfork.Amsterdam })

    const preHeader = createBlockHeader(
      {
        number: 9_999_999n,
        timestamp: 1_760_427_360n,
        gasLimit: 30_000_000n,
        baseFeePerGas: 1_000_000_000n,
        withdrawalsRoot: KECCAK256_RLP,
        blobGasUsed: 0n,
        excessBlobGas: 0n,
        parentBeaconBlockRoot: new Uint8Array(32),
        requestsHash: SHA256_NULL,
      },
      { common: osakaCommon, skipConsensusFormatValidation: true },
    )
    const postHeader = createBlockHeader(
      {
        number: 10_000_000n,
        parentHash: preHeader.hash(),
        timestamp: 1_791_294_816n,
        gasLimit: 30_000_000n,
        baseFeePerGas: 1_000_000_000n,
        withdrawalsRoot: KECCAK256_RLP,
        blobGasUsed: 0n,
        excessBlobGas: 0n,
        parentBeaconBlockRoot: new Uint8Array(32),
        requestsHash: SHA256_NULL,
        blockAccessListHash: KECCAK256_RLP,
        slotNumber: 1n,
      },
      { common: amsterdamCommon, skipConsensusFormatValidation: true },
    )

    const preRlp = preHeader.serialize()
    const postRlp = postHeader.serialize()
    const emptyBodyRlp = RLP.encode([[], [], []])
    const emptyReceiptsRlp = RLP.encode([])

    assert.equal(hardforkForHeaderRlp(preRlp, chain, 'amsterdam'), 'osaka')
    assert.equal(hardforkForHeaderRlp(postRlp, chain, 'osaka'), 'amsterdam')

    // Even when fallback hardfork is the opposite fork, per-block verification & decode succeed!
    const preVerified = await verifyBundleRoots({
      headerRlp: preRlp,
      bodyRlp: emptyBodyRlp,
      receiptsEth69Rlp: emptyReceiptsRlp,
      chain,
      hardfork: 'amsterdam',
    })
    assert.isTrue(preVerified.ok)
    const postVerified = await verifyBundleRoots({
      headerRlp: postRlp,
      bodyRlp: emptyBodyRlp,
      receiptsEth69Rlp: emptyReceiptsRlp,
      chain,
      hardfork: 'osaka',
    })
    assert.isTrue(postVerified.ok)

    const preFields = headFieldsFromHeaderRlp(preRlp, chain, 'amsterdam')
    const postFields = headFieldsFromHeaderRlp(postRlp, chain, 'osaka')
    assert.equal(preFields?.number, 9_999_999n)
    assert.equal(postFields?.number, 10_000_000n)

    const window = new RpcBlockWindowStore(chain, 'osaka')
    window.noteBundle({
      blockNumber: 9_999_999n,
      headerRlp: preRlp,
      bodyRlp: emptyBodyRlp,
      receiptsEth69Rlp: emptyReceiptsRlp,
    })
    window.noteBundle({
      blockNumber: 10_000_000n,
      headerRlp: postRlp,
      bodyRlp: emptyBodyRlp,
      receiptsEth69Rlp: emptyReceiptsRlp,
    })
    const formattedPre = formatRpcBlock(window.getByNumber(9_999_999n)!, chain, 'amsterdam', true)
    const formattedPost = formatRpcBlock(window.getByNumber(10_000_000n)!, chain, 'osaka', true)
    assert.equal(formattedPre?.number, '0x98967f')
    assert.equal(formattedPost?.number, '0x989680')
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
    assert.equal(book.expectedForkHash, '0x56078a1e')
    assert.equal(rows._rows.get('aa')!.forkHash, '0x56078a1e')
    assert.equal(rows._rows.get('bb')!.forkHash, '0xdeadbeef')
    assert.equal(activeHardforkAt(chain, 1_761_017_184n), 'bpo1')
  })
})
