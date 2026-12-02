import * as fs from 'node:fs'
import * as fsp from 'node:fs/promises'
import * as path from 'node:path'

import type { BinaryPathBatchOp, BinaryPathNodeStore } from '@ethereumjs/mpt'
import { bytesToUnprefixedHex, equalsBytes } from '@ethereumjs/util'

import { ethyKeccak256 } from '../crypto/keccak.ts'
import { GlobalNodeCache } from './globalNodeCache.ts'
import {
  DUAL_HEADER_BYTES,
  INDEX_RECORD_BYTES,
  SEGMENT_FILE_MAGIC,
  encodeDualHeader,
  encodeRecordFrame,
  pickValidHeader,
  scanRecordFrames,
} from './segmentFrame.ts'

export type TrieNamespace = {
  nsKind: number
  accountHash: Uint8Array
}

const INDEX_DELTA_MERGE_THRESHOLD = 2048
const ZERO_ACCOUNT = new Uint8Array(32)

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
  idxDeltaPath: string
  header: { generation: bigint; payloadTail: bigint }
  index: Map<string, IndexRow>
  deltaCount: number
  pendingMerge: boolean
  writeChain: Promise<void>
}

export class BucketSegmentEngine {
  private readonly _shardsDir: string
  private readonly _cache: GlobalNodeCache
  private readonly _shards = new Map<number, ShardState>()

  private constructor(shardsDir: string, cache: GlobalNodeCache) {
    this._shardsDir = shardsDir
    this._cache = cache
  }

  static shardsDirForBucket(dataDir: string, bucket: number): string {
    return path.join(dataDir, 'tries', bucket.toString(16), 'shards')
  }

