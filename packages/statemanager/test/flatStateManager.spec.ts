import {
  Account,
  Address,
  BINARY_ACCOUNT_SIZE,
  accountToBinaryAccount,
  bytesToHex,
  createAccount,
  createAddressFromString,
  equalsBytes,
  hexToBytes,
  setLengthLeft,
  unprefixedHexToBytes,
} from '@ethereumjs/util'
import { keccak_256 } from '@noble/hashes/sha3.js'
import { assert, describe, it } from 'vitest'

import { consumeBAL } from '../src/consumeBAL.ts'
import { FlatStateManager, StateMissUnavailableError } from '../src/index.ts'

describe('[StateManager/FlatStateManager]', () => {
  it('putSnapAccountsBatch() resolves getAccount() via address preimage', async () => {
    const sm = new FlatStateManager()
    const address = new Address(hexToBytes(`0x${'22'.repeat(20)}`))
    const accountHash = keccak_256(address.bytes)
    const account = createAccount({ nonce: 7n, balance: 1000n })
    sm.putSnapAccountsBatch([{ accountHash, account, address }])
    const loaded = await sm.getAccount(address)
    assert.strictEqual(loaded?.nonce, 7n)
  })

  it('checkpoint revert does not disturb untouched base keys', async () => {
    const sm = new FlatStateManager()
    const a1 = new Address(hexToBytes(`0x${'11'.repeat(20)}`))
    const a2 = new Address(hexToBytes(`0x${'22'.repeat(20)}`))
    await sm.putAccount(a1, createAccount({ nonce: 1n }))
    await sm.putAccount(a2, createAccount({ nonce: 2n }))
    await sm.checkpoint()
    await sm.putAccount(a1, createAccount({ nonce: 99n }))
    await sm.revert()
    assert.strictEqual((await sm.getAccount(a1))?.nonce, 1n)
    assert.strictEqual((await sm.getAccount(a2))?.nonce, 2n)
  })

  it('outer revert undoes mutations committed by an inner checkpoint', async () => {
    for (const useOverlay of [false, true]) {
      const base = new FlatStateManager()
      const a1 = new Address(hexToBytes(`0x${'11'.repeat(20)}`))
      const slot = setLengthLeft(hexToBytes('0x01'), 32)
      const initialVal = setLengthLeft(hexToBytes('0x0a'), 32)
      await base.putAccount(a1, createAccount({ nonce: 1n, balance: 100n }))
      await base.putStorage(a1, slot, initialVal)
      const sm = useOverlay ? (base.shallowCopy() as FlatStateManager) : base

      await sm.checkpoint() // outer
      await sm.putAccount(a1, createAccount({ nonce: 2n, balance: 200n }))
      await sm.checkpoint() // inner
      await sm.putAccount(a1, createAccount({ nonce: 3n, balance: 300n }))
      const updatedVal = setLengthLeft(hexToBytes('0x0b'), 32)
      await sm.putStorage(a1, slot, updatedVal)
      await sm.putCode(a1, hexToBytes('0x6001'))
      await sm.commit() // merge inner undo into outer

      assert.strictEqual((await sm.getAccount(a1))?.nonce, 3n)
      assert.deepEqual(await sm.getStorage(a1, slot), updatedVal)
      assert.deepEqual(await sm.getCode(a1), hexToBytes('0x6001'))

      await sm.revert() // must revert both outer and inner-committed writes
      assert.strictEqual((await sm.getAccount(a1))?.nonce, 1n)
      assert.strictEqual((await sm.getAccount(a1))?.balance, 100n)
      assert.deepEqual(await sm.getStorage(a1, slot), initialVal)
      assert.deepEqual(await sm.getCode(a1), new Uint8Array(0))
    }
  })

  it('outer revert undoes account writes already reverted by an inner checkpoint', async () => {
    for (const useOverlay of [false, true]) {
      const base = new FlatStateManager()
      const existing = new Address(hexToBytes(`0x${'11'.repeat(20)}`))
      const created = new Address(hexToBytes(`0x${'22'.repeat(20)}`))
      await base.putAccount(existing, createAccount({ nonce: 1n, balance: 100n }))
      const sm = useOverlay ? (base.shallowCopy() as FlatStateManager) : base

      await sm.checkpoint() // outer
      await sm.checkpoint() // inner
      await sm.putAccount(existing, createAccount({ nonce: 1n, balance: 0n }))
      await sm.putAccount(created, createAccount({ balance: 100n }))
      await sm.revert()
      assert.strictEqual((await sm.getAccount(existing))?.balance, 100n)
      assert.isUndefined(await sm.getAccount(created))
      await sm.revert()
      assert.strictEqual((await sm.getAccount(existing))?.balance, 100n, `overlay=${useOverlay}`)
      assert.isUndefined(await sm.getAccount(created), `overlay=${useOverlay}`)
    }
  })

  it('overlayMutations() lists overlay storage writes only on child', async () => {
    const base = new FlatStateManager()
    assert.deepEqual(base.overlayMutations(), { storage: [], accounts: [] })
    const overlay = base.shallowCopy() as FlatStateManager
    const addr = new Address(hexToBytes(`0x${'44'.repeat(20)}`))
    await overlay.putAccount(addr, createAccount({ nonce: 1n }))
    const slot = setLengthLeft(hexToBytes('0x01'), 32)
    const val = setLengthLeft(hexToBytes('0x02'), 32)
    await overlay.putStorage(addr, slot, val)
    const mut = overlay.overlayMutations()
    assert.isAtLeast(mut.accounts.length, 1)
    assert.isAtLeast(mut.storage.length, 1)
    assert.deepEqual(base.overlayMutations(), { storage: [], accounts: [] })
  })

  it('shallowCopy() isolates writes and reads parent updates', async () => {
    const base = new FlatStateManager()
    const addr = new Address(hexToBytes(`0x${'33'.repeat(20)}`))
    await base.putAccount(addr, createAccount({ balance: 1n }))
    const overlay = base.shallowCopy() as FlatStateManager
    await overlay.putAccount(addr, createAccount({ balance: 2n }))
    assert.strictEqual((await overlay.getAccount(addr))?.balance, 2n)
    assert.strictEqual((await base.getAccount(addr))?.balance, 1n)
    await base.putAccount(addr, createAccount({ balance: 3n }))
    assert.strictEqual((await overlay.getAccount(addr))?.balance, 2n)
  })

  it('getCodeByHash() returns bytecode stored via putCodeByHash()', () => {
    const sm = new FlatStateManager()
    const code = new Uint8Array([0x60, 0x00, 0x60, 0x00, 0xfd])
    const codeHash = keccak_256(code)
    sm.putCodeByHash(codeHash, code)
    assert.deepEqual(sm.getCodeByHash(codeHash), code)
    assert.isUndefined(sm.getCodeByHash(new Uint8Array(32)))
  })

  it('coldCodeLookup hydrates getCodeByHash() and caches without second lookup', async () => {
    const code = new Uint8Array([0x60, 0x01, 0x60, 0x01, 0xfd])
    const codeHash = keccak_256(code)
    let calls = 0
    const sm = new FlatStateManager({
      coldCodeLookup: (h) => {
        calls++
        if (!equalsBytes(h, codeHash)) return undefined
        return code
      },
    })
    assert.deepEqual(sm.getCodeByHash(codeHash), code)
    assert.strictEqual(calls, 1)
    assert.deepEqual(sm.getCodeByHash(codeHash), code)
    assert.strictEqual(calls, 1)
    const addr = new Address(hexToBytes(`0x${'77'.repeat(20)}`))
    await sm.putAccount(addr, createAccount({ codeHash }))
    assert.deepEqual(await sm.getCode(addr), code)
  })

  it('putSnapBinaryAccountsBatch() and getBinaryAccountByHash()', async () => {
    const sm = new FlatStateManager()
    const address = new Address(hexToBytes(`0x${'55'.repeat(20)}`))
    const accountHash = keccak_256(address.bytes)
    const account = createAccount({ nonce: 3n, balance: 42n })
    const binary = accountToBinaryAccount(account)
    assert.strictEqual(binary.length, BINARY_ACCOUNT_SIZE)
    sm.putSnapBinaryAccountsBatch([{ accountHash, binaryAccount: binary, address }])
    const stored = sm.getBinaryAccountByHash(accountHash)
    assert.isDefined(stored)
    assert.deepEqual(stored, binary)
    assert.strictEqual((await sm.getAccount(address))?.nonce, 3n)
  })

  it('putSnapBinaryAccountsFromSlab() ingests 136-byte stride rows', () => {
    const sm = new FlatStateManager()
    const hash0 = new Uint8Array(32)
    hash0[0] = 0x00
    const hashFf = new Uint8Array(32)
    hashFf[0] = 0xff
    const binary0 = accountToBinaryAccount(createAccount({ nonce: 1n }))
    const binaryFf = accountToBinaryAccount(createAccount({ nonce: 2n }))
    const slab = new Uint8Array(2 * (32 + BINARY_ACCOUNT_SIZE))
    slab.set(hash0, 0)
    slab.set(binary0, 32)
    slab.set(hashFf, 32 + BINARY_ACCOUNT_SIZE)
    slab.set(binaryFf, 32 + BINARY_ACCOUNT_SIZE + 32)
    sm.putSnapBinaryAccountsFromSlab(slab)
    assert.equal(sm.accountCount(), 2)
    assert.isDefined(sm.getBinaryAccountByHash(hash0))
    assert.isDefined(sm.getBinaryAccountByHash(hashFf))
  })

  it('accountCount stays O(1) after bulk snap ingest without checkpoint', () => {
    const sm = new FlatStateManager()
    for (let i = 0; i < 10_000; i++) {
      const hash = new Uint8Array(32)
      hash[0] = i % 256
      hash[1] = (i >> 8) & 0xff
      sm.putSnapBinaryAccountsBatch([
        {
          accountHash: hash,
          binaryAccount: accountToBinaryAccount(createAccount({ nonce: BigInt(i) })),
        },
      ])
    }
    assert.equal(sm.accountCount(), 10_000)
    const t0 = performance.now()
    for (let i = 0; i < 1000; i++) {
      sm.accountCount()
    }
    assert.isBelow(performance.now() - t0, 5)
  })

  it('child overlay delete hides parent account in accountCount()', async () => {
    const base = new FlatStateManager()
    const addr = new Address(hexToBytes(`0x${'66'.repeat(20)}`))
    await base.putAccount(addr, createAccount({ nonce: 1n }))
    assert.equal(base.accountCount(), 1)
    const overlay = base.shallowCopy() as FlatStateManager
    await overlay.deleteAccount(addr)
    assert.equal(await overlay.getAccount(addr), undefined)
    assert.equal(overlay.accountCount(), 0)
    assert.equal(base.accountCount(), 1)
  })

  it('maxResidentAccounts evicts snap keys but keeps logical accountCount()', () => {
    const sm = new FlatStateManager({ maxResidentAccounts: 100 })
    for (let i = 0; i < 1_000; i++) {
      const hash = new Uint8Array(32)
      hash[0] = i % 256
      hash[1] = (i >> 8) & 0xff
      hash[2] = (i >> 16) & 0xff
      sm.putSnapBinaryAccountsBatch([
        {
          accountHash: hash,
          binaryAccount: accountToBinaryAccount(createAccount({ nonce: BigInt(i) })),
        },
      ])
    }
    assert.equal(sm.accountCount(), 1_000)
    assert.isAtMost(sm.residentAccountCount(), 100)
    const evicted = new Uint8Array(32)
    evicted[0] = 0
    evicted[1] = 0
    evicted[2] = 0
    assert.isUndefined(sm.getBinaryAccountByHash(evicted))
  })

  it('pinned putAccount survives maxResidentAccounts eviction', async () => {
    const sm = new FlatStateManager({ maxResidentAccounts: 2 })
    const addr = new Address(hexToBytes(`0x${'77'.repeat(20)}`))
    await sm.putAccount(addr, createAccount({ nonce: 99n }))
    for (let i = 0; i < 10; i++) {
      const hash = new Uint8Array(32)
      hash[0] = 0xaa
      hash[31] = i
      sm.putSnapBinaryAccountsBatch([
        {
          accountHash: hash,
          binaryAccount: accountToBinaryAccount(createAccount({ nonce: 1n })),
        },
      ])
    }
    assert.isDefined(await sm.getAccount(addr))
    assert.equal((await sm.getAccount(addr))?.nonce, 99n)
  })

  it('setSyncedAccountCount() then tail ingest adjusts logical total', () => {
    const sm = new FlatStateManager({ maxResidentAccounts: 50_000 })
    sm.setSyncedAccountCount(50_000)
    for (let i = 0; i < 10; i++) {
      const hash = new Uint8Array(32)
      hash[0] = 0xbb
      hash[31] = i
      sm.putSnapBinaryAccountsBatch([
        {
          accountHash: hash,
          binaryAccount: accountToBinaryAccount(createAccount({ nonce: 1n })),
        },
      ])
    }
    assert.equal(sm.accountCount(), 50_010)
  })

  it('consumeBAL() on cold-disk account preserves balance and codeHash on nonce-only delta', async () => {
    const addr = createAddressFromString(`0x${'dd'.repeat(20)}`)
    const coldHash = keccak_256(addr.bytes)
    const codeHash = keccak_256(new Uint8Array([1, 2, 3]))
    const coldBinary = accountToBinaryAccount(
      createAccount({ balance: 10_000_000_000_000_000_000n, nonce: 1n, codeHash }),
    )
    const sm = new FlatStateManager({
      maxResidentAccounts: 1,
      coldAccountLookup: (h) => {
        if (h.length === 32 && h.every((b, i) => b === coldHash[i]))
          return new Uint8Array(coldBinary)
        return undefined
      },
    })
    sm.setSyncedAccountCount(1)
    await consumeBAL(sm, [
      {
        address: addr.toString(),
        balanceChanges: [],
        nonceChanges: [{ blockAccessIndex: '0x0', postNonce: '0x2' }],
        codeChanges: [],
        storageChanges: [],
        storageReads: [],
      },
    ])
    const loaded = await sm.getAccount(addr)
    assert.isDefined(loaded)
    assert.equal(loaded!.balance, 10_000_000_000_000_000_000n)
    assert.equal(loaded!.nonce, 2n)
    assert.equal(bytesToHex(loaded!.codeHash), bytesToHex(codeHash))
    assert.equal(sm.accountCount(), 1)
    assert.equal(sm.residentAccountCount(), 1)
  })

  it('coldAccountLookup promotes without bumping logical count', () => {
    const coldHash = new Uint8Array(32)
    coldHash[0] = 0xcc
    const coldBinary = accountToBinaryAccount(createAccount({ balance: 5n }))
    const sm = new FlatStateManager({
      maxResidentAccounts: 10,
      coldAccountLookup: (h) => {
        if (h[0] === coldHash[0]) return new Uint8Array(coldBinary)
        return undefined
      },
    })
    sm.setSyncedAccountCount(1)
    const got = sm.getBinaryAccountByHash(coldHash)
    assert.isDefined(got)
    assert.equal(got!.length, BINARY_ACCOUNT_SIZE)
    assert.equal(sm.accountCount(), 1)
    assert.equal(sm.residentAccountCount(), 1)
  })

  it('putSnapStorageBatch() round-trips via getStorage()', async () => {
    const sm = new FlatStateManager()
    const address = new Address(hexToBytes(`0x${'44'.repeat(20)}`))
    const accountHash = keccak_256(address.bytes)
    await sm.putSnapAccountsBatch([{ accountHash, account: createAccount({ nonce: 1n }), address }])
    const slot = setLengthLeft(hexToBytes('0x01'), 32)
    const slotHash = keccak_256(slot)
    const value = setLengthLeft(hexToBytes('0xab'), 32)
    sm.putSnapStorageBatch(accountHash, [{ slotHash, value }])
    const read = await sm.getStorage(address, slot)
    assert.deepEqual(read, value)
  })

  it('coldStorageLookup hydrates getStorage() and caches without second lookup', async () => {
    const address = new Address(hexToBytes(`0x${'88'.repeat(20)}`))
    const accountHash = keccak_256(address.bytes)
    const slot = setLengthLeft(hexToBytes('0x02'), 32)
    const slotHash = keccak_256(slot)
    const value = setLengthLeft(hexToBytes('0xcd'), 32)
    let calls = 0
    const sm = new FlatStateManager({
      coldAccountLookup: (h) => {
        if (equalsBytes(h, accountHash)) {
          return accountToBinaryAccount(createAccount({ nonce: 1n }))
        }
        return undefined
      },
      coldStorageLookup: (acc, sl) => {
        calls++
        if (equalsBytes(acc, accountHash) && equalsBytes(sl, slotHash)) return value
        return undefined
      },
    })
    const read = await sm.getStorage(address, slot)
    assert.deepEqual(read, value)
    assert.strictEqual(calls, 1)
    const read2 = await sm.getStorage(address, slot)
    assert.deepEqual(read2, value)
    assert.strictEqual(calls, 1)
  })

  it('coldStorageLookup miss leaves getStorage() empty', async () => {
    const address = new Address(hexToBytes(`0x${'89'.repeat(20)}`))
    const accountHash = keccak_256(address.bytes)
    const sm = new FlatStateManager({
      coldAccountLookup: (h) => {
        if (equalsBytes(h, accountHash)) {
          return accountToBinaryAccount(createAccount({}))
        }
        return undefined
      },
      coldStorageLookup: () => undefined,
    })
    const slot = setLengthLeft(hexToBytes('0x03'), 32)
    const read = await sm.getStorage(address, slot)
    assert.deepEqual(read, new Uint8Array(0))
  })

  it('putStorage() after cold hydrate is not evicted by cold cache trim', async () => {
    const address = new Address(hexToBytes(`0x${'8a'.repeat(20)}`))
    const accountHash = keccak_256(address.bytes)
    const written = setLengthLeft(hexToBytes('0xfe'), 32)
    const slot = setLengthLeft(hexToBytes('0x04'), 32)
    const slotHash = keccak_256(slot)
    const filler = setLengthLeft(hexToBytes('0x01'), 32)
    const sm = new FlatStateManager({
      maxResidentAccounts: 1,
      coldAccountLookup: () => accountToBinaryAccount(createAccount({})),
      coldStorageLookup: (a, s) => {
        if (equalsBytes(a, accountHash) && equalsBytes(s, slotHash)) {
          return written
        }
        return filler
      },
    })
    await sm.getStorage(address, slot)
    const live = setLengthLeft(hexToBytes('0xaa'), 32)
    await sm.putStorage(address, slot, live)
    for (let i = 0; i < 4104; i++) {
      const other = new Address(
        setLengthLeft(hexToBytes(`0x${(0xb0 + (i % 16)).toString(16)}`), 20),
      )
      const s = setLengthLeft(hexToBytes(`0x${i.toString(16).padStart(2, '0')}`), 32)
      await sm.getStorage(other, s)
    }
    assert.deepEqual(await sm.getStorage(address, slot), live)
  })

  it('zeroing a cold-hydrated or parent storage slot records a tombstone and does not resurrect', async () => {
    const address = new Address(setLengthLeft(hexToBytes('0x99'), 20))
    const accountHash = keccak_256(address.bytes)
    const slot = setLengthLeft(hexToBytes('0x07'), 32)
    const slotHash = keccak_256(slot)
    const coldVal = setLengthLeft(hexToBytes('0xdeadbeef'), 32)
    let coldLookups = 0
    const sm = new FlatStateManager({
      coldAccountLookup: (h) =>
        equalsBytes(h, accountHash) ? accountToBinaryAccount(createAccount({})) : undefined,
      coldStorageLookup: (a, s) => {
        if (equalsBytes(a, accountHash) && equalsBytes(s, slotHash)) {
          coldLookups++
          return coldVal
        }
        return undefined
      },
    })
    assert.deepEqual(await sm.getStorage(address, slot), coldVal)
    assert.strictEqual(coldLookups, 1)

    // Zeroing on a shallowCopy overlay does not read parent's non-zero value
    const overlay = sm.shallowCopy()
    await overlay.putStorage(address, slot, new Uint8Array(0))
    assert.deepEqual(await overlay.getStorage(address, slot), new Uint8Array(0))
    assert.deepEqual(await sm.getStorage(address, slot), coldVal)

    // Zeroing on root manager does not resurrect from coldStorageLookup
    await sm.putStorage(address, slot, new Uint8Array(0))
    assert.deepEqual(await sm.getStorage(address, slot), new Uint8Array(0))
    assert.strictEqual(coldLookups, 1)
  })

  it('open-world bucket coalesces concurrent account miss resolvers', async () => {
    let inFlight = 0
    let maxInFlight = 0
    let calls = 0
    const sm = new FlatStateManager({
      closedBucketsMask: 0x0000,
      resolveAccountMiss: async (hash) => {
        calls++
        inFlight++
        maxInFlight = Math.max(maxInFlight, inFlight)
        await new Promise((r) => setTimeout(r, 20))
        inFlight--
        return accountToBinaryAccount(createAccount({ nonce: 1n }))
      },
    })
    const address = new Address(hexToBytes(`0x${'aa'.repeat(20)}`))
    const p1 = sm.getAccount(address)
    const p2 = sm.getAccount(address)
    const [a1, a2] = await Promise.all([p1, p2])
    assert.strictEqual(calls, 1)
    assert.strictEqual(maxInFlight, 1)
    assert.strictEqual(a1?.nonce, 1n)
    assert.strictEqual(a2?.nonce, 1n)
  })

  it('closed-world bucket skips resolver on account miss', async () => {
    let calls = 0
    const sm = new FlatStateManager({
      closedBucketsMask: 0xffff,
      resolveAccountMiss: async () => {
        calls++
        return undefined
      },
    })
    const address = new Address(hexToBytes(`0x${'bb'.repeat(20)}`))
    assert.isUndefined(await sm.getAccount(address))
    assert.strictEqual(calls, 0)
  })

  it('proven-empty account tombstone skips resolver until write', async () => {
    let calls = 0
    const sm = new FlatStateManager({
      closedBucketsMask: 0x0000,
      resolveAccountMiss: async () => {
        calls++
        return undefined
      },
    })
    const address = new Address(hexToBytes(`0x${'cc'.repeat(20)}`))
    const hash = keccak_256(address.bytes)
    sm.markAccountEmpty(hash)
    assert.isUndefined(await sm.getAccount(address))
    assert.strictEqual(calls, 0)
    await sm.putAccount(address, createAccount({ nonce: 2n }))
    assert.strictEqual((await sm.getAccount(address))?.nonce, 2n)
  })

  it('local-only overlay throws without calling resolver', async () => {
    let calls = 0
    const base = new FlatStateManager({
      closedBucketsMask: 0x0000,
      resolveAccountMiss: async () => {
        calls++
        return undefined
      },
    })
    const overlay = base.shallowCopy({ resolutionPolicy: 'local-only' }) as FlatStateManager
    const address = new Address(hexToBytes(`0x${'dd'.repeat(20)}`))
    try {
      await overlay.getAccount(address)
      assert.fail('expected StateMissUnavailableError')
    } catch (e: unknown) {
      assert.isTrue(e instanceof StateMissUnavailableError)
    }
    assert.strictEqual(calls, 0)
  })

  it('unresolved open-world miss throws StateMissUnavailableError', async () => {
    const sm = new FlatStateManager({
      closedBucketsMask: 0x0000,
      resolveAccountMiss: async () => undefined,
    })
    const address = new Address(hexToBytes(`0x${'ee'.repeat(20)}`))
    try {
      await sm.getAccount(address)
      assert.fail('expected StateMissUnavailableError')
    } catch (e: unknown) {
      assert.isTrue(e instanceof StateMissUnavailableError)
    }
  })

  it('overlay SSTORE(0) -> SLOAD returns 0 without network miss or polluting root tombstones', async () => {
    let storageCalls = 0
    const address = new Address(hexToBytes(`0x${'22'.repeat(20)}`))
    const slot = setLengthLeft(hexToBytes('0x01'), 32)
    const rootVal = setLengthLeft(hexToBytes('0x42'), 32)
    const base = new FlatStateManager({
      closedBucketsMask: 0x0000,
      resolveStorageMiss: async () => {
        storageCalls++
        return rootVal
      },
    })
    const acct = createAccount({ nonce: 1n })
    acct.storageRoot = new Uint8Array(32).fill(0x99)
    await base.putAccount(address, acct)

    const overlay = base.shallowCopy() as FlatStateManager
    await overlay.putStorage(address, slot, new Uint8Array(0))
    const inOverlay = await overlay.getStorage(address, slot)
    assert.deepEqual(inOverlay, new Uint8Array(0))
    assert.strictEqual(storageCalls, 0)

    // Root was NOT polluted with a proven-empty tombstone — root read still resolves the real slot
    const fromRoot = await base.getStorage(address, slot)
    assert.deepEqual(fromRoot, rootVal)
    assert.strictEqual(storageCalls, 1)
  })

  it('full-policy read does not fail behind concurrent swarm-only miss', async () => {
    const address = new Address(hexToBytes(`0x${'33'.repeat(20)}`))
    const base = new FlatStateManager({
      closedBucketsMask: 0x0000,
      resolveAccountMiss: async (_hash, policy) => {
        await new Promise((r) => setTimeout(r, 15))
        if (policy === 'swarm-only') return undefined
        return accountToBinaryAccount(createAccount({ nonce: 9n }))
      },
    })
    const swarmOverlay = base.shallowCopy({ resolutionPolicy: 'swarm-only' }) as FlatStateManager
    const fullOverlay = base.shallowCopy({ resolutionPolicy: 'full' }) as FlatStateManager
    const [swarmRes, fullRes] = await Promise.allSettled([
      swarmOverlay.getAccount(address),
      fullOverlay.getAccount(address),
    ])
    assert.strictEqual(swarmRes.status, 'rejected')
    assert.strictEqual(fullRes.status, 'fulfilled')
    if (fullRes.status === 'fulfilled') {
      assert.strictEqual(fullRes.value?.nonce, 9n)
    }
  })

  it('consumeBAL clears proven-empty account and storage tombstones', async () => {
    const address = new Address(hexToBytes(`0x${'44'.repeat(20)}`))
    const accountHash = keccak_256(address.bytes)
    const slot = setLengthLeft(hexToBytes('0x05'), 32)
    const slotHash = keccak_256(slot)
    const sm = new FlatStateManager({ closedBucketsMask: 0x0000 })
    sm.markAccountEmpty(accountHash)
    sm.markStorageEmpty(accountHash, slotHash)
    assert.isUndefined(await sm.getAccount(address))

    await sm.consumeBAL([
      {
        address: bytesToHex(address.bytes),
        balanceChanges: [{ blockAccessIndex: '0x1', postBalance: '0x100' }],
        nonceChanges: [{ blockAccessIndex: '0x1', postNonce: '0x02' }],
        storageChanges: [
          { slot: bytesToHex(slot), slotChanges: [{ blockAccessIndex: '0x1', postValue: '0x77' }] },
        ],
        storageReads: [],
        codeChanges: [],
      },
    ])
    const acc = await sm.getAccount(address)
    assert.strictEqual(acc?.balance, 0x100n)
    assert.strictEqual(acc?.nonce, 2n)
    assert.deepEqual(await sm.getStorage(address, slot), setLengthLeft(hexToBytes('0x77'), 32))
  })

  it('evicts dirty accounts through onEvictDirtyAccount without silent pivot rewind', async () => {
    const overlay = new Map<string, Uint8Array>()
    const addresses = [0x11, 0x22, 0x33, 0x44].map(
      (n) => new Address(hexToBytes(`0x${n.toString(16).padStart(2, '0').repeat(20)}`)),
    )
    const pivotBinary = accountToBinaryAccount(createAccount({ balance: 0n }))
    const sm = new FlatStateManager({
      maxResidentAccounts: 2,
      onEvictDirtyAccount: (ev) => {
        if (ev.binary !== undefined) {
          overlay.set(ev.accountHashHex, new Uint8Array(ev.binary))
        }
      },
      coldAccountLookup: (hash) => {
        const hex = bytesToHex(hash).slice(2)
        return overlay.get(hex) ?? pivotBinary
      },
    })
    for (let i = 0; i < addresses.length; i++) {
      await sm.putAccount(addresses[i]!, createAccount({ balance: BigInt(i + 1) * 1000n }))
    }
    for (let i = 0; i < addresses.length; i++) {
      const acc = await sm.getAccount(addresses[i]!)
      assert.strictEqual(acc?.balance, BigInt(i + 1) * 1000n)
    }
  })

  it('onEvictDirtyAccount throw aborts eviction (fail closed)', async () => {
    const sm = new FlatStateManager({
      maxResidentAccounts: 1,
      onEvictDirtyAccount: () => {
        throw new Error('refuse')
      },
    })
    const a1 = new Address(hexToBytes(`0x${'aa'.repeat(20)}`))
    const a2 = new Address(hexToBytes(`0x${'bb'.repeat(20)}`))
    await sm.putAccount(a1, createAccount({ balance: 1n }))
    await sm.putAccount(a2, createAccount({ balance: 2n }))
    assert.strictEqual((await sm.getAccount(a1))?.balance, 1n)
    assert.strictEqual((await sm.getAccount(a2))?.balance, 2n)
  })

  it('putSnapBinaryAccountsFromSlab evicts in O(1) amortized time past maxResidentAccounts while preserving pinned accounts', async () => {
    const maxResident = 2_000
    const sm = new FlatStateManager({ maxResidentAccounts: maxResident })
    const pinnedAddr = new Address(hexToBytes(`0x${'fe'.repeat(20)}`))
    // putAccount pins the written account in FlatStateManager
    await sm.putAccount(pinnedAddr, createAccount({ balance: 42n }))

    const rowSize = 136
    const batchSize = 512
    const slab = new Uint8Array(batchSize * rowSize)
    const t0 = performance.now()
    for (let batch = 0; batch < 25; batch++) {
      for (let i = 0; i < batchSize; i++) {
        const idx = batch * batchSize + i
        const off = i * rowSize
        slab[off] = (idx >>> 24) & 0xff
        slab[off + 1] = (idx >>> 16) & 0xff
        slab[off + 2] = (idx >>> 8) & 0xff
        slab[off + 3] = idx & 0xff
        slab[off + 4] = 0x11
        // Non-zero balance byte in BinaryAccount payload (offset 32 + 8)
        slab[off + 32 + 8 + 31] = 1
      }
      sm.putSnapBinaryAccountsFromSlab(slab)
    }
    const elapsedMs = performance.now() - t0

    assert.isAtMost(sm.residentAccountCount(), maxResident + 1)
    assert.strictEqual((await sm.getAccount(pinnedAddr))?.balance, 42n)
    assert.isBelow(elapsedMs, 2_000, `eviction degraded: ${elapsedMs.toFixed(1)}ms`)
  })

  it('putSnapStorageBatch and putCodeByHash with { clean: true } evict without invoking dirty eviction hooks', () => {
    let dirtyStorageEvictions = 0
    let dirtyCodeEvictions = 0
    const sm = new FlatStateManager({
      maxResidentStorageSlots: 4,
      maxResidentCodeBytes: 16,
      onEvictDirtyStorage: () => {
        dirtyStorageEvictions++
      },
      onEvictDirtyCode: () => {
        dirtyCodeEvictions++
      },
    })
    const accountHash = new Uint8Array(32).fill(0x22)
    const slots = Array.from({ length: 12 }, (_, i) => {
      const slotHash = new Uint8Array(32)
      slotHash[31] = i + 1
      const value = new Uint8Array(32)
      value[31] = i + 10
      return { slotHash, value }
    })
    sm.putSnapStorageBatch(accountHash, slots, { clean: true })
    assert.strictEqual(dirtyStorageEvictions, 0)

    for (let i = 0; i < 6; i++) {
      const codeHash = new Uint8Array(32)
      codeHash[31] = i + 1
      sm.putCodeByHash(codeHash, new Uint8Array(10).fill(i + 1), { clean: true })
    }
    assert.strictEqual(dirtyCodeEvictions, 0)
  })

  it('hasCodeInMemory checks RAM without invoking coldCodeLookup disk hydration', () => {
    let coldReads = 0
    const codeHash = new Uint8Array(32).fill(0xab)
    const sm = new FlatStateManager({
      coldCodeLookup: () => {
        coldReads++
        return new Uint8Array([0x60, 0x00])
      },
    })
    assert.strictEqual(sm.hasCodeInMemory(codeHash), false)
    assert.strictEqual(coldReads, 0, 'hasCodeInMemory must never invoke coldCodeLookup')

    // getCodeByHash still hydrates from coldCodeLookup when explicitly requested
    assert.deepEqual(sm.getCodeByHash(codeHash), new Uint8Array([0x60, 0x00]))
    assert.strictEqual(coldReads, 1)
    assert.strictEqual(sm.hasCodeInMemory(codeHash), true)
    assert.strictEqual(coldReads, 1)
  })

  it('forgetUnresolvedKeys() evicts cache without tombstones; deleteAccount() still tombstones', async () => {
    const addrA = new Address(hexToBytes(`0x${'aa'.repeat(20)}`))
    const addrB = new Address(hexToBytes(`0x${'bb'.repeat(20)}`))
    const slot = setLengthLeft(hexToBytes('0x05'), 32)
    const slotVal = setLengthLeft(hexToBytes('0x99'), 32)

    const sm = new FlatStateManager({
      closedBucketsMask: 0x0000,
      resolutionPolicy: 'local-only',
    })
    await sm.putAccount(addrA, createAccount({ nonce: 3n }))
    await sm.putAccount(addrB, createAccount({ nonce: 4n }))
    await sm.putStorage(addrA, slot, slotVal)

    sm.forgetUnresolvedKeys({ accounts: [addrA], storage: [{ address: addrA, slot }] })

    const overlay = sm.shallowCopy({ resolutionPolicy: 'local-only' }) as FlatStateManager
    try {
      await overlay.getAccount(addrA)
      assert.fail('expected StateMissUnavailableError for evicted account')
    } catch (e: unknown) {
      assert.isTrue(e instanceof StateMissUnavailableError)
    }
    try {
      await overlay.getStorage(addrA, slot)
      assert.fail('expected StateMissUnavailableError for evicted storage')
    } catch (e: unknown) {
      assert.isTrue(e instanceof StateMissUnavailableError)
    }
    assert.strictEqual((await sm.getAccount(addrB))?.nonce, 4n)

    await sm.deleteAccount(addrB)
    assert.isUndefined(await sm.getAccount(addrB))
  })
})
