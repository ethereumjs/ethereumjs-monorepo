import * as fs from 'node:fs'
import * as fsp from 'node:fs/promises'
import * as path from 'node:path'

import type { BinaryPathBatchOp, BinaryPathNodeStore } from '@ethereumjs/mpt'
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

const INDEX_DELTA_MERGE_THRESHOLD = 2048
const DEFAULT_COMPACT_DEAD_RATIO = 0.4
const DEFAULT_COMPACT_MIN_PAYLOAD_BYTES = 16 * 1024
const INDEX_FLAG_TOMBSTONE = 1
const ZERO_ACCOUNT = new Uint8Array(32)
const ACCOUNT_ROOT_PATH_KEY = new Uint8Array([0])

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

type IndexRow = {
  lookup: Uint8Array
  offset: number
  length: number
}

type ShardState = {
  segPath: string
  idxPath: string
  initialized: boolean
  header: { generation: bigint; payloadTail: bigint }
  index: Map<string, IndexRow>
  liveBytes: number
  deltaCount: number
  pendingMerge: boolean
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
    const index = new Map<string, IndexRow>()
    if (!fs.existsSync(seg)) {
      this._shards.set(s, {
        segPath: seg,
        idxPath: idx,
        initialized: false,
        header: { generation: 0n, payloadTail: BigInt(DUAL_HEADER_BYTES) },
        index,
        liveBytes: 0,
        deltaCount: 0,
        pendingMerge: false,
        pendingCompact: false,
        writeChain: Promise.resolve(),
      })
      return
    }
    let header = { generation: 0n, payloadTail: BigInt(DUAL_HEADER_BYTES) }
    const fd = fs.openSync(seg, 'r+')
    let fileSize = 0
    try {
      fileSize = fs.fstatSync(fd).size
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
      const idxStats = engineReadIndexFile(idx, index)
      const tailNum = Number(header.payloadTail)
      if (tailNum > DUAL_HEADER_BYTES && (!idxStats.existed || idxStats.maxEndOffset < tailNum)) {
        const scanStart =
          idxStats.existed && idxStats.maxEndOffset >= DUAL_HEADER_BYTES
            ? idxStats.maxEndOffset
            : DUAL_HEADER_BYTES
        this._recoverIndexFromFdSync(fd, scanStart, tailNum, index)
      }
    } finally {
      fs.closeSync(fd)
    }
    let liveBytes = 0
    for (const row of index.values()) liveBytes += row.length
    this._shards.set(s, {
      segPath: seg,
      idxPath: idx,
      initialized: true,
      header,
      index,
      liveBytes,
      deltaCount: 0,
      pendingMerge: false,
      pendingCompact: false,
      writeChain: Promise.resolve(),
    })
  }

  private async _loadShard(s: number): Promise<void> {
    const { seg, idx } = this._shardPaths(s)
    const index = new Map<string, IndexRow>()
    if (!fs.existsSync(seg)) {
      this._shards.set(s, {
        segPath: seg,
        idxPath: idx,
        initialized: false,
        header: { generation: 0n, payloadTail: BigInt(DUAL_HEADER_BYTES) },
        index,
        liveBytes: 0,
        deltaCount: 0,
        pendingMerge: false,
        pendingCompact: false,
        writeChain: Promise.resolve(),
      })
      return
    }
    let header = { generation: 0n, payloadTail: BigInt(DUAL_HEADER_BYTES) }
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
      const idxStats = engineReadIndexFile(idx, index)
      const tailNum = Number(header.payloadTail)
      if (tailNum > DUAL_HEADER_BYTES && (!idxStats.existed || idxStats.maxEndOffset < tailNum)) {
        const scanStart =
          idxStats.existed && idxStats.maxEndOffset >= DUAL_HEADER_BYTES
            ? idxStats.maxEndOffset
            : DUAL_HEADER_BYTES
        const span = tailNum - scanStart
        if (span > 0) {
          const buf = Buffer.alloc(span)
          await fh.read(buf, 0, span, scanStart)
          const frames = scanRecordFrames(new Uint8Array(buf), 0, span, scanStart)
          for (const row of frames) {
            const ns: TrieNamespace = {
              nsKind: row.frame.nsKind,
              accountHash: row.frame.accountHash,
            }
            const lk = lookupKey(ns, row.frame.pathKey)
            const keyHex = bytesToUnprefixedHex(lk)
            if (row.frame.payload.length === 0) {
              index.delete(keyHex)
            } else {
              index.set(keyHex, { lookup: lk, offset: row.offset, length: row.length })
            }
          }
        }
      }
    } finally {
      await fh.close()
    }
    let liveBytes = 0
    for (const row of index.values()) liveBytes += row.length
    this._shards.set(s, {
      segPath: seg,
      idxPath: idx,
      initialized: true,
      header,
      index,
      liveBytes,
      deltaCount: 0,
      pendingMerge: false,
      pendingCompact: false,
      writeChain: Promise.resolve(),
    })
  }

  private _recoverIndexFromFdSync(
    fd: number,
    scanStart: number,
    tailNum: number,
    index: Map<string, IndexRow>,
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
      if (row.frame.payload.length === 0) {
        index.delete(keyHex)
      } else {
        index.set(keyHex, { lookup: lk, offset: row.offset, length: row.length })
      }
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
    const row = shard.index.get(bytesToUnprefixedHex(lookupKey(ns, pathKey)))
    if (row === undefined) return null
    const fd = await fsp.open(shard.segPath, 'r')
    try {
      const buf = Buffer.alloc(row.length)
      await fd.read(buf, 0, row.length, row.offset)
      const frames = scanRecordFrames(new Uint8Array(buf), 0, row.length)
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
      const deltaRows: Array<{
        lookup: Uint8Array
        offset: number
        length: number
        tombstone: boolean
      }> = []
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
        const prev = shard.index.get(keyHex)
        if (prev !== undefined) shard.liveBytes -= prev.length
        if (row.tombstone) {
          shard.index.delete(keyHex)
        } else {
          shard.index.set(keyHex, { lookup: row.lookup, offset: row.offset, length: row.length })
          shard.liveBytes += row.length
        }
      }
      await fsp.appendFile(shard.idxPath, deltaBuf)
      shard.deltaCount += deltaRows.length

      const payloadBytes = Number(shard.header.payloadTail) - DUAL_HEADER_BYTES
      const deadBytes = Math.max(0, payloadBytes - shard.liveBytes)
      if (
        !shard.pendingCompact &&
        payloadBytes >= this._compactMinPayloadBytes &&
        deadBytes > payloadBytes * this._compactDeadRatio
      ) {
        this._trackBackground(this._compactShard(s).then(() => undefined))
      } else if (!shard.pendingMerge && shard.deltaCount >= INDEX_DELTA_MERGE_THRESHOLD) {
        this._trackBackground(this._mergeShardIndex(s))
      }
    }
    const next = shard.writeChain.then(run, run)
    shard.writeChain = next.then(
      () => undefined,
      () => undefined,
    )
    return next
  }

  private async _mergeShardIndex(s: number): Promise<void> {
    const shard = this._shards.get(s)
    if (shard === undefined || shard.pendingMerge) return
    shard.pendingMerge = true
    const run = async () => {
      try {
        const rows = [...shard.index.values()].sort((a, b) => compareBytes32(a.lookup, b.lookup))
        await writeSortedIndexFile(shard.idxPath, rows)
        shard.deltaCount = 0
      } finally {
        shard.pendingMerge = false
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
        const liveEntries = [...shard.index.entries()].sort((a, b) =>
          compareBytes32(a[1].lookup, b[1].lookup),
        )
        const tmpSeg = `${shard.segPath}.${process.pid}.compact.tmp`
        const srcFd = await fsp.open(shard.segPath, 'r')
        const newIndex = new Map<string, IndexRow>()
        const newRows: IndexRow[] = []
        let writeOff = DUAL_HEADER_BYTES
        const chunks: Buffer[] = [Buffer.alloc(DUAL_HEADER_BYTES)]
        let liveBytes = 0
        try {
          for (const [keyHex, row] of liveEntries) {
            const raw = Buffer.alloc(row.length)
            const res = await srcFd.read(raw, 0, row.length, row.offset)
            if (res.bytesRead < row.length) continue
            chunks.push(raw)
            const nextRow: IndexRow = {
              lookup: row.lookup,
              offset: writeOff,
              length: row.length,
            }
            newIndex.set(keyHex, nextRow)
            newRows.push(nextRow)
            writeOff += row.length
            liveBytes += row.length
          }
        } finally {
          await srcFd.close()
        }
        const nextGen = shard.header.generation + 1n
        const nextTail = BigInt(writeOff)
        chunks[0] = Buffer.from(encodeDualHeader(nextGen, nextTail))
        const outBuf = Buffer.concat(chunks)
        const dstFd = await fsp.open(tmpSeg, 'w')
        try {
          await dstFd.write(outBuf, 0, outBuf.length, 0)
          await dstFd.sync()
        } finally {
          await dstFd.close()
        }
        await fsp.rename(tmpSeg, shard.segPath)
        await writeSortedIndexFile(shard.idxPath, newRows)
        shard.header.generation = nextGen
        shard.header.payloadTail = nextTail
        shard.index = newIndex
        shard.liveBytes = liveBytes
        shard.deltaCount = 0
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

async function writeSortedIndexFile(idxPath: string, rows: IndexRow[]): Promise<void> {
  const buf = Buffer.alloc(INDEX_HEADER_BYTES + rows.length * INDEX_RECORD_BYTES)
  buf.set(SEGMENT_FILE_MAGIC, 0)
  buf.writeUInt32BE(rows.length, 4)
  buf.writeUInt32BE(0, 8)
  let off = INDEX_HEADER_BYTES
  for (const row of rows) {
    buf.set(row.lookup, off)
    buf.writeBigUInt64BE(BigInt(row.offset), off + 32)
    buf.writeUInt32BE(row.length, off + 40)
    buf.writeUInt32BE(0, off + 44)
    off += INDEX_RECORD_BYTES
  }
  const tmp = `${idxPath}.${process.pid}.tmp`
  await fsp.writeFile(tmp, buf)
  await fsp.rename(tmp, idxPath)
}

function engineReadIndexFile(
  file: string,
  index: Map<string, IndexRow>,
): { existed: boolean; maxEndOffset: number } {
  if (!fs.existsSync(file)) return { existed: false, maxEndOffset: 0 }
  const raw = fs.readFileSync(file)
  let off = 0
  if (
    raw.length >= INDEX_HEADER_BYTES &&
    raw.subarray(0, 4).equals(Buffer.from(SEGMENT_FILE_MAGIC))
  ) {
    off = INDEX_HEADER_BYTES
  } else if (raw.length >= 4 && raw.subarray(0, 4).equals(Buffer.from(SEGMENT_FILE_MAGIC))) {
    off = 4
  }
  let maxEndOffset = 0
  while (off + INDEX_RECORD_BYTES <= raw.length) {
    const lookup = new Uint8Array(raw.subarray(off, off + 32))
    const offset = Number(raw.readBigUInt64BE(off + 32))
    const length = raw.readUInt32BE(off + 40)
    const flags = raw.readUInt32BE(off + 44)
    const end = offset + length
    if (end > maxEndOffset) maxEndOffset = end
    const keyHex = bytesToUnprefixedHex(lookup)
    if ((flags & INDEX_FLAG_TOMBSTONE) !== 0) {
      index.delete(keyHex)
    } else {
      index.set(keyHex, { lookup, offset, length })
    }
    off += INDEX_RECORD_BYTES
  }
  return { existed: true, maxEndOffset }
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
