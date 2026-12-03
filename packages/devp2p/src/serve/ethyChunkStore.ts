import * as fs from 'node:fs'
import * as path from 'node:path'
import { RLP } from '@ethereumjs/rlp'
import { bytesToUnprefixedHex, equalsBytes } from '@ethereumjs/util'

import { contiguousBalTailWindow, readBalTailBundle, readBalTailManifest } from './balTailDisk.ts'
import {
  type DiskChunkProofRecord,
  journalPathForProofSidecar,
  listProofSidecarsForBucket,
  readProofSidecarRecords,
  readSlabSlice,
} from './ethyProofDisk.ts'

/** One servable self-proving account chunk (spec §6 `0x04`). */
export type EthyAccountChunkRecord = {
  bucketIndex: number
  originHash: Uint8Array
  lastHash: Uint8Array
  hasRight: number
  chunkStateRoot: Uint8Array
  chunkBlockNumber: bigint
  binaryAccountsSlab: Uint8Array
  proofNodes: Uint8Array[]
}

export type EthyChunkManifestEntry = {
  originHash: Uint8Array
  lastHash: Uint8Array
  hasRight: number
  chunkStateRoot: Uint8Array
  chunkBlockNumber: bigint
  accountCount: number
  slabByteLength: number
}

type IndexedDiskChunk = {
  journalPath: string
  rec: DiskChunkProofRecord
  nextJournalPath?: string
  nextSlabByteOffset?: number
  nextSlabByteLength?: number
}

type BucketDiskCache = {
  signature: string
  byOriginHex: Map<string, IndexedDiskChunk>
  ordered: IndexedDiskChunk[]
}

function chunkKey(bucketIndex: number, originHash: Uint8Array): string {
  return `${bucketIndex}:${bytesToUnprefixedHex(originHash)}`
}

const compareHash32 = (a: Uint8Array, b: Uint8Array): number => {
  for (let i = 0; i < 32; i++) {
    if (a[i]! < b[i]!) return -1
    if (a[i]! > b[i]!) return 1
  }
  return 0
}

function bucketSidecarSignature(accountsDir: string, bucketIndex: number): string {
  const paths = listProofSidecarsForBucket(accountsDir, bucketIndex)
  if (paths.length === 0) return ''
  return paths
    .map((p) => {
      try {
        return `${p}:${fs.statSync(p).size}`
      } catch {
        return `${p}:0`
      }
    })
    .join('|')
}

/**
 * In-worker ETHY/0 account chunk catalog (memory; optional disk sidecar in WP-06c).
 */
export class EthyChunkStore {
  private readonly _sortedManifestByBucket = new Map<number, EthyChunkManifestEntry[]>()
  private readonly _byKey = new Map<string, EthyAccountChunkRecord>()
  private _pivotAccountsDir?: string
  private readonly _diskCache = new Map<number, BucketDiskCache>()
  private readonly _journalFds = new Map<string, number>()
  private _chunkReadsInFlight = 0
  private static readonly MAX_CONCURRENT_CHUNK_READS = 4
  private static readonly MAX_JOURNAL_FDS = 32
  private _healWindowCache?: {
    accountsDir: string
    signature: string
    earliest: bigint
    latest: bigint
  }

  setPivotAccountsDir(dir: string | undefined): void {
    if (this._pivotAccountsDir !== dir) {
      this._pivotAccountsDir = dir
      this._diskCache.clear()
      this._sortedManifestByBucket.clear()
      this._healWindowCache = undefined
      for (const fd of this._journalFds.values()) {
        try {
          fs.closeSync(fd)
        } catch {
          // ignore
        }
      }
      this._journalFds.clear()
    }
  }

  hasPivotAccountsDir(): boolean {
    return this._pivotAccountsDir !== undefined && this._pivotAccountsDir.length > 0
  }

