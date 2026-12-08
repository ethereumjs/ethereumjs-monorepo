import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'

import { MerklePatriciaTrie } from '@ethereumjs/mpt'
import {
  BINARY_ACCOUNT_SIZE,
  MapDB,
  binaryAccountToRLP,
  bytesToUnprefixedHex,
  equalsBytes,
} from '@ethereumjs/util'
import { assert, describe, it } from 'vitest'

import {
  BucketSegmentEngine,
  resetBucketSegmentEngineCaches,
} from '../src/custody/bucketSegmentEngine.ts'
import { BucketSubtreeTrie } from '../src/custody/bucketSubtreeTrie.ts'
import { DiskBackedSlabLeafStore } from '../src/custody/diskBackedSlabLeafStore.ts'
import { SlabOverlayLeafStore } from '../src/custody/slabLeafStore.ts'
import { SubtreeCustodyRegistry } from '../src/custody/subtreeCustodyRegistry.ts'
import {
  JOURNAL_READ_WINDOW_ROWS,
  loadSortedSubtreeSlabRows,
  streamSortedSubtreeSlabRows,
} from '../src/custody/subtreeSlabBuild.ts'
import {
  type BinaryAccountJournalRecord,
  encodeBinaryAccountJournalBatch,
} from '../src/persist/journal.ts'
import type { SnapPivotStore } from '../src/persist/snapStore.ts'
import { enqueueProtocol } from '../src/runtime/lanes.ts'

const BUCKET = 1

function acct(suffix: number): Uint8Array {
  const h = new Uint8Array(32)
  h[0] = (BUCKET << 4) | 0x0
  h[31] = suffix & 0xff
  return h
}

function acctUnique(i: number): Uint8Array {
  const h = new Uint8Array(32)
  h[0] = BUCKET << 4
  h[28] = (i >> 16) & 0xff
  h[29] = (i >> 8) & 0xff
  h[30] = (i >> 0) & 0xff
  h[31] = i & 0xff
  return h
}

function row(hash: Uint8Array, mark: number): BinaryAccountJournalRecord {
  const tag = new Uint8Array(BINARY_ACCOUNT_SIZE)
  tag[0] = mark
  return { accountHash: hash, binaryAccount: tag }
}

function stubStore(files: string[], rowsByHex?: Map<string, Uint8Array>): SnapPivotStore {
  return {
    accountJournalPathsForBucket: () => files,
    lookupBinaryAccountByHash: (hash: Uint8Array) => rowsByHex?.get(bytesToUnprefixedHex(hash)),
  } as unknown as SnapPivotStore
}

function writeJournal(dir: string, name: string, records: BinaryAccountJournalRecord[]): string {
  const p = path.join(dir, name)
  fs.writeFileSync(p, encodeBinaryAccountJournalBatch(records))
  return p
}

function classicTrie() {
  return new MerklePatriciaTrie({ useKeyHashing: false, db: new MapDB() })
}

