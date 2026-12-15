import { assert, describe, it } from 'vitest'

import {
  type PivotInFlight,
  addBlockedPivotPeer,
  beginPivotRequest,
  consumePivotHeaderReply,
  createPivotAcquisitionState,
  getInFlightPivot,
  getPendingCanonicalSnapTarget,
  isPivotIdle,
  isPivotRequestInFlight,
  markPivotAnchored,
  onPivotTelemetryTick,
  resetPivotAcquisition,
  setPendingCanonicalSnapTarget,
} from '../src/sync/pivotAcquisitionMachine.ts'

function flight(overrides: Partial<PivotInFlight> = {}): PivotInFlight {
  return {
    kind: 'custody-onboarding',
    peerId: 'peer-a',
    ethVersion: 71,
    startedAt: 1_000,
    targetBlockNumber: 12_290_612n,
    ...overrides,
  }
}

describe('[Ethy/Sync]: PivotAcquisitionMachine', () => {
  it('starts idle when unanchored and anchored when given an initial pivot block', () => {
    const idle = createPivotAcquisitionState()
    assert.equal(idle.status, 'idle')
    assert.isTrue(isPivotIdle(idle))
    assert.isFalse(isPivotRequestInFlight(idle))
    assert.isUndefined(getInFlightPivot(idle))

    const anchored = createPivotAcquisitionState(10_000n)
    assert.equal(anchored.status, 'anchored')
    if (anchored.status === 'anchored') {
      assert.equal(anchored.pivotBlockNumber, 10_000n)
    }
    assert.isFalse(isPivotIdle(anchored))
  })

  it('prevents concurrent overlapping requests while requesting or anchored', () => {
    let s = createPivotAcquisitionState()
    s = beginPivotRequest(s, flight({ peerId: 'peer-a' }))
    assert.equal(s.status, 'requesting')
    assert.equal(getInFlightPivot(s)?.peerId, 'peer-a')

    // Second request while first is in flight is ignored
    const s2 = beginPivotRequest(s, flight({ peerId: 'peer-b' }))
    assert.equal(s2, s)
    assert.equal(getInFlightPivot(s2)?.peerId, 'peer-a')

    // Anchored state ignores new requests until explicitly reset
    const anchored = markPivotAnchored(s, 12_290_612n)
    assert.equal(beginPivotRequest(anchored, flight({ peerId: 'peer-c' })), anchored)
  })

  it('recovers immediately to idle when the in-flight peer disconnects without blocking it', () => {
    let s = createPivotAcquisitionState()
    s = beginPivotRequest(s, flight({ peerId: 'peer-a', startedAt: 1_000 }))

    const tick = onPivotTelemetryTick(s, {
      connectedPeerIds: new Set(['peer-b']),
      hasUnblockedCandidate: true,
      nowMs: 1_155,
      timeoutMs: 15_000,
    })
    assert.equal(tick.event, 'peer-disconnected')
    assert.equal(tick.failedPeerId, 'peer-a')
    assert.equal(tick.failedKind, 'custody-onboarding')
    assert.isTrue(isPivotIdle(tick.state))
    assert.isFalse(tick.state.blockedPeers.has('peer-a'))

    // Immediately accepts a fresh request on peer-b (zero stuck latches)
    const next = beginPivotRequest(tick.state, flight({ peerId: 'peer-b', startedAt: 1_200 }))
    assert.equal(getInFlightPivot(next)?.peerId, 'peer-b')
  })

  it('times out a silent connected peer, blocks it, and clears blocks after hold window when starved', () => {
    let s = createPivotAcquisitionState()
    s = beginPivotRequest(s, flight({ peerId: 'peer-a', startedAt: 1_000 }))

    // Still within timeout -> stays requesting
    const early = onPivotTelemetryTick(s, {
      connectedPeerIds: new Set(['peer-a']),
      hasUnblockedCandidate: true,
      nowMs: 15_999,
      timeoutMs: 15_000,
    })
    assert.equal(early.event, 'none')
    assert.isTrue(isPivotRequestInFlight(early.state))

    // Timeout reached -> returns idle and blocks peer-a
    const timedOut = onPivotTelemetryTick(early.state, {
      connectedPeerIds: new Set(['peer-a']),
      hasUnblockedCandidate: false,
      nowMs: 16_000,
      timeoutMs: 15_000,
    })
    assert.equal(timedOut.event, 'timed-out')
    assert.equal(timedOut.failedPeerId, 'peer-a')
    assert.isTrue(isPivotIdle(timedOut.state))
    assert.isTrue(timedOut.state.blockedPeers.has('peer-a'))

    // Immediately after timeout, blocked peers are NOT cleared yet (prevents spin loop)
    const beforeHold = onPivotTelemetryTick(timedOut.state, {
      connectedPeerIds: new Set(['peer-a']),
      hasUnblockedCandidate: false,
      nowMs: 30_999,
      timeoutMs: 15_000,
    })
    assert.equal(beforeHold.event, 'none')
    assert.isTrue(beforeHold.state.blockedPeers.has('peer-a'))

    // After hold window with no unblocked candidates -> clears blockedPeers so peer-a can retry
    const cleared = onPivotTelemetryTick(beforeHold.state, {
      connectedPeerIds: new Set(['peer-a']),
      hasUnblockedCandidate: false,
      nowMs: 31_000,
      timeoutMs: 15_000,
    })
    assert.equal(cleared.event, 'blocked-peers-cleared')
    assert.equal(cleared.state.blockedPeers.size, 0)
  })

  it('consumes matching valid/invalid replies and ignores mismatched or stale peers', () => {
    let s = createPivotAcquisitionState()
    s = beginPivotRequest(
      s,
      flight({ kind: 'ethy-anchor', peerId: 'peer-a', targetBlockNumber: 9_000n }),
    )

    const wrongPeer = consumePivotHeaderReply(s, { peerId: 'peer-other', valid: true })
    assert.isFalse(wrongPeer.matched)
    assert.equal(wrongPeer.outcome, 'ignored')
    assert.isTrue(isPivotRequestInFlight(wrongPeer.state))

    const invalid = consumePivotHeaderReply(s, { peerId: 'peer-a', valid: false })
    assert.isTrue(invalid.matched)
    if (invalid.matched) {
      assert.equal(invalid.outcome, 'invalid')
      assert.equal(invalid.flight.kind, 'ethy-anchor')
    }
    assert.isTrue(isPivotIdle(invalid.state))

    // Valid reply returns flight metadata and transitions back to idle until caller commits anchor
    const s2 = beginPivotRequest(invalid.state, flight({ peerId: 'peer-b' }))
    const valid = consumePivotHeaderReply(s2, { peerId: 'peer-b', valid: true })
    assert.isTrue(valid.matched)
    if (valid.matched) {
      assert.equal(valid.outcome, 'valid')
      assert.equal(valid.flight.peerId, 'peer-b')
    }
    const anchored = markPivotAnchored(valid.state, 12_290_612n)
    assert.equal(anchored.status, 'anchored')
  })

  it('tracks pendingCanonicalSnapTarget and clears it on request start, anchor, or reset', () => {
    let s = createPivotAcquisitionState()
    s = setPendingCanonicalSnapTarget(s, 12_292_096n)
    assert.equal(getPendingCanonicalSnapTarget(s), 12_292_096n)

    s = beginPivotRequest(s, flight({ kind: 'canonical-snap', targetBlockNumber: 12_292_096n }))
    assert.isUndefined(getPendingCanonicalSnapTarget(s))

    s = addBlockedPivotPeer(s, 'peer-x', 5_000)
    const softReset = resetPivotAcquisition(s)
    assert.isTrue(isPivotIdle(softReset))
    assert.isTrue(softReset.blockedPeers.has('peer-x'))

    const hardReset = resetPivotAcquisition(s, { clearBlockedPeers: true })
    assert.isTrue(isPivotIdle(hardReset))
    assert.equal(hardReset.blockedPeers.size, 0)
  })

  it('never reaches an unrecoverable state across arbitrary event sequences (exhaustive randomized trace)', () => {
    let seed = 0x5eed1234
    const nextRand = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      return seed / 0x100000000
    }
    const peerIds = ['p1', 'p2', 'p3']
    let s = createPivotAcquisitionState()
    let now = 1_000

    for (let step = 0; step < 500; step++) {
      now += Math.floor(nextRand() * 6_000) + 100
      const op = nextRand()
      if (op < 0.25) {
        const pid = peerIds[Math.floor(nextRand() * peerIds.length)]
        s = beginPivotRequest(s, flight({ peerId: pid, startedAt: now }))
      } else if (op < 0.5) {
        const connected = new Set(peerIds.filter(() => nextRand() < 0.6))
        const hasUnblocked = [...connected].some((id) => !s.blockedPeers.has(id))
        s = onPivotTelemetryTick(s, {
          connectedPeerIds: connected,
          hasUnblockedCandidate: hasUnblocked,
          nowMs: now,
          timeoutMs: 15_000,
        }).state
      } else if (op < 0.75) {
        const pid = peerIds[Math.floor(nextRand() * peerIds.length)]
        const res = consumePivotHeaderReply(s, { peerId: pid, valid: nextRand() < 0.4 })
        s = res.state
        if (res.matched && res.outcome === 'valid') {
          s = markPivotAnchored(s, 12_290_612n)
        } else if (res.matched && res.outcome === 'invalid') {
          s = addBlockedPivotPeer(s, pid, now)
        }
      } else {
        s = resetPivotAcquisition(s)
      }
    }

    // Liveness invariant: from ANY scrambled state, once reset (if anchored) + 1 healthy peer exists
    // and time advances past the hold window, acquisition MUST be able to request and anchor!
    if (s.status === 'anchored') s = resetPivotAcquisition(s)
    now += 20_000
    s = onPivotTelemetryTick(s, {
      connectedPeerIds: new Set(['p1']),
      hasUnblockedCandidate: !s.blockedPeers.has('p1'),
      nowMs: now,
      timeoutMs: 15_000,
    }).state
    if (s.status === 'idle' && s.blockedPeers.has('p1')) {
      now += 20_000
      s = onPivotTelemetryTick(s, {
        connectedPeerIds: new Set(['p1']),
        hasUnblockedCandidate: false,
        nowMs: now,
        timeoutMs: 15_000,
      }).state
    }
    assert.isTrue(isPivotIdle(s))
    assert.isFalse(s.blockedPeers.has('p1'))
    s = beginPivotRequest(s, flight({ peerId: 'p1', startedAt: now }))
    assert.isTrue(isPivotRequestInFlight(s))
    const done = consumePivotHeaderReply(s, { peerId: 'p1', valid: true })
    assert.isTrue(done.matched && done.outcome === 'valid')
    const anchored = markPivotAnchored(done.state, 12_290_612n)
    assert.equal(anchored.status, 'anchored')
  })
})
