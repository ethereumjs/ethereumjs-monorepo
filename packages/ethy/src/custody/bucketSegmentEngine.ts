import * as fs from 'node:fs'
import * as fsp from 'node:fs/promises'
import * as path from 'node:path'
import { bytesToUnprefixedHex, equalsBytes } from '@ethereumjs/util'

import { ethyKeccak256 } from '../crypto/keccak.ts'

import { GlobalNodeCache } from './globalNodeCache.ts'
import {
  DUAL_HEADER_BYTES,
  INDEX_HEADER_BYTES,
  INDEX_RECORD_BYTES,
  SEGMENT_FILE_MAGIC,
  encodeDualHeader,
  encodeHeaderSlot,
  encodeRecordFrame,
  headerSlotOffset,
  pickValidHeader,
  scanRecordFrames,
} from './segmentFrame.ts'

import type { BinaryPathBatchOp, BinaryPathNodeStore } from '@ethereumjs/mpt'

export type TrieNamespace = {
  nsKind: number
  accountHash: Uint8Array
}

export type BucketSegmentEngineOpts = {
  cache?: GlobalNodeCache
  /** Dead-space compaction trigger threshold (default 0.40 = 40%). */
  compactDeadRatio?: number
  /** Minimum payload bytes in a shard before automatic compaction runs (default 16 KiB). */
  compactMinPayloadBytes?: number
}

const INDEX_DELTA_MERGE_THRESHOLD = 4096
const DEFAULT_COMPACT_DEAD_RATIO = 0.4
const DEFAULT_COMPACT_MIN_PAYLOAD_BYTES = 16 * 1024
const INDEX_FLAG_TOMBSTONE = 1
const ZERO_ACCOUNT = new Uint8Array(32)
const ACCOUNT_ROOT_PATH_KEY = new Uint8Array([0])
const IDX_SCAN_CHUNK_RECORDS = 1365 // 1365 * 48 = 65,520 bytes (~64 KiB)
const COMPACT_WRITE_CHUNK_BYTES = 1024 * 1024 // 1 MiB streaming compaction buffer

const engineCache = new Map<string, Promise<BucketSegmentEngine>>()
const syncEngineCache = new Map<string, BucketSegmentEngine>()

/** Test-only: drop open singletons so the next `open` reloads from disk. */
export function resetBucketSegmentEngineCaches(): void {
  engineCache.clear()
  syncEngineCache.clear()
}

function shardId(pathKey: Uint8Array): number {
  return pathKey[1] ?? 0
}

function lookupPreimage(ns: TrieNamespace, pathKey: Uint8Array): Uint8Array {
  const out = new Uint8Array(1 + 32 + pathKey.length)
  out[0] = ns.nsKind
  out.set(ns.accountHash, 1)
  out.set(pathKey, 33)
  return out
}

function lookupKey(ns: TrieNamespace, pathKey: Uint8Array): Uint8Array {
  return ethyKeccak256(lookupPreimage(ns, pathKey))
}

type DeltaRow = {
  lookup: Uint8Array
  offset: number
  length: number
  tombstone: boolean
}

type ShardState = {
  segPath: string
  idxPath: string
  initialized: boolean
  header: { generation: bigint; payloadTail: bigint }
  /** Number of sorted 48-byte records in the prefix of `idxPath`. */
  sortedCount: number
  /** Unmerged tail mutations (strictly bounded by `INDEX_DELTA_MERGE_THRESHOLD`). */
  delta: Map<string, DeltaRow>
  liveBytes: number
  pendingCompact: boolean
  writeChain: Promise<void>
}

export class BucketSegmentEngine {
  private readonly _shardsDir: string
  private readonly _cache: GlobalNodeCache
  private readonly _compactDeadRatio: number
  private readonly _compactMinPayloadBytes: number
  private readonly _shards = new Map<number, ShardState>()
  private readonly _backgroundTasks = new Set<Promise<void>>()

  private constructor(shardsDir: string, opts: BucketSegmentEngineOpts) {
    this._shardsDir = shardsDir
    this._cache = opts.cache ?? new GlobalNodeCache()
    this._compactDeadRatio = opts.compactDeadRatio ?? DEFAULT_COMPACT_DEAD_RATIO
    this._compactMinPayloadBytes = opts.compactMinPayloadBytes ?? DEFAULT_COMPACT_MIN_PAYLOAD_BYTES
  }

  static shardsDirForBucket(dataDir: string, bucket: number): string {
    return path.join(dataDir, 'tries', bucket.toString(16), 'shards')
  }

  /** Drop cached singleton handle for one bucket (e.g. after parallel worker bulk build). */
  static invalidateBucketCache(dataDir: string, bucket: number): void {
    const key = BucketSegmentEngine.shardsDirForBucket(dataDir, bucket)
    engineCache.delete(key)
    syncEngineCache.delete(key)
  }

  /** Flush only already-open cached bucket engines for `dataDir` in parallel (never creates fresh dirs on shutdown). */
  static async flushOpenBuckets(dataDir: string, buckets: readonly number[]): Promise<void> {
    const tasks: Promise<void>[] = []
    for (const bucket of buckets) {
      const key = BucketSegmentEngine.shardsDirForBucket(dataDir, bucket)
      const syncCached = syncEngineCache.get(key)
      if (syncCached !== undefined) {
        tasks.push(syncCached.flushBackground().catch(() => {}))
        continue
      }
      const pending = engineCache.get(key)
      if (pending !== undefined) {
        tasks.push(pending.then((eng) => eng.flushBackground()).catch(() => {}))
      }
    }
    await Promise.all(tasks)
  }

