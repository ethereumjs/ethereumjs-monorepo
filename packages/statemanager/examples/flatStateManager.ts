import { FlatStateManager } from '@ethereumjs/statemanager'
import {
  Account,
  createAddressFromString,
  getBinaryAccountBalance,
  hexToBytes,
} from '@ethereumjs/util'
import { keccak_256 } from '@noble/hashes/sha3.js'

const main = async () => {
  const sm = new FlatStateManager()
  const address = createAddressFromString('0xa94f5374fce5edbc8e2a8697c15331677e6ebf0b')
  const slot = hexToBytes('0x0000000000000000000000000000000000000000000000000000000000000001')

  await sm.putAccount(address, new Account(1n, 5_000n))
  await sm.putCode(address, hexToBytes('0x600160005260206000f3'))
  await sm.putStorage(address, slot, hexToBytes('0x2a'))

  // Nested checkpoint / revert rolls back provisional writes without a trie
  await sm.checkpoint()
  await sm.putAccount(address, new Account(2n, 9_999n))
  await sm.revert()

  // Accounts live in a compact 104-byte BinaryAccount arena keyed by keccak256(address)
  const raw = sm.getBinaryAccountByHash(keccak_256(address.bytes))
  console.log(`Committed balance (BinaryAccount): ${getBinaryAccountBalance(raw!)}`)
  console.log(`Code bytes: ${(await sm.getCode(address)).length}`)
  console.log(`Storage[1]: ${(await sm.getStorage(address, slot))[0]}`)
}

void main()
