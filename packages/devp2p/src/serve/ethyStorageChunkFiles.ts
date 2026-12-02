import * as fs from 'node:fs'
import * as path from 'node:path'

import { bytesToUnprefixedHex, equalsBytes } from '@ethereumjs/util'

import type { EthyStorageDiskChunk } from './ethyStorageStore.ts'

export const CHUNK_FRAME_MAGIC = new Uint8Array([0x45, 0x54, 0x59, 0x53])
const INDEX_RECORD_BYTES = 32 + 32 + 8 + 4 + 1

function compareHash(a: Uint8Array, b: Uint8Array): number {
  for (let i = 0; i < 32; i++) {
    if (a[i]! < b[i]!) return -1
    if (a[i]! > b[i]!) return 1
  }
  return 0
}

function chunkPaths(
  storageDir: string,
  accountHash: Uint8Array,
): { dir: string; bin: string; idx: string; meta: string } {
  const hex = bytesToUnprefixedHex(accountHash)
  const dir = path.join(storageDir, hex.slice(0, 2))
  return {
    dir,
    bin: path.join(dir, `${hex}.chunks.bin`),
    idx: path.join(dir, `${hex}.idx`),
    meta: path.join(dir, `${hex}.meta`),
  }
}

export type ChunkAccountMeta = {
  storageRoot: Uint8Array
  chunkBlockNumber: bigint
  complete: boolean
}

export function resetChunkFiles(storageDir: string, accountHash: Uint8Array): void {
  const { bin, idx, meta } = chunkPaths(storageDir, accountHash)
  for (const p of [bin, idx, meta]) {
    if (fs.existsSync(p)) {
      try {
        fs.unlinkSync(p)
      } catch {
        // ignore
      }
    }
  }
}

export function writeChunkAccountMeta(
  storageDir: string,
  accountHash: Uint8Array,
  meta: ChunkAccountMeta,
): void {
  const { meta: metaPath } = chunkPaths(storageDir, accountHash)
  fs.mkdirSync(path.dirname(metaPath), { recursive: true })
  const buf = Buffer.alloc(41)
  buf.set(meta.storageRoot, 0)
  buf.writeBigUInt64BE(meta.chunkBlockNumber, 32)
  buf[40] = meta.complete ? 1 : 0
  const tmp = `${metaPath}.${process.pid}.tmp`
  fs.writeFileSync(tmp, buf)
  fs.renameSync(tmp, metaPath)
}

export function readChunkAccountMeta(
  storageDir: string,
  accountHash: Uint8Array,
): ChunkAccountMeta | undefined {
  const { meta: metaPath } = chunkPaths(storageDir, accountHash)
  if (!fs.existsSync(metaPath)) return undefined
  const raw = fs.readFileSync(metaPath)
  if (raw.length !== 41) return undefined
  return {
    storageRoot: new Uint8Array(raw.subarray(0, 32)),
    chunkBlockNumber: raw.readBigUInt64BE(32),
    complete: raw[40]! !== 0,
  }
}

const CRC32_TABLE = (() => {
  const tbl = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let c = i
    for (let j = 0; j < 8; j++) c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    tbl[i] = c >>> 0
  }
  return tbl
})()

function crc32Ieee(data: Uint8Array): number {
  let crc = 0xffffffff
  for (let i = 0; i < data.length; i++) {
    crc = CRC32_TABLE[(crc ^ data[i]!) & 0xff]! ^ (crc >>> 8)
  }
  return (crc ^ 0xffffffff) >>> 0
}

export function encodeChunkFrame(
  chunk: EthyStorageDiskChunk,
  chunkBlockNumber: bigint,
): Uint8Array {
  const proofLen = chunk.proofNodes.reduce((s, p) => s + 4 + p.length, 0)
  const bodyLen = 32 + 32 + 1 + 8 + 4 + proofLen + 4 + chunk.slotsSlab64B.length
  const body = new Uint8Array(bodyLen)
  let off = 0
  body.set(chunk.originSlotHash, off)
  off += 32
  body.set(chunk.lastSlotHash, off)
  off += 32
  body[off++] = chunk.hasRight !== 0 ? 1 : 0
  const view = new DataView(body.buffer, body.byteOffset, body.byteLength)
  view.setBigUint64(off, chunkBlockNumber, false)
  off += 8
  view.setUint32(off, chunk.proofNodes.length, false)
  off += 4
  for (const p of chunk.proofNodes) {
    view.setUint32(off, p.length, false)
    off += 4
    body.set(p, off)
    off += p.length
  }
  view.setUint32(off, chunk.slotsSlab64B.length, false)
  off += 4
  body.set(chunk.slotsSlab64B, off)
  const crc = crc32Ieee(body)
  const out = new Uint8Array(4 + bodyLen + 4)
  out.set(CHUNK_FRAME_MAGIC, 0)
  out.set(body, 4)
  new DataView(out.buffer, out.byteOffset + 4 + bodyLen, 4).setUint32(0, crc, false)
  return out
}

