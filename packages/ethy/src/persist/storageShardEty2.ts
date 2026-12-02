import * as fs from 'node:fs'
import * as path from 'node:path'

import { bytesToUnprefixedHex, compareBytes, equalsBytes } from '@ethereumjs/util'

/** Framed storage shard batch v2 (WP-18) — fixed 64-byte slot rows. */
export const STORAGE_BATCH_MAGIC_V2 = new Uint8Array([0x45, 0x54, 0x59, 0x32])

export const STORAGE_ETY2_ROW_BYTES = 64
export const STORAGE_ETY2_INDEX_RECORD_BYTES = 32 + 32 + 32 + 8 + 4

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

export function encodeEty2Batch(
  accountHash: Uint8Array,
  slots: Array<{ slotHash: Uint8Array; value: Uint8Array }>,
): Uint8Array {
  const sorted = [...slots].sort((a, b) => compareHash32(a.slotHash, b.slotHash))
  const batch = new Uint8Array(8 + 32 + sorted.length * STORAGE_ETY2_ROW_BYTES)
  batch.set(STORAGE_BATCH_MAGIC_V2, 0)
  new DataView(batch.buffer, batch.byteOffset + 4, 4).setUint32(0, sorted.length, false)
  batch.set(accountHash, 8)
  let off = 8 + 32
  for (const { slotHash, value } of sorted) {
    batch.set(slotHash, off)
    const padded = new Uint8Array(32)
    padded.set(value.subarray(0, Math.min(32, value.length)))
    batch.set(padded, off + 32)
    off += STORAGE_ETY2_ROW_BYTES
  }
  return batch
}

export function extentFromBatch(batch: Uint8Array, offset: number): StorageEty2Extent | undefined {
  if (!isEty2StorageShard(batch)) return undefined
  const slotCount = new DataView(batch.buffer, batch.byteOffset + 4, 4).getUint32(0, false)
  if (slotCount === 0) return undefined
  const rowOff = 8 + 32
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

export function appendEty2IndexRow(
  idxPath: string,
  accountHash: Uint8Array,
  extent: StorageEty2Extent,
): void {
  fs.mkdirSync(path.dirname(idxPath), { recursive: true })
  const row = Buffer.alloc(STORAGE_ETY2_INDEX_RECORD_BYTES)
  row.set(accountHash, 0)
  row.set(extent.firstSlot, 32)
  row.set(extent.lastSlot, 64)
  row.writeBigUInt64BE(BigInt(extent.offset), 96)
  row.writeUInt32BE(extent.slotCount, 104)
  fs.appendFileSync(idxPath, row)
}

/** One-time streamed index build (64 KiB read windows) for ETY2 shards missing `.idx`. */
export function buildEty2IndexFromBin(binPath: string): void {
  if (!fs.existsSync(binPath)) return
  const idxPath = storageShardIndexPath(binPath)
  const stat = fs.statSync(binPath)
  const fd = fs.openSync(binPath, 'r')
  const rows: Buffer[] = []
  const head = Buffer.alloc(8 + 32)
  let offset = 0
  try {
    while (offset + 40 <= stat.size) {
      if (fs.readSync(fd, head, 0, 40, offset) < 40) break
      if (!equalsBytes(new Uint8Array(head.subarray(0, 4)), STORAGE_BATCH_MAGIC_V2)) break
      const slotCount = head.readUInt32BE(4)
      const accountHash = head.subarray(8, 40)
      const frameLen = 8 + 32 + slotCount * STORAGE_ETY2_ROW_BYTES
      if (frameLen <= 0 || offset + frameLen > stat.size) break
      const frame = Buffer.alloc(frameLen)
      if (fs.readSync(fd, frame, 0, frameLen, offset) < frameLen) break
      const extent = extentFromBatch(new Uint8Array(frame), offset)
      if (extent !== undefined) {
        const row = Buffer.alloc(STORAGE_ETY2_INDEX_RECORD_BYTES)
        row.set(accountHash, 0)
        row.set(extent.firstSlot, 32)
        row.set(extent.lastSlot, 64)
        row.writeBigUInt64BE(BigInt(extent.offset), 96)
        row.writeUInt32BE(extent.slotCount, 104)
        rows.push(row)
      }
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

function binarySearchSlotRow(window: Buffer, slotHash: Uint8Array): Uint8Array | undefined {
  const rows = Math.floor(window.length / STORAGE_ETY2_ROW_BYTES)
  let lo = 0
  let hi = rows - 1
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1
    const off = mid * STORAGE_ETY2_ROW_BYTES
    const cmp = compareHash32(new Uint8Array(window.subarray(off, off + 32)), slotHash)
    if (cmp === 0) {
      const raw = new Uint8Array(window.subarray(off + 32, off + STORAGE_ETY2_ROW_BYTES))
      let end = raw.length
      while (end > 0 && raw[end - 1] === 0) end--
      return raw.subarray(0, end)
    }
    if (cmp < 0) lo = mid + 1
    else hi = mid - 1
  }
  return undefined
}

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
  const scratch = Buffer.alloc(64 * 64)
  try {
    for (let ei = extents.length - 1; ei >= 0; ei--) {
      const extent = extents[ei]!
      const cmpLo = compareHash32(slotHash, extent.firstSlot)
      const cmpHi = compareHash32(slotHash, extent.lastSlot)
      if (cmpLo < 0 || cmpHi > 0) continue
      const frameHead = Buffer.alloc(8 + 32)
      if (fs.readSync(fd, frameHead, 0, frameHead.length, extent.offset) < frameHead.length)
        continue
      const slotCount = frameHead.readUInt32BE(4)
      const frameBytes = 8 + 32 + slotCount * STORAGE_ETY2_ROW_BYTES
      const readBuf = frameBytes > scratch.length ? Buffer.alloc(frameBytes) : scratch
      if (fs.readSync(fd, readBuf, 0, frameBytes, extent.offset) < frameBytes) continue
      const body = readBuf.subarray(8 + 32, frameBytes)
      const hit = binarySearchSlotRow(body, slotHash)
      if (hit !== undefined) return hit
    }
  } finally {
    fs.closeSync(fd)
  }
  return undefined
}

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
  const scratch = Buffer.alloc(64 * 64)
  try {
    for (let ei = extents.length - 1; ei >= 0; ei--) {
      const extent = extents[ei]!
      const cmpLo = compareHash32(slotHash, extent.firstSlot)
      const cmpHi = compareHash32(slotHash, extent.lastSlot)
      if (cmpLo < 0 || cmpHi > 0) continue
      const frameHead = Buffer.alloc(8 + 32)
      await fh.read(frameHead, 0, frameHead.length, extent.offset)
      const slotCount = frameHead.readUInt32BE(4)
      const frameBytes = 8 + 32 + slotCount * STORAGE_ETY2_ROW_BYTES
      const readBuf = frameBytes > scratch.length ? Buffer.alloc(frameBytes) : scratch
      await fh.read(readBuf, 0, frameBytes, extent.offset)
      const body = readBuf.subarray(8 + 32, frameBytes)
      const hit = binarySearchSlotRow(body, slotHash)
      if (hit !== undefined) return hit
    }
  } finally {
    await fh.close()
  }
  return undefined
}
