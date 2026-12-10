import * as fs from 'node:fs'
import * as path from 'node:path'
import { type PeerInfo, type WorkerPeerSnapshot, subnetKeyForIp } from '@ethereumjs/devp2p'

import { peerIdToBytes } from '../net/pivotHeader.ts'
import { sanitizeTerminalText } from '../tui/ansi.ts'

import { writeJsonAtomicDurable } from './atomicFile.ts'

/** One remembered RLPx peer for this chain (session quality, not UDP bonds). */
export type PeerBookRow = {
  id: string
  address: string
  udpPort: number
  tcpPort: number
  forkHash?: string
  clientFamily?: string
  lastStatusAt?: number
  lastSnapSuccessAt?: number
  snapResponsesOk: number
  snapTimeouts: number
  lastDisconnectReason?: string
  dialAfter: number
  resetStreak: number
  tooManyPeersStreak?: number
  /** Negotiated `snap/1` on the live session (WP-04g). */
  snapCapable?: boolean
}

export function tooManyPeersHoldMs(vip: boolean, streak: number, snapCapable = false): number {
  if (vip) {
    if (streak <= 0) return 15_000
    if (streak === 1) return 30_000
    if (streak === 2) return 60_000
    return PEER_TOO_MANY_PEERS_VIP_CAP_MS
  }
  if (snapCapable) {
    if (streak <= 0) return 20_000
    if (streak === 1) return 40_000
    if (streak === 2) return 60_000
    return PEER_TOO_MANY_PEERS_SNAP_CAP_MS
  }
  if (streak <= 0) return 60_000
  if (streak === 1) return 120_000
  if (streak === 2) return 240_000
  return PEER_TOO_MANY_PEERS_HOLD_MAX_MS
}

/**
 * Exponential backoff for TCP connection timeouts / unreachable hosts.
 * Caps at {@link PEER_TOO_MANY_PEERS_HOLD_MAX_MS} (5 min) even for VIP peers so
 * offline remembered nodes cannot starve outbound dial slots on restart.
 */
export function timeoutHoldMs(streak: number): number {
  if (streak <= 0) return 30_000
  if (streak === 1) return 60_000
  if (streak === 2) return 120_000
  return PEER_TOO_MANY_PEERS_HOLD_MAX_MS
}

/** Remembered peers dialed at boot and on each VIP pass. Kept small so the table is not filled before snap starts. */
export const PEER_BOOK_STARTUP_DIALS = 6
export const PEER_BOOK_MAX_PER_SUBNET = 4
export const PEER_BOOK_MAX_DIALS_PER_SUBNET = 2

function peerBookSubnetKey(row: PeerBookRow): string | undefined {
  return subnetKeyForIp(row.address)
}

function applySubnetDialCap(rows: PeerBookRow[], maxPerSubnet: number): PeerBookRow[] {
  const perSubnet = new Map<string, number>()
  const out: PeerBookRow[] = []
  for (const row of rows) {
    const key = peerBookSubnetKey(row)
    if (key === undefined) {
      out.push(row)
      continue
    }
    const n = perSubnet.get(key) ?? 0
    if (n >= maxPerSubnet) continue
    perSubnet.set(key, n + 1)
    out.push(row)
  }
  return out
}
/** Backoff cap for peers with no successful snap responses (WP-04a). */
export const PEER_TOO_MANY_PEERS_HOLD_MAX_MS = 5 * 60 * 1000
/** Backoff cap for HELLO-verified snapCapable peers that have not landed a slot yet. */
export const PEER_TOO_MANY_PEERS_SNAP_CAP_MS = 90 * 1000
export const PEER_TOO_MANY_PEERS_VIP_CAP_MS = 45 * 1000
export const PEER_STALE_SUCCESS_MS = 7 * 24 * 60 * 60 * 1000
/** Recently active ETH STATUS peers (within 24h) outrank stale multi-day SNAP rows. */
export const PEER_FRESH_STATUS_WINDOW_MS = 24 * 60 * 60 * 1000
/** Proven SNAP rows keep top priority within 48h; older rows yield to freshly active peers. */
export const PEER_SNAP_TIER_FRESH_MS = 48 * 60 * 60 * 1000
export const PEER_RESET_REMOVE_STREAK = 3

