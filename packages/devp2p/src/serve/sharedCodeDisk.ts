import * as fs from 'node:fs'
import * as path from 'node:path'

import { bytesToUnprefixedHex, equalsBytes } from '@ethereumjs/util'

import { SERVE_SOFT_RESPONSE_BYTES } from './serveGovernor.ts'

const MAX_HOT = 64
const MAX_READ_QUEUE = 8
const MAX_SHARD_INDEX_CACHE = 16

/** Fixed 44-byte index row for sharded code files: `[32B codeHash][8B uint64BE payloadOffset][4B uint32BE length]`. */
export const CODE_SHARD_INDEX_RECORD_BYTES = 32 + 8 + 4
const CODE_SHARD_FRAME_HEADER_BYTES = 36

type CodeShardEntry = { offset: number; length: number }
type CodeShardIndexCache = { idxSize: number; entries: Map<string, CodeShardEntry> }

export class SharedCodeDisk {
  private readonly _mem = new Map<string, Uint8Array>()
  private readonly _order: string[] = []
  private readonly _shardIndex = new Map<string, CodeShardIndexCache>()
  private readonly _shardOrder: string[] = []
  private _diskDir: string | undefined
  private _readInflight = 0

  /**
   * Append a batch of content-addressed bytecodes into 256 sharded append-only files
   * (`<codeDir>/shard-XX.bin` + `<codeDir>/shard-XX.idx`). Keeps total file count <= 512
   * instead of one file per contract hash and collapses per-reply writes to 2 appends/shard.
   */
  static async appendShardBatchAsync(
    codeDir: string,
    entries: ReadonlyArray<{ codeHash: Uint8Array; code: Uint8Array }>,
    offsetHint?: Map<string, number>,
    ensuredDirs?: Set<string>,
  ): Promise<void> {
    if (entries.length === 0) return
    const byShard = new Map<string, Array<{ codeHash: Uint8Array; code: Uint8Array }>>()
    for (const e of entries) {
      if (e.codeHash.length !== 32) continue
      const shard = e.codeHash[0]!.toString(16).padStart(2, '0')
      let list = byShard.get(shard)
      if (list === undefined) {
        list = []
        byShard.set(shard, list)
      }
      list.push(e)
    }
    if (byShard.size === 0) return
    if (ensuredDirs === undefined || !ensuredDirs.has(codeDir)) {
      await fs.promises.mkdir(codeDir, { recursive: true })
      ensuredDirs?.add(codeDir)
    }
    for (const [shard, list] of byShard) {
      const binPath = path.join(codeDir, `shard-${shard}.bin`)
      const idxPath = path.join(codeDir, `shard-${shard}.idx`)
      let binOffset = offsetHint?.get(shard)
      if (binOffset === undefined) {
        try {
          binOffset = (await fs.promises.stat(binPath)).size
        } catch {
          binOffset = 0
        }
      }
      let totalBinBytes = 0
      for (const e of list) totalBinBytes += CODE_SHARD_FRAME_HEADER_BYTES + e.code.length
      const binBuf = Buffer.allocUnsafe(totalBinBytes)
      const idxBuf = Buffer.allocUnsafe(list.length * CODE_SHARD_INDEX_RECORD_BYTES)
      let bPos = 0
      let iPos = 0
      let curOffset = binOffset
      for (const e of list) {
        binBuf.set(e.codeHash, bPos)
        binBuf.writeUInt32BE(e.code.length, bPos + 32)
        binBuf.set(e.code, bPos + CODE_SHARD_FRAME_HEADER_BYTES)
        const payloadOffset = curOffset + CODE_SHARD_FRAME_HEADER_BYTES
        idxBuf.set(e.codeHash, iPos)
        idxBuf.writeBigUInt64BE(BigInt(payloadOffset), iPos + 32)
        idxBuf.writeUInt32BE(e.code.length, iPos + 40)
        bPos += CODE_SHARD_FRAME_HEADER_BYTES + e.code.length
        curOffset += CODE_SHARD_FRAME_HEADER_BYTES + e.code.length
        iPos += CODE_SHARD_INDEX_RECORD_BYTES
      }
      await fs.promises.appendFile(binPath, binBuf)
      await fs.promises.appendFile(idxPath, idxBuf)
      offsetHint?.set(shard, curOffset)
    }
  }

  setCodeDir(dir: string | undefined): void {
    if (this._diskDir !== dir) {
      this._diskDir = dir
      this._shardIndex.clear()
      this._shardOrder.length = 0
    }
  }

