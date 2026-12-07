import * as fs from 'node:fs'
import * as path from 'node:path'

import { RLP } from '@ethereumjs/rlp'
import {
  bigIntToUnpaddedBytes,
  bytesToBigInt,
  bytesToUnprefixedHex,
  equalsBytes,
  intToUnpaddedBytes,
} from '@ethereumjs/util'
import {
  appendChunkFile,
  chunkFilesExist,
  loadIndexedChunks,
  lookupCoveringIndexedChunk,
  readChunkAccountMeta,
  resetChunkFiles,
  writeChunkAccountMeta,
} from './ethyStorageChunkFiles.ts'

export type EthyStorageEntry = {
  accountHash: Uint8Array
  storageRoot: Uint8Array
  chunkBlockNumber: bigint
  slotsSlab64B: Uint8Array
  complete: boolean
  proofNodes: Uint8Array[]
}

export type EthyStorageDiskChunk = {
  originSlotHash: Uint8Array
  lastSlotHash: Uint8Array
  hasRight: number
  slotsSlab64B: Uint8Array
  proofNodes: Uint8Array[]
}

type DiskStorageRecord = {
  accountHash: Uint8Array
  storageRoot: Uint8Array
  chunkBlockNumber: bigint
  complete: boolean
  chunks: EthyStorageDiskChunk[]
}

type CachedDiskRecord = {
  mtimeMs: number
  size: number
  record: DiskStorageRecord
}

const DISK_RECORD_VERSION = 1
const MAX_DISK_CACHE = 128
const MAX_READ_INFLIGHT = 8
const MAX_COMPLETE_INDEX_CACHE = 16
const COMPLETE_SHARD_MAGIC = new Uint8Array([0x45, 0x54, 0x59, 0x43])
const COMPLETE_SHARD_FRAME_HEADER_BYTES = 8
const COMPLETE_SHARD_INDEX_RECORD_BYTES = 32 + 8 + 4
/** Fixed 84-byte pointer row into `../storage/shard-XX.bin`: `[32B accountHash][32B storageRoot][8B chunkBlock][8B payloadOffset][4B slotCount]`. */
export const COMPLETE_REF_INDEX_RECORD_BYTES = 32 + 32 + 8 + 8 + 4

type CompleteShardEntry = { offset: number; length: number }
type CompleteShardIndexCache = { idxSize: number; entries: Map<string, CompleteShardEntry> }
type CompleteRefEntry = {
  storageRoot: Uint8Array
  chunkBlockNumber: bigint
  payloadOffset: number
  slotCount: number
}
type CompleteRefIndexCache = { idxSize: number; entries: Map<string, CompleteRefEntry> }

const slotHashAt = (slab: Uint8Array, index: number): Uint8Array => {
  const off = index * 64
  return slab.subarray(off, off + 32)
}

const compareHash = (a: Uint8Array, b: Uint8Array): number => {
  for (let i = 0; i < 32; i++) {
    if (a[i]! < b[i]!) return -1
    if (a[i]! > b[i]!) return 1
  }
  return 0
}

function uint8ToNum(field: unknown): number {
  if (!(field instanceof Uint8Array) || field.length === 0) return 0
  return Number(bytesToBigInt(field))
}

function diskFilePath(storageDir: string, accountHash: Uint8Array): string {
  const hex = bytesToUnprefixedHex(accountHash)
  return path.join(storageDir, hex.slice(0, 2), `${hex}.rlp`)
}

function encodeDiskRecord(rec: DiskStorageRecord): Uint8Array {
  return RLP.encode([
    intToUnpaddedBytes(DISK_RECORD_VERSION),
    rec.accountHash,
    rec.storageRoot,
    bigIntToUnpaddedBytes(rec.chunkBlockNumber),
    intToUnpaddedBytes(rec.complete ? 1 : 0),
    rec.chunks.map((c) => [
      c.originSlotHash,
      c.lastSlotHash,
      intToUnpaddedBytes(c.hasRight !== 0 ? 1 : 0),
      c.slotsSlab64B,
      c.proofNodes,
    ]),
  ] as never)
}

function decodeDiskRecord(raw: Uint8Array): DiskStorageRecord | undefined {
  let decoded: unknown
  try {
    decoded = RLP.decode(raw)
  } catch {
    return undefined
  }
  if (!Array.isArray(decoded) || decoded.length < 6) return undefined
  if (uint8ToNum(decoded[0]) !== DISK_RECORD_VERSION) return undefined
  const accountHash = decoded[1]
  const storageRoot = decoded[2]
  const chunkBlockRaw = decoded[3]
  const complete = uint8ToNum(decoded[4]) !== 0
  const chunksRaw = decoded[5]
  if (
    !(accountHash instanceof Uint8Array) ||
    accountHash.length !== 32 ||
    !(storageRoot instanceof Uint8Array) ||
    storageRoot.length !== 32 ||
    !(chunkBlockRaw instanceof Uint8Array) ||
    !Array.isArray(chunksRaw)
  ) {
    return undefined
  }
  const chunkBlockNumber = chunkBlockRaw.length === 0 ? 0n : bytesToBigInt(chunkBlockRaw)
  const chunks: EthyStorageDiskChunk[] = []
  for (const row of chunksRaw) {
    if (!Array.isArray(row) || row.length < 5) continue
    const originSlotHash = row[0]
    const lastSlotHash = row[1]
    const hasRight = uint8ToNum(row[2]) !== 0 ? 1 : 0
    const slotsSlab64B = row[3]
    const proofNodesRaw = row[4]
    if (
      !(originSlotHash instanceof Uint8Array) ||
      originSlotHash.length !== 32 ||
      !(lastSlotHash instanceof Uint8Array) ||
      lastSlotHash.length !== 32 ||
      !(slotsSlab64B instanceof Uint8Array) ||
      slotsSlab64B.length % 64 !== 0 ||
      !Array.isArray(proofNodesRaw)
    ) {
      continue
    }
    const proofNodes: Uint8Array[] = []
    for (const p of proofNodesRaw) {
      if (p instanceof Uint8Array) proofNodes.push(p)
    }
    chunks.push({ originSlotHash, lastSlotHash, hasRight, slotsSlab64B, proofNodes })
  }
  if (chunks.length === 0) return undefined
  chunks.sort((a, b) => compareHash(a.originSlotHash, b.originSlotHash))
  return { accountHash, storageRoot, chunkBlockNumber, complete, chunks }
}