  /**
   * Returns `true` only when the bucket has a valid persisted segment layout AND
   * at least one written frame (`payloadTail > DUAL_HEADER_BYTES`), so a fresh
   * empty engine created at startup never tricks `SubtreeCustodyRegistry` into
   * skipping its initial slab build.
   */
  static hasSegmentFormat(dataDir: string, bucket: number): boolean {
    const dir = BucketSegmentEngine.shardsDirForBucket(dataDir, bucket)
    if (!fs.existsSync(dir)) return false
    const probe = path.join(dir, 's00.seg')
    if (!fs.existsSync(probe)) return false
    try {
      const head = Buffer.alloc(DUAL_HEADER_BYTES)
      const fd = fs.openSync(probe, 'r')
      try {
        if (fs.readSync(fd, head, 0, DUAL_HEADER_BYTES, 0) < DUAL_HEADER_BYTES) return false
      } finally {
        fs.closeSync(fd)
      }
      const picked = pickValidHeader(new Uint8Array(head))
      return picked !== undefined && picked.payloadTail > BigInt(DUAL_HEADER_BYTES)
    } catch {
      return false
    }
  }

  /** Returns `true` when the persisted segment store contains a live account-trie root node. */
  static async hasPopulatedAccountRoot(dataDir: string, bucket: number): Promise<boolean> {
    if (!BucketSegmentEngine.hasSegmentFormat(dataDir, bucket)) return false
    const engine = await BucketSegmentEngine.open(dataDir, bucket)
    const rootBytes = await engine.accountStore().getNode(ACCOUNT_ROOT_PATH_KEY)
    return rootBytes !== null && rootBytes.length > 0
  }

  static async open(
    dataDir: string,
    bucket: number,
    cacheOrOpts?: GlobalNodeCache | BucketSegmentEngineOpts,
  ): Promise<BucketSegmentEngine> {
    const opts: BucketSegmentEngineOpts =
      cacheOrOpts instanceof GlobalNodeCache ? { cache: cacheOrOpts } : (cacheOrOpts ?? {})
    const key = BucketSegmentEngine.shardsDirForBucket(dataDir, bucket)
    const syncCached = syncEngineCache.get(key)
    if (syncCached !== undefined) return syncCached
    let pending = engineCache.get(key)
    if (pending === undefined) {
      pending = BucketSegmentEngine._openFresh(key, opts)
      engineCache.set(key, pending)
    }
    return pending
  }

  /** Synchronous open for `BucketSubtreeTrie.create()` hot path (WP-18). */
  static openSync(
    dataDir: string,
    bucket: number,
    cacheOrOpts?: GlobalNodeCache | BucketSegmentEngineOpts,
  ): BucketSegmentEngine {
    const opts: BucketSegmentEngineOpts =
      cacheOrOpts instanceof GlobalNodeCache ? { cache: cacheOrOpts } : (cacheOrOpts ?? {})
    const key = BucketSegmentEngine.shardsDirForBucket(dataDir, bucket)
    const cached = syncEngineCache.get(key)
    if (cached !== undefined) return cached
    fs.mkdirSync(key, { recursive: true })
    const engine = new BucketSegmentEngine(key, opts)
    for (let s = 0; s < 256; s++) {
      engine._loadShardSync(s)
    }
    syncEngineCache.set(key, engine)
    return engine
  }

  private static async _openFresh(
    shardsDir: string,
    opts: BucketSegmentEngineOpts,
  ): Promise<BucketSegmentEngine> {
    await fsp.mkdir(shardsDir, { recursive: true })
    const engine = new BucketSegmentEngine(shardsDir, opts)
    for (let s = 0; s < 256; s++) {
      await engine._loadShard(s)
    }
    syncEngineCache.set(shardsDir, engine)
    return engine
  }

  private _shardPaths(s: number): { seg: string; idx: string } {
    const hex = s.toString(16).padStart(2, '0')
    return {
      seg: path.join(this._shardsDir, `s${hex}.seg`),
      idx: path.join(this._shardsDir, `s${hex}.idx`),
    }
  }

  private _loadShardSync(s: number): void {
    const { seg, idx } = this._shardPaths(s)
    const delta = new Map<string, DeltaRow>()
    if (!fs.existsSync(seg)) {
      this._shards.set(s, {
        segPath: seg,
        idxPath: idx,
        initialized: false,
        header: { generation: 0n, payloadTail: BigInt(DUAL_HEADER_BYTES) },
        sortedCount: 0,
        delta,
        liveBytes: 0,
        pendingCompact: false,
        writeChain: Promise.resolve(),
      })
      return
    }
    let header = { generation: 0n, payloadTail: BigInt(DUAL_HEADER_BYTES) }
    let sortedCount = 0
    let liveBytes = 0
    const fd = fs.openSync(seg, 'r+')
    try {
      let fileSize = fs.fstatSync(fd).size
      const head = Buffer.alloc(DUAL_HEADER_BYTES)
      if (
        fileSize >= DUAL_HEADER_BYTES &&
        fs.readSync(fd, head, 0, DUAL_HEADER_BYTES, 0) === DUAL_HEADER_BYTES
      ) {
        const picked = pickValidHeader(new Uint8Array(head))
        if (picked !== undefined) {
          header = { generation: picked.generation, payloadTail: picked.payloadTail }
          const validEnd = Math.min(Number(picked.payloadTail), fileSize)
          if (validEnd >= DUAL_HEADER_BYTES && validEnd < fileSize) {
            fs.ftruncateSync(fd, validEnd)
            fileSize = validEnd
          }
          if (validEnd < Number(picked.payloadTail)) {
            header.payloadTail = BigInt(validEnd)
          }
        }
      }
      const tailNum = Number(header.payloadTail)
      const idxStats = scanIndexFileSync(idx, delta)
      if (idxStats.existed && idxStats.maxEndOffset > tailNum) {
        // Dual-header rolled back past previously indexed frames: rebuild index cleanly from valid seg range.
        delta.clear()
        sortedCount = 0
        liveBytes = 0
        if (tailNum > DUAL_HEADER_BYTES) {
          this._recoverDeltaFromFdSync(fd, DUAL_HEADER_BYTES, tailNum, delta)
        }
        const rebuilt = writeSortedIndexFromDeltaSync(idx, delta)
        sortedCount = rebuilt.sortedCount
        liveBytes = rebuilt.liveBytes
        delta.clear()
      } else {
        sortedCount = idxStats.sortedCount
        liveBytes = idxStats.liveBytes
        if (tailNum > DUAL_HEADER_BYTES && (!idxStats.existed || idxStats.maxEndOffset < tailNum)) {
          const scanStart =
            idxStats.existed && idxStats.maxEndOffset >= DUAL_HEADER_BYTES
              ? idxStats.maxEndOffset
              : DUAL_HEADER_BYTES
          this._recoverDeltaFromFdSync(fd, scanStart, tailNum, delta)
          if (sortedCount === 0 && delta.size >= INDEX_DELTA_MERGE_THRESHOLD) {
            const rebuilt = writeSortedIndexFromDeltaSync(idx, delta)
            sortedCount = rebuilt.sortedCount
            liveBytes = rebuilt.liveBytes
            delta.clear()
          } else {
            liveBytes = computeLiveBytesWithDeltaSync(
              idx,
              sortedCount,
              idxStats.sortedLiveBytes,
              delta,
            )
          }
        }
      }
    } finally {
      fs.closeSync(fd)
    }
    this._shards.set(s, {
      segPath: seg,
      idxPath: idx,
      initialized: true,
      header,
      sortedCount,
      delta,
      liveBytes,
      pendingCompact: false,
      writeChain: Promise.resolve(),
    })
  }

