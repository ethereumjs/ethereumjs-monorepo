import * as fs from 'node:fs'

import { binaryAccountToRLP, bytesToUnprefixedHex } from '@ethereumjs/util'

import {
  BINARY_ACCOUNT_JOURNAL_MAGIC,
  BINARY_ACCOUNT_JOURNAL_RECORD_SIZE,
  isBinaryAccountJournalFile,
} from '../persist/journal.ts'
import type { SnapPivotStore } from '../persist/snapStore.ts'

export type SubtreeSlabRow = { key: Uint8Array; value: Uint8Array }

export type StreamSortedSubtreeSlabOpts = {
  /** Called when integer build percentage advances (`0..99`). */
  onProgress?: (pct: number) => void
  /** Max synchronous CPU slice before yielding to the Node event loop (default 12 ms). */
  sliceBudgetMs?: number
}

const SLICE_CHECK_EVERY = 64
const DEFAULT_SLICE_BUDGET_MS = 12
export const JOURNAL_READ_WINDOW_ROWS = 64

function compareBytes32(a: Uint8Array, b: Uint8Array): number {
  const len = Math.min(a.length, b.length)
  for (let i = 0; i < len; i++) {
    if (a[i]! !== b[i]!) return a[i]! - b[i]!
  }
  return a.length - b.length
}

type MergeHead = {
  fileIndex: number
  row: SubtreeSlabRow
}

class JournalMergeSource {
  readonly fileIndex: number
  private readonly _fd: number
  private readonly _bucket: number
  private _row: number
  private readonly _endRow: number
  private readonly _totalRows: number
  private _window: Buffer
  private _windowStart = -1
  private _windowRows = 0

  private constructor(
    fd: number,
    fileIndex: number,
    bucket: number,
    startRow: number,
    endRow: number,
  ) {
    this._fd = fd
    this.fileIndex = fileIndex
    this._bucket = bucket
    this._row = startRow
    this._endRow = endRow
    this._totalRows = Math.max(0, endRow - startRow)
    this._window = Buffer.alloc(BINARY_ACCOUNT_JOURNAL_RECORD_SIZE * JOURNAL_READ_WINDOW_ROWS)
  }

  private static _readKeyAt(fd: number, rowIndex: number, scratch: Buffer): void {
    const off = BINARY_ACCOUNT_JOURNAL_MAGIC.length + rowIndex * BINARY_ACCOUNT_JOURNAL_RECORD_SIZE
    fs.readSync(fd, scratch, 0, 32, off)
  }

