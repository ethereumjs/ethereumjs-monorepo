import {
  binaryAccountToRLP,
  bytesToUnprefixedHex,
  compareBytes,
  hexToBytes,
} from '@ethereumjs/util'

import {
  findAccountByPrefixInJournals,
  nibblePrefixKeyBounds,
  streamSortedSubtreeSlabRows,
} from './subtreeSlabBuild.ts'

import type { ExternalLeafStore } from '@ethereumjs/mpt'
import type { SnapPivotStore } from '../persist/snapStore.ts'

const DEFAULT_LEAF_LRU = 16_384

/** Disk-backed slab leaves with post-pivot overlay, LRU hot set, and streaming sorted export (WP-18). */
export class DiskBackedSlabLeafStore implements ExternalLeafStore {
  private readonly _store: SnapPivotStore
  private readonly _bucket: number
  private readonly _overlay = new Map<string, Uint8Array | null>()
  private readonly _lru = new Map<string, Uint8Array>()
  private readonly _lruBudget: number

  constructor(store: SnapPivotStore, bucket: number, lruBudget = DEFAULT_LEAF_LRU) {
    this._store = store
    this._bucket = bucket
    this._lruBudget = Math.max(64, lruBudget)
  }

  private _touchLru(hex: string, value: Uint8Array): void {
    const owned = new Uint8Array(value)
    if (this._lru.has(hex)) this._lru.delete(hex)
    this._lru.set(hex, owned)
    while (this._lru.size > this._lruBudget) {
      const oldest = this._lru.keys().next().value
      if (oldest === undefined) break
      this._lru.delete(oldest)
    }
  }

  async get(keyHash32: Uint8Array): Promise<Uint8Array | null | undefined> {
    const hex = bytesToUnprefixedHex(keyHash32)
    const ov = this._overlay.get(hex)
    if (ov === null) return null
    if (ov !== undefined) return new Uint8Array(ov)
    const cached = this._lru.get(hex)
    if (cached !== undefined) {
      this._lru.delete(hex)
      this._lru.set(hex, cached)
      return new Uint8Array(cached)
    }
    const bin = this._store.lookupBinaryAccountByHash(keyHash32)
    if (bin === undefined) return null
    const rlp = binaryAccountToRLP(bin)
    this._touchLru(hex, rlp)
    return rlp
  }

  async put(keyHash32: Uint8Array, valueRlp: Uint8Array): Promise<void> {
    const hex = bytesToUnprefixedHex(keyHash32)
    const owned = new Uint8Array(valueRlp)
    this._overlay.set(hex, owned)
    this._lru.delete(hex)
  }

  async del(keyHash32: Uint8Array): Promise<void> {
    const hex = bytesToUnprefixedHex(keyHash32)
    this._overlay.set(hex, null)
    this._lru.delete(hex)
  }

  async findByPrefix(
    fullPrefixNibbles: Uint8Array,
  ): Promise<{ key: Uint8Array; value: Uint8Array } | null> {
    const { minKey, maxKey } = nibblePrefixKeyBounds(fullPrefixNibbles)
    for (const [hex, val] of this._overlay.entries()) {
      if (val === null) continue
      const key = hexToBytes(`0x${hex}`)
      if (compareBytes(key, minKey) >= 0 && compareBytes(key, maxKey) <= 0) {
        return { key, value: new Uint8Array(val) }
      }
    }
    const files = this._store.accountJournalPathsForBucket(this._bucket)
    return findAccountByPrefixInJournals(
      files,
      fullPrefixNibbles,
      (hex) => this._overlay.get(hex) === null,
    )
  }

  /**
   * Streaming sorted `(key, value)` iterator merging disk bucket journals with the
   * post-pivot overlay in O(overlaySize + numJournalFiles) RAM for Option C chunk exports.
   */
  async *iterateSorted(): AsyncGenerator<{ key: Uint8Array; value: Uint8Array }> {
    const overlayEntries: Array<{ key: Uint8Array; value: Uint8Array | null }> = []
    for (const [hex, value] of this._overlay.entries()) {
      overlayEntries.push({ key: hexToBytes(`0x${hex}`), value })
    }
    overlayEntries.sort((a, b) => compareBytes(a.key, b.key))
    let oi = 0
    for await (const diskRow of streamSortedSubtreeSlabRows(this._store, this._bucket)) {
      while (oi < overlayEntries.length && compareBytes(overlayEntries[oi]!.key, diskRow.key) < 0) {
        const ov = overlayEntries[oi++]!
        if (ov.value !== null) yield { key: ov.key, value: new Uint8Array(ov.value) }
      }
      if (oi < overlayEntries.length && compareBytes(overlayEntries[oi]!.key, diskRow.key) === 0) {
        const ov = overlayEntries[oi++]!
        if (ov.value !== null) yield { key: ov.key, value: new Uint8Array(ov.value) }
      } else {
        yield diskRow
      }
    }
    while (oi < overlayEntries.length) {
      const ov = overlayEntries[oi++]!
      if (ov.value !== null) yield { key: ov.key, value: new Uint8Array(ov.value) }
    }
  }
}
