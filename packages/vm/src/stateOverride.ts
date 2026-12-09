import type { StateManagerInterface } from '@ethereumjs/common'
import {
  createAccount,
  createAddressFromString,
  parseRpcData,
  parseRpcQuantity,
  unpadBytes,
} from '@ethereumjs/util'

import type { Address } from '@ethereumjs/util'

const MAX_UINT64 = (1n << 64n) - 1n
const MAX_UINT256 = (1n << 256n) - 1n

/** Per-account fields accepted by {@link applyStateOverride}. */
export type StateOverrideAccount = {
  balance?: unknown
  nonce?: unknown
  code?: unknown
  state?: unknown
  stateDiff?: unknown
}

/** Address-keyed, Geth-compatible state override set. */
export type StateOverride = Record<string, StateOverrideAccount>

/** Safety limits for applying untrusted state override input. */
export type StateOverrideLimits = {
  maxAccounts?: number
  maxStorageSlotsPerAccount?: number
  maxCodeBytes?: number
}

type NormalizedOverride = {
  address: Address
  balance?: bigint
  nonce?: bigint
  code?: Uint8Array
  clearStorage: boolean
  storage: Array<{ key: Uint8Array; value: Uint8Array }>
}

function failure(reason: string): { ok: false; reason: string } {
  return { ok: false, reason }
}

/**
 * Apply Geth-compatible account and storage overrides to a state manager.
 *
 * Input is fully validated before any state is changed. `state` replaces storage,
 * while `stateDiff` updates selected slots; supplying both for one account is invalid.
 */
export async function applyStateOverride(
  stateManager: StateManagerInterface,
  overrides: unknown,
  limits: StateOverrideLimits = {},
): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (overrides === undefined || overrides === null) return { ok: true }
  if (typeof overrides !== 'object' || Array.isArray(overrides)) {
    return failure('Invalid state override')
  }

  const maxAccounts = limits.maxAccounts ?? 64
  const maxStorageSlots = limits.maxStorageSlotsPerAccount ?? 256
  const maxCodeBytes = limits.maxCodeBytes ?? 48 * 1024
  if (
    !Number.isInteger(maxAccounts) ||
    maxAccounts < 0 ||
    !Number.isInteger(maxStorageSlots) ||
    maxStorageSlots < 0 ||
    !Number.isInteger(maxCodeBytes) ||
    maxCodeBytes < 0
  ) {
    return failure('Invalid state override limits')
  }
  const entries = Object.entries(overrides as Record<string, unknown>)
  if (entries.length > maxAccounts) {
    return failure(`Too many state override accounts (max ${maxAccounts})`)
  }

  const normalized: NormalizedOverride[] = []
  for (const [addressHex, rawFields] of entries) {
    if (rawFields === null || typeof rawFields !== 'object' || Array.isArray(rawFields)) {
      return failure(`Invalid state override entry for ${addressHex}`)
    }
    let address: Address
    try {
      address = createAddressFromString(addressHex)
    } catch {
      return failure(`Invalid state override address ${addressHex}`)
    }

    const fields = rawFields as StateOverrideAccount
    const hasState = fields.state !== undefined
    const hasStateDiff = fields.stateDiff !== undefined
    if (hasState && hasStateDiff) {
      return failure('state and stateDiff are mutually exclusive per account')
    }

    const balance =
      fields.balance === undefined
        ? undefined
        : parseRpcQuantity(fields.balance, { max: MAX_UINT256 })
    if (fields.balance !== undefined && balance === undefined) {
      return failure(`Invalid balance override for ${addressHex}`)
    }
    const nonce =
      fields.nonce === undefined ? undefined : parseRpcQuantity(fields.nonce, { max: MAX_UINT64 })
    if (fields.nonce !== undefined && nonce === undefined) {
      return failure(`Invalid nonce override for ${addressHex}`)
    }
    const code =
      fields.code === undefined ? undefined : parseRpcData(fields.code, { maxBytes: maxCodeBytes })
    if (fields.code !== undefined && code === undefined) {
      return failure(`Invalid code override for ${addressHex}`)
    }

    const rawStorage = hasState ? fields.state : fields.stateDiff
    if (
      rawStorage !== undefined &&
      (rawStorage === null || typeof rawStorage !== 'object' || Array.isArray(rawStorage))
    ) {
      return failure(`Invalid storage override for ${addressHex}`)
    }
    const storageEntries = Object.entries((rawStorage ?? {}) as Record<string, unknown>)
    if (storageEntries.length > maxStorageSlots) {
      return failure(`Too many storage slots for ${addressHex} (max ${maxStorageSlots})`)
    }
    const storage: NormalizedOverride['storage'] = []
    for (const [keyHex, valueHex] of storageEntries) {
      const key = parseRpcData(keyHex, { exactBytes: 32 })
      if (key === undefined) return failure(`Invalid storage key for ${addressHex}`)
      const value = parseRpcData(valueHex, { exactBytes: 32 })
      if (value === undefined) return failure(`Invalid storage value for ${addressHex}`)
      storage.push({ key, value })
    }
    normalized.push({ address, balance, nonce, code, clearStorage: hasState, storage })
  }

  for (const entry of normalized) {
    const account =
      (await stateManager.getAccount(entry.address)) ?? createAccount({ nonce: 0n, balance: 0n })
    if (entry.balance !== undefined) account.balance = entry.balance
    if (entry.nonce !== undefined) account.nonce = entry.nonce
    await stateManager.putAccount(entry.address, account)
    if (entry.code !== undefined) await stateManager.putCode(entry.address, entry.code)
    if (entry.clearStorage) await stateManager.clearStorage(entry.address)
    for (const { key, value } of entry.storage) {
      await stateManager.putStorage(entry.address, key, unpadBytes(value))
    }
  }
  return { ok: true }
}
