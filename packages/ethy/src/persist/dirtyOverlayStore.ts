import { BINARY_ACCOUNT_SIZE } from '@ethereumjs/util'

/** In-memory dirty overlay keyed by account hash hex and `accountHex:slotHex` storage keys. */
export class DirtyOverlayStore {
  private readonly _accounts = new Map<string, Uint8Array | null>()
  private readonly _storage = new Map<string, Uint8Array | null>()

  putAccount(accountHashHex: string, binary: Uint8Array | undefined, _epoch: number): void {
    if (binary === undefined) {
      this._accounts.set(accountHashHex, null)
      return
    }
    if (binary.length !== BINARY_ACCOUNT_SIZE) return
    this._accounts.set(accountHashHex, new Uint8Array(binary))
  }

  putStorage(storageKey: string, value: Uint8Array | undefined, _epoch: number): void {
    if (value === undefined || value.length === 0) {
      this._storage.set(storageKey, null)
      return
    }
    this._storage.set(storageKey, new Uint8Array(value))
  }

  getAccount(accountHashHex: string): Uint8Array | undefined | 'tombstone' {
    if (!this._accounts.has(accountHashHex)) return undefined
    const row = this._accounts.get(accountHashHex)
    if (row === null) return 'tombstone'
    return row
  }

  getStorage(storageKey: string): Uint8Array | undefined | 'tombstone' {
    if (!this._storage.has(storageKey)) return undefined
    const row = this._storage.get(storageKey)
    if (row === null) return 'tombstone'
    return row
  }

  pruneAccountsBeforeEpoch(_epoch: number): void {
    // Macro export truncation hook (WP-19): epoch-aware overlay drop lands with G=1,024 export.
  }
}
