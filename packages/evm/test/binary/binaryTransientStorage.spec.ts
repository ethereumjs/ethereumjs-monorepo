import assert from 'node:assert'
import { Address, bytesToHex } from '@ethereumjs/util'
import { describe, it } from 'vitest'

import { BinaryTransientStorage } from '../../src/binary/binaryTransientStorage.ts'
import { TransientStorage } from '../../src/transientStorage.ts'

const addrA = new Address(new Uint8Array(20).fill(1))
const addrB = new Address(new Uint8Array(20).fill(2))
const key = new Uint8Array(32).fill(0x11)
const key2 = new Uint8Array(32).fill(0x22)

describe('[EVM/Binary] BinaryTransientStorage', () => {
  it('put get byte-equal classic', () => {
    const classic = new TransientStorage()
    const binary = new BinaryTransientStorage()
    const full = new Uint8Array(32).fill(0xab)
    const short = new Uint8Array([0x01])
    for (const store of [classic, binary] as const) {
      store.put(addrA, key, full)
      store.put(addrA, key2, short)
    }
    assert.deepStrictEqual(binary.get(addrA, key), full)
    assert.deepStrictEqual(binary.get(addrB, key), new Uint8Array(32))
    const missClassic = classic.get(addrB, key)
    assert.deepStrictEqual(missClassic, new Uint8Array(32))
    const miss1 = binary.getBytes(addrB.bytes, key)
    const miss2 = binary.getBytes(addrB.bytes, new Uint8Array(32).fill(0x99))
    assert.strictEqual(miss1, miss2)
  })

  it('validation errors match classic', () => {
    const binary = new BinaryTransientStorage()
    const classic = new TransientStorage()
    const badKey = new Uint8Array(31)
    const badVal = new Uint8Array(33)
    for (const store of [classic, binary]) {
      assert.throws(() => store.put(addrA, badKey, new Uint8Array(1)), /key must be 32/)
      assert.throws(() => store.put(addrA, key, badVal), /cannot be longer/)
    }
  })

  it('root mark commit and revert', () => {
    const binary = new BinaryTransientStorage()
    const val = new Uint8Array(32).fill(7)
    binary.put(addrA, key, val)
    binary.commit()
    assert.deepStrictEqual(binary.get(addrA, key), val)
    assert.throws(() => binary.commit(), /Nothing to commit/)
    const fresh = new BinaryTransientStorage()
    fresh.put(addrA, key, val)
    fresh.revert()
    assert.deepStrictEqual(fresh.get(addrA, key), new Uint8Array(32))
    assert.throws(() => fresh.revert(), /Nothing to revert/)
  })

  it('nested checkpoint matches classic', () => {
    const classic = new TransientStorage()
    const binary = new BinaryTransientStorage()
    const outer = new Uint8Array(32).fill(1)
    const inner = new Uint8Array(32).fill(2)
    for (const s of [classic, binary]) {
      s.put(addrA, key, outer)
      s.checkpoint()
      s.put(addrA, key, inner)
      s.revert()
      assert.deepStrictEqual(s.get(addrA, key), outer)
    }
    const classic2 = new TransientStorage()
    const binary2 = new BinaryTransientStorage()
    for (const s of [classic2, binary2]) {
      s.checkpoint()
      s.put(addrA, key, inner)
      s.commit()
      s.checkpoint()
      s.put(addrA, key, outer)
      s.revert()
      assert.deepStrictEqual(s.get(addrA, key), inner)
    }
  })

  it('clear leaves mark stack behavior aligned with classic', () => {
    const classic = new TransientStorage()
    const binary = new BinaryTransientStorage()
    const val = new Uint8Array(32).fill(0x55)
    for (const s of [classic, binary]) {
      s.checkpoint()
      s.put(addrA, key, val)
      s.clear()
      s.revert()
      assert.deepStrictEqual(s.get(addrA, key), new Uint8Array(32))
    }
  })

  it('toJSON and bytes address interop', () => {
    const classic = new TransientStorage()
    const binary = new BinaryTransientStorage()
    const v1 = new Uint8Array(32).fill(3)
    const v2 = new Uint8Array([4])
    classic.put(addrA, key, v1)
    classic.put(addrB, key2, v2)
    binary.put(addrA, key, v1)
    binary.putBytes(addrB.bytes, key2, v2)
    assert.deepStrictEqual(binary.toJSON(), classic.toJSON())
    assert.strictEqual(bytesToHex(binary.getBytes(addrA.bytes, key)), bytesToHex(v1))
    binary.put(addrA, key, new Uint8Array([5]))
    assert.deepStrictEqual(binary.get(addrA, key), new Uint8Array([5]))
  })
})
