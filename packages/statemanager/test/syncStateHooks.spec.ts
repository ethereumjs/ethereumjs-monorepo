import { Mainnet, createCustomCommon } from '@ethereumjs/common'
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

describe('[StateManager]: sync hooks', () => {
  const addr = new Address(hexToBytes(`0x${'22'.repeat(20)}`))
  const slot = setLengthLeft(hexToBytes('0x01'), 32)

  it('Simple sync reads match async and round-trip putBinaryAccount', async () => {
    const sm = new SimpleStateManager()
    const account = createAccount({ nonce: 2n, balance: 5n })
    await sm.putAccount(addr, account)
    const code = hexToBytes('0x60006000')
    await sm.putCode(addr, code)
    await sm.putStorage(addr, slot, hexToBytes('0x02'))

    const scratch = new Uint8Array(104)
    const view = sm.getBinaryAccountSync!(addr.bytes, scratch, 0)
    assert.isNotNull(view)
    assert.isTrue(equalsBytes(accountToBinaryAccount(account), view!))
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

  it('Simple checkpoints revert modifyAccountFields and shallowCopy isolation', async () => {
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

  it('Flat resident sync hits and hashes the slot once per storage call', async () => {
    let keccakCalls = 0
    const common = createCustomCommon(Mainnet, { hardfork: 'prague' })
    common.customCrypto = {
      keccak256: (data: Uint8Array) => {
        keccakCalls++
        return keccak_256(data)
      },
    }
    const sm = new FlatStateManager({ common })
    const account = createAccount({ nonce: 1n })
    await sm.putAccount(addr, account)
    await sm.putStorage(addr, slot, hexToBytes('0x07'))
    keccakCalls = 0
    const scratch = new Uint8Array(104)
    const view = sm.getBinaryAccountSync!(addr.bytes, scratch, 0)
    assert.isNotNull(view)
    assert.isTrue(equalsBytes(accountToBinaryAccount(account), view!))
    assert.isTrue(equalsBytes(sm.getStorageSync!(addr.bytes, slot)!, hexToBytes('0x07')))
    assert.isTrue(sm.putStorageSync!(addr.bytes, slot, hexToBytes('0x08')))
    const beforeSecondRead = keccakCalls
    await sm.getStorage(addr, slot)
    assert.strictEqual(keccakCalls - beforeSecondRead, 1)
  })

  it('Flat cold miss returns undefined without invoking cold lookup', async () => {
    let coldCalls = 0
    const sm = new FlatStateManager({
      coldAccountLookup: () => {
        coldCalls++
        return undefined
      },
      closedBucketsMask: 0xffff,
    })
    const missing = new Address(hexToBytes(`0x${'cd'.repeat(20)}`))
    assert.isNull(sm.getBinaryAccountSync!(missing.bytes))
    assert.strictEqual(sm.getStorageSync!(missing.bytes, slot)!.length, 0)
    assert.strictEqual(coldCalls, 0)

    const tomb = new Address(hexToBytes(`0x${'11'.repeat(20)}`))
    await sm.putAccount(tomb, createAccount({ nonce: 1n }))
    await sm.deleteAccount(tomb)
    assert.isNull(sm.getBinaryAccountSync!(tomb.bytes))
  })

  it('Merkle warm-cache reads and no putStorageSync', async () => {
    const bare = new MerkleStateManager({ common: createCustomCommon(Mainnet) })
    assert.isUndefined(bare.getBinaryAccountSync!(addr.bytes))
    assert.isUndefined(bare.putStorageSync)

    const sm = new MerkleStateManager({
      common: createCustomCommon(Mainnet),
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
