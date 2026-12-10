import {
  type BALJSONBlockAccessList,
  createAccount,
  createAddressFromString,
  setLengthLeft,
} from '@ethereumjs/util'
import { describe, expect, it } from 'vitest'

import { BalUndoRing, captureBalUndo, revertBalUndo } from '../src/balUndo.ts'
import { SimpleStateManager } from '../src/simpleStateManager.ts'
import { StateMissUnavailableError } from '../src/stateMiss.ts'

const ADDR_EXISTING = createAddressFromString('0x00000000000000000000000000000000000000aa')
const ADDR_CREATED = createAddressFromString('0x00000000000000000000000000000000000000bb')
const SLOT_1 = setLengthLeft(Uint8Array.from([1]), 32)
const SLOT_1_HEX = `0x${'00'.repeat(31)}01` as `0x${string}`

describe('BAL undo (captureBalUndo / revertBalUndo / BalUndoRing)', () => {
  it('captures isolated pre-state and restores modified accounts, slots, and newly created accounts', async () => {
    const sm = new SimpleStateManager()
    await sm.putAccount(ADDR_EXISTING, createAccount({ nonce: 2n, balance: 500n }))
    await sm.putStorage(ADDR_EXISTING, SLOT_1, Uint8Array.from([0x42]))

    const bal: BALJSONBlockAccessList = [
      {
        address: ADDR_EXISTING.toString(),
        storageChanges: [
          {
            slot: SLOT_1_HEX,
            slotChanges: [{ blockAccessIndex: '0x1', postValue: `0x${'00'.repeat(31)}99` }],
          },
        ],
        storageReads: [],
        balanceChanges: [{ blockAccessIndex: '0x1', postBalance: '0x3e8' }],
        nonceChanges: [{ blockAccessIndex: '0x1', postNonce: '0x3' }],
        codeChanges: [],
      },
      {
        address: ADDR_CREATED.toString(),
        storageChanges: [],
        storageReads: [],
        balanceChanges: [{ blockAccessIndex: '0x1', postBalance: '0x1' }],
        nonceChanges: [],
        codeChanges: [],
      },
    ]

    const frame = await captureBalUndo(bal, sm)

    // Mutate state as if BAL was consumed
    await sm.putAccount(ADDR_EXISTING, createAccount({ nonce: 3n, balance: 1000n }))
    await sm.putStorage(ADDR_EXISTING, SLOT_1, Uint8Array.from([0x99]))
    await sm.putAccount(ADDR_CREATED, createAccount({ nonce: 0n, balance: 1n }))

    await revertBalUndo(frame, sm)

    const restored = await sm.getAccount(ADDR_EXISTING)
    expect(restored?.nonce).toBe(2n)
    expect(restored?.balance).toBe(500n)
    expect(await sm.getStorage(ADDR_EXISTING, SLOT_1)).toEqual(Uint8Array.from([0x42]))
    expect(await sm.getAccount(ADDR_CREATED)).toBeUndefined()
  })

  it('BalUndoRing enforces maxFrames, reverts LIFO, and validates constructor bounds', async () => {
    expect(() => new BalUndoRing(0)).toThrow(RangeError)
    expect(() => new BalUndoRing(-1)).toThrow(RangeError)
    expect(() => new BalUndoRing(1.5)).toThrow(RangeError)

    const sm = new SimpleStateManager()
    await sm.putAccount(ADDR_EXISTING, createAccount({ nonce: 1n, balance: 10n }))
    const ring = new BalUndoRing(2)

    const bal: BALJSONBlockAccessList = [
      {
        address: ADDR_EXISTING.toString(),
        storageChanges: [],
        storageReads: [],
        balanceChanges: [{ blockAccessIndex: '0x1', postBalance: '0x14' }],
        nonceChanges: [],
        codeChanges: [],
      },
    ]

    await ring.capture(bal, sm)
    await sm.putAccount(ADDR_EXISTING, createAccount({ nonce: 1n, balance: 20n }))
    await ring.capture(bal, sm)
    await sm.putAccount(ADDR_EXISTING, createAccount({ nonce: 1n, balance: 30n }))
    await ring.capture(bal, sm)
    await sm.putAccount(ADDR_EXISTING, createAccount({ nonce: 1n, balance: 40n }))

    expect(ring.depth).toBe(2)
    await ring.revertToDepth(1, sm)
    expect(ring.depth).toBe(1)
    expect((await sm.getAccount(ADDR_EXISTING))?.balance).toBe(30n)

    await ring.revertToDepth(0, sm)
    expect(ring.depth).toBe(0)
    expect((await sm.getAccount(ADDR_EXISTING))?.balance).toBe(20n)
  })

  it('propagates state read errors instead of recording absent accounts or empty slots', async () => {
    const sm = new SimpleStateManager()
    await sm.putAccount(ADDR_EXISTING, createAccount({ nonce: 2n, balance: 500n }))
    const bal: BALJSONBlockAccessList = [
      {
        address: ADDR_EXISTING.toString(),
        storageChanges: [
          {
            slot: SLOT_1_HEX,
            slotChanges: [{ blockAccessIndex: '0x1', postValue: `0x${'00'.repeat(31)}99` }],
          },
        ],
        storageReads: [],
        balanceChanges: [],
        nonceChanges: [],
        codeChanges: [],
      },
    ]

    const accountMiss = Object.create(sm) as SimpleStateManager
    accountMiss.getAccount = async () => {
      throw new Error('account miss')
    }
    await expect(captureBalUndo(bal, accountMiss)).rejects.toThrow('account miss')

    const storageMiss = Object.create(sm) as SimpleStateManager
    storageMiss.getStorage = async () => {
      throw new Error('storage miss')
    }
    await expect(captureBalUndo(bal, storageMiss)).rejects.toThrow('storage miss')

    const frame = await captureBalUndo(bal, sm)
    await expect(revertBalUndo(frame, accountMiss)).rejects.toThrow('account miss')
  })

  it('records StateMissUnavailableError keys as unresolved and leaves them alone on revert', async () => {
    const sm = new SimpleStateManager()
    const bal: BALJSONBlockAccessList = [
      {
        address: ADDR_CREATED.toString(),
        storageChanges: [
          {
            slot: SLOT_1_HEX,
            slotChanges: [{ blockAccessIndex: '0x1', postValue: `0x${'00'.repeat(31)}99` }],
          },
        ],
        storageReads: [],
        balanceChanges: [{ blockAccessIndex: '0x1', postBalance: '0x1' }],
        nonceChanges: [],
        codeChanges: [],
      },
    ]
    const openWorld = Object.create(sm) as SimpleStateManager
    openWorld.getAccount = async () => {
      throw new StateMissUnavailableError('account', new Uint8Array(32))
    }
    openWorld.getStorage = async () => {
      throw new StateMissUnavailableError('storage', new Uint8Array(32))
    }

    const frame = await captureBalUndo(bal, openWorld)
    expect(frame.accounts).toHaveLength(0)
    expect(frame.storage).toHaveLength(0)
    expect(frame.unresolved?.accounts.map((a) => a.toString())).toEqual([ADDR_CREATED.toString()])
    expect(frame.unresolved?.storage[0]?.slot).toEqual(SLOT_1)

    // Block applied: the key is now held locally with its post value.
    await sm.putAccount(ADDR_CREATED, createAccount({ nonce: 0n, balance: 1n }))
    await sm.putStorage(ADDR_CREATED, SLOT_1, Uint8Array.from([0x99]))
    await revertBalUndo(frame, sm)
    expect((await sm.getAccount(ADDR_CREATED))?.balance).toBe(1n)
    expect(await sm.getStorage(ADDR_CREATED, SLOT_1)).toEqual(Uint8Array.from([0x99]))
  })
})
