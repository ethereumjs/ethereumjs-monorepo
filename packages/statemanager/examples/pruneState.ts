import { createMPT } from '@ethereumjs/mpt'
import { MerkleStateManager } from '@ethereumjs/statemanager'
import { Account, MapDB, createAddressFromString, unprefixedHexToBytes } from '@ethereumjs/util'

async function main() {
  const entries = new Map<string, Uint8Array | string>()
  const trie = await createMPT({ db: new MapDB(entries), useKeyHashing: true })
  const state = new MerkleStateManager({ trie })
  const address = createAddressFromString('0x0000000000000000000000000000000000001000')

  await state.putAccount(address, new Account(0n, 100n))
  const oldest = await state.getStateRoot()
  await state.putAccount(address, new Account(0n, 200n))
  const retained = await state.getStateRoot()
  await state.putAccount(address, new Account(0n, 300n))

  const stateDBKeys = Array.from(entries.keys(), unprefixedHexToBytes)
  await state.pruneState(stateDBKeys, [retained])
  console.log('Oldest root available:', await state.hasStateRoot(oldest)) // false
  console.log('Current balance:', (await state.getAccount(address))?.balance) // 300n
  await state.setStateRoot(retained)
  console.log('Retained balance:', (await state.getAccount(address))?.balance) // 200n
}

void main()
