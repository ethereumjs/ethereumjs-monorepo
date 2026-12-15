import { bytesToUnprefixedHex } from '@ethereumjs/util'

const DEFAULT_BYTE_BUDGET = 32 * 1024 * 1024

/** Byte-budget LRU for multiplexed trie nodes (WP-18). */
export class GlobalNodeCache {
  private readonly _budget: number
  private _used = 0
  private readonly _map = new Map<string, Uint8Array>()

  constructor(byteBudget = DEFAULT_BYTE_BUDGET) {
    this._budget = Math.max(1024, byteBudget)
  }

  cacheKey(nsKind: number, accountHash: Uint8Array, pathKey: Uint8Array): string {
    return `${nsKind}:${bytesToUnprefixedHex(accountHash)}:${bytesToUnprefixedHex(pathKey)}`
  }

  get(key: string): Uint8Array | undefined {
    const hit = this._map.get(key)
    if (hit === undefined) return undefined
    this._map.delete(key)
    this._map.set(key, hit)
    return new Uint8Array(hit)
  }

  put(key: string, bytes: Uint8Array): void {
    const owned = new Uint8Array(bytes.length)
    owned.set(bytes)
    const prev = this._map.get(key)
    if (prev !== undefined) {
      this._used -= prev.length
      this._map.delete(key)
    }
    this._map.set(key, owned)
    this._used += owned.length
    while (this._used > this._budget && this._map.size > 0) {
      const oldest = this._map.keys().next().value
      if (oldest === undefined) break
      const evicted = this._map.get(oldest)
      this._map.delete(oldest)
      if (evicted !== undefined) this._used -= evicted.length
    }
  }

  delete(key: string): void {
    const prev = this._map.get(key)
    if (prev !== undefined) {
      this._used -= prev.length
      this._map.delete(key)
    }
  }
}