export function networkPersistDir(dataDir: string, network: string): string {
  return path.join(dataDir, 'networks', network.toLowerCase())
}

export function discoveryNodeStorePath(dataDir: string, network: string): string {
  return path.join(networkPersistDir(dataDir, network), 'discovery-nodes.json')
}

export function peerBookFilePath(dataDir: string, network: string): string {
  return path.join(networkPersistDir(dataDir, network), 'peers.json')
}

export function clientFamilyFromClientId(clientId: string): string | undefined {
  const trimmed = sanitizeTerminalText(clientId).trim()
  if (trimmed.length === 0) return undefined
  const slash = trimmed.indexOf('/')
  return (slash > 0 ? trimmed.slice(0, slash) : trimmed.split(/\s+/)[0])?.slice(0, 48)
}

function lastSuccessAt(row: PeerBookRow): number | undefined {
  const a = row.lastStatusAt ?? 0
  const b = row.lastSnapSuccessAt ?? 0
  const m = Math.max(a, b)
  return m > 0 ? m : undefined
}

/**
 * Order rows for startup/VIP redial:
 *  5 = recent proven SNAP peer (<= 48h)
 *  4 = recently active ETH STATUS peer (<= 24h) — prevents stale multi-day SNAP rows starving live peers
 *  3 = older proven SNAP peer (> 48h)
 *  2 = older STATUS-only peer (> 24h)
 *  1 = HELLO-proven snapCapable peer
 * Skips rows still under dial hold.
 */
export function rankPeerRows(
  rows: Iterable<PeerBookRow>,
  now: number,
  opts?: { requireSnap?: boolean },
): PeerBookRow[] {
  const requireSnap = opts?.requireSnap ?? true
  const tier = (r: PeerBookRow): number => {
    const snapAt = r.lastSnapSuccessAt ?? 0
    const statusAt = r.lastStatusAt ?? 0
    if (snapAt > 0 && now - snapAt <= PEER_SNAP_TIER_FRESH_MS) return 5
    if (statusAt > 0 && now - statusAt <= PEER_FRESH_STATUS_WINDOW_MS) return 4
    if (snapAt > 0) return 3
    if (statusAt > 0) return 2
    if (r.snapCapable === true) return 1
    return 0
  }
  return [...rows]
    .filter(
      (r) =>
        r.dialAfter <= now &&
        r.address.length > 0 &&
        r.tcpPort > 0 &&
        tier(r) > 0 &&
        routableAddress(r.address) &&
        peerBookDialEligible(r, requireSnap),
    )
    .sort((a, b) => {
      const ta = tier(a)
      const tb = tier(b)
      if (ta !== tb) return tb - ta
      const aPenalty = (a.tooManyPeersStreak ?? 0) + a.resetStreak
      const bPenalty = (b.tooManyPeersStreak ?? 0) + b.resetStreak
      if (aPenalty !== bPenalty) return aPenalty - bPenalty
      if (ta === 5 || ta === 3) {
        const aAff = clientAffinityRank(a.clientFamily)
        const bAff = clientAffinityRank(b.clientFamily)
        if (aAff !== bAff) return aAff - bAff
        const aScore = peerThroughputScore(a)
        const bScore = peerThroughputScore(b)
        if (aScore !== bScore) return bScore - aScore
        if (a.snapResponsesOk !== b.snapResponsesOk) {
          return b.snapResponsesOk - a.snapResponsesOk
        }
      }
      if (ta === 4) {
        const aBad = a.snapTimeouts > 0 && a.snapResponsesOk === 0 ? 1 : 0
        const bBad = b.snapTimeouts > 0 && b.snapResponsesOk === 0 ? 1 : 0
        if (aBad !== bBad) return aBad - bBad
        const statusDiff = (b.lastStatusAt ?? 0) - (a.lastStatusAt ?? 0)
        if (Math.abs(statusDiff) > 60_000) return statusDiff
        const aAff = clientAffinityRank(a.clientFamily)
        const bAff = clientAffinityRank(b.clientFamily)
        if (aAff !== bAff) return aAff - bAff
        if (a.snapResponsesOk !== b.snapResponsesOk) {
          return b.snapResponsesOk - a.snapResponsesOk
        }
      }
      if (ta === 2 || ta === 1) {
        const aBad = a.snapTimeouts > 0 && a.snapResponsesOk === 0 ? 1 : 0
        const bBad = b.snapTimeouts > 0 && b.snapResponsesOk === 0 ? 1 : 0
        if (aBad !== bBad) return aBad - bBad
        const aAff = clientAffinityRank(a.clientFamily)
        const bAff = clientAffinityRank(b.clientFamily)
        if (aAff !== bAff) return aAff - bAff
      }
      const aSnap = a.lastSnapSuccessAt ?? 0
      const bSnap = b.lastSnapSuccessAt ?? 0
      if (aSnap !== bSnap) return bSnap - aSnap
      return (b.lastStatusAt ?? 0) - (a.lastStatusAt ?? 0)
    })
}

