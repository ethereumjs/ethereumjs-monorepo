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
  h[31] = suffix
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

describe('WP-18 subtree slab stream', () => {
  it('k-way merge matches full collect and last journal wins on overlap', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ethy-slab-stream-'))
    const a = acct(1)
    const b = acct(2)
    const c0 = acct(3)
    const c1 = acct(3)
    const d = acct(4)
    const f0 = path.join(dir, 'base.bin')
    const f1 = path.join(dir, 'seg1.bin')
    const f2 = path.join(dir, 'seg2.bin')
    fs.writeFileSync(f0, encodeBinaryAccountJournalBatch([row(a, 10), row(c0, 20)]))
    fs.writeFileSync(f1, encodeBinaryAccountJournalBatch([row(b, 11), row(c1, 21)]))
    fs.writeFileSync(f2, encodeBinaryAccountJournalBatch([row(d, 12)]))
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
    const cRow = collected.find((r) => bytesToUnprefixedHex(r.key) === bytesToUnprefixedHex(c1))!
    assert.isTrue(equalsBytes(cRow.value, binaryAccountToRLP(row(c1, 21).binaryAccount)))
    const keys = collected.map((r) => r.key[31]!)
    assert.deepEqual(keys, [1, 2, 3, 4])
  })
})