  private async _loadShard(s: number): Promise<void> {
    const { seg, idx } = this._shardPaths(s)
    const delta = new Map<string, DeltaRow>()
    if (!fs.existsSync(seg)) {
      this._shards.set(s, {
        segPath: seg,
        idxPath: idx,
        initialized: false,
        header: { generation: 0n, payloadTail: BigInt(DUAL_HEADER_BYTES) },
        sortedCount: 0,
        delta,
        liveBytes: 0,
        pendingCompact: false,
        writeChain: Promise.resolve(),
      })
      return
    }
    let header = { generation: 0n, payloadTail: BigInt(DUAL_HEADER_BYTES) }
    let sortedCount = 0
    let liveBytes = 0
    const fh = await fsp.open(seg, 'r+')
    try {
      let fileSize = (await fh.stat()).size
      const head = Buffer.alloc(DUAL_HEADER_BYTES)
      if (
        fileSize >= DUAL_HEADER_BYTES &&
        (await fh.read(head, 0, DUAL_HEADER_BYTES, 0)).bytesRead === DUAL_HEADER_BYTES
      ) {
        const picked = pickValidHeader(new Uint8Array(head))
        if (picked !== undefined) {
          header = { generation: picked.generation, payloadTail: picked.payloadTail }
          const validEnd = Math.min(Number(picked.payloadTail), fileSize)
          if (validEnd >= DUAL_HEADER_BYTES && validEnd < fileSize) {
            await fh.truncate(validEnd)
            fileSize = validEnd
          }
          if (validEnd < Number(picked.payloadTail)) {
            header.payloadTail = BigInt(validEnd)
          }
        }
      }
      const tailNum = Number(header.payloadTail)
      const idxStats = scanIndexFileSync(idx, delta)
      if (idxStats.existed && idxStats.maxEndOffset > tailNum) {
        delta.clear()
        sortedCount = 0
        liveBytes = 0
        if (tailNum > DUAL_HEADER_BYTES) {
          await this._recoverDeltaFromFhAsync(fh, DUAL_HEADER_BYTES, tailNum, delta)
        }
        const rebuilt = writeSortedIndexFromDeltaSync(idx, delta)
        sortedCount = rebuilt.sortedCount
        liveBytes = rebuilt.liveBytes
        delta.clear()
      } else {
        sortedCount = idxStats.sortedCount
        liveBytes = idxStats.liveBytes
        if (tailNum > DUAL_HEADER_BYTES && (!idxStats.existed || idxStats.maxEndOffset < tailNum)) {
          const scanStart =
            idxStats.existed && idxStats.maxEndOffset >= DUAL_HEADER_BYTES
              ? idxStats.maxEndOffset
              : DUAL_HEADER_BYTES
          await this._recoverDeltaFromFhAsync(fh, scanStart, tailNum, delta)
          if (sortedCount === 0 && delta.size >= INDEX_DELTA_MERGE_THRESHOLD) {
            const rebuilt = writeSortedIndexFromDeltaSync(idx, delta)
            sortedCount = rebuilt.sortedCount
            liveBytes = rebuilt.liveBytes
            delta.clear()
          } else {
            liveBytes = computeLiveBytesWithDeltaSync(
              idx,
              sortedCount,
              idxStats.sortedLiveBytes,
              delta,
            )
          }
        }
      }
    } finally {
      await fh.close()
    }
    this._shards.set(s, {
      segPath: seg,
      idxPath: idx,
      initialized: true,
      header,
      sortedCount,
      delta,
      liveBytes,
      pendingCompact: false,
      writeChain: Promise.resolve(),
    })
  }

