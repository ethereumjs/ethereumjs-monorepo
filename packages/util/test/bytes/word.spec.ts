import { assert, describe, it } from 'vitest'

import {
  bigIntBitLength,
  bigIntByteLength,
  readBigIntFromBytes32,
  writeBigIntToBytes32,
} from '../../src/index.ts'

describe('[Util/Bytes]: readBigIntFromBytes32', () => {
  const values = [0n, 1n, 2n ** 64n - 1n, 2n ** 128n, 2n ** 256n - 1n]

  for (const value of values) {
    it(`round-trips ${value} at offset 0 and offset 4`, () => {
      const buf = new Uint8Array(40).fill(0xa5)
      writeBigIntToBytes32(value, buf, 0)
      assert.strictEqual(readBigIntFromBytes32(buf, 0), value)

      const buf2 = new Uint8Array(40).fill(0xa5)
      writeBigIntToBytes32(value, buf2, 4)
      assert.strictEqual(readBigIntFromBytes32(buf2, 4), value)
      assert.strictEqual(readBigIntFromBytes32(buf2.subarray(4, 36), 0), value)
    })
  }

  it('writeBigIntToBytes32(0n) clears 32 bytes', () => {
    const buf = new Uint8Array(32).fill(0xff)
    writeBigIntToBytes32(0n, buf, 0)
    assert.deepEqual(buf, new Uint8Array(32))
  })

  it('preserves bytes outside the written word', () => {
    const buf = new Uint8Array(40).fill(0xa5)
    writeBigIntToBytes32(1n, buf, 4)
    assert.strictEqual(buf[3], 0xa5)
    assert.strictEqual(buf[36], 0xa5)
  })

  it('throws on out-of-bounds read offset', () => {
    assert.throws(() => readBigIntFromBytes32(new Uint8Array(31), 0), /out of range/)
    assert.throws(() => readBigIntFromBytes32(new Uint8Array(32), -1), /out of range/)
    assert.throws(() => readBigIntFromBytes32(new Uint8Array(32), 1.5), /out of range/)
    assert.throws(() => readBigIntFromBytes32(new Uint8Array(32), 1), /out of range/)
  })

  it('throws on out-of-bounds write offset', () => {
    assert.throws(() => writeBigIntToBytes32(1n, new Uint8Array(31), 0), /out of range/)
    assert.throws(() => writeBigIntToBytes32(1n, new Uint8Array(32), -1), /out of range/)
    assert.throws(() => writeBigIntToBytes32(1n, new Uint8Array(32), 1.5), /out of range/)
    assert.throws(() => writeBigIntToBytes32(1n, new Uint8Array(32), 1), /out of range/)
  })

  it('throws on invalid write value', () => {
    const buf = new Uint8Array(32)
    assert.throws(() => writeBigIntToBytes32(-1n, buf, 0), /value out of range/)
    assert.throws(() => writeBigIntToBytes32(1n << 256n, buf, 0), /value out of range/)
  })

  it('throws if input is not a Uint8Array', () => {
    assert.throws(() => {
      // @ts-expect-error -- invalid input
      readBigIntFromBytes32([0])
    }, /This method only supports Uint8Array/)
    assert.throws(() => {
      // @ts-expect-error -- invalid input
      writeBigIntToBytes32(0n, [0])
    }, /This method only supports Uint8Array/)
  })
})

describe('[Util/Bytes]: bigIntBitLength / bigIntByteLength', () => {
  it('returns 0 for 0n and exact lengths across 1..260 bit boundaries', () => {
    assert.strictEqual(bigIntBitLength(0n), 0)
    assert.strictEqual(bigIntByteLength(0n), 0)
    for (let bits = 1; bits <= 260; bits++) {
      const minForBits = 1n << BigInt(bits - 1)
      const maxForBits = (1n << BigInt(bits)) - 1n
      assert.strictEqual(bigIntBitLength(minForBits), bits)
      assert.strictEqual(bigIntBitLength(maxForBits), bits)
      assert.strictEqual(bigIntByteLength(minForBits), Math.ceil(bits / 8))
      assert.strictEqual(bigIntByteLength(maxForBits), Math.ceil(bits / 8))
    }
  })

  it('throws on negative bigint', () => {
    assert.throws(() => bigIntBitLength(-1n), /negative/)
    assert.throws(() => bigIntByteLength(-1n), /negative/)
  })
})
