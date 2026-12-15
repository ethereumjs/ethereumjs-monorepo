import * as fs from 'node:fs'
import * as path from 'node:path'

import { ethyKeccak256 } from '../crypto/keccak.ts'

import {
  DUAL_HEADER_BYTES,
  INDEX_HEADER_BYTES,
  INDEX_RECORD_BYTES,
  SEGMENT_FILE_MAGIC,
  encodeDualHeader,
  encodeRecordFrame,
} from './segmentFrame.ts'

import type { BinaryPathBatchOp, BinaryPathNodeStore } from '@ethereumjs/mpt'

const ZERO_ACCOUNT = new Uint8Array(32)
const SEG_FLUSH_BYTES = 4 * 1024 * 1024 // 4 MiB sequential write chunks
const INITIAL_IDX_CAPACITY = 4096 // 4096 * 48 = 192 KiB; grows geometrically

function accountLookupKey(pathKey: Uint8Array): Uint8Array {
  const preimage = new Uint8Array(1 + 32 + pathKey.length)
  preimage[0] = 0 // account trie namespace
  preimage.set(ZERO_ACCOUNT, 1)
  preimage.set(pathKey, 33)
  return ethyKeccak256(preimage)
}

/**
 * Single-pass bulk writer for one account-trie shard (`sXX.seg` + `sXX.idx`).
 *
 * Buffers sequential frame appends into 4 MiB chunks, tracks 48-byte index records in a single
 * flat `Buffer` (zero JS objects per node), and writes + `fsync`s `.seg` and sorted `.idx` once
 * on {@link finish} via atomic `rename`.
 */
export class BulkShardWriter implements BinaryPathNodeStore {
  private readonly _segPath: string
  private readonly _idxPath: string
  private readonly _tmpSeg: string
  private readonly _tmpIdx: string
  private _segFd: number | undefined
  private _writeOff = DUAL_HEADER_BYTES
  private _pendingChunks: Buffer[] = []
  private _pendingBytes = 0
  private _idxBuf: Buffer
  private _idxCapacity: number
  private _idxCount = 0

  constructor(shardsDir: string, shard: number) {
    const hex = (shard & 0xff).toString(16).padStart(2, '0')
    this._segPath = path.join(shardsDir, `s${hex}.seg`)
    this._idxPath = path.join(shardsDir, `s${hex}.idx`)
    const tag = `${process.pid}.${Math.floor(Math.random() * 1e9)}`
    this._tmpSeg = `${this._segPath}.${tag}.bulk.tmp`
    this._tmpIdx = `${this._idxPath}.${tag}.bulk.tmp`
    this._idxCapacity = INITIAL_IDX_CAPACITY
    this._idxBuf = Buffer.allocUnsafe(this._idxCapacity * INDEX_RECORD_BYTES)
  }

  recordCount(): number {
    return this._idxCount
  }

  async getNode(_pathKey: Uint8Array): Promise<Uint8Array | null> {
    return null
  }

  async putNode(pathKey: Uint8Array, bytes: Uint8Array): Promise<void> {
    await this.applyBatch([{ type: 'put', pathKey, bytes }])
  }

  async deleteNode(_pathKey: Uint8Array): Promise<void> {
    // Bulk build streams only puts.
  }

  async applyBatch(ops: BinaryPathBatchOp[]): Promise<void> {
    for (const op of ops) {
      if (op.type !== 'put') continue
      const frame = encodeRecordFrame({
        nsKind: 0,
        accountHash: ZERO_ACCOUNT,
        pathKey: op.pathKey,
        payload: op.bytes,
      })
      const offset = this._writeOff
      this._writeOff += frame.length
      const buf = Buffer.from(frame.buffer, frame.byteOffset, frame.byteLength)
      this._pendingChunks.push(buf)
      this._pendingBytes += buf.length

      if (this._idxCount >= this._idxCapacity) {
        const nextCap = this._idxCapacity * 2
        const nextBuf = Buffer.allocUnsafe(nextCap * INDEX_RECORD_BYTES)
        this._idxBuf.copy(nextBuf, 0, 0, this._idxCount * INDEX_RECORD_BYTES)
        this._idxBuf = nextBuf
        this._idxCapacity = nextCap
      }
      const lk = accountLookupKey(op.pathKey)
      const off = this._idxCount * INDEX_RECORD_BYTES
      this._idxBuf.set(lk, off)
      this._idxBuf.writeBigUInt64BE(BigInt(offset), off + 32)
      this._idxBuf.writeUInt32BE(frame.length, off + 40)
      this._idxBuf.writeUInt32BE(0, off + 44)
      this._idxCount++

      if (this._pendingBytes >= SEG_FLUSH_BYTES) {
        this._flushSegChunk()
      }
    }
  }

