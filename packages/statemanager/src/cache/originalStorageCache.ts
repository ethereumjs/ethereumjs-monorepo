import { bytesToBigInt } from '@ethereumjs/util'

import type { Address } from '@ethereumjs/util'

type getStorage = (address: Address, key: Uint8Array) => Promise<Uint8Array>

/**
 * Helper class to cache original storage values (so values already being present in
 * the pre-state of a call), mainly for correct gas cost calculation in EVM/VM.
 *
 * TODO: Usage of this class is very implicit through the injected `getStorage()`
 * method bound to the calling state manager. It should be examined if there are alternative
 * designs being more transparent and direct along the next breaking release round.
 *
 */
export class OriginalStorageCache {
  private map: Map<bigint, Map<bigint, Uint8Array>>
  private getStorage: getStorage
  constructor(getStorage: getStorage) {
    this.map = new Map()
    this.getStorage = getStorage
  }

  /**
   * Returns a cached original value without inserting or calling `getStorage`.
   */
  peek(addressBytes: Uint8Array, key: Uint8Array): Uint8Array | undefined {
    const map = this.map.get(bytesToBigInt(addressBytes))
    if (map === undefined) return undefined
    return map.get(bytesToBigInt(key))
  }

  /**
   * Records an original value with the same "set only if absent" rule as {@link put}.
   */
  remember(addressBytes: Uint8Array, key: Uint8Array, value: Uint8Array): void {
    const addrKey = bytesToBigInt(addressBytes)
    let map = this.map.get(addrKey)
    if (map === undefined) {
      map = new Map()
      this.map.set(addrKey, map)
    }
    const slotKey = bytesToBigInt(key)
    if (!map.has(slotKey)) {
      map.set(slotKey, value)
    }
  }

  async get(address: Address, key: Uint8Array): Promise<Uint8Array> {
    const addrKey = bytesToBigInt(address.bytes)
    const map = this.map.get(addrKey)
    if (map !== undefined) {
      const value = map.get(bytesToBigInt(key))
      if (value !== undefined) {
        return value
      }
    }
    const value = await this.getStorage(address, key)
    this.put(address, key, value)
    return value
  }

  put(address: Address, key: Uint8Array, value: Uint8Array) {
    const addrKey = bytesToBigInt(address.bytes)
    let map = this.map.get(addrKey)
    if (map === undefined) {
      map = new Map()
      this.map.set(addrKey, map)
    }
    const slotKey = bytesToBigInt(key)
    if (map.has(slotKey) === false) {
      map.set(slotKey, value)
    }
  }

  clear(): void {
    this.map = new Map()
  }

  /** Drop a cached original value for one address/slot pair (reorg open-world eviction). */
  forget(address: Address, key: Uint8Array): void {
    const addrKey = bytesToBigInt(address.bytes)
    const map = this.map.get(addrKey)
    if (map === undefined) return
    map.delete(bytesToBigInt(key))
    if (map.size === 0) this.map.delete(addrKey)
  }
}
