import * as fs from 'node:fs'
import * as path from 'node:path'

import { bytesToUnprefixedHex, compareBytes, equalsBytes } from '@ethereumjs/util'

/** Framed storage shard batch v2 (WP-18) — fixed 64-byte slot rows (left-padded 32B values). */
export const STORAGE_BATCH_MAGIC_V2 = new Uint8Array([0x45, 0x54, 0x59, 0x32])

export const STORAGE_ETY2_ROW_BYTES = 64
export const STORAGE_ETY2_HEADER_BYTES = 8 + 32
export const STORAGE_ETY2_INDEX_RECORD_BYTES = 32 + 32 + 32 + 8 + 4
const BINARY_SEARCH_WINDOW_ROWS = 64

export type StorageEty2Extent = {
  firstSlot: Uint8Array
  lastSlot: Uint8Array
  offset: number
  slotCount: number
}

export type StorageEty2ShardIndex = {
  fileSize: number
  byAccount: Map<string, StorageEty2Extent[]>
}

function compareHash32(a: Uint8Array, b: Uint8Array): number {
  return compareBytes(a, b)
}

export function storageShardIndexPath(binPath: string): string {
  if (binPath.endsWith('.bin')) return `${binPath.slice(0, -4)}.idx`
  return `${binPath}.idx`
}

export function isEty2StorageShard(buf: Uint8Array): boolean {
  return buf.length >= 4 && equalsBytes(buf.subarray(0, 4), STORAGE_BATCH_MAGIC_V2)
}

function decodePaddedSlotValue(raw32: Uint8Array): Uint8Array {
  let start = 0
  while (start < raw32.length && raw32[start] === 0) start++
  return new Uint8Array(raw32.subarray(start))
}

export function encodeEty2Batch(
  accountHash: Uint8Array,
  slots: Array<{ slotHash: Uint8Array; value: Uint8Array }>,
): Uint8Array {
  const sorted = [...slots].sort((a, b) => compareHash32(a.slotHash, b.slotHash))
  const batch = new Uint8Array(STORAGE_ETY2_HEADER_BYTES + sorted.length * STORAGE_ETY2_ROW_BYTES)
  batch.set(STORAGE_BATCH_MAGIC_V2, 0)
  new DataView(batch.buffer, batch.byteOffset + 4, 4).setUint32(0, sorted.length, false)
  batch.set(accountHash, 8)
  let off = STORAGE_ETY2_HEADER_BYTES
  for (const { slotHash, value } of sorted) {
    batch.set(slotHash, off)
    // Left-pad big-endian storage slot value into 32 bytes so trailing zero bytes
    // (e.g. `1e18 = 0x0de0b6b3a7640000`) are preserved losslessly.
    const val = value.length > 32 ? value.subarray(value.length - 32) : value
    batch.set(val, off + 32 + (32 - val.length))
    off += STORAGE_ETY2_ROW_BYTES
  }
  return batch
}

/**
 * Encode an ETY2 shard batch directly from a pre-sorted 64-byte `(slotHash32, value32)` slab
 * (zero sorting, zero per-slot copies).
 */
export function encodeEty2BatchFromSortedSlab(
  accountHash: Uint8Array,
  sortedSlab64B: Uint8Array,
): Uint8Array {
  const slotCount = Math.floor(sortedSlab64B.byteLength / STORAGE_ETY2_ROW_BYTES)
  const payloadBytes = slotCount * STORAGE_ETY2_ROW_BYTES
  const batch = new Uint8Array(STORAGE_ETY2_HEADER_BYTES + payloadBytes)
  batch.set(STORAGE_BATCH_MAGIC_V2, 0)
  new DataView(batch.buffer, batch.byteOffset + 4, 4).setUint32(0, slotCount, false)
  batch.set(accountHash, 8)
  batch.set(
    payloadBytes === sortedSlab64B.byteLength
      ? sortedSlab64B
      : sortedSlab64B.subarray(0, payloadBytes),
    STORAGE_ETY2_HEADER_BYTES,
  )
  return batch
}

export function extentFromBatch(batch: Uint8Array, offset: number): StorageEty2Extent | undefined {
  if (!isEty2StorageShard(batch)) return undefined
  const slotCount = new DataView(batch.buffer, batch.byteOffset + 4, 4).getUint32(0, false)
  if (slotCount === 0) return undefined
  const rowOff = STORAGE_ETY2_HEADER_BYTES
  const firstSlot = batch.subarray(rowOff, rowOff + 32)
  const lastSlot = batch.subarray(
    rowOff + (slotCount - 1) * STORAGE_ETY2_ROW_BYTES,
    rowOff + (slotCount - 1) * STORAGE_ETY2_ROW_BYTES + 32,
  )
  return {
    firstSlot: new Uint8Array(firstSlot),
    lastSlot: new Uint8Array(lastSlot),
    offset,
    slotCount,
  }
}