  private static _lowerBoundPrefix(
    fd: number,
    totalRows: number,
    byte0: number,
    hiNibble1: number,
    scratch: Buffer,
  ): number {
    let lo = 0
    let hi = totalRows
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      JournalMergeSource._readKeyAt(fd, mid, scratch)
      const b0 = scratch[0]!
      const n1 = scratch[1]! >> 4
      if (b0 < byte0 || (b0 === byte0 && n1 < hiNibble1)) lo = mid + 1
      else hi = mid
    }
    return lo
  }

  private static _upperBoundPrefix(
    fd: number,
    totalRows: number,
    byte0: number,
    hiNibble1: number,
    scratch: Buffer,
  ): number {
    let lo = 0
    let hi = totalRows
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      JournalMergeSource._readKeyAt(fd, mid, scratch)
      const b0 = scratch[0]!
      const n1 = scratch[1]! >> 4
      if (b0 < byte0 || (b0 === byte0 && n1 <= hiNibble1)) lo = mid + 1
      else hi = mid
    }
    return lo
  }

  static async open(
    file: string,
    fileIndex: number,
    bucket: number,
    shard?: number,
  ): Promise<JournalMergeSource | undefined> {
    if (!fs.existsSync(file)) return undefined
    const stat = fs.statSync(file)
    if (stat.size < BINARY_ACCOUNT_JOURNAL_MAGIC.length + BINARY_ACCOUNT_JOURNAL_RECORD_SIZE) {
      return undefined
    }
    const head = Buffer.alloc(BINARY_ACCOUNT_JOURNAL_MAGIC.length)
    const fd = fs.openSync(file, 'r')
    try {
      if (fs.readSync(fd, head, 0, head.length, 0) < head.length) {
        fs.closeSync(fd)
        return undefined
      }
      if (!isBinaryAccountJournalFile(new Uint8Array(head))) {
        fs.closeSync(fd)
        return undefined
      }
    } catch {
      fs.closeSync(fd)
      return undefined
    }
    const payload = stat.size - BINARY_ACCOUNT_JOURNAL_MAGIC.length
    const totalRows = Math.floor(payload / BINARY_ACCOUNT_JOURNAL_RECORD_SIZE)
    if (totalRows === 0) {
      fs.closeSync(fd)
      return undefined
    }
    let startRow = 0
    let endRow = totalRows
    if (shard !== undefined) {
      const byte0 = ((bucket & 0x0f) << 4) | ((shard >> 4) & 0x0f)
      const hiNibble1 = shard & 0x0f
      const scratch = Buffer.allocUnsafe(32)
      startRow = JournalMergeSource._lowerBoundPrefix(fd, totalRows, byte0, hiNibble1, scratch)
      if (startRow >= totalRows) {
        fs.closeSync(fd)
        return undefined
      }
      endRow = JournalMergeSource._upperBoundPrefix(fd, totalRows, byte0, hiNibble1, scratch)
      if (endRow <= startRow) {
        fs.closeSync(fd)
        return undefined
      }
    }
    return new JournalMergeSource(fd, fileIndex, bucket, startRow, endRow)
  }

  close(): void {
    try {
      fs.closeSync(this._fd)
    } catch {
      // ignore
    }
  }

  totalRows(): number {
    return this._totalRows
  }

  private _readWindow(startRow: number): void {
    const rowsLeft = this._endRow - startRow
    this._windowRows = Math.min(JOURNAL_READ_WINDOW_ROWS, rowsLeft)
    const bytes = this._windowRows * BINARY_ACCOUNT_JOURNAL_RECORD_SIZE
    const off = BINARY_ACCOUNT_JOURNAL_MAGIC.length + startRow * BINARY_ACCOUNT_JOURNAL_RECORD_SIZE
    if (this._window.length < bytes) this._window = Buffer.alloc(bytes)
    fs.readSync(this._fd, this._window, 0, bytes, off)
    this._windowStart = startRow
  }

  private _rowAt(index: number): SubtreeSlabRow | undefined {
    if (
      this._windowStart < 0 ||
      index < this._windowStart ||
      index >= this._windowStart + this._windowRows
    ) {
      this._readWindow(index)
    }
    const local = index - this._windowStart
    const off = local * BINARY_ACCOUNT_JOURNAL_RECORD_SIZE
    const accountHash = new Uint8Array(this._window.subarray(off, off + 32))
    if (accountHash[0]! >> 4 !== this._bucket) return undefined
    const binaryAccount = new Uint8Array(
      this._window.subarray(off + 32, off + BINARY_ACCOUNT_JOURNAL_RECORD_SIZE),
    )
    return { key: accountHash, value: binaryAccountToRLP(binaryAccount) }
  }

  advance(): SubtreeSlabRow | undefined {
    while (this._row < this._endRow) {
      const row = this._rowAt(this._row)
      this._row++
      if (row !== undefined) return row
    }
    return undefined
  }
}

function heapPush(heap: MergeHead[], item: MergeHead): void {
  heap.push(item)
  let i = heap.length - 1
  while (i > 0) {
    const parent = (i - 1) >> 1
    if (compareBytes32(heap[i]!.row.key, heap[parent]!.row.key) >= 0) break
    const tmp = heap[i]!
    heap[i] = heap[parent]!
    heap[parent] = tmp
    i = parent
  }
}

function heapPop(heap: MergeHead[]): MergeHead | undefined {
  if (heap.length === 0) return undefined
  const top = heap[0]!
  const last = heap.pop()!
  if (heap.length > 0) {
    heap[0] = last
    let i = 0
    while (true) {
      const left = i * 2 + 1
      const right = left + 1
      let smallest = i
      if (left < heap.length && compareBytes32(heap[left]!.row.key, heap[smallest]!.row.key) < 0) {
        smallest = left
      }
      if (
        right < heap.length &&
        compareBytes32(heap[right]!.row.key, heap[smallest]!.row.key) < 0
      ) {
        smallest = right
      }
      if (smallest === i) break
      const tmp = heap[i]!
      heap[i] = heap[smallest]!
      heap[smallest] = tmp
      i = smallest
    }
  }
  return top
}

/**
 * Streaming k-way merge over bucket account journals (later files win on equal keys).
 */
