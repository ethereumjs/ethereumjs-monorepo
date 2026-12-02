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
import { DUAL_HEADER_BYTES, INDEX_RECORD_BYTES } from '../src/custody/segmentFrame.ts'

function pathKeyForShard(shard: number, salt: number): Uint8Array {
  const k = randomBytes(16)
  k[0] = (k[0]! & 0xf0) | (salt & 0x0f)
  k[1] = shard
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
  it('reopen returns the same node bytes after puts', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ethy-seg-'))
    const bucket = 3
    const engine1 = await BucketSegmentEngine.open(root, bucket)
    const store = engine1.accountStore()
    const key = pathKeyForShard(7, 2)
    const val = randomBytes(48)
    await store.putNode(key, val)
    const engine2 = await BucketSegmentEngine.open(root, bucket)
    const got = await engine2.accountStore().getNode(key)
    assert.isDefined(got)
    assert.isTrue(equalsBytes(got!, val))
  })

  it('truncates torn tail garbage on reopen', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ethy-seg-torn-'))
    const bucket = 5
    const engine = await BucketSegmentEngine.open(root, bucket)
    const key = pathKeyForShard(2, 1)
    await engine.accountStore().putNode(key, randomBytes(32))
    const shardsDir = BucketSegmentEngine.shardsDirForBucket(root, bucket)
    const seg = path.join(shardsDir, 's02.seg')
    fs.appendFileSync(seg, Buffer.alloc(4096, 0xdd))
    resetBucketSegmentEngineCaches()
    const reopened = await BucketSegmentEngine.open(root, bucket)
    const before = fs.statSync(seg).size
    const got = await reopened.accountStore().getNode(key)
    assert.isDefined(got)
    const sizeAfter = fs.statSync(seg).size
    assert.isBelow(sizeAfter, before + 4096)
    assert.isTrue(sizeAfter >= DUAL_HEADER_BYTES + 8)
  })

  it('latest put wins after overwrite (compaction retains live key)', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ethy-seg-live-'))
    const bucket = 9
    const engine = await BucketSegmentEngine.open(root, bucket)
    const store = engine.accountStore()
    const key = pathKeyForShard(11, 3)
    await store.putNode(key, new Uint8Array([1, 2, 3]))
    await store.putNode(key, new Uint8Array([9, 8, 7, 6]))
    const got = await store.getNode(key)
    assert.isDefined(got)
    assert.isTrue(equalsBytes(got!, new Uint8Array([9, 8, 7, 6])))
  })

  it('500 storage namespaces stay within 512 shard files', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ethy-seg-500-'))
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
    const shardsDir = BucketSegmentEngine.shardsDirForBucket(root, bucket)
    assert.isAtMost(countFilesUnder(shardsDir), 512)
  })

  it('shared GlobalNodeCache enforces byte budget', () => {
    const cache = new GlobalNodeCache(1024)
    const acct = randomBytes(32)
    for (let i = 0; i < 50; i++) {
      cache.put(cache.cacheKey(0, acct, new Uint8Array([0, i])), new Uint8Array(32))
    }
    assert.equal(cache.get(cache.cacheKey(0, acct, new Uint8Array([0, 0]))), undefined)
    assert.isDefined(cache.get(cache.cacheKey(0, acct, new Uint8Array([0, 49]))))
  })

  it('1k ops on one shard batch append once per op group', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ethy-seg-1k-'))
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
    const delta = path.join(shardsDir, `s${shard.toString(16).padStart(2, '0')}.idx.delta`)
    const segBefore = fs.existsSync(seg) ? fs.statSync(seg).size : DUAL_HEADER_BYTES
    const deltaBefore = fs.existsSync(delta) ? fs.statSync(delta).size : 0
    const t0 = performance.now()
    await store.applyBatch(ops)
    const elapsed = performance.now() - t0
    assert.isTrue(elapsed < 50, `applyBatch took ${elapsed.toFixed(1)} ms`)
    assert.equal(fs.statSync(delta).size - deltaBefore, 1000 * INDEX_RECORD_BYTES)
    assert.isAbove(fs.statSync(seg).size, segBefore)
    const sample = await store.getNode(pathKeyForShard(shard, 999))
    assert.isDefined(sample)
  })

  it('removeLegacyTrieLayout deletes legacy nodes tree', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ethy-seg-legacy-'))
    const bucket = 2
    const legacy = path.join(root, 'tries', '2', 'nodes')
    fs.mkdirSync(legacy, { recursive: true })
    fs.writeFileSync(path.join(legacy, 'deadbeef'), Buffer.alloc(8))
    removeLegacyTrieLayout(root, bucket)
    assert.isFalse(fs.existsSync(legacy))
  })
})
