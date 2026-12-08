/** Target snap peers before VIP redial stops (WP-04h). */
export const VIP_SNAP_PEER_TARGET = 10

/**
 * Whether snap sync should pause discovery.
 *
 * Hold when enough proven peers are serving (>= targetServing, default 4),
 * sticky while held and >= max(2, targetServing - 2) serving.
 */
export function wantSnapDiscoveryHold(opts: {
  snapSessions: number
  servingSnapPeers: number
  held: boolean
  targetServing?: number
}): boolean {
  if (opts.snapSessions <= 0) return false
  const target = Math.max(2, opts.targetServing ?? 4)
  const stickyFloor = Math.max(2, target - 2)
  if (opts.servingSnapPeers >= target) return true
  if (opts.held && opts.servingSnapPeers >= stickyFloor) return true
  return false
}

/** Connected spine peers that count toward {@link VIP_SNAP_PEER_TARGET}. */
export function countSnapPeersTowardVipTarget(
  peers: ReadonlyArray<{ snapSession?: boolean; snapResponsesOk?: number }>,
): number {
  return peers.filter((p) => p.snapSession === true && (p.snapResponsesOk ?? 0) > 0).length
}

/** VIP redial may run while below target even when discovery is paused. */
export function shouldVipReconnect(opts: {
  snapPeersTowardTarget: number
  target?: number
}): boolean {
  const target = opts.target ?? VIP_SNAP_PEER_TARGET
  return opts.snapPeersTowardTarget < target
}
