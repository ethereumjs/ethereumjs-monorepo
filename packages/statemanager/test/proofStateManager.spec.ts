import { MerklePatriciaTrie, createMPT } from '@ethereumjs/mpt'
import {
  Account,
  Address,
  KECCAK256_RLP,
  bytesToHex,
  bytesToUnprefixedHex,
  createAddressFromPrivateKey,
  createAddressFromString,
  createZeroAddress,
  equalsBytes,
  hexToBytes,
  randomBytes,
} from '@ethereumjs/util'
import { keccak_256 } from '@noble/hashes/sha3.js'
import { assert, describe, it } from 'vitest'

import { Caches, MerkleStateManager } from '../src/index.ts'
import {
  addMerkleStateProofData,
  addMerkleStateStorageProof,
  fromMerkleStateProof,
  getMerkleStateProof,
  verifyMerkleStateProof,
} from '../src/proof/index.ts'

import { ropstenContractWithStorageData } from './testdata/ropsten_contractWithStorage.ts'
import { ropstenNonexistentAccountData } from './testdata/ropsten_nonexistentAccount.ts'
import { ropstenValidAccountData } from './testdata/ropsten_validAccount.ts'

import type { Proof } from '@ethereumjs/common'
import type { PrefixedHexString } from '@ethereumjs/util'

