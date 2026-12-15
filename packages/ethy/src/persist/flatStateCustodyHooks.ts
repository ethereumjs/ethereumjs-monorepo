import { bytesToUnprefixedHex, unprefixedHexToBytes } from '@ethereumjs/util'

import type { FlatStateManagerOpts } from '@ethereumjs/statemanager'
import type { DirtyOverlayStore } from './dirtyOverlayStore.ts'
import type { SnapPivotStore } from './snapStore.ts'

function bucketIndexFromHexKey(key: string): number | undefined {
  if (key.length === 0) return undefined
  const nibble = Number.parseInt(key.slice(0, 1), 16)
  return Number.isNaN(nibble) || nibble < 0 || nibble > 15 ? undefined : nibble
}

export function buildCustodyFlatStateHooks(
  snapStore: SnapPivotStore,
  overlay: DirtyOverlayStore,
  opts?: {
    /** When provided, only persist evicted dirty accounts/storage for matching buckets. */
    shouldPersistBucket?: (bucketIndex: number) => boolean
  },
): Pick<
  FlatStateManagerOpts,
  | 'onEvictDirtyAccount'
  | 'onEvictDirtyStorage'
  | 'onEvictDirtyCode'
  | 'coldAccountLookup'
  | 'coldAccountBatchLookup'
  | 'coldStorageLookup'
> {
  const shouldPersist = opts?.shouldPersistBucket
  return {
    onEvictDirtyAccount: (ev) => {
      if (shouldPersist !== undefined) {
        const bucket = bucketIndexFromHexKey(ev.accountHashHex)
        if (bucket === undefined || !shouldPersist(bucket)) return
      }
      overlay.putAccount(ev.accountHashHex, ev.binary, ev.epoch)
    },
    onEvictDirtyStorage: (ev) => {
      if (shouldPersist !== undefined) {
        const bucket = bucketIndexFromHexKey(ev.storageKey)
        if (bucket === undefined || !shouldPersist(bucket)) return
      }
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