function routableAddress(address: string): boolean {
  return address !== '' && address !== '0.0.0.0' && address !== '::'
}

function isAlienChainClientFamily(family: string | undefined): boolean {
  const f = family?.toLowerCase() ?? ''
  if (f.length === 0) return false
  return (
    f === 'bor' ||
    f.startsWith('bor/') ||
    f.includes('en' + 'er' + 'gi') ||
    f.includes('gnosis') ||
    f === 'tempo' ||
    f.startsWith('tempo/') ||
    f.includes('op-reth') ||
    f.includes('op-geth') ||
    f.includes('polygon') ||
    f.includes('bsc')
  )
}

function isWrongChainDisconnectMessage(upper: string): boolean {
  return (
    upper.includes('NETWORK ID MISMATCH') ||
    upper.includes('GENESIS') ||
    upper.includes('FORK ID') ||
    upper.includes('FORK MISMATCH')
  )
}

function peerBookDialEligible(row: PeerBookRow, requireSnap = true): boolean {
  const family = row.clientFamily?.toLowerCase() ?? ''
  if (family.includes('scout')) return false
  if (isAlienChainClientFamily(row.clientFamily)) return false
  if (!requireSnap) {
    return (row.lastStatusAt ?? 0) > 0 || row.snapCapable === true
  }
  if (row.snapCapable === false) return false
  if (family.includes('eri' + 'gon')) return false
  if (family.includes('reth') && !(row.snapCapable === true && row.snapResponsesOk > 0)) {
    return false
  }
  return true
}

function clientAffinityRank(family: string | undefined): number {
  const f = family?.toLowerCase() ?? ''
  if (f.includes('nethermind')) return 0
  if (f.includes('geth')) return 1
  return 2
}

function peerThroughputScore(row: PeerBookRow): number {
  return row.snapResponsesOk - row.snapTimeouts * 4
}

export type PeerBookOpenOptions = {
  dataDir: string
  network: string
  expectedForkHash: string
  enabled: boolean
}

export class PeerBookStore {
  private _expectedForkHash: string
  get expectedForkHash(): string {
    return this._expectedForkHash
  }
  private readonly _path: string
  private readonly _enabled: boolean
  private readonly _rows = new Map<string, PeerBookRow>()
  /** Session ban for peers that failed handshake due to wrong chain or pre-STATUS protocol errors. */
  private readonly _wrongChainBanned = new Set<string>()
  private _dirty = false
  private _persistTimer: ReturnType<typeof setTimeout> | undefined

  private constructor(opts: PeerBookOpenOptions, rows: Map<string, PeerBookRow>) {
    this._expectedForkHash = opts.expectedForkHash
    this._path = peerBookFilePath(opts.dataDir, opts.network)
    this._enabled = opts.enabled
    this._rows = rows
  }

