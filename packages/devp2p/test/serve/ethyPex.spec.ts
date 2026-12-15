import { assert, describe, it } from 'vitest'

import {
  EthyKnownPeerBook,
  type EthyKnownPeerRow,
  selectEthyPexPeers,
} from '../../src/worker/ethyPex.ts'

import type { EthyPeerStatus } from '../../src/protocol/ethy/codec.ts'

function row(
  block: bigint,
  mask: number,
  seen: number,
  trieMask = mask,
  storageMask = 0,
  codeMask = 0,
): EthyKnownPeerRow {
  return {
    peerId: new Uint8Array(32).fill(Number((block + BigInt(mask)) % 256n)),
    address: '127.0.0.1',
    tcpPort: 30303,
    udpPort: 30303,
    basePivotBlock: block,
    bucketsBitmask: mask,
    storageBucketsBitmask: storageMask,
    codeBucketsBitmask: codeMask,
    trieBucketsBitmask: trieMask,
    lastSeenSec: seen,
    reachability: 'verified_inbound' as const,
  }
}

describe('[Devp2p/ETHY]: PEX peer selection', () => {
  it('selectEthyPexPeers returns 75% freshest then random fill', () => {
    const rows = [row(100n, 0xffff, 1), row(200n, 0xffff, 2), row(150n, 0x0f, 3), row(50n, 1, 4)]
    const picked = selectEthyPexPeers(rows, 4, 0, () => 0)
    assert.equal(picked.length, 4)
    assert.equal(picked[0]!.basePivotBlock, 200n)
    assert.equal(picked[1]!.basePivotBlock, 150n)
    assert.ok(picked.some((p) => p.basePivotBlock === 100n))
  })

  it('selectEthyPexPeers omits mask-0 custodians', () => {
    const rows = [row(100n, 0, 1), row(200n, 0xffff, 2)]
    const picked = selectEthyPexPeers(rows, 8, 0)
    assert.equal(picked.length, 1)
    assert.equal(picked[0]!.basePivotBlock, 200n)
  })

  it('selectEthyPexPeers omits unverified and outbound_only rows', () => {
    const rows = [
      { ...row(300n, 0xffff, 1), reachability: 'verified_inbound' as const },
      { ...row(200n, 0xffff, 2), reachability: 'unverified' as const },
      { ...row(100n, 0xffff, 3), reachability: 'outbound_only' as const },
    ]
    const picked = selectEthyPexPeers(rows, 8, 0)
    assert.equal(picked.length, 1)
    assert.equal(picked[0]!.basePivotBlock, 300n)
  })

  it('EthyKnownPeerBook evicts outbound_only before unverified and verified even with 2026 Unix timestamps', () => {
    const book = new EthyKnownPeerBook({ maxEntries: 3 })
    const makeStatus = (mask: number) =>
      ({
        protocolVersion: 1,
        chainId: 1n,
        genesisHash: new Uint8Array(32),
        basePivotBlock: 1n,
        basePivotStateRoot: new Uint8Array(32),
        bucketsBitmask: mask,
        balEarliestBlock: 0n,
        balLatestBlock: 0n,
        latestBlockHash: new Uint8Array(32),
        storageBucketsBitmask: 0,
        codeBucketsBitmask: 0,
        trieBucketsBitmask: mask,
      }) satisfies EthyPeerStatus

    const idVerifiedA = new Uint8Array(32).fill(1)
    const idVerifiedB = new Uint8Array(32).fill(2)
    const idUnverified = new Uint8Array(32).fill(3)
    const idOutbound = new Uint8Array(32).fill(4)
    const idUniqueNibble = new Uint8Array(32).fill(5)

    book.upsertFromStatus(
      idVerifiedA,
      '203.0.113.1',
      30303,
      30303,
      makeStatus(0x0001),
      'verified_inbound',
    )
    book.upsertFromStatus(
      idUnverified,
      '203.0.113.3',
      30303,
      30303,
      makeStatus(0x0001),
      'unverified',
    )
    book.upsertFromStatus(
      idOutbound,
      '203.0.113.4',
      30303,
      30303,
      makeStatus(0x0001),
      'outbound_only',
    )
    // Inserting a new verified custodian must evict outbound_only first
    book.upsertFromStatus(
      idVerifiedB,
      '203.0.113.2',
      30303,
      30303,
      makeStatus(0x0002),
      'verified_inbound',
    )
    const after1 = book.list().map((r) => r.peerId[0])
    assert.isFalse(after1.includes(4))
    assert.isTrue(after1.includes(1))
    assert.isTrue(after1.includes(2))

    // Inserting another verified custodian must evict unverified next
    book.upsertFromStatus(
      idUniqueNibble,
      '203.0.113.5',
      30303,
      30303,
      makeStatus(0x0004),
      'verified_inbound',
    )
    const after2 = book.list().map((r) => r.peerId[0])
    assert.isFalse(after2.includes(3))
    assert.equal(after2.length, 3)

    // Subsequent inbound STATUS with `unverified` must preserve probed `verified_inbound` for same endpoint
    book.upsertFromStatus(
      idVerifiedA,
      '203.0.113.1',
      30303,
      30303,
      makeStatus(0x0001),
      'unverified',
    )
    assert.equal(book.get(idVerifiedA)?.reachability, 'verified_inbound')
  })

  it('selectEthyPexPeers prioritizes desiredBucketsMask and trieBucketsBitmask even across large block/timestamp gaps', () => {
    const now = 1_795_000_000
    // Newer block & newer timestamp, but ZERO overlap with desired bucket 0x04
    const nonMatching = row(12_000_500n, 0x0001, now + 100, 0x0001, 0x0001, 0x0001)
    // Older block & older timestamp, matches bucket 0x04 without trie
    const flatMatch = row(12_000_000n, 0x0004, now - 50, 0x0000, 0x0004, 0x0004)
    // Older block, matches bucket 0x04 WITH live subtree trie
    const trieMatch = row(11_999_900n, 0x0004, now - 80, 0x0004, 0x0004, 0x0004)

    const picked = selectEthyPexPeers([nonMatching, flatMatch, trieMatch], 3, 0x0004)
    assert.equal(picked[0]!.trieBucketsBitmask, 0x0004)
    assert.equal(picked[1]!.bucketsBitmask, 0x0004)
    assert.equal(picked[2]!.bucketsBitmask, 0x0001)
  })
})
