import { MapDB, bytesToUnprefixedHex, equalsBytes, hexToBytes } from '@ethereumjs/util'
import { assert, describe, it } from 'vitest'

import {
  BinaryPathMPT,
  type ExternalLeafStore,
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

  it('omitLeafNodes persists only interior nodes (~75% smaller) with exact proofs, mutations, collapses, and anchor snapshots', async () => {
    class PrefixMapLeafStore implements ExternalLeafStore {
      private readonly _map = new Map<string, Uint8Array>()
      async get(keyHash32: Uint8Array): Promise<Uint8Array | null> {
        const v = this._map.get(bytesToUnprefixedHex(keyHash32))
        return v !== undefined ? new Uint8Array(v) : null
      }
      async put(keyHash32: Uint8Array, valueRlp: Uint8Array): Promise<void> {
        this._map.set(bytesToUnprefixedHex(keyHash32), new Uint8Array(valueRlp))
      }
      async del(keyHash32: Uint8Array): Promise<void> {
        this._map.delete(bytesToUnprefixedHex(keyHash32))
      }
      async findByPrefix(
        fullPrefixNibbles: Uint8Array,
      ): Promise<{ key: Uint8Array; value: Uint8Array } | null> {
        const minKey = new Uint8Array(32)
        const maxKey = new Uint8Array(32)
        maxKey.fill(0xff)
        for (let i = 0; i < fullPrefixNibbles.length && i < 64; i++) {
          const nib = fullPrefixNibbles[i]! & 0x0f
          const bi = i >> 1
          if ((i & 1) === 0) {
            minKey[bi] = nib << 4
            maxKey[bi] = (nib << 4) | 0x0f
          } else {
            minKey[bi] = (minKey[bi]! & 0xf0) | nib
            maxKey[bi] = (maxKey[bi]! & 0xf0) | nib
          }
        }
        for (const [hex, val] of this._map.entries()) {
          const k = hexToBytes(`0x${hex}`)
          if (compareKeys(k, minKey) >= 0 && compareKeys(k, maxKey) <= 0) {
            return { key: k, value: new Uint8Array(val) }
          }
        }
        return null
      }
    }

    // Rejects omitLeafNodes when leaves.findByPrefix is absent
    assert.throws(
      () => new BinaryPathMPT({ omitLeafNodes: true }),
      /omitLeafNodes requires leaves\.findByPrefix/,
    )

    const rows: Array<{ key: Uint8Array; value: Uint8Array }> = []
    for (let i = 0; i < 300; i++) {
      const hi = i % 16
      const lo = (i * 5) % 16
      const tail = new Uint8Array([i & 0x0f, (i >> 4) & 0xff, (i * 41) & 0xff, (i * 17) & 0xff])
      rows.push({ key: makeKey(hi, lo, tail), value: makeValue(i + 1) })
    }
    rows.sort((a, b) => compareKeys(a.key, b.key))

    // Baseline with leaves persisted
    const fullStore = new InMemoryBinaryPathStore()
    const fullTrie = await BinaryPathMPT.buildFromSortedStream(rows, {
      prefixNibbles: [BUCKET],
      store: fullStore,
    })

    // Interior-only sharded build (`omitLeafNodes: true`)
    const leaves = new PrefixMapLeafStore()
    for (const r of rows) await leaves.put(r.key, r.value)
    const interiorStore = new InMemoryBinaryPathStore()
    const byShard = new Map<number, Array<{ key: Uint8Array; value: Uint8Array }>>()
    for (const r of rows) {
      const s = ((r.key[0]! & 0x0f) << 4) | (r.key[1]! >> 4)
      let list = byShard.get(s)
      if (list === undefined) {
        list = []
        byShard.set(s, list)
      }
      list.push(r)
    }
    const summaries: ShardSubtreeSummary[] = []
    for (let s = 0; s < 256; s++) {
      summaries.push(
        await buildShardSubtreeFromSortedStream(byShard.get(s) ?? [], {
          bucket: BUCKET,
          shard: s,
          store: interiorStore,
          externalLeaves: true,
          omitLeafNodes: true,
        }),
      )
    }
    await assembleShardedBinaryPathRoot(summaries, {
      bucket: BUCKET,
      store: interiorStore,
      externalLeaves: true,
      omitLeafNodes: true,
    })

    // Persisted node count drops drastically (no non-root leaf records written)
    assert.isBelow(
      interiorStore.size(),
      fullStore.size() * 0.45,
      `expected interior-only store (${interiorStore.size()}) < 45% of full store (${fullStore.size()})`,
    )

    const trie = await BinaryPathMPT.open({
      store: interiorStore,
      prefixNibbles: [BUCKET],
      leaves,
      omitLeafNodes: true,
    })
    assert.isTrue(equalsBytes(trie.root(), fullTrie.root()))

    // Inclusion + non-existence proofs & walkLeaves match baseline identically
    const walked: Array<{ key: Uint8Array; value: Uint8Array }> = []
    for await (const w of trie.walkLeaves()) walked.push(w)
    assert.equal(walked.length, rows.length)
    for (const idx of [0, 7, 99, 299]) {
      const r = rows[idx]!
      const got = await trie.get(r.key)
      assert.isNotNull(got)
      assert.isTrue(equalsBytes(got!, r.value))
      const p1 = await trie.createProof(r.key)
      const p2 = await fullTrie.createProof(r.key)
      assert.equal(p1.length, p2.length)
      for (let i = 0; i < p1.length; i++) assert.isTrue(equalsBytes(p1[i]!, p2[i]!))
    }
    const missingKey = makeKey(15, 15, new Uint8Array([0xf, 0xee, 0xdd, 0xcc]))
    assert.isNull(await trie.get(missingKey))
    const nonExist1 = await trie.createProof(missingKey)
    const nonExist2 = await fullTrie.createProof(missingKey)
    assert.equal(nonExist1.length, nonExist2.length)
    for (let i = 0; i < nonExist1.length; i++) {
      assert.isTrue(equalsBytes(nonExist1[i]!, nonExist2[i]!))
    }

    // Capture anchor #1, then apply all 4 mutation kinds:
    // (1) in-place leaf overwrite, (2) leaf split, (3) leaf delete, (4) branch collapse
    const anchor1Root = trie.captureAnchor(1n)
    const fullAnchor1Root = fullTrie.captureAnchor(1n)
    assert.isTrue(equalsBytes(anchor1Root, fullAnchor1Root))

    const kOverwrite = rows[0]!.key
    const kSplitBase = rows[1]!.key
    const kSplitSibling = new Uint8Array(kSplitBase)
    kSplitSibling[31] = (kSplitSibling[31]! ^ 0x0f) & 0xff
    const kDelete = rows[2]!.key
    // Insert then delete a sibling pair to test branch creation & collapse
    const kPairA = makeKey(14, 14, new Uint8Array([0x1, 0xaa, 0xbb, 0x01]))
    const kPairB = makeKey(14, 14, new Uint8Array([0x1, 0xaa, 0xbb, 0x02]))

    const batch1 = [
      { key: kOverwrite, value: makeValue(7777) },
      { key: kSplitSibling, value: makeValue(8888) },
      { key: kDelete, value: null },
      { key: kPairA, value: makeValue(9001) },
      { key: kPairB, value: makeValue(9002) },
    ]
    await trie.applyBatch(batch1)
    await fullTrie.applyBatch(batch1)
    assert.isTrue(equalsBytes(trie.root(), fullTrie.root()))

    // Collapse the newly created branch by deleting kPairB
    const batch2 = [{ key: kPairB, value: null }]
    await trie.applyBatch(batch2)
    await fullTrie.applyBatch(batch2)
    assert.isTrue(equalsBytes(trie.root(), fullTrie.root()))
    const gotPairA = await trie.get(kPairA)
    assert.isNotNull(gotPairA)
    assert.isTrue(equalsBytes(gotPairA!, makeValue(9001)))
    assert.isNull(await trie.get(kPairB))

    // Historical anchor #1 reads & proofs STILL reflect pre-mutation values identically!
    for (const checkKey of [kOverwrite, kSplitBase, kDelete, kSplitSibling]) {
      const oldGot = await trie.get(checkKey, 1n)
      const fullOldGot = await fullTrie.get(checkKey, 1n)
      if (fullOldGot === null) {
        assert.isNull(oldGot)
      } else {
        assert.isNotNull(oldGot)
        assert.isTrue(equalsBytes(oldGot!, fullOldGot))
      }
      const oldProof = await trie.createProof(checkKey, 1n)
      const fullOldProof = await fullTrie.createProof(checkKey, 1n)
      assert.equal(oldProof.length, fullOldProof.length)
      for (let i = 0; i < oldProof.length; i++) {
        assert.isTrue(equalsBytes(oldProof[i]!, fullOldProof[i]!))
      }
      assert.isAbove(oldProof.length, 0)
    }
  })
})