export function encodeEty2IndexRow(accountHash: Uint8Array, extent: StorageEty2Extent): Buffer {
  const row = Buffer.allocUnsafe(STORAGE_ETY2_INDEX_RECORD_BYTES)
  row.set(accountHash, 0)
  row.set(extent.firstSlot, 32)
  row.set(extent.lastSlot, 64)
  row.writeBigUInt64BE(BigInt(extent.offset), 96)
  row.writeUInt32BE(extent.slotCount, 104)
  return row
}

export function appendEty2IndexRow(
  idxPath: string,
  accountHash: Uint8Array,
  extent: StorageEty2Extent,
): void {
  fs.mkdirSync(path.dirname(idxPath), { recursive: true })
  fs.appendFileSync(idxPath, encodeEty2IndexRow(accountHash, extent))
}

export async function appendEty2IndexRowsAsync(idxPath: string, rows: Buffer): Promise<void> {
  if (rows.length === 0) return
  await fs.promises.mkdir(path.dirname(idxPath), { recursive: true })
  await fs.promises.appendFile(idxPath, rows)
}

/** Stream account hashes from an `.idx` file into a caller callback without retaining extent Maps in RAM. */
export async function readEty2IndexAccountHashesAsync(
  idxPath: string,
  onAccountHashHex: (hex: string) => void,
  maybeYield: () => Promise<void>,
): Promise<void> {
  await readEty2IndexAccountHashBytesAsync(
    idxPath,
    (buf, off) => onAccountHashHex(buf.subarray(off, off + 32).toString('hex')),
    maybeYield,
  )
}

/** Stream raw 32-byte account hash slices from an `.idx` file without per-record hex allocation. */
export async function readEty2IndexAccountHashBytesAsync(
  idxPath: string,
  onAccountHashBytes: (buf: Buffer, offset: number) => void,
  maybeYield: () => Promise<void>,
): Promise<void> {
  let fh: fs.promises.FileHandle | undefined
  try {
    fh = await fs.promises.open(idxPath, 'r')
    const chunkRecords = 1024
    const chunkBuf = Buffer.allocUnsafe(chunkRecords * STORAGE_ETY2_INDEX_RECORD_BYTES)
    let filePos = 0
    while (true) {
      const { bytesRead } = await fh.read(chunkBuf, 0, chunkBuf.length, filePos)
      const usable =
        Math.floor(bytesRead / STORAGE_ETY2_INDEX_RECORD_BYTES) * STORAGE_ETY2_INDEX_RECORD_BYTES
      if (usable <= 0) break
      for (let off = 0; off < usable; off += STORAGE_ETY2_INDEX_RECORD_BYTES) {
        onAccountHashBytes(chunkBuf, off)
      }
      filePos += usable
      await maybeYield()
      if (bytesRead < chunkBuf.length) break
    }
  } catch {
    // ignore missing or truncated idx
  } finally {
    await fh?.close()
  }
}

/**
 * One-time bounded-I/O index build for ETY2 shards missing `.idx`.
 * Reads only the 40-byte batch header plus the 32-byte first and last slot hashes per batch.
 */