  put(codeHash: Uint8Array, code: Uint8Array): void {
    if (codeHash.length !== 32) return
    const key = bytesToUnprefixedHex(codeHash)
    const owned = new Uint8Array(code.byteLength)
    owned.set(code)
    if (this._mem.has(key)) {
      this._mem.set(key, owned)
      this._touch(key)
      return
    }
    this._mem.set(key, owned)
    this._order.push(key)
    while (this._order.length > MAX_HOT) {
      const evict = this._order.shift()
      if (evict !== undefined) this._mem.delete(evict)
    }
  }

  private _touch(key: string): void {
    const idx = this._order.indexOf(key)
    if (idx >= 0) {
      this._order.splice(idx, 1)
      this._order.push(key)
    }
  }

  get(hash: Uint8Array): Uint8Array | undefined {
    if (hash.length !== 32) return undefined
    const key = bytesToUnprefixedHex(hash)
    const hit = this._mem.get(key)
    if (hit !== undefined) {
      this._touch(key)
      return hit
    }
    return this._readFromDisk(hash)
  }

  getMany(
    hashes: readonly Uint8Array[],
    budgetBytes: number,
  ): { codes: Uint8Array[]; bytes: number } {
    const cap = Math.min(budgetBytes, SERVE_SOFT_RESPONSE_BYTES)
    const codes: Uint8Array[] = []
    let bytes = 0
    for (const h of hashes) {
      if (h.length !== 32) continue
      const code = this.get(h)
      if (code === undefined) continue
      if (bytes + code.length > cap) break
      codes.push(code)
      bytes += code.length
    }
    return { codes, bytes }
  }

  private _touchShardIndex(shard: string): void {
    const idx = this._shardOrder.indexOf(shard)
    if (idx >= 0) {
      this._shardOrder.splice(idx, 1)
      this._shardOrder.push(shard)
    }
  }

  private _loadShardIndex(shard: string, idxPath: string): CodeShardIndexCache | undefined {
    let stat: fs.Stats
    try {
      stat = fs.statSync(idxPath)
    } catch {
      return undefined
    }
    const alignedSize =
      Math.floor(stat.size / CODE_SHARD_INDEX_RECORD_BYTES) * CODE_SHARD_INDEX_RECORD_BYTES
    let cached = this._shardIndex.get(shard)
    if (cached !== undefined && cached.idxSize === alignedSize) {
      this._touchShardIndex(shard)
      return cached
    }
    if (cached === undefined || alignedSize < cached.idxSize) {
      cached = { idxSize: 0, entries: new Map() }
      this._shardIndex.set(shard, cached)
      this._shardOrder.push(shard)
      while (this._shardOrder.length > MAX_SHARD_INDEX_CACHE) {
        const evict = this._shardOrder.shift()
        if (evict !== undefined) this._shardIndex.delete(evict)
      }
    } else {
      this._touchShardIndex(shard)
    }
    const delta = alignedSize - cached.idxSize
    if (delta > 0) {
      const buf = Buffer.allocUnsafe(delta)
      const fd = fs.openSync(idxPath, 'r')
      try {
        const n = fs.readSync(fd, buf, 0, delta, cached.idxSize)
        const usable = Math.floor(n / CODE_SHARD_INDEX_RECORD_BYTES) * CODE_SHARD_INDEX_RECORD_BYTES
        for (let off = 0; off < usable; off += CODE_SHARD_INDEX_RECORD_BYTES) {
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

  private _readFromDisk(codeHash: Uint8Array): Uint8Array | undefined {
    if (this._diskDir === undefined) return undefined
    if (this._readInflight >= MAX_READ_QUEUE) return undefined
    const hex = bytesToUnprefixedHex(codeHash)
    const shard = hex.slice(0, 2)
    this._readInflight++
    try {
      const idxPath = path.join(this._diskDir, `shard-${shard}.idx`)
      const idx = this._loadShardIndex(shard, idxPath)
      const entry = idx?.entries.get(hex)
      if (entry !== undefined) {
        const binPath = path.join(this._diskDir, `shard-${shard}.bin`)
        const fd = fs.openSync(binPath, 'r')
        const buf = Buffer.allocUnsafe(entry.length)
        try {
          const n = fs.readSync(fd, buf, 0, entry.length, entry.offset)
          if (n === entry.length) {
            const out = new Uint8Array(buf)
            this.put(codeHash, out)
            return out
          }
        } finally {
          fs.closeSync(fd)
        }
      }
      const legacyPath = path.join(this._diskDir, shard, hex.slice(2))
      if (!fs.existsSync(legacyPath)) return undefined
      const buf = new Uint8Array(fs.readFileSync(legacyPath))
      this.put(codeHash, buf)
      return buf
    } catch {
      return undefined
    } finally {
      this._readInflight--
    }
  }

  equalsHash(a: Uint8Array, b: Uint8Array): boolean {
    return equalsBytes(a, b)
  }
}
