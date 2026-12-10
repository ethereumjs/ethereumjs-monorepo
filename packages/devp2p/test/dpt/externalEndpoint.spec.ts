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
    assert.equal(t.snapshot(0).address, '203.0.113.9')
    assert.equal(t.snapshot(0).confirmingSubnets, 3)
    assert.equal(t.snapshot(0).natHint, 'cone_or_open')
    assert.equal(t.snapshot(0).portStable, true)
  })

  it('ignores three votes from one /16 and rejects private/loopback voters or observed IPs', () => {
    const t = new ExternalEndpointTracker({ minDwellMs: 0 })
    vote(t, '1.0.0.1', '203.0.113.9', 30303, 0)
    vote(t, '1.0.0.2', '203.0.113.9', 30303, 0)
    vote(t, '1.0.0.3', '203.0.113.9', 30303, 0)
    assert.equal(t.snapshot(0).address, undefined)

    // Private observed IP or private voter IP must be dropped
    vote(t, '2.0.0.1', '192.168.1.5', 30303, 0)
    vote(t, '3.0.0.1', '192.168.1.5', 30303, 0)
    vote(t, '4.0.0.1', '192.168.1.5', 30303, 0)
    vote(t, '10.0.0.1', '203.0.113.9', 30303, 0)
    vote(t, '127.0.0.1', '203.0.113.9', 30303, 0)
    assert.equal(t.snapshot(0).address, undefined)
  })

  it('pin blocks later quorum votes', () => {
    const t = new ExternalEndpointTracker({ minDwellMs: 0 })
    t.pin('198.51.100.2', 30303)
    vote(t, '1.0.0.1', '203.0.113.9', 30303, 0)
    vote(t, '2.0.0.1', '203.0.113.9', 30303, 0)
    vote(t, '3.0.0.1', '203.0.113.9', 30303, 0)
    assert.equal(t.snapshot(0).address, '198.51.100.2')
  })

  it('still promotes external IP under symmetric NAT while reporting symmetric hint', () => {
    const t = new ExternalEndpointTracker({ minDwellMs: 0 })
    assert.equal(vote(t, '1.0.0.1', '203.0.113.9', 40001, 100), false)
    assert.equal(vote(t, '2.0.0.1', '203.0.113.9', 40002, 101), false)
    const promoted = vote(t, '3.0.0.1', '203.0.113.9', 40003, 102)
    assert.equal(promoted, true)
    const snap = t.snapshot(102)
    assert.equal(snap.address, '203.0.113.9')
    assert.equal(snap.confirmingSubnets, 3)
    assert.equal(snap.natHint, 'symmetric')
    assert.equal(snap.portStable, false)
  })

  it('holds dwell when old address has at least one fresh vote and switches immediately when old votes expire', () => {
    vi.useFakeTimers()
    vi.setSystemTime(0)
    const t = new ExternalEndpointTracker({ minDwellMs: 30_000, quorum: 3, voteTtlMs: 60_000 })
    vote(t, '1.0.0.1', '203.0.113.1', 30303, 0)
    vote(t, '2.0.0.1', '203.0.113.1', 30303, 0)
    vote(t, '3.0.0.1', '203.0.113.1', 30303, 0)

    // Two old subnets flip, one fresh vote remains for 203.0.113.1 -> dwell holds at t=10s
    vi.setSystemTime(10_000)
    vote(t, '2.0.0.1', '203.0.113.2', 30303, 10_000)
    vote(t, '3.0.0.1', '203.0.113.2', 30303, 10_000)
    const switchedEarly = vote(t, '4.0.0.1', '203.0.113.2', 30303, 10_000)
    assert.equal(switchedEarly, false)
    assert.equal(t.snapshot(10_000).address, '203.0.113.1')

    // Once all votes for 203.0.113.1 expire (or last subnet flips), switch proceeds immediately
    vote(t, '1.0.0.1', '203.0.113.2', 30303, 15_000)
    assert.equal(t.snapshot(15_000).address, '203.0.113.2')
    vi.useRealTimers()
  })
})
