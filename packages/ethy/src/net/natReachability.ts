import type { WorkerNatSnapshot } from '@ethereumjs/devp2p'

export function isPublicReachable(opts: {
  publicNode: boolean
  nat?: WorkerNatSnapshot
}): boolean {
  if (opts.publicNode) return true
  const nat = opts.nat
  if (nat === undefined) return false
  if (nat.mode === 'extip') return true
  if (nat.reachability === 'public' || nat.reachability === 'port_mapped') return true
  if (nat.inboundAccepted >= 2) return true
  return false
}
