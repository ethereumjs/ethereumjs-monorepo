import { isPublicRoutableIp, subnetKeyForIp } from '../rlpx/subnet.ts'

export type ExternalNatHint = 'unknown' | 'cone_or_open' | 'symmetric'

export type ExternalEndpointVote = {
  remoteIp: string
  observedAddress: string
  observedUdpPort: number
  nowMs: number
}

export type ExternalEndpointSnapshot = {
  address?: string
  udpPort?: number
  portStable: boolean
  natHint: ExternalNatHint
  confirmingSubnets: number
}

type StoredVote = { address: string; udpPort: number; atMs: number }

export class ExternalEndpointTracker {
  private readonly _quorum: number
  private readonly _minDwellMs: number
  private readonly _voteTtlMs: number
  private _pinned = false
  private _address?: string
  private _udpPort?: number
  private _confirmedAtMs = 0
  private readonly _votesBySubnet = new Map<string, StoredVote>()
  private _natHint: ExternalNatHint = 'unknown'

  constructor(opts?: { quorum?: number; minDwellMs?: number; voteTtlMs?: number }) {
    this._quorum = opts?.quorum ?? 3
    this._minDwellMs = opts?.minDwellMs ?? 30_000
    this._voteTtlMs = opts?.voteTtlMs ?? 600_000
  }

  pin(address: string, udpPort?: number): void {
    this._pinned = true
    this._votesBySubnet.clear()
    this._address = address
    if (udpPort !== undefined) this._udpPort = udpPort
    this._confirmedAtMs = Date.now()
    this._natHint = 'unknown'
  }

  observe(vote: ExternalEndpointVote): boolean {
    if (this._pinned) return false
    if (!isPublicRoutableIp(vote.remoteIp) || !isPublicRoutableIp(vote.observedAddress)) {
      return false
    }
    const subnet = subnetKeyForIp(vote.remoteIp)
    if (subnet === undefined) return false

    this._pruneExpired(vote.nowMs)
    this._votesBySubnet.set(subnet, {
      address: vote.observedAddress,
      udpPort: vote.observedUdpPort,
      atMs: vote.nowMs,
    })
    this._updateNatHint()
    return this._maybePromote(vote.nowMs)
  }

  snapshot(): ExternalEndpointSnapshot {
    this._pruneExpired(Date.now())
    const confirming = this._countDistinctMatchingSubnets(this._address, this._udpPort)
    return {
      address: this._address,
      udpPort: this._udpPort,
      portStable: this._natHint !== 'symmetric',
      natHint: this._natHint,
      confirmingSubnets: confirming,
    }
  }

  private _pruneExpired(nowMs: number): void {
    for (const [subnet, row] of this._votesBySubnet) {
      if (nowMs - row.atMs > this._voteTtlMs) this._votesBySubnet.delete(subnet)
    }
  }

  private _updateNatHint(): void {
    const ports = new Set<number>()
    for (const row of this._votesBySubnet.values()) {
      ports.add(row.udpPort)
    }
    if (ports.size <= 1) {
      this._natHint = ports.size === 0 ? 'unknown' : 'cone_or_open'
    } else {
      this._natHint = 'symmetric'
    }
  }

  private _countDistinctMatchingSubnets(address?: string, udpPort?: number): number {
    if (address === undefined) return 0
    let n = 0
    for (const row of this._votesBySubnet.values()) {
      if (row.address === address && (udpPort === undefined || row.udpPort === udpPort)) n++
    }
    return n
  }

  private _maybePromote(nowMs: number): boolean {
    const groups = new Map<string, { address: string; udpPort: number; subnets: number }>()
    for (const row of this._votesBySubnet.values()) {
      const key = `${row.address}|${row.udpPort}`
      const ent = groups.get(key)
      if (ent === undefined)
        groups.set(key, { address: row.address, udpPort: row.udpPort, subnets: 1 })
      else ent.subnets++
    }
    let best: { address: string; udpPort: number; subnets: number } | undefined
    for (const g of groups.values()) {
      if (g.subnets < this._quorum) continue
      if (best === undefined || g.subnets > best.subnets) best = g
    }
    if (best === undefined) return false

    if (
      this._address !== undefined &&
      (this._address !== best.address || this._udpPort !== best.udpPort)
    ) {
      const dwellOk = nowMs - this._confirmedAtMs >= this._minDwellMs
      const oldStillVoted =
        this._countDistinctMatchingSubnets(this._address, this._udpPort) >= this._quorum
      if (!dwellOk && oldStillVoted) return false
    }

    if (this._address === best.address && this._udpPort === best.udpPort) return false
    this._address = best.address
    this._udpPort = best.udpPort
    this._confirmedAtMs = nowMs
    return true
  }
}