  /** Return the contiguous `(earliest, latest)` heal bundle range under the active pivot root. */
  getDiskHealWindow(): { earliest: bigint; latest: bigint } | undefined {
    const accountsDir = this._pivotAccountsDir
    if (accountsDir === undefined) return undefined
    const pivotRoot = path.dirname(accountsDir)
    let signature: string
    try {
      const healDir = path.join(pivotRoot, 'heal')
      const tailDir = path.join(pivotRoot, 'bal-tail')
      const manifestPath = path.join(tailDir, 'manifest.bin')
      const healMtime = fs.existsSync(healDir) ? fs.statSync(healDir).mtimeMs : 0
      const tailMtime = fs.existsSync(tailDir) ? fs.statSync(tailDir).mtimeMs : 0
      const manifestMtime = fs.existsSync(manifestPath) ? fs.statSync(manifestPath).mtimeMs : 0
      const man = readBalTailManifest(pivotRoot)
      signature = `${healMtime}:${tailMtime}:${manifestMtime}:${man?.earliest ?? ''}:${man?.latest ?? ''}`
    } catch {
      return undefined
    }
    if (
      this._healWindowCache !== undefined &&
      this._healWindowCache.accountsDir === accountsDir &&
      this._healWindowCache.signature === signature
    ) {
      return {
        earliest: this._healWindowCache.earliest,
        latest: this._healWindowCache.latest,
      }
    }
    const window = contiguousBalTailWindow(pivotRoot)
    if (window === undefined) return undefined
    this._healWindowCache = {
      accountsDir,
      signature,
      earliest: window.earliest,
      latest: window.latest,
    }
    return window
  }

  /** Read a persisted `(headerRlp, balRlp)` bundle from `../heal/<n>.bundle.rlp` on disk. */
  getBalBundleFromDisk(
    blockNumber: bigint,
  ): { headerRlp: Uint8Array; balRlp: Uint8Array } | undefined {
    const accountsDir = this._pivotAccountsDir
    if (accountsDir === undefined) return undefined
    const pivotRoot = path.dirname(accountsDir)
    const fromTail = readBalTailBundle(pivotRoot, blockNumber)
    if (fromTail !== undefined) return fromTail
    const healFile = path.join(pivotRoot, 'heal', `${blockNumber.toString()}.bundle.rlp`)
    if (!fs.existsSync(healFile)) return undefined
    try {
      const raw = new Uint8Array(fs.readFileSync(healFile))
      const decoded = RLP.decode(raw)
      if (!Array.isArray(decoded) || decoded.length < 5) return undefined
      const headerRlp = decoded[3]
      const balRlp = decoded[4]
      if (!(headerRlp instanceof Uint8Array) || !(balRlp instanceof Uint8Array)) return undefined
      return { headerRlp, balRlp }
    } catch {
      return undefined
    }
  }

  private readJournalSliceCached(
    journalPath: string,
    byteOffset: number,
    byteLength: number,
  ): Uint8Array {
    if (this._chunkReadsInFlight >= EthyChunkStore.MAX_CONCURRENT_CHUNK_READS) {
      return readSlabSlice(journalPath, byteOffset, byteLength)
    }
    this._chunkReadsInFlight++
    try {
      return this.readJournalSliceCachedInner(journalPath, byteOffset, byteLength)
    } finally {
      this._chunkReadsInFlight--
    }
  }

  private readJournalSliceCachedInner(
    journalPath: string,
    byteOffset: number,
    byteLength: number,
  ): Uint8Array {
    let fd = this._journalFds.get(journalPath)
    if (fd === undefined) {
      while (this._journalFds.size >= EthyChunkStore.MAX_JOURNAL_FDS) {
        const oldestKey = this._journalFds.keys().next().value as string | undefined
        if (oldestKey === undefined) break
        const oldestFd = this._journalFds.get(oldestKey)
        this._journalFds.delete(oldestKey)
        if (oldestFd !== undefined) {
          try {
            fs.closeSync(oldestFd)
          } catch {
            // ignore
          }
        }
      }
      fd = fs.openSync(journalPath, 'r')
      this._journalFds.set(journalPath, fd)
    } else {
      this._journalFds.delete(journalPath)
      this._journalFds.set(journalPath, fd)
    }
    const out = Buffer.alloc(byteLength)
    try {
      fs.readSync(fd, out, 0, byteLength, byteOffset)
    } catch {
      try {
        fs.closeSync(fd)
      } catch {
        // ignore
      }
      this._journalFds.delete(journalPath)
      return readSlabSlice(journalPath, byteOffset, byteLength)
    }
    return new Uint8Array(out)
  }

  put(record: EthyAccountChunkRecord): void {
    const key = chunkKey(record.bucketIndex, record.originHash)
    this._byKey.set(key, record)
    this._sortedManifestByBucket.delete(record.bucketIndex)
  }