  private _recoverDeltaFromFdSync(
    fd: number,
    scanStart: number,
    tailNum: number,
    delta: Map<string, DeltaRow>,
  ): void {
    const span = tailNum - scanStart
    if (span <= 0) return
    const buf = Buffer.alloc(span)
    const read = fs.readSync(fd, buf, 0, span, scanStart)
    if (read <= 0) return
    const frames = scanRecordFrames(new Uint8Array(buf), 0, read, scanStart)
    for (const row of frames) {
      const ns: TrieNamespace = { nsKind: row.frame.nsKind, accountHash: row.frame.accountHash }
      const lk = lookupKey(ns, row.frame.pathKey)
      const keyHex = bytesToUnprefixedHex(lk)
      delta.set(keyHex, {
        lookup: lk,
        offset: row.offset,
        length: row.length,
        tombstone: row.frame.payload.length === 0,
      })
    }
  }

  private async _recoverDeltaFromFhAsync(
    fh: fsp.FileHandle,
    scanStart: number,
    tailNum: number,
    delta: Map<string, DeltaRow>,
  ): Promise<void> {
    const span = tailNum - scanStart
    if (span <= 0) return
    const buf = Buffer.alloc(span)
    const { bytesRead } = await fh.read(buf, 0, span, scanStart)
    if (bytesRead <= 0) return
    const frames = scanRecordFrames(new Uint8Array(buf), 0, bytesRead, scanStart)
    for (const row of frames) {
      const ns: TrieNamespace = { nsKind: row.frame.nsKind, accountHash: row.frame.accountHash }
      const lk = lookupKey(ns, row.frame.pathKey)
      const keyHex = bytesToUnprefixedHex(lk)
      delta.set(keyHex, {
        lookup: lk,
        offset: row.offset,
        length: row.length,
        tombstone: row.frame.payload.length === 0,
      })
    }
  }

  namespaceStore(ns: TrieNamespace): BinaryPathNodeStore {
    return new NamespaceNodeStore(this, ns)
  }

  accountStore(): BinaryPathNodeStore {
    return this.namespaceStore({ nsKind: 0, accountHash: new Uint8Array(ZERO_ACCOUNT) })
  }

  cache(): GlobalNodeCache {
    return this._cache
  }

  shardsDir(): string {
    return this._shardsDir
  }

  /** Total unmerged delta entries currently held in RAM across all 256 shards (metrics / tests). */
  inMemoryDeltaCount(): number {
    let total = 0
    for (const shard of this._shards.values()) {
      total += shard.delta.size
    }
    return total
  }

  /** Wait for any scheduled background index merges / dead-space compactions (tests / shutdown). */
  async flushBackground(): Promise<void> {
    while (this._backgroundTasks.size > 0) {
      await Promise.all([...this._backgroundTasks])
    }
  }

  /** Explicitly compact shard `s`, reclaiming overwritten and deleted frames. */
  async compactShard(s: number): Promise<boolean> {
    return this._compactShard(s)
  }

  async getNode(ns: TrieNamespace, pathKey: Uint8Array): Promise<Uint8Array | null> {
    const cacheKey = this._cache.cacheKey(ns.nsKind, ns.accountHash, pathKey)
    const hit = this._cache.get(cacheKey)
    if (hit !== undefined) return hit
    const s = shardId(pathKey)
    const shard = this._shards.get(s)
    if (shard === undefined || !shard.initialized) return null
    const lk = lookupKey(ns, pathKey)
    const keyHex = bytesToUnprefixedHex(lk)
    let loc: { offset: number; length: number } | undefined
    const deltaRow = shard.delta.get(keyHex)
    if (deltaRow !== undefined) {
      if (deltaRow.tombstone) return null
      loc = { offset: deltaRow.offset, length: deltaRow.length }
    } else if (shard.sortedCount > 0) {
      loc = await binarySearchSortedIndexAsync(shard.idxPath, shard.sortedCount, lk)
    }
    if (loc === undefined) return null
    const fd = await fsp.open(shard.segPath, 'r')
    try {
      const buf = Buffer.alloc(loc.length)
      await fd.read(buf, 0, loc.length, loc.offset)
      const frames = scanRecordFrames(new Uint8Array(buf), 0, loc.length)
      const frame = frames[0]?.frame
      if (frame === undefined) return null
      if (frame.nsKind !== ns.nsKind || !equalsBytes(frame.accountHash, ns.accountHash)) return null
      if (!equalsBytes(frame.pathKey, pathKey)) return null
      if (frame.payload.length === 0) return null
      const owned = new Uint8Array(frame.payload)
      this._cache.put(cacheKey, owned)
      return owned
    } finally {
      await fd.close()
    }
  }

  async applyBatch(ns: TrieNamespace, ops: BinaryPathBatchOp[]): Promise<void> {
    if (ops.length === 0) return
    const byShard = new Map<number, BinaryPathBatchOp[]>()
    for (const op of ops) {
      const s = shardId(op.pathKey)
      let list = byShard.get(s)
      if (list === undefined) {
        list = []
        byShard.set(s, list)
      }
      list.push(op)
    }
    await Promise.all(
      [...byShard.entries()].map(([s, shardOps]) => this._appendShardOps(s, ns, shardOps)),
    )
  }

  private _trackBackground(task: Promise<void>): void {
    const safe = task.catch(() => undefined)
    this._backgroundTasks.add(safe)
    void safe.finally(() => {
      this._backgroundTasks.delete(safe)
    })
  }

