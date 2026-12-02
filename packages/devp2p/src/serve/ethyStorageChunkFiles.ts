import * as fs from 'node:fs'
import * as path from 'node:path'

import { bytesToUnprefixedHex, equalsBytes } from '@ethereumjs/util'

import type { EthyStorageDiskChunk } from './ethyStorageStore.ts'

export const ETYS_FRAME_MAGIC = new Uint8Array([0x45, 0x54, 0x59, 0x53])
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

function crc32Ieee(data: Uint8Array): number {
  let crc = 0xffffffff
  for (let i = 0; i < data.length; i++) {
    crc ^= data[i]!
    for (let j = 0; j < 8; j++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1))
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
  out.set(ETYS_FRAME_MAGIC, 0)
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

function readIndex(file: string): IndexRow[] {
  if (!fs.existsSync(file)) return []
  const raw = fs.readFileSync(file)
  const rows: IndexRow[] = []
  let off = 0
  while (off + INDEX_RECORD_BYTES <= raw.length) {
    rows.push({
      origin: new Uint8Array(raw.subarray(off, off + 32)),
      last: new Uint8Array(raw.subarray(off + 32, off + 64)),
      offset: Number(raw.readBigUInt64BE(off + 64)),
      length: raw.readUInt32BE(off + 72),
      hasRight: raw[off + 76]!,
    })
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

export function appendChunkFile(
  storageDir: string,
  accountHash: Uint8Array,
  chunk: EthyStorageDiskChunk,
  chunkBlockNumber: bigint,
): void {
  const { bin, idx } = chunkPaths(storageDir, accountHash)
  fs.mkdirSync(path.dirname(bin), { recursive: true })
  const frame = encodeChunkFrame(chunk, chunkBlockNumber)
  const offset = fs.existsSync(bin) ? fs.statSync(bin).size : 0
  fs.appendFileSync(bin, frame)
  const rows = readIndex(idx)
  const existing = rows.findIndex((r) => equalsBytes(r.origin, chunk.originSlotHash))
  const row: IndexRow = {
    origin: chunk.originSlotHash,
    last: chunk.lastSlotHash,
    offset,
    length: frame.length,
    hasRight: chunk.hasRight,
  }
  if (existing >= 0) rows[existing] = row
  else {
    rows.push(row)
    rows.sort((a, b) => compareHash(a.origin, b.origin))
  }
  writeIndex(idx, rows)
}

function decodeFrameAt(
  fd: number,
  offset: number,
  length: number,
): EthyStorageDiskChunk | undefined {
  const raw = Buffer.alloc(length)
  if (fs.readSync(fd, raw, 0, length, offset) < length) return undefined
  if (!raw.subarray(0, 4).equals(Buffer.from(ETYS_FRAME_MAGIC))) return undefined
  const body = raw.subarray(4, length - 4)
  const storedCrc = raw.readUInt32BE(length - 4)
  if (crc32Ieee(body) !== storedCrc) return undefined
  const originSlotHash = body.subarray(0, 32)
  const lastSlotHash = body.subarray(32, 64)
  const hasRight = body[64]! !== 0 ? 1 : 0
  let off = 65 + 8
  const proofCount = body.readUInt32BE(off)
  off += 4
  const proofNodes: Uint8Array[] = []
  for (let i = 0; i < proofCount; i++) {
    const plen = body.readUInt32BE(off)
    off += 4
    proofNodes.push(new Uint8Array(body.subarray(off, off + plen)))
    off += plen
  }
  const slabLen = body.readUInt32BE(off)
  off += 4
  const slotsSlab64B = new Uint8Array(body.subarray(off, off + slabLen))
  return { originSlotHash, lastSlotHash, hasRight, slotsSlab64B, proofNodes }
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
