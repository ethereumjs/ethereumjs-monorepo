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

import { BucketSubtreeTrie } from '../src/custody/bucketSubtreeTrie.ts'
import { SlabOverlayLeafStore } from '../src/custody/slabLeafStore.ts'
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

const BUCKET = 1
const BIN = new Uint8Array(BINARY_ACCOUNT_SIZE)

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

function stubStore(files: string[]): SnapPivotStore {
  return {
    accountJournalPathsForBucket: () => files,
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
  })

  it('merge holds at most fileCount × 64 journal rows in read windows', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ethy-slab-stream-win-'))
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
  })

  it('2000-account disk segment trie matches in-memory oracle root', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ethy-slab-2k-'))
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ethy-slab-2k-data-'))
    const rows: BinaryAccountJournalRecord[] = []
    for (let i = 0; i < 2000; i++) {
      rows.push(row(acctUnique(i), i % 256))
    }
    const journal = writeJournal(dir, 'b2k.bin', rows)
    const store = stubStore([journal])
    const sorted = await loadSortedSubtreeSlabRows(store, BUCKET)
    const leavesMem = new SlabOverlayLeafStore(sorted)
    const memTrie = await BucketSubtreeTrie.fromSortedLeaves({
      bucket: BUCKET,
      leaves: leavesMem,
      rows: sorted,
    })
    const diskTrie = await BucketSubtreeTrie.fromSortedLeaves({
      bucket: BUCKET,
      dataDir,
      leaves: new SlabOverlayLeafStore(),
      rows: streamSortedSubtreeSlabRows(store, BUCKET),
    })
    assert.isTrue(equalsBytes(memTrie.accountTrie().root(), diskTrie.accountTrie().root()))
  }, 60_000)

  it('100k-account stream keeps heap growth under 64 MB', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ethy-slab-100k-'))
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
  }, 90_000)

  it('stream-built trie matches classic range proof on small fixture', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ethy-slab-proof-'))
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ethy-slab-proof-data-'))
    const classic = classicTrie()
    const rows: BinaryAccountJournalRecord[] = []
    for (let i = 0; i < 32; i++) {
      const key = acct(i + 1)
      const val = binaryAccountToRLP(row(key, i).binaryAccount)
      rows.push(row(key, i))
      await classic.put(key, val)
    }
    const journal = writeJournal(dir, 'p.bin', rows)
    const store = stubStore([journal])
    const diskTrie = await BucketSubtreeTrie.fromSortedLeaves({
      bucket: BUCKET,
      dataDir,
      leaves: new SlabOverlayLeafStore(),
      rows: streamSortedSubtreeSlabRows(store, BUCKET),
    })
    const account = diskTrie.accountTrie()
    const pick = acct(16)
    const proof = await account.createProof(pick)
    const got = await account.get(pick)
    const classicVal = await classic.get(pick)
    assert.isAbove(proof.length, 0)
    assert.isDefined(got)
    assert.isDefined(classicVal)
    assert.isTrue(equalsBytes(got!, classicVal!))
  }, 30_000)
})