  private _appendShardOps(s: number, ns: TrieNamespace, ops: BinaryPathBatchOp[]): Promise<void> {
    const shard = this._shards.get(s)
    if (shard === undefined) return Promise.resolve()
    const run = async () => {
      if (!shard.initialized) {
        await fsp.writeFile(shard.segPath, encodeDualHeader(0n, BigInt(DUAL_HEADER_BYTES)))
        shard.initialized = true
      }
      const frames: Uint8Array[] = []
      const deltaRows: DeltaRow[] = []
      let writeOff = Number(shard.header.payloadTail)
      for (const op of ops) {
        const isDel = op.type !== 'put'
        const payload = op.type === 'put' ? op.bytes : new Uint8Array(0)
        const frameBytes = encodeRecordFrame({
          nsKind: ns.nsKind,
          accountHash: ns.accountHash,
          pathKey: op.pathKey,
          payload,
        })
        frames.push(frameBytes)
        const lk = lookupKey(ns, op.pathKey)
        deltaRows.push({
          lookup: lk,
          offset: writeOff,
          length: frameBytes.length,
          tombstone: isDel,
        })
        writeOff += frameBytes.length
        const cacheKey = this._cache.cacheKey(ns.nsKind, ns.accountHash, op.pathKey)
        if (op.type === 'put') {
          this._cache.put(cacheKey, payload)
        } else {
          this._cache.delete(cacheKey)
        }
      }
      const chunk = Buffer.concat(frames.map((f) => Buffer.from(f)))
      const fd = await fsp.open(shard.segPath, 'r+')
      try {
        const off = writeOff - chunk.length
        await fd.write(chunk, 0, chunk.length, off)
        await fd.sync()
        const nextGen = shard.header.generation + 1n
        const nextTail = BigInt(writeOff)
        const slotBytes = encodeHeaderSlot(nextGen, nextTail)
        await fd.write(Buffer.from(slotBytes), 0, slotBytes.length, headerSlotOffset(nextGen))
        await fd.sync()
        shard.header.generation = nextGen
        shard.header.payloadTail = nextTail
      } finally {
        await fd.close()
      }

      const checkSortedOnSmallBatch = shard.sortedCount > 0 && deltaRows.length <= 64
      const idxExists = fs.existsSync(shard.idxPath)
      const headerLen = idxExists ? 0 : INDEX_HEADER_BYTES
      const deltaBuf = Buffer.alloc(headerLen + deltaRows.length * INDEX_RECORD_BYTES)
      if (!idxExists) {
        deltaBuf.set(SEGMENT_FILE_MAGIC, 0)
        deltaBuf.writeUInt32BE(0, 4)
        deltaBuf.writeUInt32BE(0, 8)
      }
      let dOff = headerLen
      for (const row of deltaRows) {
        deltaBuf.set(row.lookup, dOff)
        deltaBuf.writeBigUInt64BE(BigInt(row.offset), dOff + 32)
        deltaBuf.writeUInt32BE(row.length, dOff + 40)
        deltaBuf.writeUInt32BE(row.tombstone ? INDEX_FLAG_TOMBSTONE : 0, dOff + 44)
        dOff += INDEX_RECORD_BYTES

        const keyHex = bytesToUnprefixedHex(row.lookup)
        const prev = shard.delta.get(keyHex)
        if (prev !== undefined) {
          if (!prev.tombstone) shard.liveBytes = Math.max(0, shard.liveBytes - prev.length)
        } else if (checkSortedOnSmallBatch) {
          const onDisk = binarySearchSortedIndexSync(shard.idxPath, shard.sortedCount, row.lookup)
          if (onDisk !== undefined) {
            shard.liveBytes = Math.max(0, shard.liveBytes - onDisk.length)
          }
        }
        shard.delta.set(keyHex, row)
        if (!row.tombstone) {
          shard.liveBytes += row.length
        }
      }
      await fsp.appendFile(shard.idxPath, deltaBuf)

      // Merge inline once delta reaches the threshold so in-memory delta maps stay strictly O(1)
      // even when streaming 10M+ sorted account leaves per custody bucket.
      if (shard.delta.size >= INDEX_DELTA_MERGE_THRESHOLD) {
        await mergeShardIndexDirect(shard)
      }

      const payloadBytes = Number(shard.header.payloadTail) - DUAL_HEADER_BYTES
      const deadBytes = Math.max(0, payloadBytes - shard.liveBytes)
      if (
        !shard.pendingCompact &&
        payloadBytes >= this._compactMinPayloadBytes &&
        deadBytes > payloadBytes * this._compactDeadRatio
      ) {
        this._trackBackground(this._compactShard(s).then(() => undefined))
      }
    }
    const next = shard.writeChain.then(run, run)
    shard.writeChain = next.then(
      () => undefined,
      () => undefined,
    )
    return next
  }

