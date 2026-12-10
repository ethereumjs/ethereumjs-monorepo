import { assert, describe, it, vi } from 'vitest'

import { ExternalEndpointTracker } from '../../src/dpt/externalEndpoint.ts'

function vote(
  tracker: ExternalEndpointTracker,
  remote: string,
  observed: string,
  port: number,
  now: number,
): boolean {
  return tracker.observe({
    remoteIp: remote,
    observedAddress: observed,
    observedUdpPort: port,
    nowMs: now,
  })
}

describe('[Devp2p/DPT]: external endpoint tracker', () => {
  it('requires three distinct /16 subnets before promoting', () => {
    const t = new ExternalEndpointTracker({ minDwellMs: 0 })
    assert.equal(vote(t, '1.0.0.1', '203.0.113.9', 30303, 0), false)
    vote(t, '1.0.0.1', '203.0.113.9', 30303, 0)
    vote(t, '2.0.0.1', '203.0.113.9', 30303, 0)
    const changed = vote(t, '3.0.0.1', '203.0.113.9', 30303, 0)
    assert.equal(changed, true)
    assert.equal(t.snapshot().address, '203.0.113.9')
  })

  it('ignores three votes from one /16', () => {
    const t = new ExternalEndpointTracker({ minDwellMs: 0 })
    vote(t, '1.0.0.1', '203.0.113.9', 30303, 0)
    vote(t, '1.0.0.2', '203.0.113.9', 30303, 0)
    vote(t, '1.0.0.3', '203.0.113.9', 30303, 0)
    assert.equal(t.snapshot().address, undefined)
  })

  it('pin blocks later quorum votes', () => {
    const t = new ExternalEndpointTracker({ minDwellMs: 0 })
    t.pin('198.51.100.2', 30303)
    vote(t, '1.0.0.1', '203.0.113.9', 30303, 0)
    vote(t, '2.0.0.1', '203.0.113.9', 30303, 0)
    vote(t, '3.0.0.1', '203.0.113.9', 30303, 0)
    assert.equal(t.snapshot().address, '198.51.100.2')
  })

  it('marks symmetric NAT when UDP ports disagree', () => {
    const t = new ExternalEndpointTracker({ minDwellMs: 0 })
    vote(t, '1.0.0.1', '203.0.113.9', 30303, 0)
    vote(t, '2.0.0.1', '203.0.113.9', 40404, 0)
    vote(t, '3.0.0.1', '203.0.113.9', 30303, 0)
    assert.equal(t.snapshot().natHint, 'symmetric')
    assert.equal(t.snapshot().portStable, false)
  })

  it('enforces min dwell when old address still has quorum', () => {
    vi.useFakeTimers()
    vi.setSystemTime(0)
    const t = new ExternalEndpointTracker({ minDwellMs: 30_000, quorum: 3 })
    vote(t, '1.0.0.1', '203.0.113.1', 30303, 0)
    vote(t, '2.0.0.1', '203.0.113.1', 30303, 0)
    vote(t, '3.0.0.1', '203.0.113.1', 30303, 0)
    vi.setSystemTime(10_000)
    vote(t, '4.0.0.1', '203.0.113.2', 30303, 10_000)
    vote(t, '5.0.0.1', '203.0.113.2', 30303, 10_000)
    const switchedEarly = vote(t, '6.0.0.1', '203.0.113.2', 30303, 10_000)
    assert.equal(switchedEarly, false)
    assert.equal(t.snapshot().address, '203.0.113.1')
    vi.useRealTimers()
  })
})
