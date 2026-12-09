import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'

import {
  BINARY_ACCOUNT_SIZE,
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
import { buildBucketSubtreeParallel } from '../src/custody/parallelSubtreeBuild.ts'
import { executeShardBuildJob } from '../src/custody/subtreeBuildWorkerEntry.ts'
import { streamSortedSubtreeSlabRows } from '../src/custody/subtreeSlabBuild.ts'
import {
  type BinaryAccountJournalRecord,
  encodeBinaryAccountJournalBatch,
} from '../src/persist/journal.ts'
import type { SnapPivotStore } from '../src/persist/snapStore.ts'

const BUCKET = 0x8

function makeAccountHash(hi: number, lo: number, seq: number): Uint8Array {
  const k = new Uint8Array(32)
  k[0] = (BUCKET << 4) | (hi & 0x0f)
  k[1] = ((lo & 0x0f) << 4) | ((seq >> 8) & 0x0f)
  k[2] = seq & 0xff
  k[31] = (seq * 17) & 0xff
  return k
}

function makeRecord(key: Uint8Array, nonce: number): BinaryAccountJournalRecord {
  const bin = new Uint8Array(BINARY_ACCOUNT_SIZE)
  bin[7] = nonce & 0xff
  bin[6] = (nonce >> 8) & 0xff
  bin[39] = (nonce * 3) & 0xff
  return { accountHash: key, binaryAccount: bin }
}

function writeJournal(dir: string, name: string, rows: BinaryAccountJournalRecord[]): string {
  const sorted = [...rows].sort((a, b) => {
    for (let i = 0; i < 32; i++) {
      if (a.accountHash[i]! !== b.accountHash[i]!) return a.accountHash[i]! - b.accountHash[i]!
    }
    return 0
  })
  const file = path.join(dir, name)
  fs.writeFileSync(file, encodeBinaryAccountJournalBatch(sorted))
  return file
}

function stubStore(files: string[], byHex: Map<string, Uint8Array>): SnapPivotStore {
  return {
    accountJournalPathsForBucket: () => files,
    getAccountByHashFromDisk: (h: Uint8Array) => byHex.get(bytesToUnprefixedHex(h)),
  } as unknown as SnapPivotStore
}

describe('WP-18 parallel sharded subtree builder', () => {
  it('worker_threads pool builds bit-for-bit identical root & proofs with multi-file deduplication', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ethy-par-jrn-'))
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ethy-par-data-'))
    try {
      const baseRows: BinaryAccountJournalRecord[] = []
      const deltaRows: BinaryAccountJournalRecord[] = []
      const byHex = new Map<string, Uint8Array>()

      // Spread 600 accounts across all 16 hi nibbles and a mix of dense, single, and empty shards
      for (let i = 0; i < 600; i++) {
        const hi = i % 16
        const lo = (i * 5) % 16
        const key = makeAccountHash(hi, lo, i + 1)
        const rec = makeRecord(key, i + 1)
        baseRows.push(rec)
        byHex.set(bytesToUnprefixedHex(key), rec.binaryAccount)
      }
      // Overwrite 40 keys in a newer delta journal to verify last-write-wins across shards
      for (let i = 0; i < 40; i++) {
        const key = baseRows[i * 10]!.accountHash
        const updated = makeRecord(key, 5000 + i)
        deltaRows.push(updated)
        byHex.set(bytesToUnprefixedHex(key), updated.binaryAccount)
      }

      const f1 = writeJournal(dir, '8.bin', baseRows)
      const f2 = writeJournal(dir, '8.delta.seg', deltaRows)
      const store = stubStore([f1, f2], byHex)
      const leaves = new DiskBackedSlabLeafStore(store, BUCKET)

      // Baseline in-memory single-stream build
      const baseline = await BucketSubtreeTrie.fromSortedLeaves({
        bucket: BUCKET,
        leaves,
        rows: streamSortedSubtreeSlabRows(store, BUCKET),
      })

      // Parallel worker_threads bulk build on disk
      const progressSamples: number[] = []
      const parallelTrie = await buildBucketSubtreeParallel({
        dataDir,
        bucket: BUCKET,
        snapStore: store,
        leaves,
        useWorkers: true,
        poolSize: 2,
        onProgress: (pct) => progressSamples.push(pct),
      })

      assert.isTrue(
        equalsBytes(parallelTrie.accountTrie().root(), baseline.accountTrie().root()),
        'parallel worker root must match single-stream baseline root',
      )
      assert.isTrue(progressSamples.length >= 2)
      assert.isFalse(
        fs.existsSync(
          path.join(
            BucketSegmentEngine.shardsDirForBucket(dataDir, BUCKET),
            'build-checkpoint.json',
          ),
        ),
        'checkpoint file must be cleaned up after completion',
      )

      // Verify reopened lookups and proofs match baseline including overwritten delta keys
      resetBucketSegmentEngineCaches()
      const reopenedLeaves = new DiskBackedSlabLeafStore(store, BUCKET)
      const reopened = await BucketSubtreeTrie.reopen({
        bucket: BUCKET,
        dataDir,
        leaves: reopenedLeaves,
      })
      assert.isTrue(equalsBytes(reopened.accountTrie().root(), baseline.accountTrie().root()))
      for (const idx of [0, 10, 150, 390, 599]) {
        const key = baseRows[idx]!.accountHash
        const expected = binaryAccountToRLP(byHex.get(bytesToUnprefixedHex(key))!)
        const got = await reopened.accountTrie().get(key)
        assert.isNotNull(got)
        assert.isTrue(equalsBytes(got!, expected))
        const proof = await reopened.accountTrie().createProof(key)
        const baseProof = await baseline.accountTrie().createProof(key)
        assert.equal(proof.length, baseProof.length)
        for (let i = 0; i < proof.length; i++) assert.isTrue(equalsBytes(proof[i]!, baseProof[i]!))
      }

      // Verify interior-only mode persisted strictly fewer records than total accounts (no non-root leaf records)
      const shardsDir = BucketSegmentEngine.shardsDirForBucket(dataDir, BUCKET)
      let totalIdxRecords = 0
      for (const name of fs.readdirSync(shardsDir)) {
        if (!name.endsWith('.idx')) continue
        const sz = fs.statSync(path.join(shardsDir, name)).size
        totalIdxRecords += Math.max(0, Math.floor((sz - 12) / 48))
      }
      assert.isBelow(
        totalIdxRecords,
        baseRows.length,
        `expected interior-only .idx records (${totalIdxRecords}) < account count (${baseRows.length})`,
      )

      // Live BAL mutation + active anchor proof works seamlessly against the reopened interior-only trie
      const anchorRoot = reopened.captureAnchor(100n)
      assert.isTrue(equalsBytes(anchorRoot, baseline.accountTrie().root()))
      const mutatedKey = baseRows[5]!.accountHash
      const newVal = binaryAccountToRLP(makeRecord(mutatedKey, 99999).binaryAccount)
      await reopened.applyAccountBatch([{ key: mutatedKey, value: newVal }])
      await baseline.applyAccountBatch([{ key: mutatedKey, value: newVal }])
      assert.isTrue(equalsBytes(reopened.accountTrie().root(), baseline.accountTrie().root()))
      const oldValAtAnchor = await reopened.accountTrie().get(mutatedKey, 100n)
      assert.isNotNull(oldValAtAnchor)
      assert.isTrue(
        equalsBytes(
          oldValAtAnchor!,
          binaryAccountToRLP(byHex.get(bytesToUnprefixedHex(mutatedKey))!),
        ),
      )
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
      fs.rmSync(dataDir, { recursive: true, force: true })
    }
  }, 20_000)

  it('resumes cleanly from per-shard build-checkpoint.json without rebuilding completed shards', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ethy-par-cp-jrn-'))
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ethy-par-cp-data-'))
    try {
      const rows: BinaryAccountJournalRecord[] = []
      const byHex = new Map<string, Uint8Array>()
      for (let s = 0; s < 256; s += 8) {
        const hi = s >> 4
        const lo = s & 0x0f
        for (let j = 0; j < 4; j++) {
          const key = makeAccountHash(hi, lo, s * 16 + j + 1)
          const rec = makeRecord(key, s * 16 + j + 1)
          rows.push(rec)
          byHex.set(bytesToUnprefixedHex(key), rec.binaryAccount)
        }
      }
      const f1 = writeJournal(dir, '8.bin', rows)
      const store = stubStore([f1], byHex)
      const leaves = new DiskBackedSlabLeafStore(store, BUCKET)
      const shardsDir = BucketSegmentEngine.shardsDirForBucket(dataDir, BUCKET)
      fs.mkdirSync(shardsDir, { recursive: true })

      // Simulate an interrupted run that already finished shard 0x00 and persisted build-checkpoint.json
      const s0Summary = await executeShardBuildJob({
        journalFiles: [f1],
        bucket: BUCKET,
        shard: 0,
        shardsDir,
        externalLeaves: true,
      })
      assert.equal(s0Summary.kind, 'branch')
      if (s0Summary.kind !== 'branch') throw new Error('expected branch summary')
      const seg0Path = path.join(shardsDir, 's00.seg')
      const st = fs.statSync(f1)
      const journalSig = `${path.basename(f1)}:${st.size}:${Math.trunc(st.mtimeMs)}`
      fs.writeFileSync(
        path.join(shardsDir, 'build-checkpoint.json'),
        JSON.stringify({
          journalSig,
          shards: {
            '0': {
              kind: 'branch',
              shard: 0,
              extHex: bytesToUnprefixedHex(s0Summary.extNibbles),
              inline: s0Summary.branchRef.inline,
              refHex: bytesToUnprefixedHex(
                s0Summary.branchRef.inline ? s0Summary.branchRef.rlp : s0Summary.branchRef.hash,
              ),
            },
          },
        }),
      )
      const sizeBeforeResume = fs.statSync(seg0Path).size

      // Resume finishes remaining shards and assembles root matching full baseline
      const resumed = await buildBucketSubtreeParallel({
        dataDir,
        bucket: BUCKET,
        snapStore: store,
        leaves,
        useWorkers: false,
      })
      const baseline = await BucketSubtreeTrie.fromSortedLeaves({
        bucket: BUCKET,
        leaves,
        rows: streamSortedSubtreeSlabRows(store, BUCKET),
      })

      assert.isTrue(equalsBytes(resumed.accountTrie().root(), baseline.accountTrie().root()))
      // s00.seg had top-level root/depth-1 nodes appended onto it (not rewritten from scratch smaller)
      assert.isAtLeast(fs.statSync(seg0Path).size, sizeBeforeResume)
      assert.isFalse(fs.existsSync(path.join(shardsDir, 'build-checkpoint.json')))
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
      fs.rmSync(dataDir, { recursive: true, force: true })
    }
  }, 15_000)
})
