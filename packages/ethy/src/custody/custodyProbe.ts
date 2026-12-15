import { RLP } from '@ethereumjs/rlp'
import {
  bigIntToUnpaddedBytes,
  bytesToBigInt,
  bytesToInt,
  intToUnpaddedBytes,
} from '@ethereumjs/util'

export type CustodyProbeState = 'unknown' | 'probing' | 'verified' | 'demoted'

export type CustodyProbeFlight = {
  peerId: string
  reqId: bigint
  bucket: number
  anchorBlock: bigint
  startedAtMs: number
}

export type CustodyProbeCallbacks = {
  sendGetSubtreeRoots: (peerIdHex: string, payload: Uint8Array) => void
  onDemote: (peerIdHex: string, reason: string) => void
  onDisconnectInvalid?: (peerIdHex: string, reason: string) => void
}

const DEFAULT_PROBE_TIMEOUT_MS = 5_000
const MAX_INVALID_BEFORE_DISCONNECT = 2

/**
 * Post-handshake custody claim verifier (WP-17 Item D anti-mask-lie probe).
 *
 * When a remote peer advertises a non-zero `bucketsBitmask` and starts consuming full-rate
 * witness bandwidth, issues a single cheap `0x0d GET_SUBTREE_ROOTS` probe against one of its
 * claimed buckets. Peers that return empty, malformed, or timed-out responses are demoted to
 * mask-0 QoS tier (throttled + guest-slot eviction eligible + excluded from `ETHY_PEX`).
 */
export class CustodyClaimVerifier {
  private readonly _state = new Map<string, CustodyProbeState>()
  private readonly _invalidCounts = new Map<string, number>()
  private readonly _inFlight = new Map<string, CustodyProbeFlight>()
  private _nextReqId = 1_000_000n
  private readonly _timeoutMs: number
  private readonly _cb: CustodyProbeCallbacks

  constructor(cb: CustodyProbeCallbacks, timeoutMs = DEFAULT_PROBE_TIMEOUT_MS) {
    this._cb = cb
    this._timeoutMs = timeoutMs
  }

  stateOf(peerIdHex: string): CustodyProbeState {
    return this._state.get(peerIdHex) ?? 'unknown'
  }

  isDemoted(peerIdHex: string): boolean {
    return this._state.get(peerIdHex) === 'demoted'
  }

  forgetPeer(peerIdHex: string): void {
    this._state.delete(peerIdHex)
    this._invalidCounts.delete(peerIdHex)
    this._inFlight.delete(peerIdHex)
  }

  /** Pick the lowest set bucket in `claimedMask` (0..15) or `undefined` when mask is 0. */
  static pickClaimedBucket(claimedMask: number): number | undefined {
    for (let b = 0; b < 16; b++) {
      if ((claimedMask & (1 << b)) !== 0) return b
    }
    return undefined
  }

  /**
   * Ensure a peer advertising `claimedMask !== 0` is probed once against a recent `32`-block
   * anchor before trusting its full-rate witness QoS tier.
   */
  maybeProbeOnWitnessRequest(
    peerIdHex: string,
    claimedMask: number,
    anchorBlock: bigint,
    nowMs = Date.now(),
  ): boolean {
    if (claimedMask === 0 || anchorBlock <= 0n) return false
    const st = this._state.get(peerIdHex)
    if (st === 'verified' || st === 'demoted' || st === 'probing') return false
    const bucket = CustodyClaimVerifier.pickClaimedBucket(claimedMask)
    if (bucket === undefined) return false

    const reqId = this._nextReqId++
    const payload = RLP.encode([
      bigIntToUnpaddedBytes(reqId),
      bigIntToUnpaddedBytes(anchorBlock),
      intToUnpaddedBytes(1 << bucket),
    ] as never)
    this._state.set(peerIdHex, 'probing')
    this._inFlight.set(peerIdHex, {
      peerId: peerIdHex,
      reqId,
      bucket,
      anchorBlock,
      startedAtMs: nowMs,
    })
    this._cb.sendGetSubtreeRoots(peerIdHex, payload)
    return true
  }

  /** Inspect an inbound `0x0e SUBTREE_ROOTS` payload to resolve an active probe flight. */
  handleSubtreeRootsResponse(peerIdHex: string, payload: Uint8Array): boolean {
    const flight = this._inFlight.get(peerIdHex)
    if (flight === undefined) return false
    let decoded: unknown
    try {
      decoded = RLP.decode(payload)
    } catch {
      this._recordFailure(peerIdHex, 'malformed-rlp', true)
      return true
    }
    if (!Array.isArray(decoded) || decoded.length < 3) {
      this._recordFailure(peerIdHex, 'malformed-tuple', true)
      return true
    }
    const reqIdRaw = decoded[0]
    if (!(reqIdRaw instanceof Uint8Array)) return false
    const reqId = reqIdRaw.length === 0 ? 0n : bytesToBigInt(reqIdRaw)
    if (reqId !== flight.reqId) return false

    this._inFlight.delete(peerIdHex)
    const groups = decoded[2]
    if (!Array.isArray(groups) || groups.length === 0) {
      this._recordFailure(peerIdHex, 'empty-proof-response', false)
      return true
    }
    let matched = false
    for (const row of groups) {
      if (!Array.isArray(row) || row.length < 2) continue
      const bRaw = row[0]
      const hRaw = row[1]
      if (!(bRaw instanceof Uint8Array) || !(hRaw instanceof Uint8Array)) continue
      const bucketIdx = bRaw.length === 0 ? 0 : bytesToInt(bRaw)
      if (bucketIdx === flight.bucket && hRaw.length === 32) {
        matched = true
        break
      }
    }
    if (matched) {
      this._state.set(peerIdHex, 'verified')
      return true
    }
    this._recordFailure(peerIdHex, 'claimed-bucket-missing-or-invalid', true)
    return true
  }

  /** Expire timed-out custody probe flights and demote unresponsive peers. */
  sweepTimeouts(nowMs = Date.now()): string[] {
    const demoted: string[] = []
    for (const [peerId, flight] of [...this._inFlight.entries()]) {
      if (nowMs - flight.startedAtMs < this._timeoutMs) continue
      this._inFlight.delete(peerId)
      this._recordFailure(peerId, 'probe-timeout', false)
      demoted.push(peerId)
    }
    return demoted
  }

  private _recordFailure(peerIdHex: string, reason: string, invalidProof: boolean): void {
    this._state.set(peerIdHex, 'demoted')
    this._cb.onDemote(peerIdHex, reason)
    if (invalidProof) {
      const next = (this._invalidCounts.get(peerIdHex) ?? 0) + 1
      this._invalidCounts.set(peerIdHex, next)
      if (next >= MAX_INVALID_BEFORE_DISCONNECT) {
        this._cb.onDisconnectInvalid?.(peerIdHex, reason)
      }
    }
  }
}
