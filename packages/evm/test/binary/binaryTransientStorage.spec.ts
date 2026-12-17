import { Address, bytesToHex } from '@ethereumjs/util'
import { assert, describe, it } from 'vitest'

import { TransientStorage } from '../../src/transientStorage.ts'

const addrA = new Address(new Uint8Array(20).fill(1))
const addrB = new Address(new Uint8Array(20).fill(2))
const key = new Uint8Array(32).fill(0x11)
const key2 = new Uint8Array(32).fill(0x22)

describe('[EVM/Binary]: TransientStorage raw-bytes fast path', () => {
  it('getBytes/putBytes interop with Address API and share zero-32 miss buffer', () => {
    const store = new TransientStorage()
    const full = new Uint8Array(32).fill(0xab)
    const short = new Uint8Array([0x01])
    store.put(addrA, key, full)
    store.putBytes(addrA.bytes, key2, short)

    assert.deepEqual(store.get(addrA, key), full)
    assert.deepEqual(store.getBytes(addrA.bytes, key2), short)
    assert.deepEqual(store.get(addrB, key), new Uint8Array(32))

    const miss1 = store.getBytes(addrB.bytes, key)
    const miss2 = store.getBytes(addrB.bytes, new Uint8Array(32).fill(0x99))
    assert.strictEqual(miss1, miss2)
    assert.strictEqual(bytesToHex(store.getBytes(addrA.bytes, key)), bytesToHex(full))
  })

  it('putBytes validates key and value lengths', () => {
    const store = new TransientStorage()
    assert.throws(
      () => store.putBytes(addrA.bytes, new Uint8Array(31), new Uint8Array(1)),
      /key must be 32/,
    )
    assert.throws(() => store.putBytes(addrA.bytes, key, new Uint8Array(33)), /cannot be longer/)
  })

  it('clear resets storage, undo log, and checkpoint stack', () => {
    const store = new TransientStorage()
    const val = new Uint8Array(32).fill(0x55)
    store.checkpoint()
    store.putBytes(addrA.bytes, key, val)
    store.clear()
    store.revert()
    assert.deepEqual(store.get(addrA, key), new Uint8Array(32))
    assert.throws(() => store.revert(), /Nothing to revert/)
  })
})
