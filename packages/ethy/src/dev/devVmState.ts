import { MerkleStateManager } from '@ethereumjs/statemanager'
import {
  Account,
  createAddressFromString,
  hexToBytes,
  isHexString,
  setLengthLeft,
  unpadBytes,
  unprefixedHexToBytes,
} from '@ethereumjs/util'

import type { Common, GenesisState } from '@ethereumjs/common'

/** Merkle state for `buildBlock` (FlatStateManager has no `getStateRoot`). */
export async function createDevSealingStateManager(
  common: Common,
  alloc: GenesisState,
): Promise<MerkleStateManager> {
  const sm = new MerkleStateManager({ common })
  for (const [key, value] of Object.entries(alloc)) {
    const address = createAddressFromString(key.startsWith('0x') ? key : `0x${key}`)
    let nonce = 0n
    let balance = 0n
    let code: Uint8Array | undefined
    let storage: Array<[string, string]> | undefined
    if (typeof value === 'string') {
      balance = BigInt(value)
    } else {
      const [bal, codeHex, stor, nonceHex] = value
      if (bal !== undefined) balance = BigInt(bal)
      if (nonceHex !== undefined) nonce = BigInt(nonceHex)
      if (codeHex !== undefined) {
        code = isHexString(codeHex) ? hexToBytes(codeHex) : unprefixedHexToBytes(codeHex)
      }
      storage = stor
    }
    // Account MUST be written before code and storage so `putAccount` does not reset storageRoot.
    await sm.putAccount(address, new Account(nonce, balance))
    if (code !== undefined && code.length > 0) {
      await sm.putCode(address, code)
    }
    if (storage !== undefined) {
      for (const [slotKey, slotVal] of storage) {
        const slot = setLengthLeft(
          isHexString(slotKey) ? hexToBytes(slotKey) : unprefixedHexToBytes(slotKey),
          32,
        )
        const slotBytes = unpadBytes(
          isHexString(slotVal) ? hexToBytes(slotVal) : unprefixedHexToBytes(slotVal),
        )
        await sm.putStorage(address, slot, slotBytes)
      }
    }
  }
  await sm.flush()
  return sm
}