type IndexRow = {
  origin: Uint8Array
  last: Uint8Array
  offset: number
  length: number
  hasRight: number
}

function encodeIndexRow(row: IndexRow): Buffer {
  const buf = Buffer.alloc(INDEX_RECORD_BYTES)
  buf.set(row.origin, 0)
  buf.set(row.last, 32)
  buf.writeBigUInt64BE(BigInt(row.offset), 64)
  buf.writeUInt32BE(row.length, 72)
  buf[76] = row.hasRight
  return buf
}

function decodeIndexRow(raw: Buffer, off: number): IndexRow {
  return {
    origin: new Uint8Array(raw.subarray(off, off + 32)),
    last: new Uint8Array(raw.subarray(off + 32, off + 64)),
    offset: Number(raw.readBigUInt64BE(off + 64)),
    length: raw.readUInt32BE(off + 72),
    hasRight: raw[off + 76]!,
  }
}

function readIndex(file: string): IndexRow[] {
  if (!fs.existsSync(file)) return []
  const raw = fs.readFileSync(file)
  const rows: IndexRow[] = []
  let off = 0
  while (off + INDEX_RECORD_BYTES <= raw.length) {
    rows.push(decodeIndexRow(raw, off))
    off += INDEX_RECORD_BYTES
  }
  return rows
}

function writeIndex(file: string, rows: IndexRow[]): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const buf = Buffer.alloc(rows.length * INDEX_RECORD_BYTES)
  let off = 0
  for (const row of rows) {
    buf.set(row.origin, off)
    buf.set(row.last, off + 32)
    buf.writeBigUInt64BE(BigInt(row.offset), off + 64)
    buf.writeUInt32BE(row.length, off + 72)
    buf[off + 76] = row.hasRight
    off += INDEX_RECORD_BYTES
  }
  const tmp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(tmp, buf)
  fs.renameSync(tmp, file)
}

function readLastIndexRow(file: string): { count: number; last?: IndexRow } {
  if (!fs.existsSync(file)) return { count: 0 }
  const size = fs.statSync(file).size
  const count = Math.floor(size / INDEX_RECORD_BYTES)
  if (count === 0) return { count: 0 }
  const tail = Buffer.alloc(INDEX_RECORD_BYTES)
  const fd = fs.openSync(file, 'r')
  try {
    if (
      fs.readSync(fd, tail, 0, INDEX_RECORD_BYTES, (count - 1) * INDEX_RECORD_BYTES) <
      INDEX_RECORD_BYTES
    ) {
      return { count: 0 }
    }
  } finally {
    fs.closeSync(fd)
  }
  return { count, last: decodeIndexRow(tail, 0) }
}

/**
 * Append one framed storage chunk in O(1) without reading prior chunk payloads.
 * Sequential ascending origins perform a single 77-byte `.idx` append; matching
 * origins overwrite their single 77-byte index slot in place.
 */
export function appendChunkFile(
  storageDir: string,
  accountHash: Uint8Array,
  chunk: EthyStorageDiskChunk,
  chunkBlockNumber: bigint,
): { chunkCount: number } {
  const { bin, idx } = chunkPaths(storageDir, accountHash)
  fs.mkdirSync(path.dirname(bin), { recursive: true })
  const frame = encodeChunkFrame(chunk, chunkBlockNumber)
  const offset = fs.existsSync(bin) ? fs.statSync(bin).size : 0
  fs.appendFileSync(bin, frame)
  const row: IndexRow = {
    origin: chunk.originSlotHash,
    last: chunk.lastSlotHash,
    offset,
    length: frame.length,
    hasRight: chunk.hasRight !== 0 ? 1 : 0,
  }
  const { count, last } = readLastIndexRow(idx)
  if (count === 0 || (last !== undefined && compareHash(row.origin, last.origin) > 0)) {
    fs.appendFileSync(idx, encodeIndexRow(row))
    return { chunkCount: count + 1 }
  }
  if (last !== undefined && equalsBytes(row.origin, last.origin)) {
    const fd = fs.openSync(idx, 'r+')
    try {
      fs.writeSync(fd, encodeIndexRow(row), 0, INDEX_RECORD_BYTES, (count - 1) * INDEX_RECORD_BYTES)
    } finally {
      fs.closeSync(fd)
    }
    return { chunkCount: count }
  }
  const rows = readIndex(idx)
  const existing = rows.findIndex((r) => equalsBytes(r.origin, row.origin))
  if (existing >= 0) {
    const fd = fs.openSync(idx, 'r+')
    try {
      fs.writeSync(fd, encodeIndexRow(row), 0, INDEX_RECORD_BYTES, existing * INDEX_RECORD_BYTES)
    } finally {
      fs.closeSync(fd)
    }
    return { chunkCount: rows.length }
  }
  rows.push(row)
  rows.sort((a, b) => compareHash(a.origin, b.origin))
  writeIndex(idx, rows)
  return { chunkCount: rows.length }
}