export async function* streamSortedSubtreeSlabRows(
  store: SnapPivotStore,
  bucket: number,
  opts?: StreamSortedSubtreeSlabOpts,
): AsyncGenerator<SubtreeSlabRow> {
  const files = store.accountJournalPathsForBucket(bucket)
  const sources: JournalMergeSource[] = []
  let totalRows = 0
  for (let fi = 0; fi < files.length; fi++) {
    const src = await JournalMergeSource.open(files[fi]!, fi, bucket)
    if (src !== undefined) {
      sources.push(src)
      totalRows += src.totalRows()
    }
  }
  const heap: MergeHead[] = []
  for (const src of sources) {
    const row = src.advance()
    if (row !== undefined) heapPush(heap, { fileIndex: src.fileIndex, row })
  }
  const byIndex = new Map<number, JournalMergeSource>()
  for (const s of sources) byIndex.set(s.fileIndex, s)
  const sliceBudgetMs = opts?.sliceBudgetMs ?? DEFAULT_SLICE_BUDGET_MS
  const onProgress = opts?.onProgress
  let emitted = 0
  let lastPct = -1
  let sliceStart = performance.now()
  if (onProgress !== undefined && totalRows > 0) {
    lastPct = 0
    onProgress(0)
  }
  try {
    while (heap.length > 0) {
      const keyHex = bytesToUnprefixedHex(heap[0]!.row.key)
      let winner = heap[0]!
      const tied: MergeHead[] = []
      while (heap.length > 0 && bytesToUnprefixedHex(heap[0]!.row.key) === keyHex) {
        const pop = heapPop(heap)!
        tied.push(pop)
        if (pop.fileIndex > winner.fileIndex) winner = pop
      }
      for (const t of tied) {
        const src = byIndex.get(t.fileIndex)
        const nextRow = src?.advance()
        if (nextRow !== undefined) heapPush(heap, { fileIndex: t.fileIndex, row: nextRow })
      }
      yield winner.row
      emitted++
      if (onProgress !== undefined && totalRows > 0 && emitted % SLICE_CHECK_EVERY === 0) {
        const pct = Math.min(99, Math.floor((emitted / totalRows) * 100))
        if (pct > lastPct) {
          lastPct = pct
          onProgress(pct)
        }
      }
      if (emitted % SLICE_CHECK_EVERY === 0 && performance.now() - sliceStart >= sliceBudgetMs) {
        await new Promise<void>((r) => setTimeout(r, 1))
        sliceStart = performance.now()
      }
    }
  } finally {
    for (const s of sources) s.close()
  }
}

/**
 * Streaming k-way merge over ONLY the `[bucket, shard >> 4, shard & 0x0f]` slice of sorted
 * bucket account journals using O(log N) binary search per file (later files win on equal keys).
 */
export async function* streamSortedSubtreeShardRows(
  journalFiles: readonly string[],
  bucket: number,
  shard: number,
): AsyncGenerator<SubtreeSlabRow> {
  const sources: JournalMergeSource[] = []
  for (let fi = 0; fi < journalFiles.length; fi++) {
    const src = await JournalMergeSource.open(journalFiles[fi]!, fi, bucket, shard)
    if (src !== undefined) sources.push(src)
  }
  if (sources.length === 0) return
  const heap: MergeHead[] = []
  for (const src of sources) {
    const row = src.advance()
    if (row !== undefined) heapPush(heap, { fileIndex: src.fileIndex, row })
  }
  const byIndex = new Map<number, JournalMergeSource>()
  for (const s of sources) byIndex.set(s.fileIndex, s)
  try {
    while (heap.length > 0) {
      const keyHex = bytesToUnprefixedHex(heap[0]!.row.key)
      let winner = heap[0]!
      const tied: MergeHead[] = []
      while (heap.length > 0 && bytesToUnprefixedHex(heap[0]!.row.key) === keyHex) {
        const pop = heapPop(heap)!
        tied.push(pop)
        if (pop.fileIndex > winner.fileIndex) winner = pop
      }
      for (const t of tied) {
        const src = byIndex.get(t.fileIndex)
        const nextRow = src?.advance()
        if (nextRow !== undefined) heapPush(heap, { fileIndex: t.fileIndex, row: nextRow })
      }
      yield winner.row
    }
  } finally {
    for (const s of sources) s.close()
  }
}

/**
 * Build inclusive 32-byte lexicographic `[minKey, maxKey]` bounds for a nibble prefix (`0..64` nibbles).
 */
