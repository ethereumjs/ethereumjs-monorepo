import { assert, describe, it } from 'vitest'

import { bytesToHex, setLengthLeft, setLengthRight } from '../../src/index.ts'

describe('[Util/Bytes]: setLengthLeft', () => {
  it('returns the same Uint8Array when the length already matches', () => {
    const bytes = new Uint8Array([9, 9])
    const padded = setLengthLeft(bytes, 2)
    assert.strictEqual(padded, bytes)
  })
  it('pads without mutating the input', () => {
    const bytes = new Uint8Array([9, 9])
    const original = new Uint8Array([9, 9])
    setLengthLeft(bytes, 4)
    assert.deepEqual(bytes, original)
  })
  it('left truncate with allowTruncate shares the tail bytes', () => {
    const bytes = new Uint8Array([9, 0, 9])
    const view = setLengthLeft(bytes, 2, { allowTruncate: true })
    view[1] = 0xff
    assert.strictEqual(bytes[2], 0xff)
  })
  it('left truncate to length 0 with allowTruncate keeps the full view', () => {
    const bytes = new Uint8Array([9, 0, 9])
    const view = setLengthLeft(bytes, 0, { allowTruncate: true })
    assert.strictEqual(view.length, 3)
    assert.strictEqual(view.byteOffset, 0)
  })
  it('lefts pad a Uint8Array', () => {
    const bytes = new Uint8Array([9, 9])
    const padded = setLengthLeft(bytes, 3)
    assert.strictEqual(bytesToHex(padded), '0x000909')
  })
  it('throws by default when input exceeds target length', () => {
    const bytes = new Uint8Array([9, 0, 9])
    assert.throws(function () {
      setLengthLeft(bytes, 2)
    }, /Input length 3 exceeds target length 2/)
  })
  it('lefts truncate a Uint8Array when allowTruncate is true', () => {
    const bytes = new Uint8Array([9, 0, 9])
    const padded = setLengthLeft(bytes, 2, { allowTruncate: true })
    assert.strictEqual(bytesToHex(padded), '0x0009')
  })
  it('throws if input is not a Uint8Array', () => {
    assert.throws(function () {
      // @ts-expect-error -- This syntax is not allowed when 'erasableSyntaxOnly' is enabled.
      setLengthLeft((<unknown>[9, 9]) as Uint8Array, 3)
    })
  })
})

describe('[Util/Bytes]: setLengthRight', () => {
  it('right truncate with allowTruncate shares the head bytes', () => {
    const bytes = new Uint8Array([9, 0, 9])
    const view = setLengthRight(bytes, 2, { allowTruncate: true })
    view[0] = 0xff
    assert.strictEqual(bytes[0], 0xff)
  })
  it('right truncate to length 0 with allowTruncate returns an empty view', () => {
    const bytes = new Uint8Array([9, 0, 9])
    const view = setLengthRight(bytes, 0, { allowTruncate: true })
    assert.strictEqual(view.length, 0)
  })
  it('rights pad a Uint8Array', () => {
    const bytes = new Uint8Array([9, 9])
    const padded = setLengthRight(bytes, 3)
    assert.strictEqual(bytesToHex(padded), '0x090900')
  })
  it('throws by default when input exceeds target length', () => {
    const bytes = new Uint8Array([9, 0, 9])
    assert.throws(function () {
      setLengthRight(bytes, 2)
    }, /Input length 3 exceeds target length 2/)
  })
  it('rights truncate a Uint8Array when allowTruncate is true', () => {
    const bytes = new Uint8Array([9, 0, 9])
    const padded = setLengthRight(bytes, 2, { allowTruncate: true })
    assert.strictEqual(bytesToHex(padded), '0x0900')
  })
  it('throws if input is not a Uint8Array', () => {
    assert.throws(function () {
      // @ts-expect-error -- This syntax is not allowed when 'erasableSyntaxOnly' is enabled.
      setLengthRight((<unknown>[9, 9]) as Uint8Array, 3)
    })
  })
})