export function buildEty2IndexFromBin(binPath: string): void {
  if (!fs.existsSync(binPath)) return
  const idxPath = storageShardIndexPath(binPath)
  const stat = fs.statSync(binPath)
  const fd = fs.openSync(binPath, 'r')
  const rows: Buffer[] = []
  const head = Buffer.alloc(STORAGE_ETY2_HEADER_BYTES)
  const slotBuf = Buffer.alloc(32)
  let offset = 0
  try {
    while (offset + STORAGE_ETY2_HEADER_BYTES <= stat.size) {
      if (fs.readSync(fd, head, 0, STORAGE_ETY2_HEADER_BYTES, offset) < STORAGE_ETY2_HEADER_BYTES) {
        break
      }
      if (!equalsBytes(new Uint8Array(head.subarray(0, 4)), STORAGE_BATCH_MAGIC_V2)) break
      const slotCount = head.readUInt32BE(4)
      const accountHash = head.subarray(8, 40)
      const frameLen = STORAGE_ETY2_HEADER_BYTES + slotCount * STORAGE_ETY2_ROW_BYTES
      if (slotCount === 0 || frameLen <= 0 || offset + frameLen > stat.size) break
      const firstOff = offset + STORAGE_ETY2_HEADER_BYTES
      const lastOff = firstOff + (slotCount - 1) * STORAGE_ETY2_ROW_BYTES
      if (fs.readSync(fd, slotBuf, 0, 32, firstOff) < 32) break
      const firstSlot = new Uint8Array(slotBuf)
      if (fs.readSync(fd, slotBuf, 0, 32, lastOff) < 32) break
      const lastSlot = new Uint8Array(slotBuf)
      const row = Buffer.alloc(STORAGE_ETY2_INDEX_RECORD_BYTES)
      row.set(accountHash, 0)
      row.set(firstSlot, 32)
      row.set(lastSlot, 64)
      row.writeBigUInt64BE(BigInt(offset), 96)
      row.writeUInt32BE(slotCount, 104)
      rows.push(row)
      offset += frameLen
    }
  } finally {
    fs.closeSync(fd)
  }
  fs.mkdirSync(path.dirname(idxPath), { recursive: true })
  const tmp = `${idxPath}.${process.pid}.tmp`
  fs.writeFileSync(tmp, rows.length > 0 ? Buffer.concat(rows) : Buffer.alloc(0))
  fs.renameSync(tmp, idxPath)
}

export function ensureEty2ShardIndex(binPath: string): StorageEty2ShardIndex | undefined {
  if (!fs.existsSync(binPath)) return undefined
  const magic = Buffer.alloc(4)
  const fd = fs.openSync(binPath, 'r')
  try {
    if (fs.readSync(fd, magic, 0, 4, 0) < 4) return undefined
  } finally {
    fs.closeSync(fd)
  }
  if (!isEty2StorageShard(magic)) return undefined
  const idxPath = storageShardIndexPath(binPath)
  const stat = fs.statSync(binPath)
  if (!fs.existsSync(idxPath)) buildEty2IndexFromBin(binPath)
  return readEty2ShardIndex(idxPath, stat.size)
}

export function readEty2ShardIndex(
  idxPath: string,
  fileSize: number,
): StorageEty2ShardIndex | undefined {
  if (!fs.existsSync(idxPath)) return undefined
  const raw = fs.readFileSync(idxPath)
  const byAccount = new Map<string, StorageEty2Extent[]>()
  let off = 0
  while (off + STORAGE_ETY2_INDEX_RECORD_BYTES <= raw.length) {
    const accountHash = new Uint8Array(raw.subarray(off, off + 32))
    const hex = bytesToUnprefixedHex(accountHash).toLowerCase()
    const extent: StorageEty2Extent = {
      firstSlot: new Uint8Array(raw.subarray(off + 32, off + 64)),
      lastSlot: new Uint8Array(raw.subarray(off + 64, off + 96)),
      offset: Number(raw.readBigUInt64BE(off + 96)),
      slotCount: raw.readUInt32BE(off + 104),
    }
    off += STORAGE_ETY2_INDEX_RECORD_BYTES
    let list = byAccount.get(hex)
    if (list === undefined) {
      list = []
      byAccount.set(hex, list)
    }
    list.push(extent)
  }
  return { fileSize, byAccount }
}

function binarySearchSlotWindow(
  window: Buffer,
  rowCount: number,
  slotHash: Uint8Array,
): Uint8Array | undefined {
  let lo = 0
  let hi = rowCount - 1
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1
    const off = mid * STORAGE_ETY2_ROW_BYTES
    const cmp = compareHash32(new Uint8Array(window.subarray(off, off + 32)), slotHash)
    if (cmp === 0) {
      return decodePaddedSlotValue(
        new Uint8Array(window.subarray(off + 32, off + STORAGE_ETY2_ROW_BYTES)),
      )
    }
    if (cmp < 0) lo = mid + 1
    else hi = mid - 1
  }
  return undefined
}

/**
 * Bounded `< 64 KiB` positioned binary-search lookup inside an ETY2 batch extent (sync).
 * Narrows large batches with 64-byte row probes until `<= 64` rows remain, then reads
 * at most one `4 KiB` window — never loads an entire multi-MB batch or shard.
 */