  private async _compactShard(s: number): Promise<boolean> {
    const shard = this._shards.get(s)
    if (shard === undefined || !shard.initialized || shard.pendingCompact) return false
    shard.pendingCompact = true
    const run = async (): Promise<boolean> => {
      try {
        if (shard.delta.size > 0) {
          await mergeShardIndexDirect(shard)
        }
        const sortedCount = shard.sortedCount
        const sortedBuf = await readSortedIndexPrefixBuffer(shard.idxPath, sortedCount)
        const tmpSeg = `${shard.segPath}.${process.pid}.compact.tmp`
        const srcFd = await fsp.open(shard.segPath, 'r')
        const dstFd = await fsp.open(tmpSeg, 'w')
        let writeOff = DUAL_HEADER_BYTES
        let liveBytes = 0
        let outRecords = 0
        const outIdxBuf = Buffer.alloc(INDEX_HEADER_BYTES + sortedCount * INDEX_RECORD_BYTES)
        outIdxBuf.set(SEGMENT_FILE_MAGIC, 0)
        outIdxBuf.writeUInt32BE(0, 8)
        let outIdxOff = INDEX_HEADER_BYTES
        let pendingOut: Buffer[] = [Buffer.alloc(DUAL_HEADER_BYTES)]
        let pendingOutBytes = DUAL_HEADER_BYTES
        let dstPos = 0

        const flushPending = async () => {
          if (pendingOut.length === 0) return
          const merged = pendingOut.length === 1 ? pendingOut[0]! : Buffer.concat(pendingOut)
          await dstFd.write(merged, 0, merged.length, dstPos)
          dstPos += merged.length
          pendingOut = []
          pendingOutBytes = 0
        }

        try {
          for (let i = 0; i < sortedCount; i++) {
            const recOff = i * INDEX_RECORD_BYTES
            const oldOffset = Number(sortedBuf.readBigUInt64BE(recOff + 32))
            const length = sortedBuf.readUInt32BE(recOff + 40)
            const raw = Buffer.alloc(length)
            const res = await srcFd.read(raw, 0, length, oldOffset)
            if (res.bytesRead < length) continue
            pendingOut.push(raw)
            pendingOutBytes += length
            sortedBuf.copy(outIdxBuf, outIdxOff, recOff, recOff + 32)
            outIdxBuf.writeBigUInt64BE(BigInt(writeOff), outIdxOff + 32)
            outIdxBuf.writeUInt32BE(length, outIdxOff + 40)
            outIdxBuf.writeUInt32BE(0, outIdxOff + 44)
            outIdxOff += INDEX_RECORD_BYTES
            outRecords++
            writeOff += length
            liveBytes += length
            if (pendingOutBytes >= COMPACT_WRITE_CHUNK_BYTES) {
              await flushPending()
            }
          }
          await flushPending()
          const nextGen = shard.header.generation + 1n
          const nextTail = BigInt(writeOff)
          const dualHead = Buffer.from(encodeDualHeader(nextGen, nextTail))
          await dstFd.write(dualHead, 0, dualHead.length, 0)
          await dstFd.sync()
          shard.header.generation = nextGen
          shard.header.payloadTail = nextTail
        } finally {
          await srcFd.close()
          await dstFd.close()
        }

        await fsp.rename(tmpSeg, shard.segPath)
        outIdxBuf.writeUInt32BE(outRecords, 4)
        const finalIdx =
          outIdxOff === outIdxBuf.length ? outIdxBuf : outIdxBuf.subarray(0, outIdxOff)
        const tmpIdx = `${shard.idxPath}.${process.pid}.tmp`
        await fsp.writeFile(tmpIdx, finalIdx)
        await fsp.rename(tmpIdx, shard.idxPath)
        shard.sortedCount = outRecords
        shard.liveBytes = liveBytes
        shard.delta.clear()
        return true
      } finally {
        shard.pendingCompact = false
      }
    }
    const next = shard.writeChain.then(run, run)
    shard.writeChain = next.then(
      () => undefined,
      () => undefined,
    )
    return next
  }
}

class NamespaceNodeStore implements BinaryPathNodeStore {
  private readonly _engine: BucketSegmentEngine
  private readonly _ns: TrieNamespace

  constructor(engine: BucketSegmentEngine, ns: TrieNamespace) {
    this._engine = engine
    this._ns = ns
  }

  async getNode(pathKey: Uint8Array): Promise<Uint8Array | null> {
    return this._engine.getNode(this._ns, pathKey)
  }

  async putNode(pathKey: Uint8Array, bytes: Uint8Array): Promise<void> {
    await this.applyBatch([{ type: 'put', pathKey, bytes }])
  }

  async deleteNode(pathKey: Uint8Array): Promise<void> {
    await this.applyBatch([{ type: 'del', pathKey }])
  }

  async applyBatch(ops: BinaryPathBatchOp[]): Promise<void> {
    await this._engine.applyBatch(this._ns, ops)
  }
}

function compareBytes32(a: Uint8Array, b: Uint8Array): number {
  for (let i = 0; i < 32; i++) {
    if (a[i]! < b[i]!) return -1
    if (a[i]! > b[i]!) return 1
  }
  return 0
}

function compareBytes32At(buf: Buffer, offset: number, target: Uint8Array): number {
  for (let i = 0; i < 32; i++) {
    const bv = buf[offset + i]!
    const tv = target[i]!
    if (bv < tv) return -1
    if (bv > tv) return 1
  }
  return 0
}

async function readSortedIndexPrefixBuffer(idxPath: string, sortedCount: number): Promise<Buffer> {
  if (sortedCount <= 0 || !fs.existsSync(idxPath)) return Buffer.alloc(0)
  const byteLen = sortedCount * INDEX_RECORD_BYTES
  const buf = Buffer.alloc(byteLen)
  const fh = await fsp.open(idxPath, 'r')
  try {
    const { bytesRead } = await fh.read(buf, 0, byteLen, INDEX_HEADER_BYTES)
    return bytesRead === byteLen
      ? buf
      : buf.subarray(0, Math.floor(bytesRead / INDEX_RECORD_BYTES) * INDEX_RECORD_BYTES)
  } finally {
    await fh.close()
  }
}

/**
 * Two-pointer O(N + M) merge of the on-disk sorted `.idx` prefix (`Buffer`) with `shard.delta`,
 * writing a fresh sorted `.idx` file atomically and clearing `shard.delta`.
 */
