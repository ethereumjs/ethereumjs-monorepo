import type { WorkerNatSnapshot } from '@ethereumjs/devp2p'

/** Short Peers-row tag for the P2P cockpit (four rows unchanged). */
export function reachabilityCockpitTag(nat?: WorkerNatSnapshot): string {
  if (nat === undefined) return ''
  if (nat.reachability === 'public' || nat.mode === 'extip') return 'Public · '
  if (nat.reachability === 'port_mapped') return 'Mapped · '
  if (nat.reachability === 'nat') return 'NAT · '
  return ''
}

/** Long reachability line for `/peers` and `/diagnose`. */
export function reachabilityDiagnoseLine(
  nat?: WorkerNatSnapshot,
  maxInboundPeers?: number,
): string | undefined {
  if (nat === undefined) return undefined
  const ext = nat.externalIp ?? '—'
  const mapperLabel =
    nat.source === 'igd' || nat.mode === 'igd'
      ? 'UPnP'
      : nat.source === 'pmp' || nat.mode === 'pmp'
        ? 'NAT-PMP'
        : 'mapped'
  const mapped = nat.mappedTcpPort !== undefined ? ` · ${mapperLabel} :${nat.mappedTcpPort}` : ''
  if (nat.reachability === 'public' || nat.mode === 'extip') {
    const slots = maxInboundPeers !== undefined ? ` (${maxInboundPeers} inbound slots)` : ''
    return `Reachability: Public${slots} · ext ${ext}${mapped}`
  }
  if (nat.reachability === 'port_mapped') {
    return `Reachability: Mapped · ext ${ext}${mapped}`
  }
  if (nat.reachability === 'nat') {
    return `Reachability: NAT (outbound serving) · ext ${ext}`
  }
  return `Reachability: unknown`
}
