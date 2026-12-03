import type { FlatStateManagerOpts } from '@ethereumjs/statemanager'
import { bytesToUnprefixedHex } from '@ethereumjs/util'

import { DirtyOverlayStore } from './dirtyOverlayStore.ts'
import type { SnapPivotStore } from './snapStore.ts'

export function buildCustodyFlatStateHooks(
  snapStore: SnapPivotStore,
  overlay: DirtyOverlayStore,
): Pick<
  FlatStateManagerOpts,
  'onEvictDirtyAccount' | 'onEvictDirtyStorage' | 'coldAccountLookup' | 'coldStorageLookup'
> {
  return {
    onEvictDirtyAccount: (ev) => {
      overlay.putAccount(ev.accountHashHex, ev.binary, ev.epoch)
    },
    onEvictDirtyStorage: (ev) => {
      overlay.putStorage(ev.storageKey, ev.value, ev.epoch)
    },
    coldAccountLookup: (accountHash) => {
      const hex = bytesToUnprefixedHex(accountHash)
      const hit = overlay.getAccount(hex)
      if (hit === 'tombstone') return undefined
      if (hit !== undefined) return hit
      return snapStore.lookupBinaryAccountByHash(accountHash)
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
