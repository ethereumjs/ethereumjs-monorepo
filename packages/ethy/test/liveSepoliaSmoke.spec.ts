import { assert, describe, it } from 'vitest'

import {
  evaluateLiveSepoliaSmokeCheck,
  summarizeLiveSepoliaSmoke,
} from '../src/tools/liveSepoliaSmoke.ts'

describe('liveSepoliaSmoke', () => {
  it('PASS fresh-solo when HEAD_FOLLOWING, synced, and accounts ingested', () => {
    const r = evaluateLiveSepoliaSmokeCheck({
      label: 'fresh-solo',
      phase: 'HEAD_FOLLOWING',
      snapPlane: 'off',
      ethSyncing: false,
      blockNumberHex: '0xabc',
      accountsSynced: 12,
      snapMounted: false,
    })
    assert.equal(r.verdict, 'PASS')
  })

  it('FAIL ethy-only when snap plane is active', () => {
    const r = evaluateLiveSepoliaSmokeCheck({
      label: 'ethy-only-fresh',
      phase: 'HEAD_FOLLOWING',
      snapPlane: 'active',
      ethSyncing: false,
      blockNumberHex: '0x1',
      accountsSynced: 0,
      snapMounted: true,
    })
    assert.equal(r.verdict, 'FAIL')
    assert.include(r.reasons.join(','), 'snap1')
  })

  it('summarizeLiveSepoliaSmoke aggregates verdict', () => {
    const s = summarizeLiveSepoliaSmoke([
      { label: 'a', verdict: 'PASS', reasons: [] },
      { label: 'b', verdict: 'FAIL', reasons: ['x'] },
    ])
    assert.equal(s.verdict, 'FAIL')
    assert.equal(s.checks.length, 2)
  })
})