  static open(opts: PeerBookOpenOptions): PeerBookStore {
    const rows = new Map<string, PeerBookRow>()
    if (opts.enabled) {
      try {
        const raw = fs.readFileSync(peerBookFilePath(opts.dataDir, opts.network), 'utf8')
        const obj = JSON.parse(raw) as Record<string, PeerBookRow>
        for (const [id, row] of Object.entries(obj)) {
          rows.set(id, normalizeRow(id, row))
        }
      } catch {
        // fresh book
      }
    }
    return new PeerBookStore(opts, rows)
  }

  discoveryNodeStorePath(dataDir: string, network: string): string {
    return discoveryNodeStorePath(dataDir, network)
  }

  /** Rewrite stored fork hashes after a live hardfork rollover (WP-23). */
  updateExpectedForkHash(forkHash: string): void {
    if (forkHash === this._expectedForkHash) return
    const prev = this._expectedForkHash
    this._expectedForkHash = forkHash
    for (const row of this._rows.values()) {
      if (row.forkHash === prev) {
        row.forkHash = forkHash
        this._dirty = true
      }
    }
    this.schedulePersist()
  }

  /** Drop stale, alien-chain, or fork-mismatched rows before redial. */
  pruneOnStart(now: number): void {
    if (!this._enabled) return
    for (const [id, row] of [...this._rows.entries()]) {
      if (row.forkHash !== undefined && row.forkHash !== this.expectedForkHash) {
        this._rows.delete(id)
        this._dirty = true
        continue
      }
      if (isAlienChainClientFamily(row.clientFamily)) {
        this._rows.delete(id)
        this._dirty = true
        continue
      }
      const success = lastSuccessAt(row)
      const reasonUpper = row.lastDisconnectReason?.toUpperCase() ?? ''
      if (
        isWrongChainDisconnectMessage(reasonUpper) ||
        (success === undefined &&
          (reasonUpper.includes('SUBPROTOCOL_ERROR') || reasonUpper.includes('PROTOCOL_ERROR')))
      ) {
        this._rows.delete(id)
        this._dirty = true
        continue
      }
      // Clear previous-session dial holds and streaks on fresh boot so proven/snapCapable peers start with fast 15s retries
      if (row.snapResponsesOk > 0 || row.snapCapable === true) {
        if (row.dialAfter > now) row.dialAfter = 0
        if ((row.tooManyPeersStreak ?? 0) > 0) row.tooManyPeersStreak = 0
        if (row.resetStreak > 0) row.resetStreak = 0
        this._dirty = true
      }
      if (success === undefined) {
        if (row.snapCapable === true && peerBookDialEligible(row)) {
          continue
        }
        this._rows.delete(id)
        this._dirty = true
        continue
      }
      if (now - success > PEER_STALE_SUCCESS_MS) {
        this._rows.delete(id)
        this._dirty = true
      }
    }
    this.flush()
  }

  /**
   * Queue one peers.json write. Telemetry used to rewrite the whole book
   * synchronously on every peer, which stalled keypress and redraw.
   */
  private schedulePersist(): void {
    if (!this._enabled) return
    this._dirty = true
    if (this._persistTimer !== undefined) return
    this._persistTimer = setTimeout(() => {
      this._persistTimer = undefined
      void this.persistAsync()
    }, 250)
    this._persistTimer.unref?.()
  }

  private async persistAsync(): Promise<void> {
    if (!this._enabled || !this._dirty) return
    this._dirty = false
    const obj: Record<string, PeerBookRow> = {}
    for (const [id, row] of this._rows) {
      obj[id] = row
    }
    const payload = JSON.stringify(obj)
    try {
      await fs.promises.mkdir(path.dirname(this._path), { recursive: true })
      await fs.promises.writeFile(this._path, payload)
    } catch {
      this._dirty = true
    }
    if (this._dirty) this.schedulePersist()
  }

