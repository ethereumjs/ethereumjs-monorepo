import { assert, describe, it } from 'vitest'

import {
  bigInt64ToBytes,
  bytesToBigInt64,
  bytesToInt32,
  hexToBytes,
  int32ToBytes,
  intToBytes,
  intToHex,
  validateNoLeadingZeroes,
} from '../../src/index.ts'

describe('[Util/Bytes]: intToBytes and intToHex', () => {
  const errorCases = [
    'test',
    Infinity,
    -Infinity,
    NaN,
    undefined,
    null,
    -1,
    1.05,
    {},
    true,
    false,
    [],
    () => {},
    Number.MAX_SAFE_INTEGER + 1,
  ]
  it('intToBytes should throw on wrong input', () => {
    for (const value of errorCases) {
      // @ts-expect-error -- Testing wrong input
      assert.throws(() => intToBytes(value), undefined, undefined, `throws on ${value}`)
    }
  })

  it('intToHex should throw on wrong input', () => {
    for (const value of errorCases) {
      // @ts-expect-error -- Testing wrong input
      assert.throws(() => intToHex(value), undefined, undefined, `throws on ${value}`)
    }
  })

  it('pass on correct input', () => {
    assert.strictEqual(intToHex(0), '0x0', 'correctly converts 0 to a hex string')
    assert.strictEqual(intToHex(1), '0x1', 'correctly converts 1 to a hex string')
  })

  it('pass on correct input', () => {
    assert.deepEqual(intToBytes(0), hexToBytes('0x00'), 'correctly converts 0 to a Uint8Array')
    assert.deepEqual(intToBytes(1), hexToBytes('0x01'), 'correctly converts 1 to a Uint8Array')
  })
})

describe('[Util/Bytes]: validateNoLeadingZeroes', () => {
  const noLeadingZeroes = {
    a: hexToBytes('0x123'),
  }
  const noLeadingZeroBytes = {
    a: hexToBytes('0x01'),
  }
  const leadingZeroBytes = {
    a: hexToBytes('0x001'),
  }
  const onlyZeroes = {
    a: hexToBytes('0x0'),
  }
  const emptyBuffer = {
    a: hexToBytes('0x'),
  }

  const undefinedValue = {
    a: undefined,
  }

  it('pass on correct input', () => {
    assert.doesNotThrow(
      () => validateNoLeadingZeroes(noLeadingZeroes),
      'does not throw when no leading zeroes',
    )
    assert.doesNotThrow(
      () => validateNoLeadingZeroes(emptyBuffer),
      'does not throw with empty buffer',
    )
    assert.doesNotThrow(
      () => validateNoLeadingZeroes(undefinedValue),
      'does not throw when undefined passed in',
    )
    assert.doesNotThrow(
      () => validateNoLeadingZeroes(noLeadingZeroBytes),
      'does not throw when value has leading zero bytes',
    )
  })

  it('throws on wrong input', () => {
    assert.throws(
      () => validateNoLeadingZeroes(leadingZeroBytes),
      undefined,
      undefined,
      'throws when value has leading zero bytes',
    )
    assert.throws(
      () => validateNoLeadingZeroes(onlyZeroes),
      undefined,
      undefined,
      'throws when value has only zeroes',
    )
  })
})

describe('[Util/Bytes]: int32ToBytes and bigInt64ToBytes', () => {
  it('round-trips boundary values', () => {
    assert.strictEqual(bytesToInt32(int32ToBytes(0)), 0)
    assert.strictEqual(bytesToInt32(int32ToBytes(0xffffffff)), 0xffffffff)
    assert.strictEqual(bytesToInt32(int32ToBytes(0x01020304, true), true), 0x01020304)
    assert.strictEqual(bytesToBigInt64(bigInt64ToBytes(0n)), 0n)
    assert.strictEqual(bytesToBigInt64(bigInt64ToBytes(0xffffffffffffffffn)), 0xffffffffffffffffn)
    assert.strictEqual(
      bytesToBigInt64(bigInt64ToBytes(0x0102030405060708n, true), true),
      0x0102030405060708n,
    )
  })

  it('throws instead of wrapping out-of-range values', () => {
    for (const value of [-1, 1.5, NaN, Infinity, 0x100000000]) {
      assert.throws(() => int32ToBytes(value), /out of range/, undefined, `throws on ${value}`)
    }
    for (const value of [-1n, 0x10000000000000000n]) {
      assert.throws(() => bigInt64ToBytes(value), /out of range/, undefined, `throws on ${value}`)
    }
  })
})