describe('[StateManager/Proof]: RPC and local proofs', () => {
  it(`returns quantity-encoded RPC representation`, async () => {
    const address = createZeroAddress()
    const key = new Uint8Array(32)
    const stateManager = new MerkleStateManager()

    const proof = await getMerkleStateProof(stateManager, address, [key])
    assert.strictEqual(proof.balance, '0x0', 'Balance is in quantity-encoded RPC representation')
    assert.strictEqual(proof.nonce, '0x0', 'Nonce is in quantity-encoded RPC representation')
  })

  it(`return the right storage root / account root`, async () => {
    const address = createZeroAddress()
    const key = new Uint8Array(32)
    const stateManager = new MerkleStateManager()

    await stateManager.putAccount(address, new Account(BigInt(100), BigInt(200)))
    const storageRoot = (await stateManager.getAccount(address))!.storageRoot

    await stateManager.putStorage(address, key, new Uint8Array([10]))

    const proof = await getMerkleStateProof(stateManager, address, [key])
    assert.isFalse(equalsBytes(hexToBytes(proof.storageHash), storageRoot))
  })

  it(`returns quantity-encoded RPC representation for existing accounts`, async () => {
    const address = createZeroAddress()
    const key = new Uint8Array(32)
    const stateManager = new MerkleStateManager()

    const account = new Account()
    await stateManager.putAccount(address, account)

    const proof = await getMerkleStateProof(stateManager, address, [key])
    assert.strictEqual(proof.balance, '0x0', 'Balance is in quantity-encoded RPC representation')
    assert.strictEqual(proof.nonce, '0x0', 'Nonce is in quantity-encoded RPC representation')

    account.balance = BigInt(1)
    await stateManager.putAccount(address, account)

    const proof2 = await getMerkleStateProof(stateManager, address, [key])
    assert.strictEqual(proof2.balance, '0x1', 'Balance correctly encoded')
    assert.strictEqual(proof2.nonce, '0x0', 'Nonce is in quantity-encoded RPC representation')

    account.balance = BigInt(0)
    account.nonce = BigInt(1)
    await stateManager.putAccount(address, account)

    const proof3 = await getMerkleStateProof(stateManager, address, [key])
    assert.strictEqual(proof3.balance, '0x0', 'Balance is in quantity-encoded RPC representation')
    assert.strictEqual(proof3.nonce, '0x1', 'Nonce is correctly encoded')
  })

  it(`get and verify EIP 1178 proofs`, async () => {
    const address = createZeroAddress()
    const key = new Uint8Array(32)
    const value = hexToBytes('0x0000aabb00')
    const code = hexToBytes('0x6000')
    const stateManager = new MerkleStateManager()
    await stateManager.checkpoint()
    await stateManager.putAccount(address, new Account())
    await stateManager.putStorage(address, key, value)
    await stateManager.putCode(address, code)
    const account = await stateManager.getAccount(address)
    account!.balance = BigInt(1)
    account!.nonce = BigInt(2)
    await stateManager.putAccount(address, account!)
    const address2 = new Address(hexToBytes(`0x${'20'.repeat(20)}`))
    const account2 = await stateManager.getAccount(address2)
    account!.nonce = BigInt(2)
    await stateManager.putAccount(address2, account2!)
    await stateManager.commit()
    await stateManager.flush()

    const proof = await getMerkleStateProof(stateManager, address, [key])
    assert.isTrue(await verifyMerkleStateProof(stateManager, proof))
    const nonExistenceProof = await getMerkleStateProof(
      stateManager,
      createAddressFromPrivateKey(randomBytes(32)),
    )
    assert.strictEqual(
      await verifyMerkleStateProof(stateManager, nonExistenceProof),
      true,
      'verified proof of non-existence of account',
    )
  })

  it(`reports data equal to geth output for EIP 1178 proofs`, async () => {
    // Data source: Ropsten, retrieved with Geth eth_getProof
    // Block: 11098094 (hash 0x1d9ea6981b8093a2b63f22f74426ceb6ba1acae3fddd7831442bbeba3fa4f146)
    // Account: 0xc626553e7c821d0f8308c28d56c60e3c15f8d55a
    // Storage slots: empty list
    const address = createAddressFromString('0xc626553e7c821d0f8308c28d56c60e3c15f8d55a')
    const trie = await createMPT({ useKeyHashing: true })
    const stateManager = new MerkleStateManager({ trie })
    // Dump all the account proof data in the DB
    let stateRoot: Uint8Array | undefined
    for (const proofData of ropstenValidAccountData.accountProof) {
      const bufferData = hexToBytes(proofData)
      const key = keccak_256(bufferData)
      if (stateRoot === undefined) {
        stateRoot = key
      }
      await trie['_db'].put(key, bufferData)
    }
    trie.root(stateRoot!)
    const proof = await getMerkleStateProof(stateManager, address)
    assert.deepEqual(ropstenValidAccountData, proof)
    assert.isTrue(await verifyMerkleStateProof(stateManager, ropstenValidAccountData))
  })

  it('reports data equal to geth output for EIP 1178 proofs - nonexistent account', async () => {
    // Data source: Ropsten, retrieved with Geth eth_getProof
    // Block: 11098094 (hash 0x1d9ea6981b8093a2b63f22f74426ceb6ba1acae3fddd7831442bbeba3fa4f146)
    // Account: 0x68268f12253f69f66b188c95b8106b2f847859fc (this account does not exist)
    // Storage slots: empty list
    const address = createAddressFromString('0x68268f12253f69f66b188c95b8106b2f847859fc')
    const trie = new MerklePatriciaTrie({ useKeyHashing: true })
    const stateManager = new MerkleStateManager({ trie })
    // Dump all the account proof data in the DB
    let stateRoot: Uint8Array | undefined
    for (const proofData of ropstenNonexistentAccountData.accountProof) {
      const bufferData = hexToBytes(proofData)
      const key = keccak_256(bufferData)
      if (stateRoot === undefined) {
        stateRoot = key
      }
      await trie['_db'].put(key, bufferData)
    }
    trie.root(stateRoot!)
    const proof = await getMerkleStateProof(stateManager, address)
    assert.deepEqual(ropstenNonexistentAccountData, proof)
    assert.isTrue(await verifyMerkleStateProof(stateManager, ropstenNonexistentAccountData))
  })

  it('reports data equal to geth output for EIP 1178 proofs - account with storage', async () => {
    // Data source: Ropsten, retrieved with Geth eth_getProof
    // eth.getProof("0x2D80502854FC7304c3E3457084DE549f5016B73f", ["0x1e8bf26b05059b66f11b6e0c5b9fe941f81181d6cc9f2af65ccee86e95cea1ca", "0x1e8bf26b05059b66f11b6e0c5b9fe941f81181d6cc9f2af65ccee86e95cea1cb"], 11098094)
    // Note: the first slot has a value, but the second slot is empty
    // Note: block hash 0x1d9ea6981b8093a2b63f22f74426ceb6ba1acae3fddd7831442bbeba3fa4f146
    const address = createAddressFromString('0x2D80502854FC7304c3E3457084DE549f5016B73f')
    const trie = new MerklePatriciaTrie({ useKeyHashing: true })
    const stateManager = new MerkleStateManager({ trie })
    // Dump all the account proof data in the DB
    let stateRoot: Uint8Array | undefined
    for (const proofData of ropstenContractWithStorageData.accountProof) {
      const bufferData = hexToBytes(proofData)
      const key = keccak_256(bufferData)
      if (stateRoot === undefined) {
        stateRoot = key
      }
      await trie['_db'].put(key, bufferData)
    }
    const storageRoot = ropstenContractWithStorageData.storageHash
    const storageTrie = new MerklePatriciaTrie({ useKeyHashing: true })
    const storageKeys: Uint8Array[] = []
    for (const storageProofsData of ropstenContractWithStorageData.storageProof) {
      storageKeys.push(hexToBytes(storageProofsData.key))
      for (const storageProofData of storageProofsData.proof) {
        const key = keccak_256(hexToBytes(storageProofData))
        await storageTrie['_db'].put(key, hexToBytes(storageProofData))
      }
    }
    storageTrie.root(hexToBytes(storageRoot))
    const addressHex = bytesToUnprefixedHex(keccak_256(address.bytes))
    stateManager['_storageTries'][addressHex] = storageTrie
    trie.root(stateRoot!)

    const proof = await getMerkleStateProof(stateManager, address, storageKeys)
    assert.deepEqual(ropstenContractWithStorageData, proof)
    await verifyMerkleStateProof(stateManager, ropstenContractWithStorageData)
  })

  it(`throws on invalid proofs - existing accounts/slots`, async () => {
    // Data source: Ropsten, retrieved with Geth eth_getProof
    // eth.getProof("0x2D80502854FC7304c3E3457084DE549f5016B73f", ["0x1e8bf26b05059b66f11b6e0c5b9fe941f81181d6cc9f2af65ccee86e95cea1ca", "0x1e8bf26b05059b66f11b6e0c5b9fe941f81181d6cc9f2af65ccee86e95cea1cb"], 11098094)
    // Note: the first slot has a value, but the second slot is empty
    // Note: block hash 0x1d9ea6981b8093a2b63f22f74426ceb6ba1acae3fddd7831442bbeba3fa4f146
    const address = createAddressFromString('0x2D80502854FC7304c3E3457084DE549f5016B73f')
    const trie = new MerklePatriciaTrie({ useKeyHashing: true })
    const stateManager = new MerkleStateManager({ trie })
    // Dump all the account proof data in the DB
    let stateRoot: Uint8Array | undefined
    for (const proofData of ropstenContractWithStorageData.accountProof) {
      const bufferData = hexToBytes(proofData)
      const key = keccak_256(bufferData)
      if (stateRoot === undefined) {
        stateRoot = key
      }
      await trie['_db'].put(key, bufferData)
    }
    const storageRoot = ropstenContractWithStorageData.storageHash
    const storageTrie = new MerklePatriciaTrie({ useKeyHashing: true })
    const storageKeys: Uint8Array[] = []
    for (const storageProofsData of ropstenContractWithStorageData.storageProof) {
      storageKeys.push(hexToBytes(storageProofsData.key))
      for (const storageProofData of storageProofsData.proof) {
        const key = keccak_256(hexToBytes(storageProofData))
        await storageTrie['_db'].put(key, hexToBytes(storageProofData))
      }
    }
    storageTrie.root(hexToBytes(storageRoot))
    const addressHex = bytesToHex(address.bytes)
    stateManager['_storageTries'][addressHex] = storageTrie
    trie.root(stateRoot!)

    // tamper with account data
    const testData = { ...ropstenContractWithStorageData }
    for (const tamper of ['nonce', 'balance', 'codeHash', 'storageHash']) {
      const original = testData[tamper as keyof typeof testData] as PrefixedHexString
      try {
        ;(testData[tamper as keyof typeof testData] as PrefixedHexString) =
          `0x9${original.slice(3)}`
        await verifyMerkleStateProof(stateManager, testData)
        // note: this implicitly means that newField !== original,
        // if newField === original then the proof would be valid and test would fail
        assert.fail('should throw')
      } catch {
        assert.isTrue(true, 'threw on invalid proof')
      } finally {
        ;(testData[tamper as keyof typeof testData] as PrefixedHexString) = original
      }
    }

    // tamper with storage slots
    for (const slot of testData.storageProof) {
      const original = slot.value
      slot.value = `0x9${original.slice(3)}`
      try {
        await verifyMerkleStateProof(stateManager, testData)
        assert.fail('should throw')
      } catch {
        assert.isTrue(true, 'threw on invalid proof')
      } finally {
        slot.value = original
      }
    }
  })

  it(`throws on invalid proofs - nonexistent account`, async () => {
    // Data source: Ropsten, retrieved with Geth eth_getProof
    // eth.getProof("0x2D80502854FC7304c3E3457084DE549f5016B73f", ["0x1e8bf26b05059b66f11b6e0c5b9fe941f81181d6cc9f2af65ccee86e95cea1ca", "0x1e8bf26b05059b66f11b6e0c5b9fe941f81181d6cc9f2af65ccee86e95cea1cb"], 11098094)
    // Note: the first slot has a value, but the second slot is empty
    // Note: block hash 0x1d9ea6981b8093a2b63f22f74426ceb6ba1acae3fddd7831442bbeba3fa4f146
    const address = createAddressFromString('0x68268f12253f69f66b188c95b8106b2f847859fc')
    const trie = new MerklePatriciaTrie({ useKeyHashing: true })
    const stateManager = new MerkleStateManager({ trie })
    // Dump all the account proof data in the DB
    let stateRoot: Uint8Array | undefined
    for (const proofData of ropstenNonexistentAccountData.accountProof) {
      const bufferData = hexToBytes(proofData)
      const key = keccak_256(bufferData)
      if (stateRoot === undefined) {
        stateRoot = key
      }
      await trie['_db'].put(key, bufferData)
    }
    const storageRoot = ropstenNonexistentAccountData.storageHash
    const storageTrie = new MerklePatriciaTrie({ useKeyHashing: true })
    storageTrie.root(hexToBytes(storageRoot))
    const addressHex = bytesToHex(address.bytes)
    stateManager['_storageTries'][addressHex] = storageTrie
    trie.root(stateRoot!)

    // tamper with account data
    const testdata = { ...(ropstenNonexistentAccountData as any) }
    for (const tamper of ['nonce', 'balance', 'codeHash', 'storageHash']) {
      const original = testdata[tamper]
      try {
        const newField = `0x9${original.slice(3)}`
        testdata[tamper] = newField
        await verifyMerkleStateProof(stateManager, testdata)
        // note: this implicitly means that newField !== original,
        // if newField === original then the proof would be valid and test would fail
        assert.fail('should throw')
      } catch {
        assert.isTrue(true, 'threw on invalid proof')
      } finally {
        // restore original valid proof
        testdata[tamper] = original
      }
    }
  })

  it(`throws on storage proofs from a trie other than the account's storage trie`, async () => {
    const address = new Address(hexToBytes(`0x${'aa'.repeat(20)}`))
    const key = new Uint8Array(32)

    const stateManager = new MerkleStateManager()
    await stateManager.putAccount(address, new Account(BigInt(0), BigInt(1)))
    await stateManager.putStorage(address, key, hexToBytes('0x05'))
    await stateManager.flush()

    const otherStateManager = new MerkleStateManager()
    await otherStateManager.putAccount(address, new Account(BigInt(0), BigInt(1)))
    await otherStateManager.putStorage(address, key, hexToBytes('0x99'))
    await otherStateManager.flush()

    const proof = await getMerkleStateProof(stateManager, address, [key])
    assert.isTrue(await verifyMerkleStateProof(stateManager, proof))

    // Keep the account proof and replace the storage proof with one from the other storage trie
    const otherProof = await getMerkleStateProof(otherStateManager, address, [key])
    const mixedProof = { ...proof, storageProof: otherProof.storageProof }
    try {
      await verifyMerkleStateProof(stateManager, mixedProof)
      assert.fail('should throw')
    } catch (e: any) {
      assert.strictEqual(e.message, 'Invalid proof provided')
    }
  })

  it(`throws on account proofs that do not match the state root`, async () => {
    const address = new Address(hexToBytes(`0x${'aa'.repeat(20)}`))

    const stateManager = new MerkleStateManager()
    await stateManager.putAccount(address, new Account(BigInt(0), BigInt(1)))
    await stateManager.flush()

    // Prove an account with another balance from a state that `stateManager` does not hold
    const otherStateManager = new MerkleStateManager()
    await otherStateManager.putAccount(address, new Account(BigInt(0), BigInt(10) ** BigInt(24)))
    await otherStateManager.flush()
    const otherProof = await getMerkleStateProof(otherStateManager, address)
    assert.isTrue(await verifyMerkleStateProof(otherStateManager, otherProof))

    try {
      await verifyMerkleStateProof(stateManager, otherProof)
      assert.fail('should throw')
    } catch (e: any) {
      assert.strictEqual(e.message, 'Invalid proof provided')
    }
  })

  it(`verifies storage proofs of an account without storage`, async () => {
    const address = new Address(hexToBytes(`0x${'aa'.repeat(20)}`))
    const key = new Uint8Array(32)

    const stateManager = new MerkleStateManager()
    await stateManager.putAccount(address, new Account(BigInt(0), BigInt(1)))
    await stateManager.flush()

    // The storage trie is empty, so the storage proof has no node and the value is zero
    const proof = await getMerkleStateProof(stateManager, address, [key])
    assert.strictEqual(proof.storageHash, bytesToHex(KECCAK256_RLP))
    assert.deepEqual(proof.storageProof[0].proof, [])
    assert.strictEqual(proof.storageProof[0].value, '0x0')
    assert.isTrue(await verifyMerkleStateProof(stateManager, proof))

    // A nonzero value for the same slot is rejected
    const tamperedProof = {
      ...proof,
      storageProof: [{ ...proof.storageProof[0], value: '0x5' as PrefixedHexString }],
    }
    try {
      await verifyMerkleStateProof(stateManager, tamperedProof)
      assert.fail('should throw')
    } catch (e: any) {
      assert.include(e.message, 'Reported trie value does not match storage')
    }
  })

  it(`rejects a storage hash other than the storage root of the proven account`, async () => {
    const address = new Address(hexToBytes(`0x${'aa'.repeat(20)}`))
    const key = new Uint8Array(32)
    key[31] = 1

    const stateManager = new MerkleStateManager()
    await stateManager.putAccount(address, new Account(BigInt(1), BigInt(5)))
    await stateManager.putStorage(address, key, hexToBytes('0x01'))
    await stateManager.flush()

    const otherStateManager = new MerkleStateManager()
    await otherStateManager.putAccount(address, new Account(BigInt(1), BigInt(5)))
    await otherStateManager.putStorage(address, key, hexToBytes('0xdead'))
    await otherStateManager.flush()

    const proof = await getMerkleStateProof(stateManager, address, [key])
    const partialStateManager = await fromMerkleStateProof(proof, true)
    assert.deepEqual(await partialStateManager.getStorage(address, key), hexToBytes('0x01'))

    // Keep the account proof and replace the storage hash and proof with those of the other storage trie
    const otherProof = await getMerkleStateProof(otherStateManager, address, [key])
    const forgedProof = {
      ...proof,
      storageHash: otherProof.storageHash,
      storageProof: otherProof.storageProof,
    }
    try {
      await fromMerkleStateProof(forgedProof, true)
      assert.fail('should throw')
    } catch (e: any) {
      assert.include(e.message, 'storage hash does not match')
    }

    const accountOnlyProof = await getMerkleStateProof(stateManager, address)
    const otherPartialStateManager = await fromMerkleStateProof(accountOnlyProof, true)
    try {
      await addMerkleStateProofData(otherPartialStateManager, forgedProof, true)
      assert.fail('should throw')
    } catch (e: any) {
      assert.include(e.message, 'storage hash does not match')
    }
  })

  it(`rejects a non-empty storage hash for an absent account`, async () => {
    const address = new Address(hexToBytes(`0x${'aa'.repeat(20)}`))
    const absentAddress = new Address(hexToBytes(`0x${'bb'.repeat(20)}`))
    const key = new Uint8Array(32)

    const stateManager = new MerkleStateManager()
    await stateManager.putAccount(address, new Account(BigInt(1), BigInt(5)))
    await stateManager.flush()

    const otherStateManager = new MerkleStateManager()
    await otherStateManager.putAccount(absentAddress, new Account(BigInt(1), BigInt(5)))
    await otherStateManager.putStorage(absentAddress, key, hexToBytes('0xdead'))
    await otherStateManager.flush()

    const proof = await getMerkleStateProof(stateManager, absentAddress)
    const partialStateManager = await fromMerkleStateProof(proof, true)
    assert.isUndefined(await partialStateManager.getAccount(absentAddress))

    // Keep the proof that the account is absent, with the storage hash and proof of the other state
    const otherProof = await getMerkleStateProof(otherStateManager, absentAddress, [key])
    const forgedProof = {
      ...proof,
      storageHash: otherProof.storageHash,
      storageProof: otherProof.storageProof,
    }
    try {
      await fromMerkleStateProof(forgedProof, true)
      assert.fail('should throw')
    } catch (e: any) {
      assert.include(e.message, 'storage hash does not match')
    }
  })
})

