import * as fs from 'node:fs'
import * as path from 'node:path'

import type { IngestedAccountMeta } from './accountSync.ts'

/** `accountHash || codeHash || storageRoot` (WP-04g / WP-19). */
export const CONTRACT_SPILL_ROW_BYTES = 96
export const MAX_IN_MEMORY_CONTRACT_TASKS = 16_384

export function encodeContractSpillRow(
  accountHash: Uint8Array,
  codeHash: Uint8Array,
  storageRoot: Uint8Array,
): Uint8Array {
  const row = new Uint8Array(CONTRACT_SPILL_ROW_BYTES)
  row.set(accountHash.subarray(0, 32), 0)
  row.set(codeHash.subarray(0, 32), 32)
  row.set(storageRoot.subarray(0, 32), 64)
  return row
}

export function decodeContractSpillRow(row: Uint8Array): IngestedAccountMeta {
  return {
    accountHash: new Uint8Array(row.subarray(0, 32)),
    codeHash: new Uint8Array(row.subarray(32, 64)),
    storageRoot: new Uint8Array(row.subarray(64, 96)),
  }
}

/** Append-only custody contract backlog spill for {@link EthyCodeStorageSynchronizer}. */
export class ContractSpillFile {
  private readonly filePath: string
  private readonly buffer: Uint8Array[] = []
  private readOffset = 0

  constructor(filePath: string) {
    this.filePath = filePath
  }

  path(): string {
    return this.filePath
  }

  appendRow(row: Uint8Array): void {
    if (row.length !== CONTRACT_SPILL_ROW_BYTES) return
    this.buffer.push(new Uint8Array(row))
    if (this.buffer.length >= 256) this.flush()
  }

  flush(): void {
    if (this.buffer.length === 0) return
    const totalBytes = this.buffer.length * CONTRACT_SPILL_ROW_BYTES
    const batch = new Uint8Array(totalBytes)
    let off = 0
    for (const row of this.buffer) {
      batch.set(row, off)
      off += CONTRACT_SPILL_ROW_BYTES
    }
    this.buffer.length = 0
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true })
    fs.appendFileSync(this.filePath, batch)
  }

  remainingRows(): number {
    this.flush()
    try {
      if (!fs.existsSync(this.filePath)) return 0
      const stat = fs.statSync(this.filePath)
      return Math.max(0, Math.floor((stat.size - this.readOffset) / CONTRACT_SPILL_ROW_BYTES))
    } catch {
      return 0
    }
  }

  readBatch(maxRows: number): IngestedAccountMeta[] {
    this.flush()
    if (maxRows <= 0) return []
    try {
      if (!fs.existsSync(this.filePath)) return []
      const stat = fs.statSync(this.filePath)
      const avail = stat.size - this.readOffset
      if (avail < CONTRACT_SPILL_ROW_BYTES) return []
      const rows = Math.min(maxRows, Math.floor(avail / CONTRACT_SPILL_ROW_BYTES))
      const buf = Buffer.alloc(rows * CONTRACT_SPILL_ROW_BYTES)
      const fd = fs.openSync(this.filePath, 'r')
      try {
        fs.readSync(fd, buf, 0, buf.length, this.readOffset)
      } finally {
        fs.closeSync(fd)
      }
      this.readOffset += buf.length
      const out: IngestedAccountMeta[] = []
      for (let i = 0; i < rows; i++) {
        const base = i * CONTRACT_SPILL_ROW_BYTES
        out.push(decodeContractSpillRow(buf.subarray(base, base + CONTRACT_SPILL_ROW_BYTES)))
      }
      return out
    } catch {
      return []
    }
  }
}

export function custodyContractSpillPath(pivotRootDir: string, bucket: number): string {
  return path.join(pivotRootDir, 'custody-spill', `bucket-${bucket}.bin`)
}