  dialCandidates(
    now: number,
    limit = PEER_BOOK_STARTUP_DIALS,
    opts?: { requireSnap?: boolean },
  ): PeerInfo[] {
    const ranked = applySubnetDialCap(
      rankPeerRows(this._rows.values(), now, opts),
      PEER_BOOK_MAX_DIALS_PER_SUBNET,
    ).slice(0, limit)
    return ranked.map((row) => this._rowToPeerInfo(row))
  }

  /** VIP peers eligible for gentle redial (WP-04a). */
  vipDialCandidates(
    now: number,
    limit = PEER_BOOK_STARTUP_DIALS,
    opts?: { requireSnap?: boolean },
  ): PeerInfo[] {
    const ranked = applySubnetDialCap(
      rankPeerRows(this._rows.values(), now, opts),
      PEER_BOOK_MAX_DIALS_PER_SUBNET,
    )
    return ranked.slice(0, limit).map((row) => this._rowToPeerInfo(row))
  }

  private _rowToPeerInfo(row: PeerBookRow): PeerInfo {
    return {
      id: peerIdToBytes(row.id),
      address: row.address,
      udpPort: row.udpPort,
      tcpPort: row.tcpPort,
    }
  }

  noteTelemetryPeer(
    peer: WorkerPeerSnapshot,
    now: number,
    opts?: { localSnapAdvertised?: boolean },
  ): void {
    if (!this._enabled) return
    if (peer.address === undefined || peer.tcpPort === undefined) return
    const id = peer.id.toLowerCase()
    if (this._wrongChainBanned.has(id)) return
    const family = clientFamilyFromClientId(peer.clientId)
    if (isAlienChainClientFamily(family)) {
      this._wrongChainBanned.add(id)
      if (this._rows.delete(id)) {
        this.schedulePersist()
      }
      return
    }
    const row = this._ensureRow(id, peer, now)
    if (row === undefined) return
    row.clientFamily = family ?? row.clientFamily
    if (peer.snapSession === true) {
      row.snapCapable = true
    } else if (
      opts?.localSnapAdvertised !== false &&
      peer.snapSession === false &&
      peer.clientId.length > 0 &&
      row.snapResponsesOk === 0
    ) {
      row.snapCapable = false
    }
    if (peer.bestHash === undefined) {
      this.schedulePersist()
      return
    }
    row.lastStatusAt = now
    row.tooManyPeersStreak = 0
    row.resetStreak = 0
    if (row.forkHash === undefined) {
      row.forkHash = this.expectedForkHash
    } else if (row.forkHash !== this.expectedForkHash) {
      this._rows.delete(id)
      this._dirty = true
      this.schedulePersist()
      return
    }
    this.schedulePersist()
  }

  noteSnapSuccess(peerId: string, now: number): void {
    if (!this._enabled) return
    const id = peerId.toLowerCase()
    const row = this._rows.get(id)
    if (row === undefined) return
    row.lastSnapSuccessAt = now
    row.snapResponsesOk++
    row.snapCapable = true
    row.dialAfter = 0
    row.resetStreak = 0
    row.tooManyPeersStreak = 0
    this.schedulePersist()
  }

  noteSnapTimeout(peerId: string): void {
    if (!this._enabled) return
    const id = peerId.toLowerCase()
    const row = this._rows.get(id)
    if (row === undefined) return
    row.snapTimeouts++
    if (row.snapTimeouts >= 2 && row.snapResponsesOk === 0) {
      row.snapCapable = false
    }
    this.schedulePersist()
  }

  /** Clear stale warmup dial holds for SNAP-capable peers when snap/1 activates. */
  resetSnapDialHolds(now: number): void {
    if (!this._enabled) return
    let changed = false
    for (const row of this._rows.values()) {
      if (row.snapResponsesOk > 0 || row.snapCapable === true) {
        if (row.dialAfter > now) {
          row.dialAfter = 0
          changed = true
        }
        if ((row.tooManyPeersStreak ?? 0) > 0) {
          row.tooManyPeersStreak = 0
          changed = true
        }
      }
    }
    if (changed) this.schedulePersist()
  }