const ensuredStorageDirs = new Set<string>()
let asyncAtomicSeq = 0

function writeAtomic(filePath: string, data: Uint8Array): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`
  fs.writeFileSync(tmp, data)
  fs.renameSync(tmp, filePath)
}

async function writeAtomicAsync(filePath: string, data: Uint8Array): Promise<void> {
  const dir = path.dirname(filePath)
  if (!ensuredStorageDirs.has(dir)) {
    await fs.promises.mkdir(dir, { recursive: true })
    ensuredStorageDirs.add(dir)
  }
  const tmp = `${filePath}.${process.pid}.${++asyncAtomicSeq}.tmp`
  await fs.promises.writeFile(tmp, data)
  await fs.promises.rename(tmp, filePath)
}

export class EthyStorageStore {
  private readonly _entries = new Map<string, EthyStorageEntry>()
  private readonly _diskCache = new Map<string, CachedDiskRecord>()
  private readonly _diskOrder: string[] = []
  private readonly _completeShardIndex = new Map<string, CompleteShardIndexCache>()
  private readonly _completeShardOrder: string[] = []
  private readonly _completeRefIndex = new Map<string, CompleteRefIndexCache>()
  private readonly _completeRefOrder: string[] = []
  private _storageDir: string | undefined
  private _ety2StorageDir: string | undefined
  private _readInflight = 0

  /** Persist a verified complete small-contract storage slab (`kind = 2` / whole-trie `kind = 1`). */
  static writeDiskComplete(
    storageDir: string,
    opts: {
      accountHash: Uint8Array
      storageRoot: Uint8Array
      chunkBlockNumber: bigint
      slotsSlab64B: Uint8Array
    },
  ): void {
    if (opts.accountHash.length !== 32 || opts.storageRoot.length !== 32) return
    if (opts.slotsSlab64B.length === 0 || opts.slotsSlab64B.length % 64 !== 0) return
    const rowCount = Math.floor(opts.slotsSlab64B.length / 64)
    const originSlotHash = new Uint8Array(slotHashAt(opts.slotsSlab64B, 0))
    const lastSlotHash = new Uint8Array(slotHashAt(opts.slotsSlab64B, rowCount - 1))
    const rec: DiskStorageRecord = {
      accountHash: opts.accountHash,
      storageRoot: opts.storageRoot,
      chunkBlockNumber: opts.chunkBlockNumber,
      complete: true,
      chunks: [
        {
          originSlotHash,
          lastSlotHash,
          hasRight: 0,
          slotsSlab64B: opts.slotsSlab64B,
          proofNodes: [],
        },
      ],
    }
    writeAtomic(diskFilePath(storageDir, opts.accountHash), encodeDiskRecord(rec))
  }

  /** Async non-blocking variant of {@link writeDiskComplete} for bulk SNAP storage ingestion. */
  static async writeDiskCompleteAsync(
    storageDir: string,
    opts: {
      accountHash: Uint8Array
      storageRoot: Uint8Array
      chunkBlockNumber: bigint
      slotsSlab64B: Uint8Array
    },
  ): Promise<void> {
    if (opts.accountHash.length !== 32 || opts.storageRoot.length !== 32) return
    if (opts.slotsSlab64B.length === 0 || opts.slotsSlab64B.length % 64 !== 0) return
    const rowCount = Math.floor(opts.slotsSlab64B.length / 64)
    const originSlotHash = new Uint8Array(slotHashAt(opts.slotsSlab64B, 0))
    const lastSlotHash = new Uint8Array(slotHashAt(opts.slotsSlab64B, rowCount - 1))
    const rec: DiskStorageRecord = {
      accountHash: opts.accountHash,
      storageRoot: opts.storageRoot,
      chunkBlockNumber: opts.chunkBlockNumber,
      complete: true,
      chunks: [
        {
          originSlotHash,
          lastSlotHash,
          hasRight: 0,
          slotsSlab64B: opts.slotsSlab64B,
          proofNodes: [],
        },
      ],
    }
    await writeAtomicAsync(diskFilePath(storageDir, opts.accountHash), encodeDiskRecord(rec))
  }

  /**
   * Append a batch of complete (`kind = 2`) storage tries into 256 sharded append-only files
   * (`<storageDir>/complete-XX.bin` + `<storageDir>/complete-XX.idx`). Eliminates millions of
   * per-account `.rlp` files and collapses per-reply writes to 2 appends per touched shard.
   */
  static async writeDiskCompleteBatchAsync(
    storageDir: string,
    items: ReadonlyArray<{
      accountHash: Uint8Array
      storageRoot: Uint8Array
      chunkBlockNumber: bigint
      slotsSlab64B: Uint8Array
    }>,
    offsetHint?: Map<string, number>,
  ): Promise<void> {
    if (items.length === 0) return
    const byShard = new Map<string, Array<{ accountHash: Uint8Array; encoded: Uint8Array }>>()
    for (const opts of items) {
      if (opts.accountHash.length !== 32 || opts.storageRoot.length !== 32) continue
      if (opts.slotsSlab64B.length === 0 || opts.slotsSlab64B.length % 64 !== 0) continue
      const rowCount = Math.floor(opts.slotsSlab64B.length / 64)
      const originSlotHash = new Uint8Array(slotHashAt(opts.slotsSlab64B, 0))
      const lastSlotHash = new Uint8Array(slotHashAt(opts.slotsSlab64B, rowCount - 1))
      const encoded = encodeDiskRecord({
        accountHash: opts.accountHash,
        storageRoot: opts.storageRoot,
        chunkBlockNumber: opts.chunkBlockNumber,
        complete: true,
        chunks: [
          {
            originSlotHash,
            lastSlotHash,
            hasRight: 0,
            slotsSlab64B: opts.slotsSlab64B,
            proofNodes: [],
          },
        ],
      })
      const shard = opts.accountHash[0]!.toString(16).padStart(2, '0')
      let list = byShard.get(shard)
      if (list === undefined) {
        list = []
        byShard.set(shard, list)
      }
      list.push({ accountHash: opts.accountHash, encoded })
    }
    if (byShard.size === 0) return
    await fs.promises.mkdir(storageDir, { recursive: true })
    for (const [shard, list] of byShard) {
      const binPath = path.join(storageDir, `complete-${shard}.bin`)
      const idxPath = path.join(storageDir, `complete-${shard}.idx`)
      let binOffset = offsetHint?.get(shard)
      if (binOffset === undefined) {
        try {
          binOffset = (await fs.promises.stat(binPath)).size
        } catch {
          binOffset = 0
        }
      }
      let totalBinBytes = 0
      for (const item of list) {
        totalBinBytes += COMPLETE_SHARD_FRAME_HEADER_BYTES + item.encoded.length
      }
      const binBuf = Buffer.allocUnsafe(totalBinBytes)
      const idxBuf = Buffer.allocUnsafe(list.length * COMPLETE_SHARD_INDEX_RECORD_BYTES)
      let bPos = 0
      let iPos = 0
      let curOffset = binOffset
      for (const item of list) {
        binBuf.set(COMPLETE_SHARD_MAGIC, bPos)
        binBuf.writeUInt32BE(item.encoded.length, bPos + 4)
        binBuf.set(item.encoded, bPos + COMPLETE_SHARD_FRAME_HEADER_BYTES)
        const payloadOffset = curOffset + COMPLETE_SHARD_FRAME_HEADER_BYTES
        idxBuf.set(item.accountHash, iPos)
        idxBuf.writeBigUInt64BE(BigInt(payloadOffset), iPos + 32)
        idxBuf.writeUInt32BE(item.encoded.length, iPos + 40)
        bPos += COMPLETE_SHARD_FRAME_HEADER_BYTES + item.encoded.length
        curOffset += COMPLETE_SHARD_FRAME_HEADER_BYTES + item.encoded.length
        iPos += COMPLETE_SHARD_INDEX_RECORD_BYTES
      }
      await fs.promises.appendFile(binPath, binBuf)
      await fs.promises.appendFile(idxPath, idxBuf)
      offsetHint?.set(shard, curOffset)
    }
  }

  /**
   * Append zero-duplication complete (`kind = 2`) pointer rows (`<storageDir>/complete-ref-XX.idx`)
   * referencing sorted 64B-per-slot slabs already persisted in `../storage/shard-XX.bin`.
   */
  static async writeDiskCompleteRefBatchAsync(
    storageDir: string,
    items: ReadonlyArray<{
      accountHash: Uint8Array
      storageRoot: Uint8Array
      chunkBlockNumber: bigint
      shardPayloadOffset: number
      slotCount: number
    }>,
    ensuredDirs?: Set<string>,
  ): Promise<void> {
    if (items.length === 0) return
    const byShard = new Map<
      string,
      Array<{
        accountHash: Uint8Array
        storageRoot: Uint8Array
        chunkBlockNumber: bigint
        shardPayloadOffset: number
        slotCount: number
      }>
    >()
    for (const item of items) {
      if (item.accountHash.length !== 32 || item.storageRoot.length !== 32 || item.slotCount <= 0) {
        continue
      }
      const shard = item.accountHash[0]!.toString(16).padStart(2, '0')
      let list = byShard.get(shard)
      if (list === undefined) {
        list = []
        byShard.set(shard, list)
      }
      list.push(item)
    }
    if (byShard.size === 0) return
    if (ensuredDirs === undefined || !ensuredDirs.has(storageDir)) {
      await fs.promises.mkdir(storageDir, { recursive: true })
      ensuredDirs?.add(storageDir)
    }
    for (const [shard, list] of byShard) {
      const idxPath = path.join(storageDir, `complete-ref-${shard}.idx`)
      const buf = Buffer.allocUnsafe(list.length * COMPLETE_REF_INDEX_RECORD_BYTES)
      let pos = 0
      for (const item of list) {
        buf.set(item.accountHash, pos)
        buf.set(item.storageRoot, pos + 32)
        buf.writeBigUInt64BE(item.chunkBlockNumber, pos + 64)
        buf.writeBigUInt64BE(BigInt(item.shardPayloadOffset), pos + 72)
        buf.writeUInt32BE(item.slotCount, pos + 80)
        pos += COMPLETE_REF_INDEX_RECORD_BYTES
      }
      await fs.promises.appendFile(idxPath, buf)
    }
  }

  /** Persist or merge a verified `kind = 1` proven storage chunk + boundary proofs onto disk. */
  static writeDiskChunk(
    storageDir: string,
    opts: {
      accountHash: Uint8Array
      storageRoot: Uint8Array
      chunkBlockNumber: bigint
      originSlotHash: Uint8Array
      lastSlotHash: Uint8Array
      hasRight: number
      slotsSlab64B: Uint8Array
      proofNodes: Uint8Array[]
    },
  ): void {
    if (
      opts.accountHash.length !== 32 ||
      opts.storageRoot.length !== 32 ||
      opts.originSlotHash.length !== 32 ||
      opts.lastSlotHash.length !== 32 ||
      opts.slotsSlab64B.length % 64 !== 0
    ) {
      return
    }
    const nextChunk: EthyStorageDiskChunk = {
      originSlotHash: opts.originSlotHash,
      lastSlotHash: opts.lastSlotHash,
      hasRight: opts.hasRight !== 0 ? 1 : 0,
      slotsSlab64B: opts.slotsSlab64B,
      proofNodes: opts.proofNodes,
    }
    // Fast O(1) append path when append-only framed chunk files already exist: never read `.chunks.bin`.
    if (chunkFilesExist(storageDir, opts.accountHash)) {
      const priorMeta = readChunkAccountMeta(storageDir, opts.accountHash)
      if (priorMeta === undefined || !equalsBytes(priorMeta.storageRoot, opts.storageRoot)) {
        resetChunkFiles(storageDir, opts.accountHash)
        const { chunkCount } = appendChunkFile(
          storageDir,
          opts.accountHash,
          nextChunk,
          opts.chunkBlockNumber,
        )
        writeChunkAccountMeta(storageDir, opts.accountHash, {
          storageRoot: opts.storageRoot,
          chunkBlockNumber: opts.chunkBlockNumber,
          complete: chunkCount === 1 && nextChunk.hasRight === 0,
        })
        return
      }
      const { chunkCount } = appendChunkFile(
        storageDir,
        opts.accountHash,
        nextChunk,
        opts.chunkBlockNumber,
      )
      writeChunkAccountMeta(storageDir, opts.accountHash, {
        storageRoot: opts.storageRoot,
        chunkBlockNumber:
          priorMeta.chunkBlockNumber > opts.chunkBlockNumber
            ? priorMeta.chunkBlockNumber
            : opts.chunkBlockNumber,
        complete: priorMeta.complete || (chunkCount === 1 && nextChunk.hasRight === 0),
      })
      return
    }

    // One-time migration from legacy monolithic `.rlp` to append-only framed chunk files.
    const targetPath = diskFilePath(storageDir, opts.accountHash)
    let legacy: DiskStorageRecord | undefined
    if (fs.existsSync(targetPath)) {
      try {
        const parsed = decodeDiskRecord(new Uint8Array(fs.readFileSync(targetPath)))
        if (parsed !== undefined && equalsBytes(parsed.storageRoot, opts.storageRoot)) {
          legacy = parsed
        }
      } catch {
        legacy = undefined
      }
    }
    let chunkCount = 0
    if (legacy !== undefined) {
      for (const c of legacy.chunks) {
        if (!equalsBytes(c.originSlotHash, nextChunk.originSlotHash)) {
          chunkCount = appendChunkFile(
            storageDir,
            opts.accountHash,
            c,
            legacy.chunkBlockNumber,
          ).chunkCount
        }
      }
    }
    chunkCount = appendChunkFile(
      storageDir,
      opts.accountHash,
      nextChunk,
      opts.chunkBlockNumber,
    ).chunkCount
    writeChunkAccountMeta(storageDir, opts.accountHash, {
      storageRoot: opts.storageRoot,
      chunkBlockNumber:
        legacy !== undefined && legacy.chunkBlockNumber > opts.chunkBlockNumber
          ? legacy.chunkBlockNumber
          : opts.chunkBlockNumber,
      complete: legacy?.complete === true || (chunkCount === 1 && nextChunk.hasRight === 0),
    })
    if (fs.existsSync(targetPath)) {
      try {
        fs.unlinkSync(targetPath)
      } catch {
        // ignore
      }
    }
  }

  setStorageDir(dir: string | undefined): void {
    if (this._storageDir !== dir) {
      this._storageDir = dir
      this._diskCache.clear()
      this._diskOrder.length = 0
      this._completeShardIndex.clear()
      this._completeShardOrder.length = 0
      this._completeRefIndex.clear()
      this._completeRefOrder.length = 0
    }
  }

  /** Optional explicit override for the sibling `storage/` directory holding `shard-XX.bin` ETY2 files. */
  setEty2StorageDir(dir: string | undefined): void {
    if (this._ety2StorageDir !== dir) {
      this._ety2StorageDir = dir
      this._diskCache.clear()
      this._diskOrder.length = 0
    }
  }

  storageDir(): string | undefined {
    return this._storageDir
  }

  put(entry: EthyStorageEntry): void {
    if (entry.accountHash.length !== 32 || entry.storageRoot.length !== 32) return
    if (entry.slotsSlab64B.byteLength % 64 !== 0) {
      throw new Error('EthyStorageStore.put: slotsSlab64B length must be a multiple of 64 bytes')
    }
    const key = bytesToUnprefixedHex(entry.accountHash)
    const ownedSlab = new Uint8Array(entry.slotsSlab64B.byteLength)
    ownedSlab.set(entry.slotsSlab64B)
    this._entries.set(key, {
      ...entry,
      slotsSlab64B: ownedSlab,
      proofNodes: entry.proofNodes.map((p) => {
        const c = new Uint8Array(p.byteLength)
        c.set(p)
        return c
      }),
    })
  }

  get(accountHash: Uint8Array): EthyStorageEntry | undefined {
    if (accountHash.length !== 32) return undefined
    const mem = this._entries.get(bytesToUnprefixedHex(accountHash))
    if (mem !== undefined) return mem
    const disk = this._readDiskRecord(accountHash)
    if (disk === undefined) return undefined
    const first = disk.chunks[0]!
    return {
      accountHash: disk.accountHash,
      storageRoot: disk.storageRoot,
      chunkBlockNumber: disk.chunkBlockNumber,
      slotsSlab64B: first.slotsSlab64B,
      complete: disk.complete,
      proofNodes: first.proofNodes,
    }
  }

  private _touchDiskCache(key: string): void {
    const idx = this._diskOrder.indexOf(key)
    if (idx >= 0) {
      this._diskOrder.splice(idx, 1)
      this._diskOrder.push(key)
    }
  }

  private _putDiskCache(key: string, row: CachedDiskRecord): void {
    if (this._diskCache.has(key)) {
      this._diskCache.set(key, row)
      this._touchDiskCache(key)
      return
    }
    this._diskCache.set(key, row)
    this._diskOrder.push(key)
    while (this._diskOrder.length > MAX_DISK_CACHE) {
      const evict = this._diskOrder.shift()
      if (evict !== undefined) this._diskCache.delete(evict)
    }
  }

  private _touchCompleteShardIndex(shard: string): void {
    const idx = this._completeShardOrder.indexOf(shard)
    if (idx >= 0) {
      this._completeShardOrder.splice(idx, 1)
      this._completeShardOrder.push(shard)
    }
  }

  private _loadCompleteShardIndex(
    shard: string,
    idxPath: string,
  ): CompleteShardIndexCache | undefined {
    let stat: fs.Stats
    try {
      stat = fs.statSync(idxPath)
    } catch {
      return undefined
    }
    const alignedSize =
      Math.floor(stat.size / COMPLETE_SHARD_INDEX_RECORD_BYTES) * COMPLETE_SHARD_INDEX_RECORD_BYTES
    let cached = this._completeShardIndex.get(shard)
    if (cached !== undefined && cached.idxSize === alignedSize) {
      this._touchCompleteShardIndex(shard)
      return cached
    }
    if (cached === undefined || alignedSize < cached.idxSize) {
      cached = { idxSize: 0, entries: new Map() }
      this._completeShardIndex.set(shard, cached)
      this._completeShardOrder.push(shard)
      while (this._completeShardOrder.length > MAX_COMPLETE_INDEX_CACHE) {
        const evict = this._completeShardOrder.shift()
        if (evict !== undefined) this._completeShardIndex.delete(evict)
      }
    } else {
      this._touchCompleteShardIndex(shard)
    }
    const delta = alignedSize - cached.idxSize
    if (delta > 0) {
      const buf = Buffer.allocUnsafe(delta)
      const fd = fs.openSync(idxPath, 'r')
      try {
        const n = fs.readSync(fd, buf, 0, delta, cached.idxSize)
        const usable =
          Math.floor(n / COMPLETE_SHARD_INDEX_RECORD_BYTES) * COMPLETE_SHARD_INDEX_RECORD_BYTES
        for (let off = 0; off < usable; off += COMPLETE_SHARD_INDEX_RECORD_BYTES) {
          const hex = buf.subarray(off, off + 32).toString('hex')
          const offset = Number(buf.readBigUInt64BE(off + 32))
          const length = buf.readUInt32BE(off + 40)
          cached.entries.set(hex, { offset, length })
        }
        cached.idxSize += usable
      } finally {
        fs.closeSync(fd)
      }
    }
    return cached
  }

  private _touchCompleteRefIndex(shard: string): void {
    const idx = this._completeRefOrder.indexOf(shard)
    if (idx >= 0) {
      this._completeRefOrder.splice(idx, 1)
      this._completeRefOrder.push(shard)
    }
  }

  private _loadCompleteRefIndex(shard: string, idxPath: string): CompleteRefIndexCache | undefined {
    let stat: fs.Stats
    try {
      stat = fs.statSync(idxPath)
    } catch {
      return undefined
    }
    const alignedSize =
      Math.floor(stat.size / COMPLETE_REF_INDEX_RECORD_BYTES) * COMPLETE_REF_INDEX_RECORD_BYTES
    let cached = this._completeRefIndex.get(shard)
    if (cached !== undefined && cached.idxSize === alignedSize) {
      this._touchCompleteRefIndex(shard)
      return cached
    }
    if (cached === undefined || alignedSize < cached.idxSize) {
      cached = { idxSize: 0, entries: new Map() }
      this._completeRefIndex.set(shard, cached)
      this._completeRefOrder.push(shard)
      while (this._completeRefOrder.length > MAX_COMPLETE_INDEX_CACHE) {
        const evict = this._completeRefOrder.shift()
        if (evict !== undefined) this._completeRefIndex.delete(evict)
      }
    } else {
      this._touchCompleteRefIndex(shard)
    }
    const delta = alignedSize - cached.idxSize
    if (delta > 0) {
      const buf = Buffer.allocUnsafe(delta)
      const fd = fs.openSync(idxPath, 'r')
      try {
        const n = fs.readSync(fd, buf, 0, delta, cached.idxSize)
        const usable =
          Math.floor(n / COMPLETE_REF_INDEX_RECORD_BYTES) * COMPLETE_REF_INDEX_RECORD_BYTES
        for (let off = 0; off < usable; off += COMPLETE_REF_INDEX_RECORD_BYTES) {
          const hex = buf.subarray(off, off + 32).toString('hex')
          const storageRoot = new Uint8Array(buf.subarray(off + 32, off + 64))
          const chunkBlockNumber = buf.readBigUInt64BE(off + 64)
          const payloadOffset = Number(buf.readBigUInt64BE(off + 72))
          const slotCount = buf.readUInt32BE(off + 80)
          cached.entries.set(hex, { storageRoot, chunkBlockNumber, payloadOffset, slotCount })
        }
        cached.idxSize += usable
      } finally {
        fs.closeSync(fd)
      }
    }
    return cached
  }

  private _readDiskRecord(accountHash: Uint8Array): DiskStorageRecord | undefined {
    if (this._storageDir === undefined) return undefined
    if (this._readInflight >= MAX_READ_INFLIGHT) return undefined
    const key = bytesToUnprefixedHex(accountHash)
    const shard = key.slice(0, 2)
    const filePath = diskFilePath(this._storageDir, accountHash)
    this._readInflight++
    try {
      if (chunkFilesExist(this._storageDir, accountHash)) {
        const indexed = loadIndexedChunks(this._storageDir, accountHash)
        if (indexed !== undefined && indexed.length > 0) {
          const fromMeta = readChunkAccountMeta(this._storageDir, accountHash)
          let storageRoot = fromMeta?.storageRoot ?? new Uint8Array(32)
          let chunkBlockNumber = fromMeta?.chunkBlockNumber ?? 0n
          let complete = fromMeta?.complete ?? indexed.every((c) => c.hasRight === 0)
          if (fromMeta === undefined && fs.existsSync(filePath)) {
            const legacy = decodeDiskRecord(new Uint8Array(fs.readFileSync(filePath)))
            if (legacy !== undefined) {
              storageRoot = legacy.storageRoot
              chunkBlockNumber = legacy.chunkBlockNumber
              complete = legacy.complete
            }
          }
          const rec: DiskStorageRecord = {
            accountHash,
            storageRoot,
            chunkBlockNumber,
            complete,
            chunks: indexed,
          }
          this._putDiskCache(key, { mtimeMs: 0, size: 0, record: rec })
          return rec
        }
      }
      const refIdxPath = path.join(this._storageDir, `complete-ref-${shard}.idx`)
      const refIdx = this._loadCompleteRefIndex(shard, refIdxPath)
      const refEntry = refIdx?.entries.get(key)
      if (refEntry !== undefined && refEntry.slotCount > 0) {
        const ety2Dir = this._ety2StorageDir ?? path.join(path.dirname(this._storageDir), 'storage')
        const ety2BinPath = path.join(ety2Dir, `shard-${shard}.bin`)
        const byteLen = refEntry.slotCount * 64
        const fd = fs.openSync(ety2BinPath, 'r')
        const buf = Buffer.allocUnsafe(byteLen)
        try {
          const n = fs.readSync(fd, buf, 0, byteLen, refEntry.payloadOffset)
          if (n === byteLen) {
            const slab = new Uint8Array(buf)
            const rec: DiskStorageRecord = {
              accountHash,
              storageRoot: refEntry.storageRoot,
              chunkBlockNumber: refEntry.chunkBlockNumber,
              complete: true,
              chunks: [
                {
                  originSlotHash: new Uint8Array(slotHashAt(slab, 0)),
                  lastSlotHash: new Uint8Array(slotHashAt(slab, refEntry.slotCount - 1)),
                  hasRight: 0,
                  slotsSlab64B: slab,
                  proofNodes: [],
                },
              ],
            }
            this._putDiskCache(key, {
              mtimeMs: refEntry.payloadOffset,
              size: byteLen,
              record: rec,
            })
            return rec
          }
        } finally {
          fs.closeSync(fd)
        }
      }
      const completeIdxPath = path.join(this._storageDir, `complete-${shard}.idx`)
      const completeIdx = this._loadCompleteShardIndex(shard, completeIdxPath)
      const completeEntry = completeIdx?.entries.get(key)
      if (completeEntry !== undefined) {
        const binPath = path.join(this._storageDir, `complete-${shard}.bin`)
        const fd = fs.openSync(binPath, 'r')
        const buf = Buffer.allocUnsafe(completeEntry.length)
        try {
          const n = fs.readSync(fd, buf, 0, completeEntry.length, completeEntry.offset)
          if (n === completeEntry.length) {
            const parsed = decodeDiskRecord(new Uint8Array(buf))
            if (parsed !== undefined) {
              this._putDiskCache(key, {
                mtimeMs: completeEntry.offset,
                size: completeEntry.length,
                record: parsed,
              })
              return parsed
            }
          }
        } finally {
          fs.closeSync(fd)
        }
      }
      if (!fs.existsSync(filePath)) return undefined
      const stat = fs.statSync(filePath)
      const cached = this._diskCache.get(key)
      if (cached !== undefined && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
        this._touchDiskCache(key)
        return cached.record
      }
      const parsed = decodeDiskRecord(new Uint8Array(fs.readFileSync(filePath)))
      if (parsed === undefined) return undefined
      this._putDiskCache(key, { mtimeMs: stat.mtimeMs, size: stat.size, record: parsed })
      return parsed
    } catch {
      return undefined
    } finally {
      this._readInflight--
    }
  }

  sliceKind1(
    accountHash: Uint8Array,
    storageRoot: Uint8Array,
    originSlotHash: Uint8Array,
    maxBytes: number,
  ):
    | {
        storageRoot: Uint8Array
        chunkBlockNumber: bigint
        originSlotHash: Uint8Array
        lastSlotHash: Uint8Array
        hasRight: number
        slotsSlab64B: Uint8Array
        proofNodes: Uint8Array[]
      }
    | undefined {
    if (accountHash.length !== 32 || storageRoot.length !== 32 || originSlotHash.length !== 32) {
      return undefined
    }
    const mem = this._entries.get(bytesToUnprefixedHex(accountHash))
    if (mem !== undefined) {
      return this._sliceInMemoryEntry(mem, storageRoot, originSlotHash, maxBytes)
    }
    // O(log C) binary search + single-frame positioned read for framed chunk files (WP-18).
    if (this._storageDir !== undefined && chunkFilesExist(this._storageDir, accountHash)) {
      if (this._readInflight >= MAX_READ_INFLIGHT) return undefined
      this._readInflight++
      try {
        const meta = readChunkAccountMeta(this._storageDir, accountHash)
        if (meta === undefined || !equalsBytes(meta.storageRoot, storageRoot)) return undefined
        const hit = lookupCoveringIndexedChunk(this._storageDir, accountHash, originSlotHash)
        if (hit === undefined) return undefined
        const { chunk: picked, chunkCount } = hit
        if (meta.complete && chunkCount === 1 && picked.proofNodes.length === 0) {
          return this._sliceInMemoryEntry(
            {
              accountHash,
              storageRoot: meta.storageRoot,
              chunkBlockNumber: meta.chunkBlockNumber,
              slotsSlab64B: picked.slotsSlab64B,
              complete: true,
              proofNodes: [],
            },
            storageRoot,
            originSlotHash,
            maxBytes,
          )
        }
        if (picked.slotsSlab64B.length > maxBytes) return undefined
        return {
          storageRoot: meta.storageRoot,
          chunkBlockNumber: meta.chunkBlockNumber,
          originSlotHash: picked.originSlotHash,
          lastSlotHash: picked.lastSlotHash,
          hasRight: picked.hasRight,
          slotsSlab64B: new Uint8Array(picked.slotsSlab64B),
          proofNodes: picked.proofNodes,
        }
      } catch {
        return undefined
      } finally {
        this._readInflight--
      }
    }
    const disk = this._readDiskRecord(accountHash)
    if (disk === undefined || !equalsBytes(disk.storageRoot, storageRoot)) return undefined
    if (disk.complete && disk.chunks.length === 1 && disk.chunks[0]!.proofNodes.length === 0) {
      const only = disk.chunks[0]!
      return this._sliceInMemoryEntry(
        {
          accountHash: disk.accountHash,
          storageRoot: disk.storageRoot,
          chunkBlockNumber: disk.chunkBlockNumber,
          slotsSlab64B: only.slotsSlab64B,
          complete: true,
          proofNodes: [],
        },
        storageRoot,
        originSlotHash,
        maxBytes,
      )
    }
    const picked = pickCoveringDiskChunk(disk.chunks, originSlotHash)
    if (picked === undefined) return undefined
    if (picked.slotsSlab64B.length > maxBytes) return undefined
    return {
      storageRoot: disk.storageRoot,
      chunkBlockNumber: disk.chunkBlockNumber,
      originSlotHash: picked.originSlotHash,
      lastSlotHash: picked.lastSlotHash,
      hasRight: picked.hasRight,
      slotsSlab64B: new Uint8Array(picked.slotsSlab64B),
      proofNodes: picked.proofNodes,
    }
  }

  private _sliceInMemoryEntry(
    rec: EthyStorageEntry,
    storageRoot: Uint8Array,
    originSlotHash: Uint8Array,
    maxBytes: number,
  ) {
    if (!equalsBytes(rec.storageRoot, storageRoot)) return undefined
    const rowCount = Math.floor(rec.slotsSlab64B.length / 64)
    if (rowCount === 0) return undefined

    const firstSlot = slotHashAt(rec.slotsSlab64B, 0)
    const lastSlot = slotHashAt(rec.slotsSlab64B, rowCount - 1)
    const target = originSlotHash
    const zeroTarget = target.every((b) => b === 0)

    let startIdx = 0
    if (!zeroTarget) {
      if (compareHash(target, firstSlot) < 0) {
        startIdx = 0
      } else if (compareHash(target, lastSlot) > 0) {
        if (!rec.complete) return undefined
        startIdx = rowCount - 1
      } else {
        let found = false
        for (let i = 0; i < rowCount; i++) {
          const h = slotHashAt(rec.slotsSlab64B, i)
          const cmp = compareHash(h, target)
          if (cmp >= 0) {
            // Exact match starts at `i`; gap between `i - 1` and `i` includes `i - 1` so the
            // returned `[originSlotHash .. lastSlotHash]` range covers `target` for exclusion proofs.
            startIdx = cmp === 0 ? i : Math.max(0, i - 1)
            found = true
            break
          }
        }
        if (!found) return undefined
      }
    }

    let endIdx = startIdx
    let bytes = 0
    while (endIdx < rowCount) {
      if (bytes + 64 > maxBytes) break
      bytes += 64
      endIdx++
    }
    if (endIdx <= startIdx) return undefined

    const slice = rec.slotsSlab64B.subarray(startIdx * 64, endIdx * 64)
    const lastSlotHash = slotHashAt(slice, Math.floor(slice.length / 64) - 1)
    const hasRight = !rec.complete || endIdx < rowCount ? 1 : 0
    const isCompleteWholeTrie = rec.complete && startIdx === 0 && endIdx === rowCount
    const proofNodes = isCompleteWholeTrie ? [] : rec.proofNodes

    return {
      storageRoot: rec.storageRoot,
      chunkBlockNumber: rec.chunkBlockNumber,
      originSlotHash: slotHashAt(slice, 0),
      lastSlotHash,
      hasRight,
      slotsSlab64B: new Uint8Array(slice),
      proofNodes,
    }
  }

  entriesKind2(
    pairs: Array<{ accountHash: Uint8Array; storageRoot: Uint8Array }>,
    maxBytes: number,
  ): Array<{ accountHash: Uint8Array; storageRoot: Uint8Array; slotsSlab64B: Uint8Array }> {
    const out: Array<{
      accountHash: Uint8Array
      storageRoot: Uint8Array
      slotsSlab64B: Uint8Array
    }> = []
    let bytes = 0
    for (const p of pairs.slice(0, 64)) {
      const mem = this._entries.get(bytesToUnprefixedHex(p.accountHash))
      if (mem !== undefined) {
        if (!mem.complete) continue
        if (!equalsBytes(mem.storageRoot, p.storageRoot)) continue
        if (bytes + mem.slotsSlab64B.length > maxBytes) continue
        out.push({
          accountHash: p.accountHash,
          storageRoot: p.storageRoot,
          slotsSlab64B: mem.slotsSlab64B,
        })
        bytes += mem.slotsSlab64B.length
        continue
      }
      const disk = this._readDiskRecord(p.accountHash)
      if (disk === undefined || !disk.complete || disk.chunks.length === 0) continue
      if (!equalsBytes(disk.storageRoot, p.storageRoot)) continue
      const slab = disk.chunks[0]!.slotsSlab64B
      if (bytes + slab.length > maxBytes) continue
      out.push({
        accountHash: p.accountHash,
        storageRoot: p.storageRoot,
        slotsSlab64B: slab,
      })
      bytes += slab.length
    }
    return out
  }
}

function pickCoveringDiskChunk(
  chunks: readonly EthyStorageDiskChunk[],
  target: Uint8Array,
): EthyStorageDiskChunk | undefined {
  if (chunks.length === 0) return undefined
  if (target.every((b) => b === 0)) return chunks[0]
  // 1. Exact origin match or interior `[origin .. last]` covering chunk.
  for (const c of chunks) {
    if (compareHash(target, c.originSlotHash) >= 0 && compareHash(target, c.lastSlotHash) <= 0) {
      return c
    }
  }
  // 2. Target before first chunk's origin → return first chunk (left boundary).
  if (compareHash(target, chunks[0]!.originSlotHash) < 0) {
    return chunks[0]
  }
  // 3. Target past last chunk's `lastSlotHash` when `hasRight === 0` (proven right tail).
  const lastChunk = chunks[chunks.length - 1]!
  if (compareHash(target, lastChunk.lastSlotHash) > 0 && lastChunk.hasRight === 0) {
    return lastChunk
  }
  // 4. Target falls in the gap between `chunks[i].lastSlotHash` and `chunks[i + 1].originSlotHash`
  //    (e.g. a sequential crawl passing `incrementKey32(prev.last)`): return `chunks[i + 1]`.
  for (let i = 0; i < chunks.length; i++) {
    if (compareHash(chunks[i]!.originSlotHash, target) >= 0) {
      return chunks[i]
    }
  }
  return undefined
}
