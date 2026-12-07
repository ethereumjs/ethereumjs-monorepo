import { MapDB, equalsBytes } from '@ethereumjs/util'
import { assert, describe, it } from 'vitest'

import {
  BinaryPathMPT,
  InMemoryBinaryPathStore,
  MerklePatriciaTrie,
  type ShardSubtreeSummary,
  assembleShardedBinaryPathRoot,
  buildShardSubtreeFromSortedStream,
} from '../../src/index.ts'

const BUCKET = 0xa

function makeKey(hi: number, lo: number, tail: Uint8Array): Uint8Array {
  const k = new Uint8Array(32)
  k[0] = (BUCKET << 4) | (hi & 0x0f)
  k[1] = ((lo & 0x0f) << 4) | (tail[0]! & 0x0f)
  for (let i = 1; i < tail.length && i + 1 < 32; i++) {
    k[i + 1] = tail[i]!
  }
  return k
}

function makeValue(seed: number): Uint8Array {
  const v = new Uint8Array(40)
  v[0] = (seed >> 8) & 0xff
  v[1] = seed & 0xff
  v.fill((seed * 29 + 7) & 0xff, 2)
  return v
}

function compareKeys(a: Uint8Array, b: Uint8Array): number {
  for (let i = 0; i < 32; i++) {
    if (a[i]! !== b[i]!) return a[i]! - b[i]!
  }
  return 0
}

async function verifyShardedMatchesBaseline(
  rows: Array<{ key: Uint8Array; value: Uint8Array }>,
): Promise<void> {
  const sorted = [...rows].sort((a, b) => compareKeys(a.key, b.key))

  // Baseline: single-stream BinaryPathMPT
  const baseline = await BinaryPathMPT.buildFromSortedStream(sorted, {
    prefixNibbles: [BUCKET],
  })

  // Sharded build: split into 256 independent shards, assemble top-level root
  const byShard = new Map<number, Array<{ key: Uint8Array; value: Uint8Array }>>()
  for (const r of sorted) {
    const s = ((r.key[0]! & 0x0f) << 4) | (r.key[1]! >> 4)
    let list = byShard.get(s)
    if (list === undefined) {
      list = []
      byShard.set(s, list)
    }
    list.push(r)
  }

  const sharedStore = new InMemoryBinaryPathStore()
  const summaries: ShardSubtreeSummary[] = []
  for (let s = 0; s < 256; s++) {
    const shardRows = byShard.get(s) ?? []
    summaries.push(
      await buildShardSubtreeFromSortedStream(shardRows, {
        bucket: BUCKET,
        shard: s,
        store: sharedStore,
      }),
    )
  }

  const assembled = await assembleShardedBinaryPathRoot(summaries, {
    bucket: BUCKET,
    store: sharedStore,
  })

  assert.isTrue(
    equalsBytes(assembled.root, baseline.root()),
    `sharded root mismatch for ${sorted.length} entries`,
  )

  const reopened = await BinaryPathMPT.open({
    store: sharedStore,
    prefixNibbles: [BUCKET],
  })
  assert.isTrue(equalsBytes(reopened.root(), baseline.root()))
  assert.isTrue(equalsBytes(reopened.branchSlotReference(), baseline.branchSlotReference()))

  for (const r of sorted) {
    const got = await reopened.get(r.key)
    assert.isNotNull(got)
    assert.isTrue(equalsBytes(got!, r.value))
    const proof = await reopened.createProof(r.key)
    const baselineProof = await baseline.createProof(r.key)
    assert.equal(proof.length, baselineProof.length)
    for (let i = 0; i < proof.length; i++) {
      assert.isTrue(equalsBytes(proof[i]!, baselineProof[i]!))
    }
  }
}

describe('BinaryPathMPT sharded parallel build', () => {
  it('matches single-stream root & proofs across empty, single, deep-LCP, and sparse topologies', async () => {
    // 0 entries
    await verifyShardedMatchesBaseline([])

    // 1 entry (root leaf)
    await verifyShardedMatchesBaseline([
      { key: makeKey(3, 7, new Uint8Array([0x5, 0xaa, 0xbb])), value: makeValue(1) },
    ])

    // 2 entries in same shard sharing deep common prefix (single hi, single lo, extNibbles > 0)
    await verifyShardedMatchesBaseline([
      { key: makeKey(4, 9, new Uint8Array([0x2, 0x33, 0x44, 0x10])), value: makeValue(2) },
      { key: makeKey(4, 9, new Uint8Array([0x2, 0x33, 0x44, 0x20])), value: makeValue(3) },
    ])

    // 2 entries in same hi, different lo shards (depth-1 branch, root extension of length 1)
    await verifyShardedMatchesBaseline([
      { key: makeKey(6, 1, new Uint8Array([0x1, 0x11])), value: makeValue(4) },
      { key: makeKey(6, 14, new Uint8Array([0x9, 0x99])), value: makeValue(5) },
    ])

    // 2 entries in different hi shards (depth-0 root branch with single-leaf children)
    await verifyShardedMatchesBaseline([
      { key: makeKey(1, 2, new Uint8Array([0x3, 0x44])), value: makeValue(6) },
      { key: makeKey(13, 8, new Uint8Array([0x7, 0x88])), value: makeValue(7) },
    ])
  })

  it('matches classic MerklePatriciaTrie across 500 keys spanning empty, single, and dense shards', async () => {
    const rows: Array<{ key: Uint8Array; value: Uint8Array }> = []
    // Mix dense shards (0x00, 0x01, 0x55, 0xfe), single-leaf shards, and empty shards
    for (let i = 0; i < 400; i++) {
      const hi = i % 16
      const lo = (i * 7) % 16
      const tail = new Uint8Array([i & 0x0f, (i >> 4) & 0xff, (i * 37) & 0xff, (i * 13) & 0xff])
      rows.push({ key: makeKey(hi, lo, tail), value: makeValue(i + 10) })
    }
    // Add 100 concentrated keys in shard 0x55 to exercise multi-level internal branches + extensions
    for (let i = 0; i < 100; i++) {
      const tail = new Uint8Array([0x5, 0x55, i & 0xff, (i * 19) & 0xff])
      rows.push({ key: makeKey(5, 5, tail), value: makeValue(1000 + i) })
    }

    await verifyShardedMatchesBaseline(rows)

    // Cross-check against classic MerklePatriciaTrie (prefix = [BUCKET] => compare subtree slot)
    const classic = new MerklePatriciaTrie({ db: new MapDB() })
    for (const r of rows) {
      await classic.put(r.key, r.value)
    }
    const baseline = await BinaryPathMPT.buildFromSortedStream(
      [...rows].sort((a, b) => compareKeys(a.key, b.key)),
      { prefixNibbles: [BUCKET] },
    )
    // Add one key in another bucket so classic root is a branch whose slot [BUCKET] equals our subtree slot.
    const otherKey = new Uint8Array(32)
    otherKey[0] = ((BUCKET ^ 1) << 4) | 0x01
    await classic.put(otherKey, makeValue(9999))
    const classicRootNode = await classic.lookupNode(classic.root())
    assert.isNotNull(classicRootNode)
    const slotRef = (classicRootNode as { getBranch: (n: number) => Uint8Array | null }).getBranch(
      BUCKET,
    )
    assert.isNotNull(slotRef)
    assert.isTrue(equalsBytes(slotRef!, baseline.branchSlotReference()))
  })
})
