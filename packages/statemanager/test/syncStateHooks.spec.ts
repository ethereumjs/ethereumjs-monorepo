import { Common, Hardfork, Mainnet } from '@ethereumjs/common'
import {
  Account,
  Address,
  accountToBinaryAccount,
  createAccount,
  equalsBytes,
  hexToBytes,
  setLengthLeft,
} from '@ethereumjs/util'
import { keccak_256 } from '@noble/hashes/sha3.js'
import { assert, describe, it } from 'vitest'

import { Caches } from '../src/cache/caches.ts'
import { FlatStateManager, MerkleStateManager, SimpleStateManager } from '../src/index.ts'

import type { StateManagerInterface } from '@ethereumjs/common'

describe('[StateManager]: sync hooks', () => {
  const addr = new Address(hexToBytes(`0x${'22'.repeat(20)}`))
  const slot = setLengthLeft(hexToBytes('0x01'), 32)
  const slot2 = setLengthLeft(hexToBytes('0x02'), 32)

  it('Simple sync reads match async and round-trip putBinaryAccount', async () => {
    const sm = new SimpleStateManager()
    const account = createAccount({ nonce: 2n, balance: 5n })
    await sm.putAccount(addr, account)
    const code = hexToBytes('0x60006000')
    await sm.putCode(addr, code)
    await sm.putStorage(addr, slot, hexToBytes('0x02'))

    const scratch = new Uint8Array(104)
    const view = sm.getBinaryAccountSync!(addr.bytes, scratch, 0)
    const storedAccount = (await sm.getAccount(addr))!
    assert.isNotNull(view)
    assert.isTrue(equalsBytes(accountToBinaryAccount(storedAccount), view!))
    assert.isTrue(equalsBytes(await sm.getCode(addr), sm.getCodeSync!(addr.bytes)))
    assert.isTrue(
      equalsBytes(await sm.getStorage(addr, slot), sm.getStorageSync!(addr.bytes, slot)),
    )
    assert.isNull(sm.getBinaryAccountSync!(hexToBytes(`0x${'ff'.repeat(20)}`)))
    assert.strictEqual(
      sm.getStorageSync!(addr.bytes, setLengthLeft(hexToBytes('0x99'), 32)).length,
      0,
    )

    assert.isTrue(sm.putStorageSync!(addr.bytes, slot, hexToBytes('0x03')))
    assert.isTrue(equalsBytes(await sm.getStorage(addr, slot), hexToBytes('0x03')))

    const binary = accountToBinaryAccount(createAccount({ nonce: 9n }))
    await sm.putBinaryAccount!(addr.bytes, binary)
    assert.strictEqual((await sm.getAccount(addr))?.nonce, 9n)

    await sm.putStorage(addr, slot, hexToBytes('0x03'))
    sm.getOriginalStorageSync!(addr.bytes, slot)
    await sm.putStorage(addr, slot, hexToBytes('0x04'))
    assert.isTrue(equalsBytes(sm.getOriginalStorageSync!(addr.bytes, slot)!, hexToBytes('0x03')))
  })

  it('Simple checkpoints revert modifyAccountFields, in-place balance mutations, and shallowCopy isolation', async () => {
    const sm = new SimpleStateManager()
    await sm.putAccount(addr, createAccount({ balance: 10n }))
    await sm.checkpoint()
    await sm.modifyAccountFields(addr, { balance: 20n })
    await sm.checkpoint()
    await sm.modifyAccountFields(addr, { balance: 30n })
    await sm.commit()
    assert.strictEqual((await sm.getAccount(addr))?.balance, 30n)
    await sm.revert()
    assert.strictEqual((await sm.getAccount(addr))?.balance, 10n)

    // In-place mutation of getAccount() return value (e.g. EVM _reduceSenderBalance) must revert cleanly
    await sm.checkpoint()
    const fetched = (await sm.getAccount(addr))!
    fetched.balance -= 4n
    await sm.putAccount(addr, fetched)
    assert.strictEqual((await sm.getAccount(addr))?.balance, 6n)
    await sm.revert()
    assert.strictEqual((await sm.getAccount(addr))?.balance, 10n)

    const copy = sm.shallowCopy() as SimpleStateManager
    await sm.putStorage(addr, slot, hexToBytes('0x01'))
    assert.strictEqual(copy.getStorageSync!(addr.bytes, slot).length, 0)

    await sm.putStorage(addr, slot, hexToBytes('0x05'))
    await sm.checkpoint()
    await sm.putStorage(addr, slot, hexToBytes('0x06'))
    await sm.commit()
    await sm.commit()
    assert.isTrue(equalsBytes(await sm.getStorage(addr, slot), hexToBytes('0x06')))
  })

  it('Flat resident sync hits (account, code, storage) and caches address & slot hashes', async () => {
    let keccakCalls = 0
    const common = new Common({
      chain: Mainnet,
      hardfork: Hardfork.Prague,
      customCrypto: {
        keccak256: (data: Uint8Array) => {
          keccakCalls++
          return keccak_256(data)
        },
      },
    })
    const sm = new FlatStateManager({ common })
    const account = createAccount({ nonce: 1n })
    const code = hexToBytes('0x6001600055')
    await sm.putAccount(addr, account)
    await sm.putCode(addr, code)
    await sm.putStorage(addr, slot, hexToBytes('0x07'))

    keccakCalls = 0
    const scratch = new Uint8Array(104)
    const view = sm.getBinaryAccountSync!(addr.bytes, scratch, 0)
    const storedAccount = (await sm.getAccount(addr))!
    assert.isNotNull(view)
    assert.isTrue(equalsBytes(accountToBinaryAccount(storedAccount), view!))
    assert.isTrue(equalsBytes(sm.getCodeSync!(addr.bytes)!, code))
    assert.isTrue(equalsBytes(sm.getStorageSync!(addr.bytes, slot)!, hexToBytes('0x07')))
    assert.isTrue(sm.putStorageSync!(addr.bytes, slot, hexToBytes('0x08')))
    assert.isTrue(equalsBytes(sm.getStorageSync!(addr.bytes, slot)!, hexToBytes('0x08')))

    // Warm address + warm slot requires zero additional keccak256 calls
    const beforeWarmRead = keccakCalls
    await sm.getStorage(addr, slot)
    assert.strictEqual(keccakCalls - beforeWarmRead, 0)

    // Warm address + brand-new uncached slot hashes the slot exactly once
    const beforeColdSlotRead = keccakCalls
    await sm.getStorage(addr, slot2)
    assert.strictEqual(keccakCalls - beforeColdSlotRead, 1)
  })

  it('Flat cold & open-world misses return undefined without invoking cold/open resolvers', async () => {
    let coldAccountCalls = 0
    let coldStorageCalls = 0
    let coldCodeCalls = 0
    const coldSm = new FlatStateManager({
      coldAccountLookup: () => {
        coldAccountCalls++
        return undefined
      },
      coldStorageLookup: () => {
        coldStorageCalls++
        return undefined
      },
      coldCodeLookup: () => {
        coldCodeCalls++
        return undefined
      },
      closedBucketsMask: 0xffff,
    })
    const missing = new Address(hexToBytes(`0x${'cd'.repeat(20)}`))
    // Even with closedBucketsMask=0xffff, cold lookups must NOT short-circuit to null
    assert.isUndefined(coldSm.getBinaryAccountSync!(missing.bytes))
    assert.isUndefined(coldSm.getStorageSync!(missing.bytes, slot))
    assert.isUndefined(coldSm.getCodeSync!(missing.bytes))
    assert.strictEqual(coldAccountCalls, 0)
    assert.strictEqual(coldStorageCalls, 0)
    assert.strictEqual(coldCodeCalls, 0)

    // Open-world bucket without cold lookup also returns undefined on miss
    const openSm = new FlatStateManager({ closedBucketsMask: 0 })
    assert.isUndefined(openSm.getBinaryAccountSync!(missing.bytes))
    assert.isUndefined(openSm.getStorageSync!(missing.bytes, slot))

    // Closed-world without cold lookups returns null / empty on absent account
    const closedSm = new FlatStateManager({ closedBucketsMask: 0xffff })
    assert.isNull(closedSm.getBinaryAccountSync!(missing.bytes))
    assert.strictEqual(closedSm.getStorageSync!(missing.bytes, slot)!.length, 0)

    // Proven-empty account and tombstones return null even with cold lookup configured
    coldSm.markAccountEmpty(keccak_256(missing.bytes))
    assert.isNull(coldSm.getBinaryAccountSync!(missing.bytes))
    assert.strictEqual(coldSm.getStorageSync!(missing.bytes, slot)!.length, 0)

    const tomb = new Address(hexToBytes(`0x${'11'.repeat(20)}`))
    await coldSm.putAccount(tomb, createAccount({ nonce: 1n }))
    await coldSm.deleteAccount(tomb)
    assert.isNull(coldSm.getBinaryAccountSync!(tomb.bytes))
  })

  it('Merkle warm-cache reads and no putStorageSync', async () => {
    const bare: StateManagerInterface = new MerkleStateManager({
      common: new Common({ chain: Mainnet }),
    })
    assert.isUndefined(bare.getBinaryAccountSync!(addr.bytes))
    assert.isUndefined(bare.putStorageSync)

    const sm = new MerkleStateManager({
      common: new Common({ chain: Mainnet }),
      caches: new Caches(),
    })
    await sm.putAccount(addr, new Account())
    await sm.putStorage(addr, slot, hexToBytes('0x0a'))
    await sm.putCode(addr, hexToBytes('0x6000'))
    const scratch = new Uint8Array(104)
    assert.isNotNull(sm.getBinaryAccountSync!(addr.bytes, scratch, 0))
    assert.isTrue(
      equalsBytes(await sm.getStorage(addr, slot), sm.getStorageSync!(addr.bytes, slot)!),
    )
    assert.isTrue(equalsBytes(await sm.getCode(addr), sm.getCodeSync!(addr.bytes)!))
  })
})