  /** Put a rotated excess non-SNAP peer on a short dial hold so it is not immediately redialed. */
  noteRotatedNonSnap(peerId: string, now: number): void {
    if (!this._enabled) return
    const row = this._rows.get(peerId.toLowerCase())
    if (row === undefined) return
    row.dialAfter = Math.max(row.dialAfter, now + 120_000)
    this.schedulePersist()
  }

  /** Per-attempt dial hold so VIP rotation walks the full book (WP-04f). */
  noteDialAttempt(peerId: string, now: number): void {
    if (!this._enabled) return
    const id = peerId.toLowerCase()
    const row = this._rows.get(id)
    if (row === undefined) return
    row.dialAfter = Math.max(row.dialAfter, now + 20_000)
    this.schedulePersist()
  }

  noteDisconnect(peerId: string | undefined, message: string, now: number): void {
    if (!this._enabled || peerId === undefined) return
    const id = peerId.toLowerCase()
    const upper = message.toUpperCase()
    if (isWrongChainDisconnectMessage(upper)) {
      this._wrongChainBanned.add(id)
      if (this._rows.delete(id)) {
        this.schedulePersist()
      }
      return
    }
    const row = this._rows.get(id)
    if (row === undefined) return
    row.lastDisconnectReason = message

    if (upper.includes('TOO_MANY_PEERS')) {
      const streak = (row.tooManyPeersStreak ?? 0) + 1
      row.tooManyPeersStreak = streak
      const vip = row.snapResponsesOk > 0
      row.dialAfter = Math.max(
        row.dialAfter,
        now + tooManyPeersHoldMs(vip, streak - 1, row.snapCapable === true),
      )
      this.schedulePersist()
      return
    }

    if (upper.includes('USELESS_PEER') || upper.includes('INCOMPATIBLE_VERSION')) {
      if (row.lastStatusAt === undefined && row.snapResponsesOk === 0) {
        this._wrongChainBanned.add(id)
        this._rows.delete(id)
      } else {
        row.dialAfter = now + PEER_TOO_MANY_PEERS_HOLD_MAX_MS
      }
      this.schedulePersist()
      return
    }

    if (upper.includes('SUBPROTOCOL_ERROR') || upper.includes('PROTOCOL_ERROR')) {
      // Never retain or retry a peer that failed handshake before completing ETH STATUS
      // (typically an alien-chain node that rejected our Status with SUBPROTOCOL/PROTOCOL_ERROR).
      if (row.lastStatusAt === undefined && row.snapResponsesOk === 0) {
        this._wrongChainBanned.add(id)
        this._rows.delete(id)
      } else {
        row.dialAfter = now + (row.snapResponsesOk > 0 ? 30_000 : 120_000)
      }
      this.schedulePersist()
      return
    }

    const timeoutLike =
      upper.includes('CONNECTION TIMEOUT') ||
      upper.includes('ETIMEDOUT') ||
      upper.includes('EHOSTUNREACH') ||
      upper.includes('ENETUNREACH')

    if (timeoutLike) {
      row.resetStreak++
      if (row.snapResponsesOk > 0 || row.snapCapable === true) {
        row.dialAfter = Math.max(row.dialAfter, now + timeoutHoldMs(row.resetStreak - 1))
      } else if (row.resetStreak >= PEER_RESET_REMOVE_STREAK) {
        this._rows.delete(id)
      } else {
        row.dialAfter = Math.max(row.dialAfter, now + timeoutHoldMs(row.resetStreak - 1))
      }
      this.schedulePersist()
      return
    }

    const quittingLike =
      upper.includes('CLIENT_QUITTING') ||
      upper.includes('DISCONNECT_REQUESTED') ||
      upper.endsWith(': EOF') ||
      upper === 'EOF'

    if (quittingLike) {
      row.resetStreak++
      row.dialAfter = Math.max(row.dialAfter, now + timeoutHoldMs(row.resetStreak - 1))
      this.schedulePersist()
      return
    }

    const resetLike =
      upper.includes('ECONNRESET') ||
      upper.includes('ECONNREFUSED') ||
      upper.includes(' CONNECTION RESET') ||
      upper.includes(' RESET ') ||
      message.includes('handshakeRejects.reset')

    if (resetLike) {
      row.resetStreak++
      // Never delete a proven snap/1 peer or a HELLO-verified snapCapable peer on ECONNRESET:
      // busy Nethermind/Geth nodes often reject inbound TCP connects with RST when their slots are full!
      if (row.snapResponsesOk > 0 || row.snapCapable === true) {
        const vip = row.snapResponsesOk > 0
        row.dialAfter = now + tooManyPeersHoldMs(vip, row.resetStreak - 1)
      } else if (row.resetStreak >= PEER_RESET_REMOVE_STREAK) {
        this._rows.delete(id)
      } else {
        row.dialAfter = Math.max(row.dialAfter, now + timeoutHoldMs(row.resetStreak - 1))
      }
      this.schedulePersist()
    }
  }

