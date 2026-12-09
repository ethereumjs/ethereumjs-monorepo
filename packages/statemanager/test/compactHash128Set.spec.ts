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
  })
})

describe('NegativeLookupBloom', () => {
  it('negative-only membership hints', async () => {
    const { NegativeLookupBloom } = await import('../src/scale/negativeLookupBloom.ts')
    const bloom = new NegativeLookupBloom(4096)
    expect(bloom.mightContain('absent:key')).toBe(false)
    bloom.add('seen:key')
    expect(bloom.mightContain('seen:key')).toBe(true)
  })
})
