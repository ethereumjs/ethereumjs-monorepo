import type { FlatStateManagerOpts } from '@ethereumjs/statemanager'
import { bytesToUnprefixedHex, unprefixedHexToBytes } from '@ethereumjs/util'

import { DirtyOverlayStore } from './dirtyOverlayStore.ts'
import type { SnapPivotStore } from './snapStore.ts'

export function buildCustodyFlatStateHooks(
  snapStore: SnapPivotStore,
  overlay: DirtyOverlayStore,
): Pick<
  FlatStateManagerOpts,
  | 'onEvictDirtyAccount'
  | 'onEvictDirtyStorage'
  | 'onEvictDirtyCode'
  | 'coldAccountLookup'
  | 'coldAccountBatchLookup'
  | 'coldStorageLookup'
> {
  return {
    onEvictDirtyAccount: (ev) => {
      overlay.putAccount(ev.accountHashHex, ev.binary, ev.epoch)
    },
    onEvictDirtyStorage: (ev) => {
      overlay.putStorage(ev.storageKey, ev.value, ev.epoch)
    },
    onEvictDirtyCode: (ev) => {
      try {
        snapStore.appendCode(unprefixedHexToBytes(ev.codeHashHex), ev.bytecode)
      } catch {
        // Best-effort durable spillover when resident bytecode cache trims.
      }
    },
    coldAccountLookup: (accountHash) => {
      const hex = bytesToUnprefixedHex(accountHash)
      const hit = overlay.getAccount(hex)
      if (hit === 'tombstone') return undefined
      if (hit !== undefined) return hit
      return snapStore.lookupBinaryAccountByHash(accountHash)
    },
    coldAccountBatchLookup: async (accountHashes) => {
      const out = new Map<string, Uint8Array>()
      const remaining: Uint8Array[] = []
      for (const h of accountHashes) {
        const hex = bytesToUnprefixedHex(h)
        const hit = overlay.getAccount(hex)
        if (hit === 'tombstone') continue
        if (hit !== undefined) {
          out.set(hex, hit)
          continue
        }
        remaining.push(h)
      }
      if (remaining.length > 0) {
        const fromDisk = await snapStore.lookupBinaryAccountsBatchAsync(remaining)
        for (const [k, v] of fromDisk) {
          if (v !== undefined && !out.has(k)) out.set(k, v)
        }
      }
      return out
    },
    coldStorageLookup: (accountHash, slotHash) => {
      const key = `${bytesToUnprefixedHex(accountHash)}:${bytesToUnprefixedHex(slotHash)}`
      const hit = overlay.getStorage(key)
      if (hit === 'tombstone') return new Uint8Array(0)
      if (hit !== undefined) return hit
      return snapStore.lookupStorageByHash(accountHash, slotHash)
    },
  }
}
