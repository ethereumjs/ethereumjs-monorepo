import type { Common, GenesisState } from '@ethereumjs/common'
import { MerkleStateManager } from '@ethereumjs/statemanager'
import {
  Account,
  createAddressFromString,
  hexToBytes,
  isHexString,
  unprefixedHexToBytes,
} from '@ethereumjs/util'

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
    if (typeof value === 'string') {
      balance = BigInt(value)
    } else {
      const [bal, codeHex, storage, nonceHex] = value
      if (bal !== undefined) balance = BigInt(bal)
      if (nonceHex !== undefined) nonce = BigInt(nonceHex)
      if (codeHex !== undefined) {
        code = isHexString(codeHex) ? hexToBytes(codeHex) : unprefixedHexToBytes(codeHex)
      }
      if (storage !== undefined) {
        for (const [slotKey, slotVal] of storage) {
          const slot = isHexString(slotKey) ? hexToBytes(slotKey) : unprefixedHexToBytes(slotKey)
          const slotBytes = isHexString(slotVal)
            ? hexToBytes(slotVal)
            : unprefixedHexToBytes(slotVal)
          await sm.putStorage(address, slot, slotBytes)
        }
      }
    }
    await sm.putAccount(address, new Account(nonce, balance))
    if (code !== undefined && code.length > 0) {
      await sm.putCode(address, code)
    }
  }
  return sm
}