async function mergeShardIndexDirect(shard: ShardState): Promise<void> {
  const sortedBuf = await readSortedIndexPrefixBuffer(shard.idxPath, shard.sortedCount)
  const sortedRecs = Math.floor(sortedBuf.length / INDEX_RECORD_BYTES)
  const sortedDelta = [...shard.delta.values()].sort((a, b) => compareBytes32(a.lookup, b.lookup))

  const outBuf = Buffer.alloc(
    INDEX_HEADER_BYTES + (sortedRecs + sortedDelta.length) * INDEX_RECORD_BYTES,
  )
  outBuf.set(SEGMENT_FILE_MAGIC, 0)
  outBuf.writeUInt32BE(0, 8)

  let si = 0
  let di = 0
  let outOff = INDEX_HEADER_BYTES
  let outCount = 0
  let liveBytes = 0

  while (si < sortedRecs && di < sortedDelta.length) {
    const sOff = si * INDEX_RECORD_BYTES
    const dRow = sortedDelta[di]!
    const cmp = compareBytes32At(sortedBuf, sOff, dRow.lookup)
    if (cmp < 0) {
      sortedBuf.copy(outBuf, outOff, sOff, sOff + INDEX_RECORD_BYTES)
      liveBytes += sortedBuf.readUInt32BE(sOff + 40)
      outOff += INDEX_RECORD_BYTES
      outCount++
      si++
    } else if (cmp > 0) {
      if (!dRow.tombstone) {
        outBuf.set(dRow.lookup, outOff)
        outBuf.writeBigUInt64BE(BigInt(dRow.offset), outOff + 32)
        outBuf.writeUInt32BE(dRow.length, outOff + 40)
        outBuf.writeUInt32BE(0, outOff + 44)
        liveBytes += dRow.length
        outOff += INDEX_RECORD_BYTES
        outCount++
      }
      di++
    } else {
      // Delta overrides sorted entry at the same lookup key.
      if (!dRow.tombstone) {
        outBuf.set(dRow.lookup, outOff)
        outBuf.writeBigUInt64BE(BigInt(dRow.offset), outOff + 32)
        outBuf.writeUInt32BE(dRow.length, outOff + 40)
        outBuf.writeUInt32BE(0, outOff + 44)
        liveBytes += dRow.length
        outOff += INDEX_RECORD_BYTES
        outCount++
      }
      si++
      di++
    }
  }
  while (si < sortedRecs) {
    const sOff = si * INDEX_RECORD_BYTES
    sortedBuf.copy(outBuf, outOff, sOff, sOff + INDEX_RECORD_BYTES)
    liveBytes += sortedBuf.readUInt32BE(sOff + 40)
    outOff += INDEX_RECORD_BYTES
    outCount++
    si++
  }
  while (di < sortedDelta.length) {
    const dRow = sortedDelta[di]!
    if (!dRow.tombstone) {
      outBuf.set(dRow.lookup, outOff)
      outBuf.writeBigUInt64BE(BigInt(dRow.offset), outOff + 32)
      outBuf.writeUInt32BE(dRow.length, outOff + 40)
      outBuf.writeUInt32BE(0, outOff + 44)
      liveBytes += dRow.length
      outOff += INDEX_RECORD_BYTES
      outCount++
    }
    di++
  }

  outBuf.writeUInt32BE(outCount, 4)
  const finalBuf = outOff === outBuf.length ? outBuf : outBuf.subarray(0, outOff)
  const tmp = `${shard.idxPath}.${process.pid}.tmp`
  await fsp.writeFile(tmp, finalBuf)
  await fsp.rename(tmp, shard.idxPath)
  shard.sortedCount = outCount
  shard.liveBytes = liveBytes
  shard.delta.clear()
}

function writeSortedIndexFromDeltaSync(
  idxPath: string,
  delta: Map<string, DeltaRow>,
): { sortedCount: number; liveBytes: number } {
  const rows = [...delta.values()]
    .filter((r) => !r.tombstone)
    .sort((a, b) => compareBytes32(a.lookup, b.lookup))
  const buf = Buffer.alloc(INDEX_HEADER_BYTES + rows.length * INDEX_RECORD_BYTES)
  buf.set(SEGMENT_FILE_MAGIC, 0)
  buf.writeUInt32BE(rows.length, 4)
  buf.writeUInt32BE(0, 8)
  let off = INDEX_HEADER_BYTES
  let liveBytes = 0
  for (const row of rows) {
    buf.set(row.lookup, off)
    buf.writeBigUInt64BE(BigInt(row.offset), off + 32)
    buf.writeUInt32BE(row.length, off + 40)
    buf.writeUInt32BE(0, off + 44)
    liveBytes += row.length
    off += INDEX_RECORD_BYTES
  }
  const tmp = `${idxPath}.${process.pid}.tmp`
  fs.writeFileSync(tmp, buf)
  fs.renameSync(tmp, idxPath)
  return { sortedCount: rows.length, liveBytes }
}

async function binarySearchSortedIndexAsync(
  idxPath: string,
  sortedCount: number,
  target: Uint8Array,
): Promise<{ offset: number; length: number } | undefined> {
  if (sortedCount <= 0 || !fs.existsSync(idxPath)) return undefined
  const fh = await fsp.open(idxPath, 'r')
  const rec = Buffer.allocUnsafe(INDEX_RECORD_BYTES)
  try {
    let lo = 0
    let hi = sortedCount - 1
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1
      const { bytesRead } = await fh.read(
        rec,
        0,
        INDEX_RECORD_BYTES,
        INDEX_HEADER_BYTES + mid * INDEX_RECORD_BYTES,
      )
      if (bytesRead < INDEX_RECORD_BYTES) return undefined
      const cmp = compareBytes32At(rec, 0, target)
      if (cmp === 0) {
        const flags = rec.readUInt32BE(44)
        if ((flags & INDEX_FLAG_TOMBSTONE) !== 0) return undefined
        return {
          offset: Number(rec.readBigUInt64BE(32)),
          length: rec.readUInt32BE(40),
        }
      }
      if (cmp < 0) lo = mid + 1
      else hi = mid - 1
    }
    return undefined
  } finally {
    await fh.close()
  }
}

