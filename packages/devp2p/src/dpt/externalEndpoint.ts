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
  private _lastObserveNowMs = -1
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

    this._lastObserveNowMs = vote.nowMs
    this._pruneExpired(vote.nowMs)
    this._votesBySubnet.set(subnet, {
      address: vote.observedAddress,
      udpPort: vote.observedUdpPort,
      atMs: vote.nowMs,
    })
    this._updateNatHint()
    return this._maybePromote(vote.nowMs)
  }

  snapshot(nowMs?: number): ExternalEndpointSnapshot {
    if (!this._pinned) {
      const effectiveNow =
        nowMs ??
        (this._lastObserveNowMs >= 0 && Math.abs(Date.now() - this._lastObserveNowMs) > 3_600_000
          ? this._lastObserveNowMs
          : Date.now())
      this._pruneExpired(effectiveNow)
      this._updateNatHint()
    }
    const confirming = this._countDistinctMatchingSubnets(this._address)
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
      if (row.udpPort > 0) ports.add(row.udpPort)
    }
    if (ports.size === 0) {
      this._natHint = 'unknown'
    } else if (ports.size === 1) {
      this._natHint = 'cone_or_open'
    } else {
      this._natHint = 'symmetric'
    }
  }

  private _countDistinctMatchingSubnets(address?: string): number {
    if (address === undefined) return 0
    let n = 0
    for (const row of this._votesBySubnet.values()) {
      if (row.address === address) n++
    }
    return n
  }

  private _selectUdpPortForAddress(address: string): number | undefined {
    const counts = new Map<number, { count: number; latestMs: number }>()
    for (const row of this._votesBySubnet.values()) {
      if (row.address !== address || row.udpPort <= 0) continue
      const prev = counts.get(row.udpPort)
      if (prev === undefined) {
        counts.set(row.udpPort, { count: 1, latestMs: row.atMs })
      } else {
        prev.count++
        if (row.atMs > prev.latestMs) prev.latestMs = row.atMs
      }
    }
    let bestPort: number | undefined
    let bestCount = 0
    let bestMs = -1
    for (const [port, info] of counts) {
      if (info.count > bestCount || (info.count === bestCount && info.latestMs > bestMs)) {
        bestPort = port
        bestCount = info.count
        bestMs = info.latestMs
      }
    }
    return bestPort
  }

  private _maybePromote(nowMs: number): boolean {
    const byAddress = new Map<string, number>()
    for (const row of this._votesBySubnet.values()) {
      byAddress.set(row.address, (byAddress.get(row.address) ?? 0) + 1)
    }
    let bestAddr: string | undefined
    let bestSubnets = 0
    for (const [addr, subnets] of byAddress) {
      if (subnets < this._quorum) continue
      if (subnets > bestSubnets) {
        bestAddr = addr
        bestSubnets = subnets
      }
    }
    if (bestAddr === undefined) return false

    const nextUdpPort = this._selectUdpPortForAddress(bestAddr)
    const addressChanged = this._address !== bestAddr
    const portChanged = this._natHint !== 'symmetric' && this._udpPort !== nextUdpPort

    if (this._address !== undefined && addressChanged) {
      const dwellOk = nowMs - this._confirmedAtMs >= this._minDwellMs
      const oldHasFreshVote = this._countDistinctMatchingSubnets(this._address) >= 1
      if (!dwellOk && oldHasFreshVote) return false
    }

    if (!addressChanged && !portChanged) return false
    this._address = bestAddr
    if (nextUdpPort !== undefined) this._udpPort = nextUdpPort
    if (addressChanged) this._confirmedAtMs = nowMs
    return true
  }
}
