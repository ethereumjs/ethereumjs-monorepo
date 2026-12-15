import { assert, describe, it } from 'vitest'

import { compareBytes } from '../../src/index.ts'

describe('[Util/Bytes]: compareBytes', () => {
  it('orders equal-length arrays lexicographically', () => {
    assert.isTrue(compareBytes(Uint8Array.of(0x01, 0x00), Uint8Array.of(0x00, 0xff)) > 0)
    assert.isTrue(compareBytes(Uint8Array.of(0x00, 0xff), Uint8Array.of(0x01, 0x00)) < 0)
    assert.strictEqual(compareBytes(Uint8Array.of(0xab, 0xcd), Uint8Array.of(0xab, 0xcd)), 0)
  })

  it('does not treat different-length sequences with the same integer value as equal', () => {
    const padded = Uint8Array.of(0x00, 0x01)
    const bare = Uint8Array.of(0x01)
    assert.notStrictEqual(compareBytes(padded, bare), 0)
    assert.isTrue(compareBytes(padded, bare) < 0)
    assert.isTrue(compareBytes(bare, padded) > 0)
  })

  it('orders by length after a shared prefix', () => {
    assert.isTrue(compareBytes(Uint8Array.of(0x01), Uint8Array.of(0x01, 0x00)) < 0)
    assert.isTrue(compareBytes(Uint8Array.of(0x01, 0x00), Uint8Array.of(0x01)) > 0)
    assert.strictEqual(compareBytes(new Uint8Array(), new Uint8Array()), 0)
    assert.isTrue(compareBytes(new Uint8Array(), Uint8Array.of(0x00)) < 0)
  })
})