  /** Cached strictly-sorted manifest (by `originHash`) for bucket `b`. */
  getSortedManifest(bucketIndex: number): EthyChunkManifestEntry[] {
    this.ensureBucketDiskCache(bucketIndex)
    const hit = this._sortedManifestByBucket.get(bucketIndex)
    if (hit !== undefined) return hit
    const sorted = [...this.manifestForBucketUncached(bucketIndex)].sort((a, b) =>
      compareHash32(a.originHash, b.originHash),
    )
    this._sortedManifestByBucket.set(bucketIndex, sorted)
    return sorted
  }

  manifestPage(
    bucketIndex: number,
    afterOriginHash: Uint8Array | undefined,
    maxEntriesIn: number,
  ): { entries: EthyChunkManifestEntry[]; hasMore: boolean } {
    const all = this.getSortedManifest(bucketIndex)
    const maxEntries = Math.max(1, Math.min(2048, maxEntriesIn))
    let start = 0
    if (afterOriginHash !== undefined && afterOriginHash.length === 32) {
      let lo = 0
      let hi = all.length
      while (lo < hi) {
        const mid = (lo + hi) >> 1
        const cmp = compareHash32(all[mid]!.originHash, afterOriginHash)
        if (cmp <= 0) lo = mid + 1
        else hi = mid
      }
      start = lo
    }
    const page = all.slice(start, start + maxEntries)
    const hasMore = start + maxEntries < all.length
    return { entries: page, hasMore }
  }

  private ensureBucketDiskCache(bucketIndex: number): BucketDiskCache | undefined {
    const accountsDir = this._pivotAccountsDir
    if (accountsDir === undefined || bucketIndex < 0 || bucketIndex > 15) return undefined
    const sig = bucketSidecarSignature(accountsDir, bucketIndex)
    const cached = this._diskCache.get(bucketIndex)
    if (cached !== undefined && cached.signature === sig) {
      return cached
    }
    this._sortedManifestByBucket.delete(bucketIndex)
    const ordered: IndexedDiskChunk[] = []
    const byOriginHex = new Map<string, IndexedDiskChunk>()
    for (const proofPath of listProofSidecarsForBucket(accountsDir, bucketIndex)) {
      const journalPath = journalPathForProofSidecar(proofPath)
      for (const rec of readProofSidecarRecords(proofPath)) {
        const item: IndexedDiskChunk = { journalPath, rec }
        ordered.push(item)
        byOriginHex.set(bytesToUnprefixedHex(rec.originHash), item)
      }
    }
    for (let i = 0; i < ordered.length - 1; i++) {
      ordered[i]!.nextJournalPath = ordered[i + 1]!.journalPath
      ordered[i]!.nextSlabByteOffset = ordered[i + 1]!.rec.slabByteOffset
      ordered[i]!.nextSlabByteLength = ordered[i + 1]!.rec.slabByteLength
    }
    const nextCache: BucketDiskCache = { signature: sig, byOriginHex, ordered }
    this._diskCache.set(bucketIndex, nextCache)
    return nextCache
  }

  private firstChunkOfNextBucket(bucketIndex: number): IndexedDiskChunk | undefined {
    if (bucketIndex >= 15) return undefined
    const nextCache = this.ensureBucketDiskCache(bucketIndex + 1)
    return nextCache?.ordered[0]
  }

  private getFromDisk(
    bucketIndex: number,
    originHash: Uint8Array,
  ): EthyAccountChunkRecord | undefined {
    const cache = this.ensureBucketDiskCache(bucketIndex)
    if (cache === undefined) return undefined
    const hit = cache.byOriginHex.get(bytesToUnprefixedHex(originHash))
    if (hit === undefined) return undefined
    const { rec, journalPath } = hit
    let slab = this.readJournalSliceCached(journalPath, rec.slabByteOffset, rec.slabByteLength)
    if (slab.length >= 136) {
      const lastKeyInSlab = slab.subarray(slab.length - 136, slab.length - 104)
      if (!equalsBytes(lastKeyInSlab, rec.lastHash)) {
        const nextSource =
          hit.nextJournalPath !== undefined &&
          hit.nextSlabByteOffset !== undefined &&
          hit.nextSlabByteLength !== undefined
            ? {
                journalPath: hit.nextJournalPath,
                offset: hit.nextSlabByteOffset,
                length: hit.nextSlabByteLength,
              }
            : (() => {
                const nb = this.firstChunkOfNextBucket(bucketIndex)
                return nb !== undefined
                  ? {
                      journalPath: nb.journalPath,
                      offset: nb.rec.slabByteOffset,
                      length: nb.rec.slabByteLength,
                    }
                  : undefined
              })()
        if (nextSource !== undefined && nextSource.length >= 136) {
          const nextSlice = this.readJournalSliceCached(
            nextSource.journalPath,
            nextSource.offset,
            Math.min(nextSource.length, 136 * 16),
          )
          const extraRows: Uint8Array[] = []
          let matched = false
          for (let off = 0; off + 136 <= nextSlice.length; off += 136) {
            const row = nextSlice.subarray(off, off + 136)
            extraRows.push(row)
            if (equalsBytes(row.subarray(0, 32), rec.lastHash)) {
              matched = true
              break
            }
          }
          if (matched && extraRows.length > 0) {
            const combined = new Uint8Array(slab.length + extraRows.length * 136)
            combined.set(slab, 0)
            let outOff = slab.length
            for (const r of extraRows) {
              combined.set(r, outOff)
              outOff += 136
            }
            slab = combined
          }
        }
      }
    }
    return {
      bucketIndex,
      originHash: rec.originHash,
      lastHash: rec.lastHash,
      hasRight: rec.hasRight,
      chunkStateRoot: rec.chunkStateRoot,
      chunkBlockNumber: rec.chunkBlockNumber,
      binaryAccountsSlab: slab,
      proofNodes: rec.proofNodes,
    }
  }

