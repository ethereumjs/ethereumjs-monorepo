import type { ExternalLeafStore } from '@ethereumjs/mpt'
import { binaryAccountToRLP, bytesToUnprefixedHex } from '@ethereumjs/util'

import type { SnapPivotStore } from '../persist/snapStore.ts'

const DEFAULT_LEAF_LRU = 16_384

/** Disk-backed slab leaves with overlay and LRU hot set (WP-18). */
export class DiskBackedSlabLeafStore implements ExternalLeafStore {
  private readonly _store: SnapPivotStore
  private readonly _overlay = new Map<string, Uint8Array | null>()
  private readonly _lru = new Map<string, Uint8Array>()
  private readonly _lruBudget: number

  constructor(store: SnapPivotStore, _bucket: number, lruBudget = DEFAULT_LEAF_LRU) {
    this._store = store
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
    if (ov !== undefined) return ov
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
    this._overlay.set(hex, new Uint8Array(valueRlp))
  }

  async del(keyHash32: Uint8Array): Promise<void> {
    this._overlay.set(bytesToUnprefixedHex(keyHash32), null)
  }
}