export function nibblePrefixKeyBounds(prefixNibbles: Uint8Array): {
  minKey: Uint8Array
  maxKey: Uint8Array
} {
  const minKey = new Uint8Array(32)
  const maxKey = new Uint8Array(32)
  maxKey.fill(0xff)
  const len = Math.min(64, prefixNibbles.length)
  for (let i = 0; i < len; i++) {
    const nib = prefixNibbles[i]! & 0x0f
    const byteIdx = i >> 1
    if ((i & 1) === 0) {
      minKey[byteIdx] = nib << 4
      maxKey[byteIdx] = (nib << 4) | 0x0f
    } else {
      minKey[byteIdx] = (minKey[byteIdx]! & 0xf0) | nib
      maxKey[byteIdx] = (maxKey[byteIdx]! & 0xf0) | nib
    }
  }
  return { minKey, maxKey }
}

/**
 * O(log N) binary search across sorted bucket account journals for the live account whose
 * 32-byte hash starts with `prefixNibbles` (later files win on equal keys; skips keys where
 * `isDeletedHex(hex)` returns `true`).
 */
export function findAccountByPrefixInJournals(
  journalFiles: readonly string[],
  prefixNibbles: Uint8Array,
  isDeletedHex?: (hex: string) => boolean,
): SubtreeSlabRow | null {
  const { minKey, maxKey } = nibblePrefixKeyBounds(prefixNibbles)
  const candidates = new Map<string, { key: Uint8Array; binaryAccount: Uint8Array }>()
  const scratch = Buffer.allocUnsafe(BINARY_ACCOUNT_JOURNAL_RECORD_SIZE)

  for (const file of journalFiles) {
    if (!fs.existsSync(file)) continue
    const stat = fs.statSync(file)
    if (stat.size < BINARY_ACCOUNT_JOURNAL_MAGIC.length + BINARY_ACCOUNT_JOURNAL_RECORD_SIZE) {
      continue
    }
    const fd = fs.openSync(file, 'r')
    try {
      const head = Buffer.allocUnsafe(BINARY_ACCOUNT_JOURNAL_MAGIC.length)
      if (
        fs.readSync(fd, head, 0, head.length, 0) < head.length ||
        !isBinaryAccountJournalFile(new Uint8Array(head))
      ) {
        continue
      }
      const totalRows = Math.floor(
        (stat.size - BINARY_ACCOUNT_JOURNAL_MAGIC.length) / BINARY_ACCOUNT_JOURNAL_RECORD_SIZE,
      )
      if (totalRows <= 0) continue

      let lo = 0
      let hi = totalRows
      while (lo < hi) {
        const mid = (lo + hi) >>> 1
        const off = BINARY_ACCOUNT_JOURNAL_MAGIC.length + mid * BINARY_ACCOUNT_JOURNAL_RECORD_SIZE
        fs.readSync(fd, scratch, 0, 32, off)
        if (compareBytes32(scratch.subarray(0, 32), minKey) < 0) lo = mid + 1
        else hi = mid
      }

      for (let idx = lo; idx < totalRows; idx++) {
        const off = BINARY_ACCOUNT_JOURNAL_MAGIC.length + idx * BINARY_ACCOUNT_JOURNAL_RECORD_SIZE
        const got = fs.readSync(fd, scratch, 0, BINARY_ACCOUNT_JOURNAL_RECORD_SIZE, off)
        if (got < BINARY_ACCOUNT_JOURNAL_RECORD_SIZE) break
        const keyView = scratch.subarray(0, 32)
        if (compareBytes32(keyView, maxKey) > 0) break
        const key = new Uint8Array(keyView)
        const hex = bytesToUnprefixedHex(key)
        if (isDeletedHex?.(hex) === true) continue
        candidates.set(hex, {
          key,
          binaryAccount: new Uint8Array(scratch.subarray(32, BINARY_ACCOUNT_JOURNAL_RECORD_SIZE)),
        })
      }
    } finally {
      fs.closeSync(fd)
    }
  }

  for (const row of candidates.values()) {
    return { key: row.key, value: binaryAccountToRLP(row.binaryAccount) }
  }
  return null
}

/**
 * Read, deduplicate (last-write-wins across base + segment journals), and sort
 * account rows for one custody bucket without blocking the event loop (WP-16f).
 */
export async function loadSortedSubtreeSlabRows(
  store: SnapPivotStore,
  bucket: number,
): Promise<SubtreeSlabRow[]> {
  const rows: SubtreeSlabRow[] = []
  for await (const row of streamSortedSubtreeSlabRows(store, bucket)) {
    rows.push(row)
  }
  return rows
}
