import { assert, describe, it } from 'vitest'

import { buildDevSwarmVerifyInput, evaluateDevSwarmVerify } from '../src/tools/devSwarmVerify.ts'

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

  it('buildDevSwarmVerifyInput parses live ethy_status and eth_getBalance replies', () => {
    const passInput = buildDevSwarmVerifyInput(
      {
        phase: 'HEAD_FOLLOWING',
        machine: { planes: { snap: 'off' } },
        custody: { closedBucketsMask: '0x0404', trieBucketsMask: '0x0404' },
      },
      { result: '0xde0b6b3a7640000' },
      { expectNonZeroBalance: true },
    )
    assert.equal(passInput.trieBucketsBitmask, 0x0404)
    assert.equal(evaluateDevSwarmVerify(passInput), 'PASS')

    const falseZeroInput = buildDevSwarmVerifyInput(
      {
        phase: 'HEAD_FOLLOWING',
        machine: { planes: { snap: 'off' } },
        custody: { closedBucketsMask: '0x0404', trieBucketsMask: '0x0404' },
      },
      { result: '0x0' },
      { expectNonZeroBalance: true },
    )
    assert.equal(evaluateDevSwarmVerify(falseZeroInput), 'FAIL')

    const rpcErrInput = buildDevSwarmVerifyInput(
      {
        phase: 'HEAD_FOLLOWING',
        machine: { planes: { snap: 'off' } },
        custody: { closedBucketsMask: '0x0404', trieBucketsMask: '0x0404' },
      },
      { error: { code: -32000, message: 'state unavailable' } },
    )
    assert.equal(evaluateDevSwarmVerify(rpcErrInput), 'FAIL')
  })
})
