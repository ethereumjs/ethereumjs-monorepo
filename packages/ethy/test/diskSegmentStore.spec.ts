import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'

import { equalsBytes, randomBytes } from '@ethereumjs/util'
import { assert, describe, it } from 'vitest'

import {
  BucketSegmentEngine,
  removeLegacyTrieLayout,
  resetBucketSegmentEngineCaches,
} from '../src/custody/bucketSegmentEngine.ts'
import { GlobalNodeCache } from '../src/custody/globalNodeCache.ts'
import {
  DUAL_HEADER_BYTES,
  HEADER_SLOT_BYTES,
  INDEX_HEADER_BYTES,
  INDEX_RECORD_BYTES,
} from '../src/custody/segmentFrame.ts'

function pathKeyForShard(shard: number, salt: number): Uint8Array {
  const k = new Uint8Array(16)
  k[0] = (salt >> 8) & 0xff
  k[1] = shard
  k[2] = salt & 0xff
  k[3] = (salt * 31) & 0xff
  return k
}

function countFilesUnder(dir: string): number {
  if (!fs.existsSync(dir)) return 0
  let n = 0
  for (const name of fs.readdirSync(dir)) {
    if (fs.statSync(path.join(dir, name)).isFile()) n++
  }
  return n
}

describe('WP-18 disk segment store', () => {
  it('reopen returns the same node bytes after puts and honors deletes', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ethy-seg-'))
    try {
      const bucket = 3
      const engine1 = await BucketSegmentEngine.open(root, bucket)
      const store = engine1.accountStore()
      const key1 = pathKeyForShard(7, 2)
      const key2 = pathKeyForShard(7, 3)
      const val1 = randomBytes(48)
      const val2 = randomBytes(48)
      await store.putNode(key1, val1)
      await store.putNode(key2, val2)
      await store.deleteNode(key2)
      resetBucketSegmentEngineCaches()
      const engine2 = await BucketSegmentEngine.open(root, bucket)
      const got1 = await engine2.accountStore().getNode(key1)
      const got2 = await engine2.accountStore().getNode(key2)
      assert.isNotNull(got1)
      assert.isTrue(equalsBytes(got1!, val1))
      assert.isNull(got2)
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it('truncates torn tail garbage and recovers from a corrupted active dual-header slot', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ethy-seg-torn-'))
    try {
      const bucket = 5
      const engine = await BucketSegmentEngine.open(root, bucket)
      const key1 = pathKeyForShard(2, 1)
      const key2 = pathKeyForShard(2, 2)
      const val1 = randomBytes(32)
      const val2 = randomBytes(32)
      await engine.accountStore().putNode(key1, val1)
      const shardsDir = BucketSegmentEngine.shardsDirForBucket(root, bucket)
      const seg = path.join(shardsDir, 's02.seg')
      const sizeGen1 = fs.statSync(seg).size
      await engine.accountStore().putNode(key2, val2)
      const sizeGen2 = fs.statSync(seg).size
      assert.isAbove(sizeGen2, sizeGen1)

      // Append 4 KiB of torn tail garbage and verify reopen truncates back to sizeGen2.
      fs.appendFileSync(seg, Buffer.alloc(4096, 0xdd))
      resetBucketSegmentEngineCaches()
      const reopened = await BucketSegmentEngine.open(root, bucket)
      assert.equal(fs.statSync(seg).size, sizeGen2)
      const got2 = await reopened.accountStore().getNode(key2)
      assert.isNotNull(got2)
      assert.isTrue(equalsBytes(got2!, val2))

      // Corrupt active dual-header slot (gen 2 is at offset 0) and verify fallback to valid gen 1 slot (offset 64).
      const fd = fs.openSync(seg, 'r+')
      try {
        fs.writeSync(fd, Buffer.alloc(HEADER_SLOT_BYTES, 0xff), 0, HEADER_SLOT_BYTES, 0)
      } finally {
        fs.closeSync(fd)
      }
      resetBucketSegmentEngineCaches()
      const recovered = await BucketSegmentEngine.open(root, bucket)
      assert.equal(fs.statSync(seg).size, sizeGen1)
      const got1 = await recovered.accountStore().getNode(key1)
      assert.isNotNull(got1)
      assert.isTrue(equalsBytes(got1!, val1))
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it('background dead-space compaction reclaims overwritten frames and retains all live keys across reopen', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ethy-seg-compact-'))
    try {
      const bucket = 9
      const engine = await BucketSegmentEngine.open(root, bucket, {
        compactDeadRatio: 0.4,
        compactMinPayloadBytes: 2048,
      })
      const store = engine.accountStore()
      const shard = 11
      const keyA = pathKeyForShard(shard, 1)
      const keyB = pathKeyForShard(shard, 2)
      const finalA = randomBytes(128)
      const finalB = randomBytes(128)

      // Overwrite keyA 30 times to generate > 90% dead bytes in s0b.seg.
      for (let i = 0; i < 30; i++) {
        await store.putNode(keyA, randomBytes(128))
      }
      await store.putNode(keyA, finalA)
      await store.putNode(keyB, finalB)
      await engine.flushBackground()

      const seg = path.join(BucketSegmentEngine.shardsDirForBucket(root, bucket), 's0b.seg')
      const compactedSize = fs.statSync(seg).size
      // 30 overwrites of ~190B frames exceed 5,700 B before compaction; 2 live frames + 128B header is < 700 B.
      assert.isBelow(compactedSize, 1024)

      resetBucketSegmentEngineCaches()
      const reopened = await BucketSegmentEngine.open(root, bucket)
      const gotA = await reopened.accountStore().getNode(keyA)
      const gotB = await reopened.accountStore().getNode(keyB)
      assert.isNotNull(gotA)
      assert.isNotNull(gotB)
      assert.isTrue(equalsBytes(gotA!, finalA))
      assert.isTrue(equalsBytes(gotB!, finalB))
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it('500 storage namespaces across all 256 shards stay strictly within <= 512 files per bucket', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ethy-seg-500-'))
    try {
      const bucket = 1
      const engine = await BucketSegmentEngine.open(root, bucket)
      for (let i = 0; i < 500; i++) {
        const acct = randomBytes(32)
        acct[0] = bucket
        const ns = { nsKind: 1, accountHash: acct }
        const key = pathKeyForShard(i % 256, i)
        await engine.namespaceStore(ns).putNode(key, randomBytes(24))
      }
      await engine.accountStore().putNode(pathKeyForShard(0, 0xff), randomBytes(16))
      await engine.flushBackground()
      const shardsDir = BucketSegmentEngine.shardsDirForBucket(root, bucket)
      assert.isAtMost(countFilesUnder(shardsDir), 512)
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  }, 12_000)

  it('shared GlobalNodeCache enforces byte budget', () => {
    const cache = new GlobalNodeCache(1024)
    const acct = randomBytes(32)
    for (let i = 0; i < 50; i++) {
      cache.put(cache.cacheKey(0, acct, new Uint8Array([0, i])), new Uint8Array(32))
    }
    assert.equal(cache.get(cache.cacheKey(0, acct, new Uint8Array([0, 0]))), undefined)
    assert.isDefined(cache.get(cache.cacheKey(0, acct, new Uint8Array([0, 49]))))
  })

  it('1k ops applyBatch appends cleanly within budget and returns exact bytes', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ethy-seg-1k-'))
    try {
      const bucket = 4
      const engine = await BucketSegmentEngine.open(root, bucket)
      const store = engine.accountStore()
      const shard = 19
      const ops: Array<{ type: 'put'; pathKey: Uint8Array; bytes: Uint8Array }> = []
      for (let i = 0; i < 1000; i++) {
        ops.push({ type: 'put', pathKey: pathKeyForShard(shard, i), bytes: randomBytes(20) })
      }
      const shardsDir = BucketSegmentEngine.shardsDirForBucket(root, bucket)
      const seg = path.join(shardsDir, `s${shard.toString(16).padStart(2, '0')}.seg`)
      const idx = path.join(shardsDir, `s${shard.toString(16).padStart(2, '0')}.idx`)
      const t0 = performance.now()
      await store.applyBatch(ops)
      const elapsed = performance.now() - t0
      assert.isTrue(elapsed < 500, `applyBatch took ${elapsed.toFixed(1)} ms`)
      assert.equal(fs.statSync(idx).size, INDEX_HEADER_BYTES + 1000 * INDEX_RECORD_BYTES)
      assert.isAbove(fs.statSync(seg).size, DUAL_HEADER_BYTES)

      // Verify exact byte roundtrip from disk (bypassing cache via fresh reopen).
      resetBucketSegmentEngineCaches()
      const reopened = await BucketSegmentEngine.open(root, bucket)
      const sample = await reopened.accountStore().getNode(ops[999]!.pathKey)
      assert.isNotNull(sample)
      assert.isTrue(equalsBytes(sample!, ops[999]!.bytes))
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it('merges large batches into sorted on-disk .idx with bounded RAM and serves disk binary searches across updates and deletes', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ethy-seg-oom-'))
    try {
      const bucket = 15
      const shard = 0x2a
      // Tiny cache forces disk binary-search lookups on the merged sorted .idx prefix.
      const engine = await BucketSegmentEngine.open(root, bucket, {
        cache: new GlobalNodeCache(64),
      })
      const store = engine.accountStore()

      const total = 5000
      const entries: Array<{ pathKey: Uint8Array; bytes: Uint8Array }> = []
      const batchSize = 1000
      for (let start = 0; start < total; start += batchSize) {
        const ops: Array<{ type: 'put'; pathKey: Uint8Array; bytes: Uint8Array }> = []
        for (let i = start; i < start + batchSize; i++) {
          const pathKey = pathKeyForShard(shard, i)
          const bytes = new Uint8Array(24)
          bytes[0] = (i >> 8) & 0xff
          bytes[1] = i & 0xff
          bytes.fill((i * 17) & 0xff, 2)
          entries.push({ pathKey, bytes })
          ops.push({ type: 'put', pathKey, bytes })
        }
        await store.applyBatch(ops)
      }

      // First 4,096+ keys triggered inline merge; remaining delta stays strictly bounded (< 4,096).
      assert.isBelow(engine.inMemoryDeltaCount(), 4096)

      // Overwrite and delete keys that already reside in the sorted on-disk prefix.
      const updatedVal = randomBytes(32)
      await store.putNode(entries[0]!.pathKey, updatedVal)
      await store.deleteNode(entries[1]!.pathKey)

      // Reopen fresh from disk: sorted prefix must NOT be loaded into in-memory delta maps!
      resetBucketSegmentEngineCaches()
      const reopened = await BucketSegmentEngine.open(root, bucket, {
        cache: new GlobalNodeCache(64),
      })
      assert.isBelow(reopened.inMemoryDeltaCount(), 1000)

      const rStore = reopened.accountStore()
      const got0 = await rStore.getNode(entries[0]!.pathKey)
      assert.isNotNull(got0)
      assert.isTrue(equalsBytes(got0!, updatedVal))
      assert.isNull(await rStore.getNode(entries[1]!.pathKey))

      // Spot-check lookups across the sorted on-disk prefix and delta tail.
      for (const idx of [2, 137, 1500, 3999, 4096, 4999]) {
        const got = await rStore.getNode(entries[idx]!.pathKey)
        assert.isNotNull(got, `missing key at index ${idx}`)
        assert.isTrue(equalsBytes(got!, entries[idx]!.bytes), `mismatch at index ${idx}`)
      }

      // Compacting merges the tail cleanly and leaves zero in-memory delta entries.
      assert.isTrue(await reopened.compactShard(shard))
      assert.equal(reopened.inMemoryDeltaCount(), 0)
      const gotAfterCompact = await rStore.getNode(entries[2500]!.pathKey)
      assert.isNotNull(gotAfterCompact)
      assert.isTrue(equalsBytes(gotAfterCompact!, entries[2500]!.bytes))
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  }, 15_000)

  it('removeLegacyTrieLayout deletes legacy nodes tree', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ethy-seg-legacy-'))
    try {
      const bucket = 2
      const legacy = path.join(root, 'tries', '2', 'nodes')
      fs.mkdirSync(legacy, { recursive: true })
      fs.writeFileSync(path.join(legacy, 'deadbeef'), Buffer.alloc(8))
      removeLegacyTrieLayout(root, bucket)
      assert.isFalse(fs.existsSync(legacy))
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
})