describe('[StateManager/Proof]: loading untrusted proofs', () => {
  const address = new Address(new Uint8Array(20).fill(7))
  const emptyAccount = new Address(new Uint8Array(20).fill(8))
  const absentAccount = new Address(new Uint8Array(20).fill(100))
  const slot = (n: number) => new Uint8Array(32).fill(n)
  const key = slot(1)

  /** State with several accounts and slots, so that proofs have more than one node */
  async function createState(value: number) {
    const sm = new MerkleStateManager()
    for (let i = 1; i <= 20; i++) {
      await sm.putAccount(new Address(new Uint8Array(20).fill(i)), new Account(1n, 100n))
    }
    for (let i = 1; i <= 20; i++) {
      await sm.putStorage(address, slot(i), Uint8Array.of(value))
    }
    await sm.flush()
    return sm
  }

  const withStorageNodes = (proof: Proof, nodes: PrefixedHexString[]): Proof => ({
    ...proof,
    storageProof: [{ ...proof.storageProof[0], proof: nodes }],
  })

  async function assertRejected(promise: Promise<unknown>, message: string) {
    let error: Error | undefined
    try {
      await promise
    } catch (e: any) {
      error = e
    }
    assert.include(error?.message ?? 'no error thrown', message)
  }

  for (const safe of [false, true]) {
    it(`rejects forged and incomplete proofs (safe=${safe})`, async () => {
      const state = await createState(5)
      const genuine = await getMerkleStateProof(state, address, [key])
      const forged = await getMerkleStateProof(await createState(99), address, [key])
      const storageNodes = genuine.storageProof[0].proof
      assert.isAbove(storageNodes.length, 1)
      assert.isAbove(genuine.accountProof.length, 1)

      const cases: [Proof, string][] = [
        [
          { ...genuine, storageHash: forged.storageHash, storageProof: forged.storageProof },
          'storage hash does not match',
        ],
        [{ ...genuine, storageProof: forged.storageProof }, 'Invalid proof nodes given'],
        [withStorageNodes(genuine, storageNodes.slice(0, -1)), 'Invalid proof provided'],
        [withStorageNodes(genuine, []), 'Invalid proof provided'],
        [{ ...genuine, accountProof: genuine.accountProof.slice(0, -1) }, 'Invalid proof provided'],
      ]
      const root = await state.getStateRoot()
      for (const [proof, message] of cases) {
        await assertRejected(fromMerkleStateProof(proof, safe), message)

        const partial = await fromMerkleStateProof(await getMerkleStateProof(state, emptyAccount))
        await assertRejected(addMerkleStateProofData(partial, proof, safe), message)
        assert.deepEqual(await partial.getStateRoot(), root)
      }

      const partial = await fromMerkleStateProof(genuine, safe)
      assert.deepEqual(await partial.getStateRoot(), root)
      assert.deepEqual(await partial.getStorage(address, key), Uint8Array.of(5))
    })
  }

  it('does not replace storage with data from another state root', async () => {
    const state = await createState(5)
    const otherState = await createState(99)
    const other = await getMerkleStateProof(otherState, address, [key])

    const partial = await fromMerkleStateProof(await getMerkleStateProof(state, address, [key]))
    await addMerkleStateProofData(partial, other)
    assert.deepEqual(await partial.getStorage(address, key), Uint8Array.of(5))

    await partial.setStateRoot(await otherState.getStateRoot())
    assert.deepEqual(await partial.getStorage(address, key), Uint8Array.of(99))
  })

  it('addMerkleStateStorageProof() checks the storage root of the current account', async () => {
    const state = await createState(5)
    const genuine = await getMerkleStateProof(state, address, [key])
    const forged = await getMerkleStateProof(await createState(99), address, [key])
    const partial = await fromMerkleStateProof(await getMerkleStateProof(state, address))

    await assertRejected(
      addMerkleStateStorageProof(partial, forged.storageProof, forged.storageHash, address, true),
      'storage hash does not match',
    )
    await addMerkleStateStorageProof(partial, forged.storageProof, forged.storageHash, address)
    await addMerkleStateStorageProof(
      partial,
      genuine.storageProof,
      genuine.storageHash,
      address,
      true,
    )
    assert.deepEqual(await partial.getStorage(address, key), Uint8Array.of(5))
  })

  it('checks the state root in safe mode', async () => {
    const state = await createState(5)
    const genuine = await getMerkleStateProof(state, address, [key])
    const other = await getMerkleStateProof(await createState(99), address, [key])
    const message = 'proof does not have the expected trie root'

    const partial = await fromMerkleStateProof(genuine)
    await assertRejected(addMerkleStateProofData(partial, other, true), message)
    await assertRejected(
      addMerkleStateProofData(partial, { ...genuine, accountProof: [] }, true),
      message,
    )
    // Same for a root given by the caller through `opts.trie`
    const trie = await createMPT({ useKeyHashing: true, root: await state.getStateRoot() })
    await assertRejected(fromMerkleStateProof(other, true, { trie }), message)
    const fromTrie = await fromMerkleStateProof(genuine, true, { trie })
    assert.deepEqual(await fromTrie.getStorage(address, key), Uint8Array.of(5))
  })

  it('loads proofs for empty storage and non-existent accounts', async () => {
    const state = await createState(5)
    const empty = await getMerkleStateProof(state, emptyAccount, [key])
    assert.deepEqual(empty.storageProof[0].proof, [])
    const absent: Proof = {
      ...(await getMerkleStateProof(state, absentAccount)),
      storageHash: bytesToHex(new Uint8Array(32)),
      storageProof: [{ key: bytesToHex(key), value: '0x0', proof: [] }],
    }

    const wrongHash: Proof = { ...absent, storageHash: bytesToHex(new Uint8Array(32).fill(1)) }
    for (const safe of [false, true]) {
      await assertRejected(fromMerkleStateProof(wrongHash, safe), 'storage hash does not match')
    }

    const partial = await fromMerkleStateProof([empty, absent], true)
    assert.strictEqual((await partial.getAccount(emptyAccount))?.balance, 100n)
    assert.isUndefined(await partial.getAccount(absentAccount))
    assert.deepEqual(await partial.getStorage(emptyAccount, key), new Uint8Array(0))

    const emptyState = await getMerkleStateProof(new MerkleStateManager(), address, [key])
    const emptyPartial = await fromMerkleStateProof(emptyState, true)
    assert.isUndefined(await emptyPartial.getAccount(address))
  })

  it('loads slots with a quantity-encoded key', async () => {
    const quantityKey = new Uint8Array(32)
    quantityKey[31] = 1
    const state = await createState(5)
    await state.putStorage(address, quantityKey, Uint8Array.of(6))
    const proof = await getMerkleStateProof(state, address, [quantityKey])
    proof.storageProof[0].key = '0x1'

    const partial = await fromMerkleStateProof(proof, true)
    assert.deepEqual(await partial.getStorage(address, quantityKey), Uint8Array.of(6))
  })

  it('works with caches and prefixed storage trie keys', async () => {
    const state = await createState(5)
    const proofs = [
      await getMerkleStateProof(state, emptyAccount),
      await getMerkleStateProof(state, address, [key]),
    ]
    const partial = await fromMerkleStateProof(proofs, true, {
      caches: new Caches(),
      prefixStorageTrieKeys: true,
    })
    assert.deepEqual(await partial.getStorage(address, key), Uint8Array.of(5))
  })
})
