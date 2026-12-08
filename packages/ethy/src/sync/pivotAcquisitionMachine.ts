/**
 * Pure discriminated-union state machine for initial / refreshed pivot header
 * acquisition (`GET_BLOCK_HEADERS` -> `BLOCK_HEADERS`).
 *
 * Replaces loose closure-scoped boolean latches (`inFlightPeerId`,
 * `ethyAnchorPending`, `custodyOnboardingPivotRequested`, `pivotBlockedPeers`,
 * `pendingCanonicalSnapTarget`) so stuck half-set states are impossible to express.
 */

export type PivotRequestKind =
  | 'custody-onboarding'
  | 'canonical-snap'
  | 'ethy-anchor'
  | 'head-hash'
  | 'head-number'

export type PivotInFlight = {
  readonly kind: PivotRequestKind
  readonly peerId: string
  readonly ethVersion: number
  readonly startedAt: number
  readonly targetHash?: string
  readonly targetBlockNumber?: bigint
}

export type PivotAcquisitionState =
  | {
      readonly status: 'idle'
      readonly blockedPeers: ReadonlySet<string>
      readonly lastBlockedAt: number
      readonly pendingCanonicalSnapTarget?: bigint
    }
  | {
      readonly status: 'requesting'
      readonly flight: PivotInFlight
      readonly blockedPeers: ReadonlySet<string>
      readonly lastBlockedAt: number
      readonly pendingCanonicalSnapTarget?: bigint
    }
  | {
      readonly status: 'anchored'
      readonly pivotBlockNumber: bigint
      readonly blockedPeers: ReadonlySet<string>
      readonly lastBlockedAt: number
    }

export type PivotTelemetryTickResult = {
  readonly state: PivotAcquisitionState
  readonly event: 'none' | 'peer-disconnected' | 'timed-out' | 'blocked-peers-cleared'
  readonly failedPeerId?: string
  readonly failedKind?: PivotRequestKind
}

export type PivotHeaderReplyResult =
  | {
      readonly state: PivotAcquisitionState
      readonly matched: false
      readonly outcome: 'ignored'
    }
  | {
      readonly state: PivotAcquisitionState
      readonly matched: true
      readonly flight: PivotInFlight
      readonly outcome: 'valid' | 'invalid'
    }

const EMPTY_SET: ReadonlySet<string> = new Set<string>()

export function createPivotAcquisitionState(initialPivotBlock?: bigint): PivotAcquisitionState {
  if (initialPivotBlock !== undefined) {
    return {
      status: 'anchored',
      pivotBlockNumber: initialPivotBlock,
      blockedPeers: EMPTY_SET,
      lastBlockedAt: 0,
    }
  }
  return {
    status: 'idle',
    blockedPeers: EMPTY_SET,
    lastBlockedAt: 0,
  }
}

export function isPivotIdle(state: PivotAcquisitionState): boolean {
  return state.status === 'idle'
}

export function isPivotRequestInFlight(state: PivotAcquisitionState): boolean {
  return state.status === 'requesting'
}

export function getInFlightPivot(state: PivotAcquisitionState): PivotInFlight | undefined {
  return state.status === 'requesting' ? state.flight : undefined
}

export function getPendingCanonicalSnapTarget(state: PivotAcquisitionState): bigint | undefined {
  return state.status === 'anchored' ? undefined : state.pendingCanonicalSnapTarget
}

export function beginPivotRequest(
  state: PivotAcquisitionState,
  flight: PivotInFlight,
): PivotAcquisitionState {
  if (state.status !== 'idle') return state
  return {
    status: 'requesting',
    flight,
    blockedPeers: state.blockedPeers,
    lastBlockedAt: state.lastBlockedAt,
    pendingCanonicalSnapTarget: undefined,
  }
}