function decodeFrameAt(
  fd: number,
  offset: number,
  length: number,
): EthyStorageDiskChunk | undefined {
  if (length < 4 + 32 + 32 + 1 + 8 + 4 + 4 + 4) return undefined
  const raw = Buffer.alloc(length)
  if (fs.readSync(fd, raw, 0, length, offset) < length) return undefined
  if (!raw.subarray(0, 4).equals(Buffer.from(CHUNK_FRAME_MAGIC))) return undefined
  const body = raw.subarray(4, length - 4)
  const storedCrc = raw.readUInt32BE(length - 4)
  if (crc32Ieee(body) !== storedCrc) return undefined
  const originSlotHash = new Uint8Array(body.subarray(0, 32))
  const lastSlotHash = new Uint8Array(body.subarray(32, 64))
  const hasRight = body[64]! !== 0 ? 1 : 0
  let off = 65 + 8
  const proofCount = body.readUInt32BE(off)
  off += 4
  const proofNodes: Uint8Array[] = []
  for (let i = 0; i < proofCount; i++) {
    if (off + 4 > body.length) return undefined
    const proofByteLen = body.readUInt32BE(off)
    off += 4
    if (off + proofByteLen > body.length) return undefined
    proofNodes.push(new Uint8Array(body.subarray(off, off + proofByteLen)))
    off += proofByteLen
  }
  if (off + 4 > body.length) return undefined
  const slabLen = body.readUInt32BE(off)
  off += 4
  if (off + slabLen > body.length) return undefined
  const slotsSlab64B = new Uint8Array(body.subarray(off, off + slabLen))
  return { originSlotHash, lastSlotHash, hasRight, slotsSlab64B, proofNodes }
}

function pickCoveringIndexRow(rows: readonly IndexRow[], target: Uint8Array): IndexRow | undefined {
  if (rows.length === 0) return undefined
  if (target.every((b) => b === 0)) return rows[0]
  // Before first chunk origin → left boundary.
  if (compareHash(target, rows[0]!.origin) < 0) return rows[0]
  // Binary search for largest index `lo` with `rows[lo].origin <= target`.
  let lo = 0
  let hi = rows.length - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >>> 1
    if (compareHash(rows[mid]!.origin, target) <= 0) lo = mid
    else hi = mid - 1
  }
  const candidate = rows[lo]!
  if (compareHash(target, candidate.last) <= 0) return candidate
  // Target falls in gap between `rows[lo].last` and `rows[lo + 1].origin`.
  if (lo + 1 < rows.length) return rows[lo + 1]
  // Target past last chunk's `last` when `hasRight === 0` (proven right tail).
  if (candidate.hasRight === 0) return candidate
  return undefined
}

/**
 * O(log C) index search + single positioned frame read for `sliceKind1` (WP-18).
 * Never reads unrelated chunks in `.chunks.bin`.
 */
export function lookupCoveringIndexedChunk(
  storageDir: string,
  accountHash: Uint8Array,
  targetSlotHash: Uint8Array,
): { chunk: EthyStorageDiskChunk; chunkCount: number } | undefined {
  const { bin, idx } = chunkPaths(storageDir, accountHash)
  if (!fs.existsSync(bin) || !fs.existsSync(idx)) return undefined
  const rows = readIndex(idx)
  const picked = pickCoveringIndexRow(rows, targetSlotHash)
  if (picked === undefined) return undefined
  const fd = fs.openSync(bin, 'r')
  try {
    const chunk = decodeFrameAt(fd, picked.offset, picked.length)
    if (chunk === undefined) return undefined
    return { chunk, chunkCount: rows.length }
  } finally {
    fs.closeSync(fd)
  }
}

export function loadIndexedChunks(
  storageDir: string,
  accountHash: Uint8Array,
): EthyStorageDiskChunk[] | undefined {
  const { bin, idx } = chunkPaths(storageDir, accountHash)
  if (!fs.existsSync(bin) || !fs.existsSync(idx)) return undefined
  const rows = readIndex(idx)
  if (rows.length === 0) return undefined
  const fd = fs.openSync(bin, 'r')
  try {
    const chunks: EthyStorageDiskChunk[] = []
    for (const row of rows) {
      const parsed = decodeFrameAt(fd, row.offset, row.length)
      if (parsed !== undefined) chunks.push(parsed)
    }
    chunks.sort((a, b) => compareHash(a.originSlotHash, b.originSlotHash))
    return chunks.length > 0 ? chunks : undefined
  } finally {
    fs.closeSync(fd)
  }
}

export function chunkFilesExist(storageDir: string, accountHash: Uint8Array): boolean {
  const { bin, idx } = chunkPaths(storageDir, accountHash)
  return fs.existsSync(bin) && fs.existsSync(idx)
}
