import { EthereumJSErrorWithoutCode, bytesToHex } from '@ethereumjs/util'

import type { Address } from '@ethereumjs/util'
import type { TransientStorageInterface } from '../types.ts'

const ZERO_32 = new Uint8Array(32)

interface TransientStorageModification {
  addrKey: string
  slotKey: string
  prev: Uint8Array
}

/**
 * EIP-1153 transient storage with flat undo checkpoints.
 */
export class BinaryTransientStorage implements TransientStorageInterface {
  private _storage: Map<string, Map<string, Uint8Array>> = new Map()
  private _undo: TransientStorageModification[] = []
  private _indices: number[] = [0]

  public get(addr: Address, key: Uint8Array): Uint8Array {
    return this.getBytes(unprefixedFromAddress(addr), key)
  }

  public put(addr: Address, key: Uint8Array, value: Uint8Array): void {
    this.putBytes(unprefixedFromAddress(addr), key, value)
  }

  public getBytes(addr: Uint8Array, key: Uint8Array): Uint8Array {
    const addrKey = addressKey(addr)
    const map = this._storage.get(addrKey)
    if (!map) {
      return ZERO_32
    }
    const value = map.get(bytesToHex(key))
    if (!value) {
      return ZERO_32
    }
    return value
  }

  public putBytes(addr: Uint8Array, key: Uint8Array, value: Uint8Array): void {
    if (key.length !== 32) {
      throw EthereumJSErrorWithoutCode('Transient storage key must be 32 bytes long')
    }
    if (value.length > 32) {
      throw EthereumJSErrorWithoutCode('Transient storage value cannot be longer than 32 bytes')
    }
    const addrKey = addressKey(addr)
    if (!this._storage.has(addrKey)) {
      this._storage.set(addrKey, new Map())
    }
    const map = this._storage.get(addrKey)!
    const slotKey = bytesToHex(key)
    const prev = map.get(slotKey) ?? ZERO_32
    this._undo.push({ addrKey, slotKey, prev })
    map.set(slotKey, value)
  }

  public commit(): void {
    if (this._indices.length === 0) {
      throw EthereumJSErrorWithoutCode('Nothing to commit')
    }
    this._indices.pop()
  }

  public checkpoint(): void {
    this._indices.push(this._undo.length)
  }

  public revert(): void {
    const lastCheckpoint = this._indices.pop()
    if (typeof lastCheckpoint === 'undefined') {
      throw EthereumJSErrorWithoutCode('Nothing to revert')
    }
    for (let i = this._undo.length - 1; i >= lastCheckpoint; i--) {
      const { addrKey, slotKey, prev } = this._undo[i]
      this._storage.get(addrKey)!.set(slotKey, prev)
    }
    this._undo.splice(lastCheckpoint, this._undo.length - lastCheckpoint)
  }

  public toJSON(): { [address: string]: { [key: string]: string } } {
    const result: { [address: string]: { [key: string]: string } } = {}
    for (const [address, map] of this._storage.entries()) {
      result[address] = {}
      for (const [key, value] of map.entries()) {
        result[address][key] = bytesToHex(value)
      }
    }
    return result
  }

  public clear(): void {
    this._storage = new Map()
    this._undo = []
  }
}

function addressKey(addr: Uint8Array): string {
  return bytesToHex(addr)
}

function unprefixedFromAddress(addr: Address): Uint8Array {
  return addr.bytes
}