  private _ensureSegFd(): number {
    if (this._segFd === undefined) {
      fs.mkdirSync(path.dirname(this._segPath), { recursive: true })
      const fd = fs.openSync(this._tmpSeg, 'w')
      // Reserve 128-byte dual header at offset 0; written cleanly in `finish()`.
      fs.writeSync(fd, Buffer.alloc(DUAL_HEADER_BYTES), 0, DUAL_HEADER_BYTES, 0)
      this._segFd = fd
    }
    return this._segFd
  }

  private _flushSegChunk(): void {
    if (this._pendingChunks.length === 0) return
    const fd = this._ensureSegFd()
    const chunk =
      this._pendingChunks.length === 1
        ? this._pendingChunks[0]!
        : Buffer.concat(this._pendingChunks)
    const startPos = this._writeOff - chunk.length
    fs.writeSync(fd, chunk, 0, chunk.length, startPos)
    this._pendingChunks = []
    this._pendingBytes = 0
  }

  /**
   * Flush buffered frames, write valid dual header + single `fsync`, sort `.idx` records once,
   * and atomically swap `sXX.seg` and `sXX.idx` into place.
   */
  finish(): void {
    if (this._idxCount === 0) {
      this.abort()
      return
    }
    this._flushSegChunk()
    const fd = this._ensureSegFd()
    try {
      const dualHead = Buffer.from(encodeDualHeader(1n, BigInt(this._writeOff)))
      fs.writeSync(fd, dualHead, 0, dualHead.length, 0)
      fs.fsyncSync(fd)
    } finally {
      fs.closeSync(fd)
      this._segFd = undefined
    }
    fs.renameSync(this._tmpSeg, this._segPath)

    // Sort indices 0..count-1 by 32-byte lookup key directly in the flat Buffer.
    const count = this._idxCount
    const idxBuf = this._idxBuf
    const order = new Int32Array(count)
    for (let i = 0; i < count; i++) order[i] = i
    order.sort((a, b) => {
      const ao = a * INDEX_RECORD_BYTES
      const bo = b * INDEX_RECORD_BYTES
      for (let k = 0; k < 32; k++) {
        const av = idxBuf[ao + k]!
        const bv = idxBuf[bo + k]!
        if (av !== bv) return av - bv
      }
      return 0
    })

    const outIdx = Buffer.allocUnsafe(INDEX_HEADER_BYTES + count * INDEX_RECORD_BYTES)
    outIdx.set(SEGMENT_FILE_MAGIC, 0)
    outIdx.writeUInt32BE(count, 4)
    outIdx.writeUInt32BE(0, 8)
    let outOff = INDEX_HEADER_BYTES
    for (let i = 0; i < count; i++) {
      const srcOff = order[i]! * INDEX_RECORD_BYTES
      idxBuf.copy(outIdx, outOff, srcOff, srcOff + INDEX_RECORD_BYTES)
      outOff += INDEX_RECORD_BYTES
    }

    const idxFd = fs.openSync(this._tmpIdx, 'w')
    try {
      fs.writeSync(idxFd, outIdx, 0, outIdx.length, 0)
      fs.fsyncSync(idxFd)
    } finally {
      fs.closeSync(idxFd)
    }
    fs.renameSync(this._tmpIdx, this._idxPath)
  }

  /** Clean up temporary files if the shard was empty or failed. */
  abort(): void {
    if (this._segFd !== undefined) {
      try {
        fs.closeSync(this._segFd)
      } catch {
        // ignore
      }
      this._segFd = undefined
    }
    try {
      if (fs.existsSync(this._tmpSeg)) fs.unlinkSync(this._tmpSeg)
    } catch {
      // ignore
    }
    try {
      if (fs.existsSync(this._tmpIdx)) fs.unlinkSync(this._tmpIdx)
    } catch {
      // ignore
    }
  }
}

/** Remove any stale `sXX.seg` / `sXX.idx` for an empty/single shard before assembling root. */
export function removeShardFiles(shardsDir: string, shard: number): void {
  const hex = (shard & 0xff).toString(16).padStart(2, '0')
  for (const ext of ['seg', 'idx']) {
    const p = path.join(shardsDir, `s${hex}.${ext}`)
    try {
      if (fs.existsSync(p)) fs.unlinkSync(p)
    } catch {
      // ignore
    }
  }
}
