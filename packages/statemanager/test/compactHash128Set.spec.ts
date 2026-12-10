import { describe, expect, it } from 'vitest'

import { CompactHash128Set } from '../src/scale/compactHash128Set.ts'

describe('CompactHash128Set', () => {
  it('handles zero-prefix keys, growth, and clear', () => {
    const set = new CompactHash128Set(16)
    expect(set.size).toBe(0)

    const zero = new Uint8Array(32)
    expect(set.addBytes(zero)).toBe(true)
    expect(set.addBytes(zero)).toBe(false)
    expect(set.hasBytes(zero)).toBe(true)
    expect(set.size).toBe(1)

    const hi = new Uint8Array(32)
    hi.fill(0xff)
    expect(set.addHex(`0x${'ff'.repeat(32)}`)).toBe(true)
    expect(set.hasBytes(hi)).toBe(true)

    set.clear()
    expect(set.size).toBe(0)
    expect(set.hasBytes(zero)).toBe(false)

    expect(set.byteLength()).toBe(16 * 16)

    expect(() => new CompactHash128Set(-1)).toThrow(RangeError)
    expect(() => new CompactHash128Set(Number.POSITIVE_INFINITY)).toThrow(RangeError)
  })
})

describe('CompactHash128Set growth', () => {
  it('keeps keys sharing the low 32 bits distinct across growth and shrinks back on clear', () => {
    const set = new CompactHash128Set(16)
    const keys: Uint8Array[] = []
    for (let i = 1; i <= 2_000; i++) {
      const key = new Uint8Array(32)
      key[3] = 0x07 // identical first word for every key
      key[4] = i >> 8
      key[5] = i & 0xff
      keys.push(key)
      expect(set.addBytes(key)).toBe(true)
    }
    expect(set.size).toBe(2_000)
    for (const key of keys) expect(set.hasBytes(key)).toBe(true)
    const absent = new Uint8Array(32)
    absent[3] = 0x07
    absent[4] = 0xff
    absent[5] = 0xff
    expect(set.hasBytes(absent)).toBe(false)

    set.clear()
    expect(set.size).toBe(0)
    expect(set.byteLength()).toBe(16 * 16)
  })
})

describe('NegativeLookupBloom', () => {
  it('negative-only membership hints and validates bitCount', async () => {
    const { NegativeLookupBloom } = await import('../src/scale/negativeLookupBloom.ts')
    expect(() => new NegativeLookupBloom(0)).toThrow(RangeError)
    expect(() => new NegativeLookupBloom(-16)).toThrow(RangeError)
    expect(() => new NegativeLookupBloom(Number.NaN)).toThrow(RangeError)
    const bloom = new NegativeLookupBloom(4096)
    expect(bloom.mightContain('absent:key')).toBe(false)
    bloom.add('seen:key')
    expect(bloom.mightContain('seen:key')).toBe(true)
  })
})