  static hasSegmentFormat(dataDir: string, bucket: number): boolean {
    const dir = BucketSegmentEngine.shardsDirForBucket(dataDir, bucket)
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
      return pickValidHeader(new Uint8Array(head)) !== undefined
    } catch {
      return false
    }
  }

  static async open(
    dataDir: string,
    bucket: number,
    cache?: GlobalNodeCache,
  ): Promise<BucketSegmentEngine> {
    const key = BucketSegmentEngine.shardsDirForBucket(dataDir, bucket)
    let pending = engineCache.get(key)
    if (pending === undefined) {
      pending = BucketSegmentEngine._openFresh(key, cache ?? new GlobalNodeCache())
      engineCache.set(key, pending)
    }
    return pending
  }

  /** Synchronous open for `BucketSubtreeTrie.create()` hot path (WP-18). */
  static openSync(dataDir: string, bucket: number, cache?: GlobalNodeCache): BucketSegmentEngine {
    const key = BucketSegmentEngine.shardsDirForBucket(dataDir, bucket)
    const cached = syncEngineCache.get(key)
    if (cached !== undefined) return cached
    fs.mkdirSync(key, { recursive: true })
    const engine = new BucketSegmentEngine(key, cache ?? new GlobalNodeCache())
    for (let s = 0; s < 256; s++) {
      engine._loadShardSync(s)
    }
    syncEngineCache.set(key, engine)
    return engine
  }

  private static async _openFresh(
    shardsDir: string,
    cache: GlobalNodeCache,
  ): Promise<BucketSegmentEngine> {
    await fsp.mkdir(shardsDir, { recursive: true })
    const engine = new BucketSegmentEngine(shardsDir, cache)
    for (let s = 0; s < 256; s++) {
      await engine._loadShard(s)
    }
    return engine
  }

  private _loadShardSync(s: number): void {
    const { seg, idx, delta } = this._shardPaths(s)
    let header = { generation: 0n, payloadTail: BigInt(DUAL_HEADER_BYTES) }
    if (fs.existsSync(seg)) {
      const head = fs.readFileSync(seg)
      const picked = pickValidHeader(new Uint8Array(head))
      if (picked !== undefined) {
        header = { generation: picked.generation, payloadTail: picked.payloadTail }
        const tail = Number(picked.payloadTail)
        if (tail > DUAL_HEADER_BYTES && head.length > DUAL_HEADER_BYTES && tail < head.length) {
          fs.truncateSync(seg, tail)
        }
      }
    } else {
      fs.writeFileSync(seg, encodeDualHeader(0n, BigInt(DUAL_HEADER_BYTES)))
    }
    const index = new Map<string, IndexRow>()
    engineReadIndexFile(idx, index)
    engineReadIndexFile(delta, index)
    if (index.size === 0 && fs.existsSync(seg)) {
      const stat = fs.statSync(seg)
      const frames = scanRecordFrames(fs.readFileSync(seg), DUAL_HEADER_BYTES, stat.size)
      for (const row of frames) {
        const ns: TrieNamespace = { nsKind: row.frame.nsKind, accountHash: row.frame.accountHash }
        const key = bytesToUnprefixedHex(lookupKey(ns, row.frame.pathKey))
        index.set(key, {
          lookup: lookupKey(ns, row.frame.pathKey),
          offset: row.offset,
          length: row.length,
        })
      }
    }
    this._shards.set(s, {
      segPath: seg,
      idxPath: idx,
      idxDeltaPath: delta,
      header,
      index,
      deltaCount: fs.existsSync(delta)
        ? Math.ceil(fs.statSync(delta).size / INDEX_RECORD_BYTES)
        : 0,
      pendingMerge: false,
      writeChain: Promise.resolve(),
    })
  }

  private _shardPaths(s: number): { seg: string; idx: string; delta: string } {
    const hex = s.toString(16).padStart(2, '0')
    return {
      seg: path.join(this._shardsDir, `s${hex}.seg`),
      idx: path.join(this._shardsDir, `s${hex}.idx`),
      delta: path.join(this._shardsDir, `s${hex}.idx.delta`),
    }
  }

  private async _loadShard(s: number): Promise<void> {
    const { seg, idx, delta } = this._shardPaths(s)
    let header = { generation: 0n, payloadTail: BigInt(DUAL_HEADER_BYTES) }
    if (fs.existsSync(seg)) {
      const head = await fsp.readFile(seg, { encoding: null })
      const picked = pickValidHeader(new Uint8Array(head))
      if (picked !== undefined) {
        header = { generation: picked.generation, payloadTail: picked.payloadTail }
        const tail = Number(picked.payloadTail)
        if (tail > DUAL_HEADER_BYTES && head.length > DUAL_HEADER_BYTES) {
          const validEnd = Math.min(tail, head.length)
          if (validEnd < head.length) {
            await fsp.truncate(seg, validEnd)
          }
        }
      }
    } else {
      const init = encodeDualHeader(0n, BigInt(DUAL_HEADER_BYTES))
      await fsp.writeFile(seg, init)
    }
    const index = new Map<string, IndexRow>()
    engineReadIndexFile(idx, index)
    engineReadIndexFile(delta, index)
    if (index.size === 0 && fs.existsSync(seg)) {
      const stat = await fsp.stat(seg)
      const frames = scanRecordFrames(
        new Uint8Array(await fsp.readFile(seg)),
        DUAL_HEADER_BYTES,
        Number(stat.size),
      )
      for (const row of frames) {
        const ns: TrieNamespace = { nsKind: row.frame.nsKind, accountHash: row.frame.accountHash }
        const key = bytesToUnprefixedHex(lookupKey(ns, row.frame.pathKey))
        index.set(key, {
          lookup: lookupKey(ns, row.frame.pathKey),
          offset: row.offset,
          length: row.length,
        })
      }
    }
    this._shards.set(s, {
      segPath: seg,
      idxPath: idx,
      idxDeltaPath: delta,
      header,
      index,
      deltaCount: fs.existsSync(delta)
        ? Math.ceil(fs.statSync(delta).size / INDEX_RECORD_BYTES)
        : 0,
      pendingMerge: false,
      writeChain: Promise.resolve(),
    })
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

  async getNode(ns: TrieNamespace, pathKey: Uint8Array): Promise<Uint8Array | null> {
    const cacheKey = this._cache.cacheKey(ns.nsKind, ns.accountHash, pathKey)
    const hit = this._cache.get(cacheKey)
    if (hit !== undefined) return hit
    const s = shardId(pathKey)
    const shard = this._shards.get(s)
    if (shard === undefined) return null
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
    for (const [s, shardOps] of byShard) {
      await this._appendShardOps(s, ns, shardOps)
    }
  }

  private _appendShardOps(s: number, ns: TrieNamespace, ops: BinaryPathBatchOp[]): Promise<void> {
    const shard = this._shards.get(s)
    if (shard === undefined) return Promise.resolve()
    const run = async () => {
      const frames: Uint8Array[] = []
      const deltaRows: IndexRow[] = []
      let writeOff = Number(shard.header.payloadTail)
      for (const op of ops) {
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
        })
        writeOff += frameBytes.length
        const cacheKey = this._cache.cacheKey(ns.nsKind, ns.accountHash, op.pathKey)
        if (op.type === 'put') {
          this._cache.put(cacheKey, payload)
        } else {
          this._cache.delete(cacheKey)
        }
      }
      shard.header.payloadTail = BigInt(writeOff)
      const chunk = Buffer.concat(frames.map((f) => Buffer.from(f)))
      const fd = await fsp.open(shard.segPath, 'r+')
      try {
        const off = writeOff - chunk.length
        await fd.write(chunk, 0, chunk.length, off)
        shard.header.generation += 1n
        const header = encodeDualHeader(shard.header.generation, shard.header.payloadTail)
        await fd.write(Buffer.from(header), 0, DUAL_HEADER_BYTES, 0)
        await fd.sync()
      } finally {
        await fd.close()
      }
      const deltaBuf = Buffer.alloc(deltaRows.length * INDEX_RECORD_BYTES)
      let dOff = 0
      for (const row of deltaRows) {
        deltaBuf.set(row.lookup, dOff)
        deltaBuf.writeBigUInt64BE(BigInt(row.offset), dOff + 32)
        deltaBuf.writeUInt32BE(row.length, dOff + 40)
        deltaBuf.writeUInt32BE(0, dOff + 44)
        dOff += INDEX_RECORD_BYTES
        shard.index.set(bytesToUnprefixedHex(row.lookup), row)
      }
      await fsp.appendFile(shard.idxDeltaPath, deltaBuf)
      shard.deltaCount += deltaRows.length
      if (shard.deltaCount >= INDEX_DELTA_MERGE_THRESHOLD) {
        void this._mergeShardIndex(s)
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
    try {
      const rows = [...shard.index.values()].sort((a, b) => compareBytes32(a.lookup, b.lookup))
      const buf = Buffer.alloc(4 + rows.length * INDEX_RECORD_BYTES)
      buf.set(SEGMENT_FILE_MAGIC, 0)
      let off = 4
      for (const row of rows) {
        buf.set(row.lookup, off)
        buf.writeBigUInt64BE(BigInt(row.offset), off + 32)
        buf.writeUInt32BE(row.length, off + 40)
        buf.writeUInt32BE(0, off + 44)
        off += INDEX_RECORD_BYTES
      }
      const tmp = `${shard.idxPath}.${process.pid}.tmp`
      await fsp.writeFile(tmp, buf)
      await fsp.rename(tmp, shard.idxPath)
      if (fs.existsSync(shard.idxDeltaPath)) {
        await fsp.unlink(shard.idxDeltaPath)
      }
      shard.deltaCount = 0
    } finally {
      shard.pendingMerge = false
    }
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

function engineReadIndexFile(file: string, index: Map<string, IndexRow>): void {
  if (!fs.existsSync(file)) return
  const raw = fs.readFileSync(file)
  if (raw.length < 4) return
  let off = 4
  if (!raw.subarray(0, 4).equals(Buffer.from(SEGMENT_FILE_MAGIC))) off = 0
  while (off + INDEX_RECORD_BYTES <= raw.length) {
    const lookup = new Uint8Array(raw.subarray(off, off + 32))
    const offset = Number(raw.readBigUInt64BE(off + 32))
    const length = raw.readUInt32BE(off + 40)
    index.set(bytesToUnprefixedHex(lookup), { lookup, offset, length })
    off += INDEX_RECORD_BYTES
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
