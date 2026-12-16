import { assert, describe, it } from 'vitest'

import {
  bigIntToAddressBytes,
  bigIntToBytes,
  bigIntToHex,
  bigIntToUnpaddedBytes,
  bytesToBigInt,
  bytesToHex,
  hexToBytes,
  intToUnpaddedBytes,
} from '../../src/index.ts'

describe('[Util/Bytes]: bytesToBigInt', () => {
  it('pass on correct input', () => {
    const buf = hexToBytes('0x123')
    assert.strictEqual(BigInt(0x123), bytesToBigInt(buf))
  })
  it('returns 0n for empty Uint8Array', () => {
    assert.strictEqual(bytesToBigInt(new Uint8Array(0)), 0n)
  })
  it('throws if input is not a Uint8Array', () => {
    assert.throws(function () {
      // @ts-expect-error -- Testing invalid input
      bytesToBigInt([1, 2, 3])
    }, /This method only supports Uint8Array/)
  })
  it('does not mutate input when littleEndian is true', () => {
    const bytes = new Uint8Array([0x01, 0x02, 0x03])
    const original = new Uint8Array([0x01, 0x02, 0x03])
    bytesToBigInt(bytes, true)
    assert.deepEqual(bytes, original)
  })
  it('convert littleEndian bytes', () => {
    // 0x030201 in big-endian = 0x010203 in little-endian
    const bytes = new Uint8Array([0x01, 0x02, 0x03])
    assert.strictEqual(bytesToBigInt(bytes, true), BigInt(0x030201))
  })
})

describe('[Util/Bytes]: bigIntToBytes', () => {
  it('pass on correct input', () => {
    const num = BigInt(0x123)
    assert.deepEqual(hexToBytes('0x123'), bigIntToBytes(num))
  })
  it('bigIntToBytes(0n) is a single zero byte', () => {
    assert.deepEqual(bigIntToBytes(0n), Uint8Array.of(0))
    assert.deepEqual(bigIntToBytes(0n, true), Uint8Array.of(0))
  })
  it('throws on negative input', () => {
    assert.throws(() => bigIntToBytes(-1n), /Cannot convert negative bigint to Uint8Array/)
  })
  it('round-trips values through bytesToBigInt', () => {
    const values = [0n, 1n, 2n ** 64n - 1n, 2n ** 160n - 1n, 2n ** 256n - 1n, 2n ** 256n]
    for (const n of values) {
      assert.strictEqual(bytesToBigInt(bigIntToBytes(n)), n)
    }
  })
  it('bigIntToBytes(0x1234n, true) little-endian encodes low byte first', () => {
    assert.deepEqual(bigIntToBytes(0x1234n, true), Uint8Array.of(0x34, 0x12))
  })
  it('bytesToBigInt reads a subarray view without ignoring byteOffset', () => {
    const parent = new Uint8Array([0xaa, 0x01, 0x02, 0x03, 0xbb])
    const view = parent.subarray(1, 4)
    assert.strictEqual(bytesToBigInt(view), 0x010203n)
  })
  it('bytesToBigInt does not mutate 9-byte little-endian input', () => {
    const bytes = new Uint8Array(9)
    for (let i = 0; i < 9; i++) bytes[i] = i + 1
    const original = new Uint8Array(bytes)
    bytesToBigInt(bytes, true)
    assert.deepEqual(bytes, original)
  })
  it('bytesToBigInt matches hex oracle across lengths and byte orders', () => {
    const lengths = [0, 1, 2, 3, 7, 8, 9, 15, 16, 20, 31, 32, 33, 64]
    const oracle = (len: number, _littleEndian: boolean): Uint8Array => {
      const bytes = new Uint8Array(len)
      for (let i = 0; i < len; i++) bytes[i] = (i * 17 + 3) & 0xff
      return bytes
    }
    const bytesToBigIntOracle = (bytes: Uint8Array, littleEndian: boolean): bigint => {
      if (bytes.length === 0) return 0n
      const hex = bytesToHex(littleEndian ? bytes.slice().reverse() : bytes)
      return hex === '0x' ? 0n : BigInt(hex)
    }
    for (const len of lengths) {
      for (const littleEndian of [false, true]) {
        const bytes = oracle(len, littleEndian)
        const actual = bytesToBigInt(bytes, littleEndian)
        const expected = bytesToBigIntOracle(bytes, littleEndian)
        assert.strictEqual(actual, expected, `len=${len} littleEndian=${littleEndian}`)
        const roundTripped = bigIntToBytes(actual, littleEndian)
        assert.strictEqual(
          bytesToBigInt(roundTripped, littleEndian),
          actual,
          `round-trip len=${len} littleEndian=${littleEndian}`,
        )
      }
    }
    assert.strictEqual(bytesToBigInt(new Uint8Array([0x00, 0x00, 0x01])), 1n)
    // Boundary byte-lengths across 32-bit and 64-bit thresholds
    for (const bits of [1, 7, 8, 9, 31, 32, 33, 48, 56, 63, 64, 65, 128, 192, 255, 256]) {
      const n = (1n << BigInt(bits)) - 1n
      const hex = n.toString(16)
      const expected = hexToBytes(`0x${hex.length % 2 === 0 ? hex : `0${hex}`}`)
      assert.deepEqual(bigIntToBytes(n), expected, `bits=${bits}`)
      assert.strictEqual(bytesToBigInt(expected), n, `bits=${bits}`)
    }
  })
})

describe('[Util/Bytes]: bigIntToUnpaddedBytes', () => {
  it('equals unpadded buffer value', () => {
    assert.deepEqual(bigIntToUnpaddedBytes(BigInt(0)), Uint8Array.from([]))
    assert.deepEqual(bigIntToUnpaddedBytes(BigInt(100)), hexToBytes('0x64'))
  })
})

describe('[Util/Bytes]: bigIntToAddressBytes', () => {
  const testCases = [
    [
      '0x0aae40965e6800cd9b1f4b05ff21581047e3f91e',
      BigInt('0x0aae40965e6800cd9b1f4b05ff21581047e3f91e'),
      true,
    ],
    [
      '0xe473f7e92ba2490e9fcbbe8bb9c3be3adbb74efc',
      BigInt('0xe473f7e92ba2490e9fcbbe8bb9c3be3adbb74efc'),
      true,
    ],
    [
      '0xae40965e6800cd9b1f4b05ff21581047e3f91e00',
      BigInt('0x0aae40965e6800cd9b1f4b05ff21581047e3f91e00'),
      false,
    ],
  ]

  for (const [addressHex, addressBigInt, isSafe] of testCases) {
    it('convert', () => {
      const addressHexFromBigInt = bytesToHex(bigIntToAddressBytes(addressBigInt as bigint, false))
      assert.strictEqual(
        addressHex,
        addressHexFromBigInt,
        `should correctly convert ${addressBigInt}`,
      )
      if (isSafe === false) {
        assert.throw(() => bigIntToAddressBytes(addressBigInt as bigint))
      }
    })
  }
})

describe('[Util/Bytes]: intToUnpaddedBytes', () => {
  it('equals unpadded buffer value', () => {
    assert.deepEqual(intToUnpaddedBytes(0), Uint8Array.from([]))
    assert.deepEqual(intToUnpaddedBytes(100), hexToBytes('0x64'))
  })
})

describe('[Util/Bytes]: bigIntToHex', () => {
  it('pass on correct input', () => {
    assert.strictEqual(bigIntToHex(BigInt(1)), '0x1')
  })
  it('throws on negative input', () => {
    assert.throws(() => bigIntToHex(-1n), /Cannot convert negative bigint to hex/)
  })
})