function binarySearchSortedIndexSync(
  idxPath: string,
  sortedCount: number,
  target: Uint8Array,
): { offset: number; length: number } | undefined {
  if (sortedCount <= 0 || !fs.existsSync(idxPath)) return undefined
  const fd = fs.openSync(idxPath, 'r')
  const rec = Buffer.allocUnsafe(INDEX_RECORD_BYTES)
  try {
    let lo = 0
    let hi = sortedCount - 1
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1
      const bytesRead = fs.readSync(
        fd,
        rec,
        0,
        INDEX_RECORD_BYTES,
        INDEX_HEADER_BYTES + mid * INDEX_RECORD_BYTES,
      )
      if (bytesRead < INDEX_RECORD_BYTES) return undefined
      const cmp = compareBytes32At(rec, 0, target)
      if (cmp === 0) {
        const flags = rec.readUInt32BE(44)
        if ((flags & INDEX_FLAG_TOMBSTONE) !== 0) return undefined
        return {
          offset: Number(rec.readBigUInt64BE(32)),
          length: rec.readUInt32BE(40),
        }
      }
      if (cmp < 0) lo = mid + 1
      else hi = mid - 1
    }
    return undefined
  } finally {
    fs.closeSync(fd)
  }
}

function computeLiveBytesWithDeltaSync(
  idxPath: string,
  sortedCount: number,
  sortedLiveBytes: number,
  delta: Map<string, DeltaRow>,
): number {
  let live = sortedLiveBytes
  for (const row of delta.values()) {
    if (sortedCount > 0) {
      const prev = binarySearchSortedIndexSync(idxPath, sortedCount, row.lookup)
      if (prev !== undefined) live = Math.max(0, live - prev.length)
    }
    if (!row.tombstone) live += row.length
  }
  return live
}

/**
 * Scan `sXX.idx` on open without loading sorted records into V8 Maps:
 * only unmerged tail records after `sortedCount` are placed in `delta`.
 */
function scanIndexFileSync(
  file: string,
  delta: Map<string, DeltaRow>,
): {
  existed: boolean
  sortedCount: number
  sortedLiveBytes: number
  liveBytes: number
  maxEndOffset: number
} {
  if (!fs.existsSync(file)) {
    return { existed: false, sortedCount: 0, sortedLiveBytes: 0, liveBytes: 0, maxEndOffset: 0 }
  }
  const fd = fs.openSync(file, 'r')
  try {
    const fileSize = fs.fstatSync(fd).size
    const headerBuf = Buffer.alloc(INDEX_HEADER_BYTES)
    const headerRead = fs.readSync(fd, headerBuf, 0, Math.min(INDEX_HEADER_BYTES, fileSize), 0)
    let dataStart = 0
    let declaredSorted = 0
    if (
      headerRead >= INDEX_HEADER_BYTES &&
      headerBuf.subarray(0, 4).equals(Buffer.from(SEGMENT_FILE_MAGIC))
    ) {
      dataStart = INDEX_HEADER_BYTES
      declaredSorted = headerBuf.readUInt32BE(4)
    } else if (
      headerRead >= 4 &&
      headerBuf.subarray(0, 4).equals(Buffer.from(SEGMENT_FILE_MAGIC))
    ) {
      dataStart = 4
    }

    const totalRecords = Math.max(0, Math.floor((fileSize - dataStart) / INDEX_RECORD_BYTES))
    const sortedCount = Math.min(declaredSorted, totalRecords)
    const chunkBuf = Buffer.allocUnsafe(IDX_SCAN_CHUNK_RECORDS * INDEX_RECORD_BYTES)

    let maxEndOffset = 0
    let sortedLiveBytes = 0
    let recIndex = 0
    let filePos = dataStart

    while (recIndex < totalRecords) {
      const want = Math.min(IDX_SCAN_CHUNK_RECORDS, totalRecords - recIndex)
      const bytesRead = fs.readSync(fd, chunkBuf, 0, want * INDEX_RECORD_BYTES, filePos)
      const got = Math.floor(bytesRead / INDEX_RECORD_BYTES)
      if (got <= 0) break
      for (let i = 0; i < got; i++) {
        const off = i * INDEX_RECORD_BYTES
        const offset = Number(chunkBuf.readBigUInt64BE(off + 32))
        const length = chunkBuf.readUInt32BE(off + 40)
        const flags = chunkBuf.readUInt32BE(off + 44)
        const end = offset + length
        if (end > maxEndOffset) maxEndOffset = end
        if (recIndex < sortedCount) {
          if ((flags & INDEX_FLAG_TOMBSTONE) === 0) sortedLiveBytes += length
        } else {
          const lookup = new Uint8Array(chunkBuf.subarray(off, off + 32))
          const keyHex = bytesToUnprefixedHex(lookup)
          delta.set(keyHex, {
            lookup,
            offset,
            length,
            tombstone: (flags & INDEX_FLAG_TOMBSTONE) !== 0,
          })
        }
        recIndex++
      }
      filePos += got * INDEX_RECORD_BYTES
    }

    const liveBytes = computeLiveBytesWithDeltaSync(file, sortedCount, sortedLiveBytes, delta)
    return { existed: true, sortedCount, sortedLiveBytes, liveBytes, maxEndOffset }
  } finally {
    fs.closeSync(fd)
  }
}

/** Legacy one-file-per-node layout detector (WP-18 migration). */
export function legacyTrieNodesDir(dataDir: string, bucket: number): string {
  return path.join(dataDir, 'tries', bucket.toString(16), 'nodes')
}

/** Remove legacy per-node trie trees after a segment rebuild (WP-18). */
export function removeLegacyTrieLayout(dataDir: string, bucket: number): void {
  const legacy = legacyTrieNodesDir(dataDir, bucket)
  if (fs.existsSync(legacy)) {
    fs.rmSync(legacy, { recursive: true, force: true })
  }
  const storageParent = path.join(dataDir, 'tries', bucket.toString(16), 'storage')
  if (!fs.existsSync(storageParent)) return
  for (const name of fs.readdirSync(storageParent)) {
    const nodes = path.join(storageParent, name, 'nodes')
    if (fs.existsSync(nodes)) fs.rmSync(nodes, { recursive: true, force: true })
  }
}
