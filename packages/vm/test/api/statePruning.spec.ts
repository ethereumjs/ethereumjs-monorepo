import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createMPT } from '@ethereumjs/mpt'
import { CODEHASH_PREFIX, MerkleStateManager } from '@ethereumjs/statemanager'
import {
  bytesToUnprefixedHex,
  concatBytes,
  createAddressFromString,
  unprefixedHexToBytes,
} from '@ethereumjs/util'
import { Level } from 'level'
import { assert, describe, it } from 'vitest'

import { createVM } from '../../src/index.ts'

import type { DB } from '@ethereumjs/util'

describe('[VM]: state pruning', () => {
  for (const prefixStorageTrieKeys of [false, true]) {
    it(`retains selected contract states on disk with storage prefixes ${prefixStorageTrieKeys}`, async () => {
      const directory = await mkdtemp(join(tmpdir(), 'ethereumjs-pruning-'))
      const level = new Level<string, string | Uint8Array>(directory)
      const db: DB<string, string | Uint8Array> = {
        get: (key) => level.get(key),
        put: (key, value) => level.put(key, value),
        del: (key) => level.del(key),
        batch: (ops) => level.batch(ops),
        open: () => level.open(),
        shallowCopy: () => db,
      }

      try {
        const trie = await createMPT({
          db,
          useKeyHashing: true,
          useRootPersistence: true,
          cacheSize: 64,
        })
        const stateManager = new MerkleStateManager({ trie, prefixStorageTrieKeys })
        const vm = await createVM({ stateManager })
        const contract = createAddressFromString('0x0000000000000000000000000000000000001000')
        const slot = new Uint8Array(32)
        const code = (version: number) => Uint8Array.of(0x60, version, 0x00)
        const storage = (version: number) => Uint8Array.of(version)

        async function saveVersion(version: number) {
          await vm.stateManager.putCode(contract, code(version))
          await vm.stateManager.putStorage(contract, slot, storage(version))
          return vm.stateManager.getStateRoot()
        }

        const oldest = await saveVersion(1)
        const oldAccount = await vm.stateManager.getAccount(contract)
        assert.isDefined(oldAccount)
        const middle = await saveVersion(2)
        const latest = await saveVersion(3)
        const storagePrefix = stateManager.getAppliedKey(contract.bytes).slice(0, 7)
        const oldStorageKey = bytesToUnprefixedHex(
          prefixStorageTrieKeys
            ? concatBytes(storagePrefix, oldAccount.storageRoot)
            : oldAccount.storageRoot,
        )
        const oldCodeKey = bytesToUnprefixedHex(concatBytes(CODEHASH_PREFIX, oldAccount.codeHash))
        assert.isTrue(await trie.checkRoot(oldest))
        assert.isDefined(await level.get(oldStorageKey))
        assert.isDefined(await level.get(oldCodeKey))

        async function* stateDBKeys() {
          for await (const key of level.keys()) yield unprefixedHexToBytes(key)
        }

        const latestAccount = await vm.stateManager.getAccount(contract)
        assert.isDefined(latestAccount)
        const latestCodeKey = bytesToUnprefixedHex(
          concatBytes(CODEHASH_PREFIX, latestAccount.codeHash),
        )
        const latestCode = await level.get(latestCodeKey)
        assert.isDefined(latestCode)
        await level.del(latestCodeKey)
        const keysBeforePruning = await level.keys().all()
        try {
          await stateManager.pruneState(stateDBKeys(), [middle])
          assert.fail('Expected pruning to reject missing contract code')
        } catch (error) {
          assert.match((error as Error).message, /Missing or invalid contract code/)
        }
        assert.deepEqual(await level.keys().all(), keysBeforePruning)
        await level.put(latestCodeKey, latestCode)

        assert.isAbove(await stateManager.pruneState(stateDBKeys(), [middle]), 0)
        assert.isFalse(await trie.checkRoot(oldest))
        assert.isUndefined(await level.get(oldStorageKey))
        assert.isUndefined(await level.get(oldCodeKey))

        const reopenedTrie = await createMPT({ db, useKeyHashing: true, useRootPersistence: true })
        const reopened = await createVM({
          stateManager: new MerkleStateManager({ trie: reopenedTrie, prefixStorageTrieKeys }),
        })
        assert.deepEqual(await reopened.stateManager.getStateRoot(), latest)
        assert.deepEqual(await reopened.stateManager.getCode(contract), code(3))
        assert.deepEqual(await reopened.stateManager.getStorage(contract, slot), storage(3))

        await reopened.stateManager.setStateRoot(middle)
        assert.deepEqual(await reopened.stateManager.getCode(contract), code(2))
        assert.deepEqual(await reopened.stateManager.getStorage(contract, slot), storage(2))
      } finally {
        await level.close()
        await rm(directory, { recursive: true, force: true })
      }
    })
  }
})