  get(bucketIndex: number, originHash: Uint8Array): EthyAccountChunkRecord | undefined {
    const mem = this._byKey.get(chunkKey(bucketIndex, originHash))
    if (mem !== undefined) return mem
    return this.getFromDisk(bucketIndex, originHash)
  }

  /** Targeted single-key lookup (exact origin or covering range). */
  getAccountChunk(bucketIndex: number, targetHash: Uint8Array): EthyAccountChunkRecord | undefined {
    if (targetHash.length !== 32 || bucketIndex < 0 || bucketIndex > 15) return undefined
    const exact = this.get(bucketIndex, targetHash)
    if (exact !== undefined) return exact
    const manifest = this.getSortedManifest(bucketIndex)
    if (manifest.length === 0) return undefined
    const first = manifest[0]!
    if (compareHash32(targetHash, first.originHash) < 0) {
      return this.get(bucketIndex, first.originHash)
    }
    const last = manifest[manifest.length - 1]!
    if (compareHash32(targetHash, last.lastHash) > 0 && last.hasRight === 0) {
      return this.get(bucketIndex, last.originHash)
    }
    let lo = 0
    let hi = manifest.length - 1
    while (lo <= hi) {
      const mid = (lo + hi) >> 1
      const entry = manifest[mid]!
      if (compareHash32(targetHash, entry.originHash) < 0) {
        hi = mid - 1
      } else if (compareHash32(targetHash, entry.lastHash) > 0) {
        lo = mid + 1
      } else {
        return this.get(bucketIndex, entry.originHash)
      }
    }
    return undefined
  }

  manifestForBucket(bucketIndex: number): EthyChunkManifestEntry[] {
    return this.getSortedManifest(bucketIndex)
  }

  private manifestForBucketUncached(bucketIndex: number): EthyChunkManifestEntry[] {
    const prefix = `${bucketIndex}:`
    const out: EthyChunkManifestEntry[] = []
    for (const [key, rec] of this._byKey) {
      if (!key.startsWith(prefix)) continue
      const accountCount =
        rec.binaryAccountsSlab.length === 0 ? 0 : rec.binaryAccountsSlab.length / 136
      out.push({
        originHash: rec.originHash,
        lastHash: rec.lastHash,
        hasRight: rec.hasRight,
        chunkStateRoot: rec.chunkStateRoot,
        chunkBlockNumber: rec.chunkBlockNumber,
        accountCount,
        slabByteLength: rec.binaryAccountsSlab.length,
      })
    }
    const cache = this.ensureBucketDiskCache(bucketIndex)
    if (cache !== undefined) {
      for (const { rec } of cache.ordered) {
        const accountCount = rec.slabByteLength === 0 ? 0 : Math.floor(rec.slabByteLength / 136)
        out.push({
          originHash: rec.originHash,
          lastHash: rec.lastHash,
          hasRight: rec.hasRight,
          chunkStateRoot: rec.chunkStateRoot,
          chunkBlockNumber: rec.chunkBlockNumber,
          accountCount,
          slabByteLength: rec.slabByteLength,
        })
      }
    }
    const seen = new Set<string>()
    return out.filter((row) => {
      const k = bytesToUnprefixedHex(row.originHash)
      if (seen.has(k)) return false
      seen.add(k)
      return true
    })
  }
}
