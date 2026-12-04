import { assert, describe, it } from 'vitest'

import { NegativeLookupBloom } from '../src/persist/negativeLookupBloom.ts'

describe('negativeLookupBloom', () => {
  it('stays fixed size and supports negative-only fast path', () => {
    const bloom = new NegativeLookupBloom(65_536)
    assert.equal(bloom.mightContain('aa'.repeat(32)), false)
    bloom.add('aa'.repeat(32))
    assert.isTrue(bloom.mightContain('aa'.repeat(32)))
    assert.equal(bloom.mightContain('bb'.repeat(32)), false)
    assert.isBelow(bloom.estimatedFillRatio(), 0.01)
  })
})
