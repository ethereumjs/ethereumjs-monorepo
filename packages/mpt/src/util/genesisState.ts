import { RLP } from '@ethereumjs/rlp'
import {
  Account,
  hexToBytes,
  isHexString,
  unpadBytes,
  unprefixedHexToBytes,
} from '@ethereumjs/util'
import { keccak_256 } from '@noble/hashes/sha3.js'

import { MerklePatriciaTrie } from '../mpt.ts'

// biome-ignore lint/correctness/noUndeclaredDependencies: type-only import; avoids adding @ethereumjs/common as a runtime dependency
import type { AccountState, GenesisState } from '@ethereumjs/common'

/**
 * Compute the state root for a genesis allocation map.
 *
 * Builds account and storage tries with key hashing enabled.
 */
export async function genesisMPTStateRoot(genesisState: GenesisState) {
  const trie = new MerklePatriciaTrie({ useKeyHashing: true })
  for (const [key, value] of Object.entries(genesisState)) {
    const address = isHexString(key) ? hexToBytes(key) : unprefixedHexToBytes(key)
    const account = new Account()
    if (typeof value === 'string') {
      account.balance = BigInt(value)
    } else {
      const [balance, code, storage, nonce] = value as Partial<AccountState>
      if (balance !== undefined) {
        account.balance = BigInt(balance)
      }
      if (code !== undefined) {
        const codeBytes = isHexString(code) ? hexToBytes(code) : unprefixedHexToBytes(code)
        account.codeHash = keccak_256(codeBytes)
      }
      if (storage !== undefined) {
        const storageTrie = new MerklePatriciaTrie({ useKeyHashing: true })
        for (const [k, val] of storage) {
          const storageKey = isHexString(k) ? hexToBytes(k) : unprefixedHexToBytes(k)
          const storageVal = RLP.encode(
            unpadBytes(isHexString(val) ? hexToBytes(val) : unprefixedHexToBytes(val)),
          )
          await storageTrie.put(storageKey, storageVal)
        }
        account.storageRoot = storageTrie.root()
      }
      if (nonce !== undefined) {
        account.nonce = BigInt(nonce)
      }
    }
    await trie.put(address, account.serialize())
  }
  return trie.root()
}
