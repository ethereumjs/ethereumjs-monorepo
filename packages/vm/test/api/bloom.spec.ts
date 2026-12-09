import { bytesToHex, hexToBytes, utf8ToBytes } from '@ethereumjs/util'
import { assert, describe, it } from 'vitest'

import { Bloom } from '../../src/bloom/index.ts'

import type { Common } from '@ethereumjs/common'

const byteSize = 256

describe('[VM/Bloom]: bitvector operations', () => {
  it('initializes without params', () => {
    const b = new Bloom()
    assert.deepEqual(b.bitvector, new Uint8Array(byteSize), 'should be empty')
  })

  it("shouldn't initialize with invalid bitvector", () => {
    assert.throws(
      () => new Bloom(new Uint8Array(byteSize / 2)),
      /bitvectors must be 2048 bits long/,
      undefined,
      'should fail for invalid length',
    )
  })

  it('contains values of hardcoded bitvector', () => {
    const hex =
      '0x00000000000000000000000000000000000000000000000000000000000000000100000000000000000000000000010000000000000000000000000000000000000000000000000000000000000000008000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000200000020000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000002000000000000000000000000000000000000000000000000000000000000000000'
    const vector = hexToBytes(hex)

    const b = new Bloom(vector)
    assert.isTrue(b.check(utf8ToBytes('value 1')), 'should contain string "value 1"')
    assert.isTrue(b.check(utf8ToBytes('value 2')), 'should contain string "value 2"')
  })

  it("check shouldn't be tautology", () => {
    const b = new Bloom()
    assert.isFalse(b.check(utf8ToBytes('random value')), 'should not contain string "random value"')
  })

  it('add value', () => {
    const b = new Bloom()
    b.add(utf8ToBytes('value'))
    const found = b.check(utf8ToBytes('value'))
    assert.isTrue(found, 'should contain added value')
  })

  it('uses the byte offset of custom keccak output', () => {
    const digest = Uint8Array.from({ length: 32 }, (_, i) => i)
    const slab = new Uint8Array(48)
    slab.set(digest, 8)
    const standalone = new Bloom(undefined, {
      customCrypto: { keccak256: () => digest },
    } as unknown as Common)
    const sliced = new Bloom(undefined, {
      customCrypto: { keccak256: () => slab.subarray(8, 40) },
    } as unknown as Common)
    standalone.add(new Uint8Array())
    sliced.add(new Uint8Array())
    assert.deepEqual(sliced.bitvector, standalone.bitvector)
  })

  it('checks multiple values', () => {
    const b = new Bloom()
    b.add(utf8ToBytes('value 1'))
    b.add(utf8ToBytes('value 2'))
    const found = b.multiCheck([utf8ToBytes('value 1'), utf8ToBytes('value 2')])
    assert.isTrue(found, 'should contain both values')
  })

  it('ors two filters', () => {
    const b1 = new Bloom()
    b1.add(utf8ToBytes('value 1'))
    const b2 = new Bloom()
    b2.add(utf8ToBytes('value 2'))

    b1.or(b2)
    assert.isTrue(b1.check(utf8ToBytes('value 2')), 'should contain "value 2" after or')
  })

  it('generates the correct bloom filter value', () => {
    const bloom = new Bloom()
    bloom.add(hexToBytes('0x1d7022f5b17d2f8b695918fb48fa1089c9f85401'))
    bloom.add(hexToBytes('0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925'))
    bloom.add(hexToBytes('0x0000000000000000000000005409ed021d9299bf6814279a6a1411a7e866a631'))
    bloom.add(hexToBytes('0x0000000000000000000000001dc4c1cefef38a777b15aa20260a54e584b16c48'))
    assert.strictEqual(
      bytesToHex(bloom.bitvector),
      '0x00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000001000081100200000000000000000000000000000000000000000000000000000000008000000000000000000000000004000000000000000000000000000000000000000000000000000000000000000000000000000000080000000000000000000000000000000020000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000010000000000000000000002000000000000000004000000000000000000000',
    )
  })
})
