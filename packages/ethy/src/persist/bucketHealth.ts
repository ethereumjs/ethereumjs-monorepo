import * as fs from 'node:fs'
import * as path from 'node:path'

import { BucketSegmentEngine } from '../custody/bucketSegmentEngine.ts'
import {
  DUAL_HEADER_BYTES,
  INDEX_HEADER_BYTES,
  INDEX_RECORD_BYTES,
  SEGMENT_FILE_MAGIC,
  pickValidHeader,
} from '../custody/segmentFrame.ts'

import { BINARY_ACCOUNT_JOURNAL_MAGIC, BINARY_ACCOUNT_JOURNAL_RECORD_SIZE } from './journal.ts'

import type { SnapPivotStore } from './snapStore.ts'

export type BucketHealth = { ok: true; truncatedRecords?: number } | { ok: false; reason: string }

function verifyTrieShards(networkDir: string, bucket: number): BucketHealth {
  const shardsDir = BucketSegmentEngine.shardsDirForBucket(networkDir, bucket)
  if (!fs.existsSync(shardsDir)) return { ok: true }
  let entries: string[]
  try {
    entries = fs.readdirSync(shardsDir)
  } catch {
    return { ok: false, reason: 'trie shards directory unreadable' }
  }
  for (const name of entries) {
    const filePath = path.join(shardsDir, name)
    let st: fs.Stats
    try {
      st = fs.statSync(filePath)
    } catch {
      return { ok: false, reason: `trie shard stat failed: ${name}` }
    }
    if (!st.isFile()) continue
    if (name.endsWith('.seg')) {
      if (st.size < DUAL_HEADER_BYTES) {
        return { ok: false, reason: `trie segment header too short: ${name}` }
      }
      const head = Buffer.alloc(DUAL_HEADER_BYTES)
      const fd = fs.openSync(filePath, 'r')
      try {
        if (fs.readSync(fd, head, 0, DUAL_HEADER_BYTES, 0) < DUAL_HEADER_BYTES) {
          return { ok: false, reason: `trie segment header read failed: ${name}` }
        }
      } finally {
        fs.closeSync(fd)
      }
      if (pickValidHeader(new Uint8Array(head)) === undefined) {
        return { ok: false, reason: `trie segment dual-header CRC invalid: ${name}` }
      }
      continue
    }
    if (name.endsWith('.idx')) {
      if (st.size < INDEX_HEADER_BYTES) {
        return { ok: false, reason: `trie index too short: ${name}` }
      }
      const head = Buffer.alloc(INDEX_HEADER_BYTES)
      const fd = fs.openSync(filePath, 'r')
      try {
        if (fs.readSync(fd, head, 0, INDEX_HEADER_BYTES, 0) < INDEX_HEADER_BYTES) {
          return { ok: false, reason: `trie index header read failed: ${name}` }
        }
      } finally {
        fs.closeSync(fd)
      }
      if (!head.subarray(0, 4).equals(Buffer.from(SEGMENT_FILE_MAGIC))) {
        return { ok: false, reason: `trie index magic invalid: ${name}` }
      }
      const payload = st.size - INDEX_HEADER_BYTES
      if (payload % INDEX_RECORD_BYTES !== 0) {
        return { ok: false, reason: `trie index record alignment invalid: ${name}` }
      }
    }
  }
  return { ok: true }
}

function magicMatches(head: Uint8Array): boolean {
  if (head.length < BINARY_ACCOUNT_JOURNAL_MAGIC.length) return false
  for (let i = 0; i < BINARY_ACCOUNT_JOURNAL_MAGIC.length; i++) {
    if (head[i] !== BINARY_ACCOUNT_JOURNAL_MAGIC[i]) return false
  }
  return true
}

function verifyAccountJournalFile(filePath: string): BucketHealth {
  let st: fs.Stats
  try {
    st = fs.statSync(filePath)
  } catch {
    return { ok: false, reason: 'account journal unreadable' }
  }
  if (st.size === 0) return { ok: true }
  const magicLen = BINARY_ACCOUNT_JOURNAL_MAGIC.length
  if (st.size < magicLen) {
    return { ok: false, reason: 'account journal shorter than magic header' }
  }
  const head = Buffer.alloc(magicLen)
  const fd = fs.openSync(filePath, 'r')
  try {
    if (fs.readSync(fd, head, 0, magicLen, 0) < magicLen) {
      return { ok: false, reason: 'account journal magic read failed' }
    }
  } finally {
    fs.closeSync(fd)
  }
  if (!magicMatches(new Uint8Array(head))) {
    return { ok: false, reason: 'account journal magic corrupt' }
  }
  const payload = st.size - magicLen
  const remainder = payload % BINARY_ACCOUNT_JOURNAL_RECORD_SIZE
  if (remainder === 0) return { ok: true }
  const truncateTo = magicLen + payload - remainder
  try {
    fs.truncateSync(filePath, truncateTo)
  } catch {
    return { ok: false, reason: 'account journal torn tail could not be truncated' }
  }
  return { ok: true, truncatedRecords: 1 }
}

function verifyAccountJournals(snapStore: SnapPivotStore, bucket: number): BucketHealth {
  const pivotRoot = snapStore.activePivotRootDir()
  if (pivotRoot === undefined) return { ok: true }
  const nibble = bucket.toString(16)
  const accountsDir = path.join(pivotRoot, 'accounts')
  if (!fs.existsSync(accountsDir)) return { ok: true }
  let truncated = 0
  for (const name of fs.readdirSync(accountsDir)) {
    const isBin = name === `${nibble}.bin`
    const isSeg = name.startsWith(`${nibble}.`) && name.endsWith('.seg')
    if (!isBin && !isSeg) continue
    const health = verifyAccountJournalFile(path.join(accountsDir, name))
    if (!health.ok) return health
    if (health.truncatedRecords !== undefined) truncated += health.truncatedRecords
  }
  return truncated > 0 ? { ok: true, truncatedRecords: truncated } : { ok: true }
}

export function verifyBucketDiskIntegrity(
  networkDir: string,
  snapStore: SnapPivotStore | undefined,
  bucket: number,
): BucketHealth {
  if (bucket < 0 || bucket > 15) {
    return { ok: false, reason: 'bucket index out of range' }
  }
  const trie = verifyTrieShards(networkDir, bucket)
  if (!trie.ok) return trie
  if (snapStore === undefined || !snapStore.enabled) return { ok: true }
  return verifyAccountJournals(snapStore, bucket)
}

export function quarantineAndResetBucket(
  networkDir: string,
  snapStore: SnapPivotStore,
  bucket: number,
  _reason: string,
): void {
  if (!snapStore.enabled) return
  const trieDir = path.join(networkDir, 'tries', bucket.toString(16))
  if (fs.existsSync(trieDir)) {
    fs.rmSync(trieDir, { recursive: true, force: true })
  }
  BucketSegmentEngine.invalidateBucketCache(networkDir, bucket)
  snapStore.resetBucketForResync(bucket)
}