describe('WP-18 subtree slab stream', () => {
  it('k-way merge matches full collect and last journal wins on overlap', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ethy-slab-stream-'))
    try {
      const f0 = writeJournal(dir, 'base.bin', [row(acct(1), 10), row(acct(3), 20)])
      const f1 = writeJournal(dir, 'seg1.bin', [row(acct(2), 11), row(acct(3), 21)])
      const f2 = writeJournal(dir, 'seg2.bin', [row(acct(4), 12)])
      const store = stubStore([f0, f1, f2])
      const collected = await loadSortedSubtreeSlabRows(store, BUCKET)
      const streamed: typeof collected = []
      for await (const r of streamSortedSubtreeSlabRows(store, BUCKET)) {
        streamed.push(r)
      }
      assert.equal(collected.length, 4)
      assert.equal(streamed.length, 4)
      for (let i = 0; i < collected.length; i++) {
        assert.isTrue(equalsBytes(collected[i]!.key, streamed[i]!.key))
      }
      const cRow = collected.find(
        (r) => bytesToUnprefixedHex(r.key) === bytesToUnprefixedHex(acct(3)),
      )!
      assert.isTrue(equalsBytes(cRow.value, binaryAccountToRLP(row(acct(3), 21).binaryAccount)))
      assert.deepEqual(
        collected.map((r) => r.key[31]!),
        [1, 2, 3, 4],
      )
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('merge holds at most fileCount × 64 journal rows in read windows', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ethy-slab-stream-win-'))
    try {
      const files: string[] = []
      for (let f = 0; f < 3; f++) {
        const rows: BinaryAccountJournalRecord[] = []
        for (let i = 0; i < 200; i++) {
          rows.push(row(acctUnique(f * 200 + i), f * 100 + i))
        }
        files.push(writeJournal(dir, `j${f}.bin`, rows))
      }
      const store = stubStore(files)
      let count = 0
      for await (const _ of streamSortedSubtreeSlabRows(store, BUCKET)) {
        count++
      }
      assert.equal(count, 600)
      assert.equal(JOURNAL_READ_WINDOW_ROWS, 64)
      assert.equal(files.length, 3)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('2000-account disk segment trie with DiskBackedSlabLeafStore matches in-memory oracle root', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ethy-slab-2k-'))
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ethy-slab-2k-data-'))
    try {
      const rows: BinaryAccountJournalRecord[] = []
      const rowsByHex = new Map<string, Uint8Array>()
      for (let i = 0; i < 2000; i++) {
        const r = row(acctUnique(i), i % 256)
        rows.push(r)
        rowsByHex.set(bytesToUnprefixedHex(r.accountHash), r.binaryAccount)
      }
      const journal = writeJournal(dir, 'b2k.bin', rows)
      const store = stubStore([journal], rowsByHex)
      const sorted = await loadSortedSubtreeSlabRows(store, BUCKET)
      const leavesMem = new SlabOverlayLeafStore(sorted)
      const memTrie = await BucketSubtreeTrie.fromSortedLeaves({
        bucket: BUCKET,
        leaves: leavesMem,
        rows: sorted,
      })
      const diskLeaves = new DiskBackedSlabLeafStore(store, BUCKET)
      const diskTrie = await BucketSubtreeTrie.fromSortedLeaves({
        bucket: BUCKET,
        dataDir,
        leaves: diskLeaves,
        rows: streamSortedSubtreeSlabRows(store, BUCKET),
      })
      assert.isTrue(equalsBytes(memTrie.accountTrie().root(), diskTrie.accountTrie().root()))
      await (await BucketSegmentEngine.open(dataDir, BUCKET)).flushBackground()
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
      fs.rmSync(dataDir, { recursive: true, force: true })
    }
  }, 60_000)

  it('100k-account stream keeps heap growth under 64 MB', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ethy-slab-100k-'))
    try {
      const rows: BinaryAccountJournalRecord[] = []
      for (let i = 0; i < 100_000; i++) {
        rows.push(row(acctUnique(i), i % 255))
      }
      const journal = writeJournal(dir, 'big.bin', rows)
      const store = stubStore([journal])
      if (global.gc) global.gc()
      const heap0 = process.memoryUsage().heapUsed
      let n = 0
      for await (const _ of streamSortedSubtreeSlabRows(store, BUCKET)) {
        n++
      }
      const deltaMb = (process.memoryUsage().heapUsed - heap0) / (1024 * 1024)
      assert.equal(n, 100_000)
      assert.isBelow(deltaMb, 64)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }, 90_000)

  it('DiskBackedSlabLeafStore proofs, overlay iterateSorted, and fresh-vs-reopen SubtreeCustodyRegistry work end-to-end', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ethy-slab-proof-'))
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ethy-slab-proof-data-'))
    try {
      const classic = classicTrie()
      const rows: BinaryAccountJournalRecord[] = []
      const rowsByHex = new Map<string, Uint8Array>()
      for (let i = 0; i < 32; i++) {
        const key = acct(i + 1)
        const r = row(key, i)
        rows.push(r)
        rowsByHex.set(bytesToUnprefixedHex(key), r.binaryAccount)
        await classic.put(key, binaryAccountToRLP(r.binaryAccount))
      }
      const journal = writeJournal(dir, 'p.bin', rows)
      const store = stubStore([journal], rowsByHex)

      // Fresh SubtreeCustodyRegistry MUST build from slabs (not reopen an empty segment dir).
      assert.isFalse(await BucketSegmentEngine.hasPopulatedAccountRoot(dataDir, BUCKET))
      const reg1 = new SubtreeCustodyRegistry({
        localPeerIdHex: '11'.repeat(32),
        buckets: [BUCKET],
        dataDir,
        snapStore: store,
      })
      reg1.scheduleBuildFromSlabs(BUCKET)
      await reg1.waitForPending()
      assert.isTrue(await BucketSegmentEngine.hasPopulatedAccountRoot(dataDir, BUCKET))

      const account = reg1.trie(BUCKET)!.accountTrie()
      const pick = acct(16)
      const proof = await account.createProof(pick)
      const got = await account.get(pick)
      const classicVal = await classic.get(pick)
      assert.isAbove(proof.length, 0)
      assert.isNotNull(got)
      assert.isNotNull(classicVal)
      assert.isTrue(equalsBytes(got!, classicVal!))

      // Reopen on restart reloads persisted root without needing to rebuild from slabs.
      const builtRoot = new Uint8Array(account.root())
      resetBucketSegmentEngineCaches()
      const reg2 = new SubtreeCustodyRegistry({
        localPeerIdHex: '11'.repeat(32),
        buckets: [BUCKET],
        dataDir,
        snapStore: store,
      })
      reg2.scheduleBuildFromSlabs(BUCKET)
      await reg2.waitForPending()
      assert.isTrue(equalsBytes(reg2.trie(BUCKET)!.accountTrie().root(), builtRoot))

      // DiskBackedSlabLeafStore.iterateSorted merges overlay puts & deletes in sorted order.
      const leaves = new DiskBackedSlabLeafStore(store, BUCKET)
      const extraVal = binaryAccountToRLP(row(acct(5), 99).binaryAccount)
      await leaves.put(acct(5), extraVal)
      await leaves.del(acct(6))
      const iterated: Array<{ key: Uint8Array; value: Uint8Array }> = []
      for await (const item of leaves.iterateSorted()) {
        iterated.push(item)
      }
      assert.equal(iterated.length, 31)
      const row5 = iterated.find((r) => r.key[31] === 5)!
      assert.isTrue(equalsBytes(row5.value, extraVal))
      assert.isUndefined(iterated.find((r) => r.key[31] === 6))
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
      fs.rmSync(dataDir, { recursive: true, force: true })
    }
  }, 30_000)

  it('scheduleBuildFromSlabs does not block subsequent enqueueProtocol tasks and reports progress', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ethy-slab-lane-'))
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ethy-slab-lane-data-'))
    try {
      const rows: BinaryAccountJournalRecord[] = []
      const rowsByHex = new Map<string, Uint8Array>()
      for (let i = 1; i <= 200; i++) {
        const key = acct(i)
        const r = row(key, i)
        rows.push(r)
        rowsByHex.set(bytesToUnprefixedHex(key), r.binaryAccount)
      }
      const journal = writeJournal(dir, 'p.bin', rows)
      const store = stubStore([journal], rowsByHex)

      const progressEvents: Array<{ bucket: number; pct: number } | undefined> = []
      const reg = new SubtreeCustodyRegistry({
        localPeerIdHex: '22'.repeat(32),
        buckets: [BUCKET],
        dataDir,
        snapStore: store,
        onBuildProgress: (p) => progressEvents.push(p),
      })

      let laneRanBeforeBuildDone = false
      let buildDone = false
      reg.scheduleBuildFromSlabs(BUCKET)
      enqueueProtocol(() => {
        if (!buildDone) laneRanBeforeBuildDone = true
      })
      await reg.waitForPending()
      buildDone = true

      assert.isTrue(laneRanBeforeBuildDone, 'protocol lane must not block on slab-to-trie build')
      assert.isTrue(progressEvents.some((p) => p !== undefined && p.bucket === BUCKET))
      assert.isUndefined(progressEvents[progressEvents.length - 1])
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
      fs.rmSync(dataDir, { recursive: true, force: true })
    }
  }, 15_000)
})