export function lookupEty2SlotSync(
  binPath: string,
  index: StorageEty2ShardIndex,
  accountHash: Uint8Array,
  slotHash: Uint8Array,
): Uint8Array | undefined {
  const accountHex = bytesToUnprefixedHex(accountHash).toLowerCase()
  const extents = index.byAccount.get(accountHex)
  if (extents === undefined || extents.length === 0) return undefined
  const fd = fs.openSync(binPath, 'r')
  const probeRow = Buffer.alloc(STORAGE_ETY2_ROW_BYTES)
  const windowBuf = Buffer.alloc(BINARY_SEARCH_WINDOW_ROWS * STORAGE_ETY2_ROW_BYTES)
  try {
    for (let ei = extents.length - 1; ei >= 0; ei--) {
      const extent = extents[ei]!
      if (extent.slotCount === 0) continue
      if (compareHash32(slotHash, extent.firstSlot) < 0) continue
      if (compareHash32(slotHash, extent.lastSlot) > 0) continue
      const rowsBase = extent.offset + STORAGE_ETY2_HEADER_BYTES
      let lo = 0
      let hi = extent.slotCount - 1
      while (hi - lo + 1 > BINARY_SEARCH_WINDOW_ROWS) {
        const mid = (lo + hi) >>> 1
        const pos = rowsBase + mid * STORAGE_ETY2_ROW_BYTES
        if (fs.readSync(fd, probeRow, 0, STORAGE_ETY2_ROW_BYTES, pos) < STORAGE_ETY2_ROW_BYTES) {
          lo = hi + 1
          break
        }
        const cmp = compareHash32(new Uint8Array(probeRow.subarray(0, 32)), slotHash)
        if (cmp === 0) {
          return decodePaddedSlotValue(
            new Uint8Array(probeRow.subarray(32, STORAGE_ETY2_ROW_BYTES)),
          )
        }
        if (cmp < 0) lo = mid + 1
        else hi = mid - 1
      }
      if (lo > hi) continue
      const count = hi - lo + 1
      const byteLen = count * STORAGE_ETY2_ROW_BYTES
      const pos = rowsBase + lo * STORAGE_ETY2_ROW_BYTES
      if (fs.readSync(fd, windowBuf, 0, byteLen, pos) < byteLen) continue
      const hit = binarySearchSlotWindow(windowBuf, count, slotHash)
      if (hit !== undefined) return hit
    }
  } finally {
    fs.closeSync(fd)
  }
  return undefined
}

/**
 * Bounded `< 64 KiB` positioned binary-search lookup inside an ETY2 batch extent (async).
 */
export async function lookupEty2SlotAsync(
  binPath: string,
  index: StorageEty2ShardIndex,
  accountHash: Uint8Array,
  slotHash: Uint8Array,
): Promise<Uint8Array | undefined> {
  const accountHex = bytesToUnprefixedHex(accountHash).toLowerCase()
  const extents = index.byAccount.get(accountHex)
  if (extents === undefined || extents.length === 0) return undefined
  const fh = await fs.promises.open(binPath, 'r')
  const probeRow = Buffer.alloc(STORAGE_ETY2_ROW_BYTES)
  const windowBuf = Buffer.alloc(BINARY_SEARCH_WINDOW_ROWS * STORAGE_ETY2_ROW_BYTES)
  try {
    for (let ei = extents.length - 1; ei >= 0; ei--) {
      const extent = extents[ei]!
      if (extent.slotCount === 0) continue
      if (compareHash32(slotHash, extent.firstSlot) < 0) continue
      if (compareHash32(slotHash, extent.lastSlot) > 0) continue
      const rowsBase = extent.offset + STORAGE_ETY2_HEADER_BYTES
      let lo = 0
      let hi = extent.slotCount - 1
      while (hi - lo + 1 > BINARY_SEARCH_WINDOW_ROWS) {
        const mid = (lo + hi) >>> 1
        const pos = rowsBase + mid * STORAGE_ETY2_ROW_BYTES
        const res = await fh.read(probeRow, 0, STORAGE_ETY2_ROW_BYTES, pos)
        if (res.bytesRead < STORAGE_ETY2_ROW_BYTES) {
          lo = hi + 1
          break
        }
        const cmp = compareHash32(new Uint8Array(probeRow.subarray(0, 32)), slotHash)
        if (cmp === 0) {
          return decodePaddedSlotValue(
            new Uint8Array(probeRow.subarray(32, STORAGE_ETY2_ROW_BYTES)),
          )
        }
        if (cmp < 0) lo = mid + 1
        else hi = mid - 1
      }
      if (lo > hi) continue
      const count = hi - lo + 1
      const byteLen = count * STORAGE_ETY2_ROW_BYTES
      const pos = rowsBase + lo * STORAGE_ETY2_ROW_BYTES
      const res = await fh.read(windowBuf, 0, byteLen, pos)
      if (res.bytesRead < byteLen) continue
      const hit = binarySearchSlotWindow(windowBuf, count, slotHash)
      if (hit !== undefined) return hit
    }
  } finally {
    await fh.close()
  }
  return undefined
}