export function setPendingCanonicalSnapTarget(
  state: PivotAcquisitionState,
  target: bigint | undefined,
): PivotAcquisitionState {
  if (state.status === 'anchored') return state
  if (state.pendingCanonicalSnapTarget === target) return state
  return {
    ...state,
    pendingCanonicalSnapTarget: target,
  }
}

export function markPivotAnchored(
  state: PivotAcquisitionState,
  pivotBlockNumber: bigint,
): PivotAcquisitionState {
  return {
    status: 'anchored',
    pivotBlockNumber,
    blockedPeers: state.blockedPeers,
    lastBlockedAt: state.lastBlockedAt,
  }
}

export function resetPivotAcquisition(
  state: PivotAcquisitionState,
  opts: { clearBlockedPeers?: boolean } = {},
): PivotAcquisitionState {
  return {
    status: 'idle',
    blockedPeers: opts.clearBlockedPeers === true ? EMPTY_SET : state.blockedPeers,
    lastBlockedAt: opts.clearBlockedPeers === true ? 0 : state.lastBlockedAt,
    pendingCanonicalSnapTarget: undefined,
  }
}

export function addBlockedPivotPeer(
  state: PivotAcquisitionState,
  peerId: string,
  nowMs: number,
): PivotAcquisitionState {
  const nextBlocked = new Set(state.blockedPeers)
  nextBlocked.add(peerId)
  return {
    ...state,
    blockedPeers: nextBlocked,
    lastBlockedAt: nowMs,
  }
}

export function onPivotTelemetryTick(
  state: PivotAcquisitionState,
  opts: {
    connectedPeerIds: ReadonlySet<string>
    hasUnblockedCandidate: boolean
    nowMs: number
    timeoutMs: number
  },
): PivotTelemetryTickResult {
  if (state.status === 'requesting') {
    const { flight } = state
    if (!opts.connectedPeerIds.has(flight.peerId)) {
      return {
        state: {
          status: 'idle',
          blockedPeers: state.blockedPeers,
          lastBlockedAt: state.lastBlockedAt,
          pendingCanonicalSnapTarget: undefined,
        },
        event: 'peer-disconnected',
        failedPeerId: flight.peerId,
        failedKind: flight.kind,
      }
    }
    if (opts.nowMs - flight.startedAt >= opts.timeoutMs) {
      const nextBlocked = new Set(state.blockedPeers)
      nextBlocked.add(flight.peerId)
      return {
        state: {
          status: 'idle',
          blockedPeers: nextBlocked,
          lastBlockedAt: opts.nowMs,
          pendingCanonicalSnapTarget: undefined,
        },
        event: 'timed-out',
        failedPeerId: flight.peerId,
        failedKind: flight.kind,
      }
    }
    return { state, event: 'none' }
  }

  if (
    state.status === 'idle' &&
    !opts.hasUnblockedCandidate &&
    state.blockedPeers.size > 0 &&
    opts.nowMs - state.lastBlockedAt >= opts.timeoutMs
  ) {
    return {
      state: {
        status: 'idle',
        blockedPeers: EMPTY_SET,
        lastBlockedAt: 0,
        pendingCanonicalSnapTarget: state.pendingCanonicalSnapTarget,
      },
      event: 'blocked-peers-cleared',
    }
  }

  return { state, event: 'none' }
}

export function consumePivotHeaderReply(
  state: PivotAcquisitionState,
  opts: { peerId: string; valid: boolean },
): PivotHeaderReplyResult {
  if (state.status !== 'requesting' || state.flight.peerId !== opts.peerId) {
    return { state, matched: false, outcome: 'ignored' }
  }
  const { flight } = state
  const idleState: PivotAcquisitionState = {
    status: 'idle',
    blockedPeers: state.blockedPeers,
    lastBlockedAt: state.lastBlockedAt,
    pendingCanonicalSnapTarget: undefined,
  }
  return {
    state: idleState,
    matched: true,
    flight,
    outcome: opts.valid ? 'valid' : 'invalid',
  }
}