  /** Shutdown and tests: write peers.json before returning. */
  flush(): void {
    if (this._persistTimer !== undefined) {
      clearTimeout(this._persistTimer)
      this._persistTimer = undefined
    }
    if (!this._enabled || !this._dirty) return
    this._dirty = false
    fs.mkdirSync(path.dirname(this._path), { recursive: true })
    const obj: Record<string, PeerBookRow> = {}
    for (const [id, row] of this._rows) {
      obj[id] = row
    }
    writeJsonAtomicDurable(this._path, obj)
  }

  /** Test and inspection hook. */
  getRow(id: string): PeerBookRow | undefined {
    return this._rows.get(id.toLowerCase())
  }

  /** Test hook: seed a row without telemetry. */
  putRow(row: PeerBookRow): void {
    if (!this._enabled) return
    this._rows.set(row.id.toLowerCase(), normalizeRow(row.id, row))
    this._dirty = true
    this.flush()
  }

  private _ensureRow(id: string, peer: WorkerPeerSnapshot, _now: number): PeerBookRow | undefined {
    if (peer.address === undefined || peer.tcpPort === undefined) return undefined
    const udpPort = peer.udpPort ?? peer.tcpPort
    let row = this._rows.get(id)
    if (row === undefined) {
      const candidate: PeerBookRow = {
        id,
        address: peer.address,
        udpPort,
        tcpPort: peer.tcpPort,
        snapResponsesOk: 0,
        snapTimeouts: 0,
        dialAfter: 0,
        resetStreak: 0,
        tooManyPeersStreak: 0,
      }
      const subnetKey = peerBookSubnetKey(candidate)
      if (subnetKey !== undefined) {
        let onSubnet = 0
        for (const existing of this._rows.values()) {
          if (peerBookSubnetKey(existing) === subnetKey) onSubnet++
        }
        if (onSubnet >= PEER_BOOK_MAX_PER_SUBNET) return undefined
      }
      row = candidate
      this._rows.set(id, row)
    } else {
      row.address = peer.address
      row.udpPort = udpPort
      row.tcpPort = peer.tcpPort
    }
    return row
  }
}

function normalizeRow(id: string, row: PeerBookRow): PeerBookRow {
  const snapResponsesOk = row.snapResponsesOk ?? 0
  // Self-heal rows that were poisoned with snapCapable=false by pre-HELLO telemetry snapshots
  const snapCapable =
    snapResponsesOk > 0
      ? true
      : row.snapCapable === false && (row.lastStatusAt ?? 0) === 0
        ? undefined
        : row.snapCapable
  return {
    ...row,
    id: id.toLowerCase(),
    snapResponsesOk,
    snapTimeouts: row.snapTimeouts ?? 0,
    dialAfter: row.dialAfter ?? 0,
    resetStreak: row.resetStreak ?? 0,
    tooManyPeersStreak: row.tooManyPeersStreak ?? 0,
    snapCapable,
  }
}
