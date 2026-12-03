import { assert, describe, it } from 'vitest'

import { evaluateDevSwarmVerify } from '../src/tools/devSwarmVerify.ts'

describe('devSwarmVerify', () => {
  it('PASS when snap off, head following, trie closed, balance OK', () => {
    assert.equal(
      evaluateDevSwarmVerify({
        snapPlane: 'off',
        phase: 'HEAD_FOLLOWING',
        trieBucketsBitmask: 0x0004,
        balanceRpcOk: true,
        balanceLooksLikeFalseZero: false,
      }),
      'PASS',
    )
  })

  it('FAIL when snap plane active', () => {
    assert.equal(
      evaluateDevSwarmVerify({
        snapPlane: 'active',
        phase: 'HEAD_FOLLOWING',
        trieBucketsBitmask: 0x0004,
        balanceRpcOk: true,
        balanceLooksLikeFalseZero: false,
      }),
      'FAIL',
    )
  })
})
