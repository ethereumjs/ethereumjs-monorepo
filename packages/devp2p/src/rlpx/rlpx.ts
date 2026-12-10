import {
  EthereumJSErrorWithoutCode,
  bytesToInt,
  bytesToUnprefixedHex,
  equalsBytes,
  unprefixedHexToBytes,
  utf8ToBytes,
} from '@ethereumjs/util'
import { secp256k1 } from '@noble/curves/secp256k1.js'
import debugDefault from 'debug'
import { EventEmitter } from 'eventemitter3'
import { LRUCache } from 'lru-cache'
import * as net from 'net'
import * as os from 'os'

import { cloneCommon, extractDevp2pCrypto } from '../crypto.ts'
import { isChainDirectoryPeer } from '../discovery/directoryPeer.ts'
import { capabilityWireNames, resolveCapabilities } from '../lab/capabilities.ts'
import { DISCONNECT_REASON, DisconnectReasonNames } from '../types.ts'
import { devp2pDebug, formatLogId, pk2id } from '../util.ts'

import { Peer } from './peer.ts'
import { subnetKeyForIp } from './subnet.ts'

import type { Common } from '@ethereumjs/common'
import type { Debugger } from 'debug'
import type { DPT } from '../dpt/index.ts'
import type { ETHY } from '../protocol/ethy.ts'
import type {
  Capabilities,
  DiscoveryMode,
  ForkContextSnapshot,
  ForkContextUpdate,
  NetworkProfile,
  PeerInfo,
  RLPxEvent,
  RLPxOptions,
} from '../types.ts'

// note: relative path only valid in .js file in dist

const DEBUG_BASE_NAME = 'rlpx'
const verbose = debugDefault('verbose').enabled

/** Bonded nodes waiting for a free outbound slot. */
const MAX_DIAL_QUEUE = 512
/**
 * Bonded nodes held when the dial queue is already full.
 * A Sepolia DNS refresh can return more live nodes than the in-flight dial cap.
 */
const MAX_DIAL_LATER = 2048
/** Outbound TCP connect timeout (RLPx handshake uses {@link RLPxOptions.timeout}). */
const DIAL_TCP_TIMEOUT_MS = 4_000
/** Maximum simultaneous outbound TCP dials in flight once established so we don't trigger firewall storms. */
const MAX_CONCURRENT_PENDING_DIALS = 8
/** Higher concurrent outbound dial ceiling while under-peered to clear unreachable/full ENRs faster. */
const MAX_WARMUP_CONCURRENT_PENDING_DIALS = 16
/** Connected peer threshold below which high-concurrency outbound dialing applies. */
const WARMUP_DIAL_PEER_THRESHOLD = 8
/** Connected SNAP peer threshold below which high-concurrency outbound dialing stays active when snap1 is mounted. */
const MIN_SNAP_PEERS_FOR_STEADY_DIALS = 6
/** Maximum temporarily-full (`TOO_MANY_PEERS`) peers remembered for retry after their dial hold expires. */
const MAX_RETRY_PEERS = 512
/** After remote TOO_MANY_PEERS, skip this id until hold expires (doubles per consecutive hit up to cap). */
export const TOO_MANY_PEERS_DIAL_HOLD_MS = 60_000
/** Maximum backoff hold after repeated consecutive TOO_MANY_PEERS rejections from the same peer. */
export const MAX_TOO_MANY_PEERS_DIAL_HOLD_MS = 600_000
/** Shorter dial hold for SNAP-capable peers rejecting with TOO_MANY_PEERS while snap/1 is active. */
export const SNAP_TOO_MANY_PEERS_DIAL_HOLD_MS = 30_000
/** Backoff cap for SNAP-capable peers rejecting with TOO_MANY_PEERS while snap/1 is active. */
export const MAX_SNAP_TOO_MANY_PEERS_DIAL_HOLD_MS = 120_000
/** Dial hold after TCP failure/timeout so unreachable ENRs do not clog pending dial slots. */
export const DIAL_FAILURE_HOLD_MS = 300_000

function normalizeRemoteIp(address: string | undefined): string | undefined {
  if (address === undefined || address === '') return undefined
  return address.startsWith('::ffff:') ? address.slice('::ffff:'.length) : address
}

function isLoopbackIp(address: string | undefined): boolean {
  const ip = normalizeRemoteIp(address)
  return ip === '127.0.0.1' || ip === '::1'
}

/** True for peers already verified to belong to this chain (DNS directory or EIP-868 ENR forkHash). */
function isPriorityDiscoveredPeer(peer: PeerInfo): boolean {
  return isChainDirectoryPeer(peer) || peer.ethForkId !== undefined
}

/** RLPx transport: encrypted TCP sessions, HELLO/capability negotiation, and sub-protocol multiplexing. */
export class RLPx {
  public events: EventEmitter<RLPxEvent>
  protected _privateKey: Uint8Array
  public readonly id: Uint8Array
  private _debug: Debugger
  protected _timeout: number
  protected _pingTimeout: number
  protected _maxPeers: number
  protected _maxInboundPeers: number | undefined
  protected _throttleDiscovery: boolean
  protected _discoveryLowWaterMark: number
  protected _minEthyPeers: number
  protected _maxGuestEthyPeers: number
  protected readonly _ethyDemotedPeers = new Set<string>()
  public readonly clientId: Uint8Array
  protected _remoteClientIdFilter?: string[]
  protected _capabilities: Capabilities[]
  protected _common: Common
  protected _listenPort: number | null
  protected _dpt: DPT | null

  protected _peersLRU: LRUCache<string, boolean>
  /** Persistent session blocklist for scout crawler clients surviving profile flips. */
  protected _crawlerBan = new Set<string>()
  /** Non-loopback remote IPs observed running rotating-ID scout crawlers. */
  protected _crawlerIpBan = new Set<string>()
  /** Persistent session blocklist for peers that failed handshake with network/genesis/fork mismatch. */
  protected _wrongChainBan = new Set<string>()
  /** Short post-TOO_MANY_PEERS dial skip; cleared from LRU so DNS/retry can redial later. */
  protected _peerDialHoldUntil = new Map<string, number>()
  /** Consecutive TOO_MANY_PEERS rejections per peer id for exponential dial backoff. */
  protected _peerTooManyPeersCount = new Map<string, number>()
  /** Recent outbound PeerInfo by id so DNS/directory peers rejected with TOO_MANY_PEERS can be retried after hold expires. */
  protected _dialedPeerInfo = new LRUCache<string, PeerInfo>({ max: 2048 })
  /** Temporarily-full peers queued for retry once their {@link _peerDialHoldUntil} expires. */
  protected _retryPeers = new Map<string, PeerInfo>()
  protected _peersQueue: { peer: PeerInfo; ts: number }[]
  /** Bonded peers we have not dialed yet. Kept off the LRU so a full queue does not drop them. */
  protected _peersDeferred: PeerInfo[]
  protected _server: net.Server | null
  protected _peers: Map<string, net.Socket | Peer>
  /** Outbound TCP dials before the peer is promoted into {@link _peers}. */
  protected _pendingDials: Map<string, net.Socket>

  protected _refillIntervalId: NodeJS.Timeout
  protected _refillIntervalSelectionCounter: number = 0
  protected _profileDiscoveryMode: DiscoveryMode = 'active'
  protected _preferEthyDiscovery = false
  protected _wireCapabilityNames: string[] = []
  protected _peerRtt = new Map<string, number>()

  protected _keccakFunction: (msg: Uint8Array) => Uint8Array
  protected _discoveryMetrics: import('../discovery/metrics.ts').DiscoveryMetrics | undefined

  private DEBUG: boolean
  protected _maxPeersPerSubnet: number | undefined
  protected _subnetExemptPeerIds: Set<string>
  protected _refuseInboundTcp: boolean

  constructor(privateKey: Uint8Array, options: RLPxOptions) {
    this.events = new EventEmitter<RLPxEvent>()
    this._privateKey = privateKey
    this.id = pk2id(secp256k1.getPublicKey(this._privateKey, false))

    // options
    this._timeout = options.timeout ?? 10000 // 10 sec * 1000
    // Dial stays short. An established peer may spend longer than that building a snap proof.
    this._pingTimeout = options.pingTimeout ?? this._timeout
    this._maxPeers = options.maxPeers ?? 10
    this._maxInboundPeers = options.maxInboundPeers
    this._throttleDiscovery = options.throttleDiscovery ?? false
    const lowWater = options.discoveryLowWaterMark ?? Math.floor(this._maxPeers * 0.8)
    if (lowWater >= this._maxPeers) {
      throw EthereumJSErrorWithoutCode('discoveryLowWaterMark must be less than maxPeers')
    }
    this._discoveryLowWaterMark = lowWater
    this._minEthyPeers = options.minEthyPeers ?? 0
    this._maxGuestEthyPeers = options.maxGuestEthyPeers ?? 6
    this._maxPeersPerSubnet = options.maxPeersPerSubnet
    this._subnetExemptPeerIds = new Set(
      (options.subnetExemptPeerIds ?? []).map((id) => id.toLowerCase()),
    )
    this._refuseInboundTcp = options.refuseInboundTcp === true

    this.clientId =
      options.clientId ?? utf8ToBytes(`ethereumjs-devp2p/${os.platform()}-${os.arch()}/nodejs`)

    this._remoteClientIdFilter = options.remoteClientIdFilter
    this._capabilities = options.capabilities
    this._wireCapabilityNames = capabilityWireNames(options.capabilities)
    this._common = cloneCommon(options.common)
    this._listenPort = options.listenPort ?? null

    // DPT
    this._dpt = options.dpt ?? null
    this._discoveryMetrics = options.discoveryMetrics
    if (this._dpt !== null) {
      this._dpt.events.on('peer:new', (peer: PeerInfo) => {
        this._onDiscoveredPeer(peer)
      })
      this._dpt.events.on('peer:removed', (peer: PeerInfo) => {
        // remove from queue
        this._peersQueue = this._peersQueue.filter(
          (item) => !equalsBytes(item.peer.id! as Uint8Array, peer.id as Uint8Array),
        )
      })
    }
    // internal
    this._server = net.createServer()
    this._server.once('listening', () => this.events.emit('listening'))
    this._server.once('close', () => this.events.emit('close'))
    this._server.on('error', (err) => this.events.emit('error', err))
    this._server.on('connection', (socket) => this._onConnect(socket, null))
    const serverAddress = this._server.address()
    this._debug =
      serverAddress !== null
        ? devp2pDebug.extend(DEBUG_BASE_NAME).extend(serverAddress as string)
        : devp2pDebug.extend(DEBUG_BASE_NAME)
    this._peers = new Map()
    this._pendingDials = new Map()
    this._peersQueue = []
    this._peersDeferred = []
    this._peersLRU = new LRUCache({ max: 25000 })
    const REFILL_INTERVAL = 10000 // 10 sec * 1000
    const refillIntervalSubdivided = Math.floor(REFILL_INTERVAL / 10)
    this._refillIntervalId = setInterval(() => this._refillConnections(), refillIntervalSubdivided)

    this._keccakFunction = extractDevp2pCrypto(this._common).keccak256

    this.DEBUG = globalThis.process?.env?.DEBUG?.includes('ethjs') ?? false
  }

  /** Active fork identity on RLPx's isolated {@link Common} copy. */
  getForkContext(): ForkContextSnapshot {
    return {
      hardfork: this._common.hardfork(),
      forkHash: this._common.forkHash(),
      nextFork: this._common.nextHardforkBlockOrTimestamp(),
    }
  }

  /**
   * Advance RLPx's isolated {@link Common} copy (and any attached {@link DPT} / active
   * `ETH` subprotocols) across a hardfork transition without mutating the caller's Common.
   */
  updateForkContext(update: ForkContextUpdate): ForkContextSnapshot {
    if (update.hardfork !== undefined) {
      this._common.setHardfork(update.hardfork)
    } else if (update.blockNumber !== undefined || update.timestamp !== undefined) {
      this._common.setHardforkBy({
        blockNumber: update.blockNumber,
        timestamp: update.timestamp,
      })
    }
    this._dpt?.updateForkContext(update)
    for (const peer of this.getPeers()) {
      for (const proto of peer.getProtocols()) {
        if ('refreshForkId' in proto && typeof proto.refreshForkId === 'function') {
          proto.refreshForkId()
        }
      }
    }
    return this.getForkContext()
  }

  listen(...args: any[]) {
    this._isAliveCheck()
    if (this.DEBUG) {
      this._debug('call .listen')
    }

    if (this._server) this._server.listen(...args)
  }

  /** Actual OS-assigned TCP listen port (useful when `listen(0)` is used). */
  boundTcpPort(): number | null {
    const addr = this._server?.address()
    if (addr !== null && addr !== undefined && typeof addr === 'object') {
      return addr.port
    }
    return this._listenPort
  }

  /** Update the TCP listen port advertised in outbound RLPx HELLO messages. */
  setListenPort(port: number | null): void {
    this._listenPort = port
  }

  destroy(...args: any[]) {
    this._isAliveCheck()
    if (this.DEBUG) {
      this._debug('call .destroy')
    }

    clearInterval(this._refillIntervalId)

    if (this._server) this._server.close(...args)
    this._server = null

    for (const peerKey of this._peers.keys()) this.disconnect(unprefixedHexToBytes(peerKey))
  }

  async connect(peer: PeerInfo, opts?: { priority?: boolean }) {
    if (peer.tcpPort === undefined || peer.tcpPort === null || peer.address === undefined) return
    this._isAliveCheck()
    this._discoveryMetrics?.recordRlpxDial()

    if (!(peer.id instanceof Uint8Array)) throw new TypeError('Expected peer.id as Uint8Array')
    // Using deprecated bytesToUnprefixedHex for performance: used as Map keys for peer lookups.
    const peerKey = bytesToUnprefixedHex(peer.id)
    if (this._wrongChainBan.has(peerKey) || this._crawlerBan.has(peerKey)) {
      return
    }
    if (this._shouldDeferOutboundForSubnet(peer, peerKey)) {
      this._deferDiscoveredPeer(peer, peerKey)
      return
    }
    this._dialedPeerInfo.set(peerKey, peer)
    if (opts?.priority === true) {
      this._peerDialHoldUntil.delete(peerKey)
      this._peersLRU.delete(peerKey)
    }

    const existing = this._peers.get(peerKey)
    if (existing instanceof Peer) throw EthereumJSErrorWithoutCode('Already connected')
    if (this._pendingDials.has(peerKey)) return

    if (opts?.priority !== true && !this._canStartOutboundDial()) {
      if (this._getOpenQueueSlots() > 0) {
        this._peersQueue.unshift({ peer, ts: 0 })
        return
      }
      throw EthereumJSErrorWithoutCode('Too many peers already connected')
    }

    if (this.DEBUG) {
      this._debug(
        `connect to ${peer.address}:${peer.tcpPort} (id: ${formatLogId(peerKey, verbose)})`,
      )
    }
    const socket = new net.Socket()
    this._pendingDials.set(peerKey, socket)
    const clearPending = () => {
      if (this._pendingDials.get(peerKey) === socket) {
        this._pendingDials.delete(peerKey)
      }
      this._refillConnections()
    }
    socket.once('close', clearPending)

    await new Promise<void>((resolve, reject) => {
      let settled = false
      const finish = (err?: Error) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        if (err !== undefined) reject(err)
        else resolve()
      }
      const timer = setTimeout(() => {
        socket.destroy()
        finish(EthereumJSErrorWithoutCode('Connection timeout'))
      }, DIAL_TCP_TIMEOUT_MS)
      socket.once('error', (err: Error) => finish(err))
      socket.connect(peer.tcpPort!, peer.address!, () => finish())
    })
    if (!this._pendingDials.has(peerKey)) return
    this._pendingDials.delete(peerKey)
    socket.setTimeout(this._timeout)
    this._onConnect(socket, peer.id)
  }

  getPeers() {
    return Array.from(this._peers.values()).filter((item) => item instanceof Peer)
  }

  disconnect(id: Uint8Array) {
    // Using deprecated bytesToUnprefixedHex for performance: used as Map keys for peer lookups.
    const peerKey = bytesToUnprefixedHex(id)
    const pending = this._pendingDials.get(peerKey)
    if (pending !== undefined) {
      pending.destroy()
      this._pendingDials.delete(peerKey)
      return
    }
    const peer = this._peers.get(peerKey)
    if (peer instanceof Peer) {
      peer.disconnect(DISCONNECT_REASON.CLIENT_QUITTING)
    }
  }

  _isAlive() {
    return this._server !== null
  }

  _isAliveCheck() {
    if (!this._isAlive()) throw EthereumJSErrorWithoutCode('Server already destroyed')
  }

  _getOpenSlots() {
    return Math.max(this._maxPeers - this._connectedPeerCount(), 0)
  }

  _isUnderPeered(): boolean {
    const needSnapPeers =
      this._wireCapabilityNames.includes('snap1') &&
      this._connectedSnapPeerCount() < MIN_SNAP_PEERS_FOR_STEADY_DIALS
    const peerTarget = Math.min(WARMUP_DIAL_PEER_THRESHOLD, this._discoveryLowWaterMark)
    return this._connectedPeerCount() < peerTarget || needSnapPeers
  }

  _canStartOutboundDial(): boolean {
    if (this._connectedPeerCount() >= this._maxPeers) return false
    const pendingCap = this._isUnderPeered()
      ? MAX_WARMUP_CONCURRENT_PENDING_DIALS
      : MAX_CONCURRENT_PENDING_DIALS
    const maxPending = Math.min(this._maxPeers, pendingCap)
    if (this._pendingDials.size >= maxPending) return false
    if (this._connectedPeerCount() + this._pendingDials.size >= this._maxPeers + 4) return false
    return true
  }

  /** Session-ban a peer that failed handshake due to network, genesis, or fork mismatch. */
  banWrongChainPeer(id: Uint8Array): void {
    const key = bytesToUnprefixedHex(id)
    if (this._wrongChainBan.size >= 4096) {
      const oldest = this._wrongChainBan.values().next().value
      if (oldest !== undefined) this._wrongChainBan.delete(oldest)
    }
    this._wrongChainBan.add(key)
    this._peersLRU.set(key, true)
    this._peerDialHoldUntil.delete(key)
    this._peerTooManyPeersCount.delete(key)
    this._retryPeers.delete(key)
    this._peersQueue = this._peersQueue.filter(
      (item) => item.peer.id === undefined || bytesToUnprefixedHex(item.peer.id) !== key,
    )
    this._peersDeferred = this._peersDeferred.filter(
      (item) => item.id === undefined || bytesToUnprefixedHex(item.id) !== key,
    )
  }

  _getOpenQueueSlots() {
    return MAX_DIAL_QUEUE - this._peersQueue.length
  }

  _onDiscoveredPeer(peer: PeerInfo): void {
    if (peer.tcpPort === null || peer.tcpPort === undefined) {
      this._dpt?.banPeer(peer, 300000) // 5 min * 60 * 1000
      this._debug(`banning peer with missing tcp port: ${peer.address}`)
      return
    }
    if (peer.id === undefined) return
    const peerIp = normalizeRemoteIp(peer.address)
    if (peerIp !== undefined && this._crawlerIpBan.has(peerIp)) return
    // Using deprecated bytesToUnprefixedHex for performance: used as LRU cache keys for peer tracking.
    const key = bytesToUnprefixedHex(peer.id)
    if (this._crawlerBan.has(key) || this._wrongChainBan.has(key)) return
    if (this._peersLRU.has(key)) return
    const holdUntil = this._peerDialHoldUntil.get(key)
    if (holdUntil !== undefined) {
      if (holdUntil > Date.now()) return
      this._peerDialHoldUntil.delete(key)
    }
    if (this._shouldDeferOutboundForSubnet(peer, key)) {
      this._deferDiscoveredPeer(peer, key)
      return
    }

    const priority = isPriorityDiscoveredPeer(peer)
    const holdForDirectory = !priority && this._hasReadyDirectoryPeer()
    if (this._canStartOutboundDial() && !holdForDirectory) {
      this._peersLRU.set(key, true)
      this._connectToPeer(peer)
      return
    }
    if (priority && this._getOpenQueueSlots() <= 0) this._evictOneNeighbor()
    if (this._getOpenQueueSlots() > 0) {
      this._peersLRU.set(key, true)
      const entry = { peer, ts: 0 }
      if (priority) this._peersQueue.unshift(entry)
      else this._peersQueue.push(entry)
      if (priority || holdForDirectory) this._dialQueuedDirectoryPeers()
      return
    }
    if (holdForDirectory) this._dialQueuedDirectoryPeers()
    // Queue is full. Remember the node without marking it tried.
    this._deferDiscoveredPeer(peer, key)
  }

  _hasReadyDirectoryPeer(): boolean {
    const now = Date.now()
    return this._peersQueue.some((item) => isPriorityDiscoveredPeer(item.peer) && item.ts <= now)
  }

  /** Free a queue slot occupied by an unverified discv4 neighbor so a priority peer can wait. */
  _evictOneNeighbor(): boolean {
    const idx = this._peersQueue.findIndex((item) => !isPriorityDiscoveredPeer(item.peer))
    if (idx < 0) return false
    const [item] = this._peersQueue.splice(idx, 1)
    if (item?.peer.id === undefined) return true
    const key = bytesToUnprefixedHex(item.peer.id)
    this._peersLRU.delete(key)
    this._deferDiscoveredPeer(item.peer, key)
    return true
  }

  _dialQueuedDirectoryPeers(): void {
    this._peersQueue = this._peersQueue.filter((item) => {
      if (!isPriorityDiscoveredPeer(item.peer)) return true
      if (!this._canStartOutboundDial()) return true
      if (item.ts > Date.now()) return true
      this._connectToPeer(item.peer)
      return false
    })
  }

  _deferDiscoveredPeer(peer: PeerInfo, key: string): void {
    const alreadyHeld = this._peersDeferred.some(
      (item) => item.id !== undefined && bytesToUnprefixedHex(item.id) === key,
    )
    if (alreadyHeld) return
    if (this._peersDeferred.length >= MAX_DIAL_LATER) this._peersDeferred.shift()
    this._peersDeferred.push(peer)
  }

  _promoteDeferredDials(): void {
    const priority = this._peersDeferred.filter((peer) => isPriorityDiscoveredPeer(peer))
    const neighbors = this._peersDeferred.filter((peer) => !isPriorityDiscoveredPeer(peer))
    this._peersDeferred = [...priority, ...neighbors]
    const pending = this._peersDeferred.length
    const now = Date.now()
    for (let n = 0; n < pending; n++) {
      const peer = this._peersDeferred.shift()
      if (peer?.id === undefined) continue
      const peerIp = normalizeRemoteIp(peer.address)
      if (peerIp !== undefined && this._crawlerIpBan.has(peerIp)) continue
      const key = bytesToUnprefixedHex(peer.id)
      if (this._crawlerBan.has(key) || this._wrongChainBan.has(key)) continue
      if (this._peersLRU.has(key)) continue
      const holdUntil = this._peerDialHoldUntil.get(key)
      if (holdUntil !== undefined) {
        if (holdUntil > now) {
          this._peersDeferred.push(peer)
          continue
        }
        this._peerDialHoldUntil.delete(key)
      }
      if (this._canStartOutboundDial()) {
        this._peersLRU.set(key, true)
        this._connectToPeer(peer)
        continue
      }
      if (this._getOpenQueueSlots() > 0) {
        this._peersLRU.set(key, true)
        this._peersQueue.push({ peer, ts: 0 })
        continue
      }
      this._peersDeferred.unshift(peer)
      return
    }
  }

  _connectToPeer(peer: PeerInfo) {
    if (peer.id !== undefined) {
      this._dialedPeerInfo.set(bytesToUnprefixedHex(peer.id), peer)
    }
    this.connect(peer).catch((err: unknown) => {
      const code = typeof err === 'object' && err !== null && 'code' in err ? String(err.code) : ''
      const message = err instanceof Error ? err.message : String(err)
      const dialFailed =
        code === 'ECONNRESET' ||
        code === 'ECONNREFUSED' ||
        code === 'EHOSTUNREACH' ||
        code === 'ENETUNREACH' ||
        code === 'ETIMEDOUT' ||
        message.includes('Connection timeout')
      // A later bond must be allowed to dial again. Do not ban or evict the node
      // from the UDP DPT k-bucket on a TCP failure — bootnodes and full peers still
      // route UDP findneighbours even when their TCP RLPx port resets or times out!
      if (dialFailed && peer.id !== undefined) {
        const key = bytesToUnprefixedHex(peer.id)
        this._peersLRU.delete(key)
        this._peerDialHoldUntil.set(key, Date.now() + DIAL_FAILURE_HOLD_MS)
      }
    })
  }

  private _peerSpeaksEthy(peer: Peer): boolean {
    return peer.getProtocols().some((p) => p.constructor.name === 'ETHY')
  }

  setEthyPeerDemoted(peerKey: string, demoted: boolean): void {
    if (demoted) {
      this._ethyDemotedPeers.add(peerKey)
    } else {
      this._ethyDemotedPeers.delete(peerKey)
    }
  }

  private _ethyPeerBucketsMask(peer: Peer): number {
    if (typeof peer.getId === 'function') {
      const id = peer.getId()
      if (id instanceof Uint8Array && this._ethyDemotedPeers.has(bytesToUnprefixedHex(id))) {
        return 0
      }
    }
    for (const protocol of peer.getProtocols()) {
      if (protocol.constructor.name !== 'ETHY') continue
      const ethy = protocol as ETHY
      if (typeof ethy.peerStatus !== 'function') return 0
      const remote = ethy.peerStatus()
      if (remote !== null) return remote.bucketsBitmask
    }
    return 0
  }

  /** Re-evaluate ETHY guest cap & custodian reserve after `0x00 STATUS` or QoS demotion (WP-17). */
  enforceEthyPeerPolicy(peer: Peer): void {
    if (!this._peerSpeaksEthy(peer)) return
    const mask = this._ethyPeerBucketsMask(peer)
    if (mask === 0 && this._maxGuestEthyPeers > 0) {
      let guestCount = 0
      for (const item of this._peers.values()) {
        if (!(item instanceof Peer) || item === peer) continue
        if (this._peerSpeaksEthy(item) && this._ethyPeerBucketsMask(item) === 0) guestCount++
      }
      if (guestCount >= this._maxGuestEthyPeers) {
        peer.disconnect(DISCONNECT_REASON.TOO_MANY_PEERS)
        return
      }
    }
    this._enforceEthyPeerReserve(peer)
  }

  private _enforceEthyPeerReserve(incoming: Peer): void {
    if (this._minEthyPeers <= 0) return
    if (!this._peerSpeaksEthy(incoming)) return
    if (this._connectedPeerCount() < this._maxPeers) return
    let existingCustodianCount = 0
    const maskZeroEthyCandidates: Peer[] = []
    const nonHeadSnapCandidates: Peer[] = []
    const headSnapCandidates: Peer[] = []
    for (const item of this._peers.values()) {
      if (!(item instanceof Peer) || item === incoming) continue
      if (this._peerSpeaksEthy(item)) {
        if (this._ethyPeerBucketsMask(item) === 0) {
          maskZeroEthyCandidates.push(item)
        } else {
          existingCustodianCount++
        }
      } else if (
        item
          .getProtocols()
          .some((p) => p.constructor.name === 'ETH' || p.constructor.name === 'SNAP')
      ) {
        headSnapCandidates.push(item)
      } else {
        nonHeadSnapCandidates.push(item)
      }
    }
    const incomingMask = this._ethyPeerBucketsMask(incoming)
    if (incomingMask === 0 && this._maxGuestEthyPeers > 0) {
      let guestCount = 0
      for (const item of this._peers.values()) {
        if (!(item instanceof Peer) || item === incoming) continue
        if (this._peerSpeaksEthy(item) && this._ethyPeerBucketsMask(item) === 0) guestCount++
      }
      if (guestCount >= this._maxGuestEthyPeers) {
        for (const item of this._peers.values()) {
          if (!(item instanceof Peer)) continue
          if (!this._peerSpeaksEthy(item) || this._ethyPeerBucketsMask(item) !== 0) continue
          item.disconnect(DISCONNECT_REASON.TOO_MANY_PEERS)
          break
        }
      }
    }
    if (existingCustodianCount >= this._minEthyPeers) return
    const victim =
      maskZeroEthyCandidates[0] ??
      nonHeadSnapCandidates[0] ??
      (headSnapCandidates.length > 1 ? headSnapCandidates[0] : undefined)
    victim?.disconnect(DISCONNECT_REASON.TOO_MANY_PEERS)
  }

  _countInboundPeers(): number {
    let n = 0
    for (const item of this._peers.values()) {
      if (item instanceof Peer && item.inbound) n++
    }
    return n
  }

  _peerRemoteIp(peer: Peer): string | undefined {
    return normalizeRemoteIp(peer['_socket']?.remoteAddress)
  }

  _countSubnetPeers(subnetKey: string): number {
    let n = 0
    for (const item of this._peers.values()) {
      if (!(item instanceof Peer)) continue
      const ip = this._peerRemoteIp(item)
      if (ip === undefined) continue
      const key = subnetKeyForIp(ip)
      if (key === subnetKey) n++
    }
    for (const [peerKey, _socket] of this._pendingDials) {
      const info = this._dialedPeerInfo.get(peerKey)
      const ip = normalizeRemoteIp(info?.address)
      if (ip === undefined) continue
      const key = subnetKeyForIp(ip)
      if (key === subnetKey) n++
    }
    return n
  }

  _subnetAtCapacity(ip: string | undefined): boolean {
    if (this._maxPeersPerSubnet === undefined || ip === undefined) return false
    if (isLoopbackIp(ip)) return false
    const subnetKey = subnetKeyForIp(ip)
    if (subnetKey === undefined) return false
    return this._countSubnetPeers(subnetKey) >= this._maxPeersPerSubnet
  }

  _shouldDeferOutboundForSubnet(peer: PeerInfo, peerKey: string): boolean {
    if (this._maxPeersPerSubnet === undefined) return false
    if (this._subnetExemptPeerIds.has(peerKey.toLowerCase())) return false
    const ip = normalizeRemoteIp(peer.address)
    return this._subnetAtCapacity(ip)
  }

  _onConnect(socket: net.Socket, peerId: Uint8Array | null) {
    if (this.DEBUG) {
      this._debug(`connected to ${socket.remoteAddress}:${socket.remotePort}, handshake waiting..`)
    }

    const inbound = peerId === null
    if (inbound && this._refuseInboundTcp === true) {
      socket.destroy()
      return
    }
    const remoteAddr = socket.remoteAddress ?? ''
    const remoteIp = normalizeRemoteIp(remoteAddr)
    const isLoopback = isLoopbackIp(remoteAddr)
    if (inbound && !isLoopback && remoteIp !== undefined && this._crawlerIpBan.has(remoteIp)) {
      socket.destroy()
      return
    }
    if (inbound && !isLoopback && this._maxInboundPeers !== undefined) {
      if (this._countInboundPeers() >= this._maxInboundPeers) {
        socket.destroy()
        return
      }
    }
    if (inbound && !isLoopback && this._subnetAtCapacity(remoteIp)) {
      socket.destroy()
      return
    }

    const peer: Peer = new Peer({
      socket,
      remoteId: peerId!,
      privateKey: this._privateKey,
      id: this.id,
      timeout: this._timeout,
      pingTimeout: this._pingTimeout,
      clientId: this.clientId,
      remoteClientIdFilter: this._remoteClientIdFilter,
      capabilities: this._capabilities,
      common: this._common,
      port: this._listenPort!,
      inbound,
    })
    peer.events.on('error', (err) => this.events.emit('peer:error', peer, err))

    // handle incoming connection
    if (inbound && !isLoopback && this._getOpenSlots() === 0) {
      peer.events.once('connect', () => peer.disconnect(DISCONNECT_REASON.TOO_MANY_PEERS))
      socket.once('error', () => {})
      return
    }

    peer.events.once('connect', () => {
      let msg = `handshake with ${socket.remoteAddress}:${socket.remotePort} was successful`

      if (peer['_eciesSession']['_gotEIP8Auth'] === true) {
        msg += ` (peer eip8 auth)`
      }

      if (peer['_eciesSession']['_gotEIP8Ack'] === true) {
        msg += ` (peer eip8 ack)`
      }
      if (this.DEBUG) {
        this._debug(msg)
      }
      const id = peer.getId()
      if (id && equalsBytes(id, this.id)) {
        return peer.disconnect(DISCONNECT_REASON.SAME_IDENTITY)
      }

      // Using deprecated bytesToUnprefixedHex for performance: used as Map keys for peer lookups.
      const peerKey = bytesToUnprefixedHex(id!)
      if (this._crawlerBan.has(peerKey) || this._wrongChainBan.has(peerKey)) {
        return peer.disconnect(DISCONNECT_REASON.USELESS_PEER)
      }
      const item = this._peers.get(peerKey)
      if (item && item instanceof Peer) {
        return peer.disconnect(DISCONNECT_REASON.ALREADY_CONNECTED)
      }

      this._peers.set(peerKey, peer)
      this._discoveryMetrics?.recordRlpxConnected()
      peer.events.on('pong', (rttMs?: number) => {
        if (rttMs !== undefined) this._peerRtt.set(peerKey, rttMs)
        this._peerTooManyPeersCount.delete(peerKey)
        this._retryPeers.delete(peerKey)
      })
      this._enforceEthyPeerReserve(peer)
      this.events.emit('peer:added', peer)
      this._syncDiscoveryThrottle()
      this._trimSurplusPeers()
    })

    peer.events.once('close', (reason, disconnectWe) => {
      if (typeof reason === 'number' && (disconnectWe === true || disconnectWe === false)) {
        this._discoveryMetrics?.recordRlpxDisconnect(
          reason as DISCONNECT_REASON,
          disconnectWe === true ? 'local' : 'remote',
        )
      }
      if (disconnectWe === true) {
        if (this.DEBUG) {
          this._debug(
            `disconnect from ${socket.remoteAddress}:${socket.remotePort}, reason: ${DisconnectReasonNames[reason as DISCONNECT_REASON]}`,
            `disconnect`,
          )
        }
      }

      // A remote slot reject stays in the LRU. Requeueing it on a short timer
      // fills the outbound dial slots with the same full nodes. Explicit
      // connects (peer book) still retry after their own dial hold.

      const id = peer.getId()
      if (id) {
        this._handlePeerDisconnect(peer, reason as DISCONNECT_REASON | undefined, disconnectWe)
      }
    })
  }

  _handlePeerDisconnect(
    peer: Peer,
    reason: DISCONNECT_REASON | undefined,
    disconnectWe: boolean | null,
  ): void {
    const id = peer.getId()
    if (!id) return
    // Using deprecated bytesToUnprefixedHex for performance: used as Map keys for peer lookups.
    const peerKey = bytesToUnprefixedHex(id)
    this._peers.delete(peerKey)
    this._peerRtt.delete(peerKey)
    this._ethyDemotedPeers.delete(peerKey)
    const helloClientId = peer.getHelloMessage()?.clientId
    const clientStr =
      helloClientId !== undefined
        ? typeof helloClientId === 'string'
          ? helloClientId.toLowerCase()
          : new TextDecoder().decode(helloClientId).toLowerCase()
        : ''
    const snapWanted = this._wireCapabilityNames.includes('snap1')
    const isCrawler = clientStr.includes('scout')
    const nonSnapClient =
      snapWanted && (clientStr.includes('eri' + 'gon') || clientStr.includes('reth'))
    if (isCrawler) {
      if (this._crawlerBan.size >= 4096) {
        const oldest = this._crawlerBan.values().next().value
        if (oldest !== undefined) this._crawlerBan.delete(oldest)
      }
      this._crawlerBan.add(peerKey)
      const remoteAddr =
        typeof peer.endpointTcp === 'function' ? peer.endpointTcp()?.address : undefined
      const remoteIp = normalizeRemoteIp(remoteAddr)
      if (remoteIp !== undefined && !isLoopbackIp(remoteIp)) {
        if (this._crawlerIpBan.size >= 2048) {
          const oldestIp = this._crawlerIpBan.values().next().value
          if (oldestIp !== undefined) this._crawlerIpBan.delete(oldestIp)
        }
        this._crawlerIpBan.add(remoteIp)
      }
      this._peersLRU.set(peerKey, true)
      this._retryPeers.delete(peerKey)
    } else if (nonSnapClient) {
      this._peersLRU.set(peerKey, true)
      this._retryPeers.delete(peerKey)
    } else if (reason === DISCONNECT_REASON.TOO_MANY_PEERS) {
      const getProtocols = peer.getProtocols
      const protocols = typeof getProtocols === 'function' ? getProtocols.call(peer) : undefined
      const negotiatedSnap =
        protocols !== undefined && protocols.some((p) => p.constructor.name === 'SNAP')
      if (snapWanted && protocols !== undefined && !negotiatedSnap) {
        this._peersLRU.set(peerKey, true)
        this._retryPeers.delete(peerKey)
      } else {
        const streak = (this._peerTooManyPeersCount.get(peerKey) ?? 0) + 1
        if (this._peerTooManyPeersCount.size >= 4096 && !this._peerTooManyPeersCount.has(peerKey)) {
          const oldest = this._peerTooManyPeersCount.keys().next().value
          if (oldest !== undefined) this._peerTooManyPeersCount.delete(oldest)
        }
        this._peerTooManyPeersCount.set(peerKey, streak)
        const snapPeerHold = snapWanted && negotiatedSnap
        const baseHoldMs = snapPeerHold
          ? SNAP_TOO_MANY_PEERS_DIAL_HOLD_MS
          : TOO_MANY_PEERS_DIAL_HOLD_MS
        const maxHoldMs = snapPeerHold
          ? MAX_SNAP_TOO_MANY_PEERS_DIAL_HOLD_MS
          : MAX_TOO_MANY_PEERS_DIAL_HOLD_MS
        const holdMs = Math.min(baseHoldMs * 2 ** (streak - 1), maxHoldMs)
        this._peersLRU.delete(peerKey)
        this._peerDialHoldUntil.set(peerKey, Date.now() + holdMs)
        const remembered = this._dialedPeerInfo.get(peerKey)
        if (remembered !== undefined && !this._wrongChainBan.has(peerKey)) {
          if (this._retryPeers.size >= MAX_RETRY_PEERS && !this._retryPeers.has(peerKey)) {
            const oldest = this._retryPeers.keys().next().value
            if (oldest !== undefined) this._retryPeers.delete(oldest)
          }
          this._retryPeers.set(peerKey, remembered)
        }
      }
    } else if (reason === DISCONNECT_REASON.TIMEOUT || reason === DISCONNECT_REASON.NETWORK_ERROR) {
      this._peerTooManyPeersCount.delete(peerKey)
      this._peersLRU.delete(peerKey)
    } else if (
      reason === DISCONNECT_REASON.CLIENT_QUITTING ||
      reason === DISCONNECT_REASON.DISCONNECT_REQUESTED ||
      reason === undefined
    ) {
      this._peerTooManyPeersCount.delete(peerKey)
      this._peersLRU.delete(peerKey)
      this._peerDialHoldUntil.set(peerKey, Date.now() + TOO_MANY_PEERS_DIAL_HOLD_MS)
    }
    this.events.emit('peer:removed', peer, reason!, disconnectWe)
    this._syncDiscoveryThrottle()
  }

  _connectedPeerCount(): number {
    let count = 0
    for (const item of this._peers.values()) {
      if (item instanceof Peer) count++
    }
    return count
  }

  _connectedSnapPeerCount(): number {
    let count = 0
    for (const item of this._peers.values()) {
      if (item instanceof Peer && this._peerSpeaksSnap(item)) count++
    }
    return count
  }

  applyNetworkProfile(profile: NetworkProfile): void {
    const prevSnapWanted = this._wireCapabilityNames.includes('snap1')
    this._capabilities = resolveCapabilities(profile.capabilities)
    this._wireCapabilityNames = [...profile.capabilities]
    const nextSnapWanted = this._wireCapabilityNames.includes('snap1')
    if (prevSnapWanted !== nextSnapWanted) {
      this._peersLRU.clear()
      if (nextSnapWanted) {
        // Clear warmup TOO_MANY_PEERS dial holds so known peers immediately retry with snap/1.
        this._peerDialHoldUntil.clear()
        this._peerTooManyPeersCount.clear()
      }
    }
    this._maxPeers = profile.maxPeers
    if (profile.maxInboundPeers !== undefined) {
      this._maxInboundPeers = profile.maxInboundPeers
    }
    if (profile.discoveryLowWaterMark !== undefined) {
      if (profile.discoveryLowWaterMark >= profile.maxPeers) {
        throw EthereumJSErrorWithoutCode('discoveryLowWaterMark must be less than maxPeers')
      }
      this._discoveryLowWaterMark = profile.discoveryLowWaterMark
    }
    if (profile.minEthyPeers !== undefined) {
      this._minEthyPeers = profile.minEthyPeers
    }
    if (profile.maxGuestEthyPeers !== undefined) {
      this._maxGuestEthyPeers = profile.maxGuestEthyPeers
    }
    if (profile.maxPeersPerSubnet !== undefined) {
      this._maxPeersPerSubnet = profile.maxPeersPerSubnet
    }
    this._profileDiscoveryMode = profile.discoveryMode
    this._preferEthyDiscovery = profile.preferEthyDiscovery === true
    if (this._dpt !== null) {
      if (profile.discoveryMode === 'off' || profile.discoveryMode === 'quiet') {
        this._dpt.setDiscoveryMode(profile.discoveryMode)
      } else if (this._throttleDiscovery) {
        this._syncDiscoveryThrottle()
      } else {
        this._dpt.setDiscoveryMode('active')
      }
      this._dpt.setEthyDiscoveryTag(profile.ethyDiscoveryTag)
    }
    this._discoveryMetrics?.setNetworkProfile(profile)
    this._trimSurplusPeers()
    // When snap/1 just became active, immediately redial verified DPT peers so they
    // negotiate snap/1 in HELLO instead of waiting for fresh discovery ticks.
    if (!prevSnapWanted && nextSnapWanted && this._isAlive()) {
      if (this._dpt !== null && typeof this._dpt.getPeers === 'function') {
        for (const peer of this._dpt.getPeers()) {
          if (peer.id === undefined) continue
          const key = bytesToUnprefixedHex(peer.id)
          if (this._peers.has(key) || this._pendingDials.has(key)) continue
          this._onDiscoveredPeer(peer)
        }
      }
      this._promoteDeferredDials()
      this._refillConnections()
    }
  }

  getWireCapabilityNames(): string[] {
    return this._wireCapabilityNames
  }

  _peerSpeaksSnap(peer: Peer): boolean {
    return peer.getProtocols().some((p) => p.constructor.name === 'SNAP')
  }

  _peerSpeaksEth(peer: Peer): boolean {
    return peer.getProtocols().some((p) => p.constructor.name === 'ETH')
  }

  _trimSurplusPeers(): void {
    const connected: Peer[] = []
    for (const item of this._peers.values()) {
      if (item instanceof Peer) connected.push(item)
    }
    let surplus = connected.length - this._maxPeers
    if (surplus <= 0) return

    let custodianEthyCount = connected.filter(
      (p) => this._peerSpeaksEthy(p) && this._ethyPeerBucketsMask(p) !== 0,
    ).length
    let ethHeadCount = connected.filter(
      (p) => this._peerSpeaksEth(p) || this._peerSpeaksSnap(p),
    ).length
    const snapWanted = this._wireCapabilityNames.includes('snap1')

    const score = (p: Peer): number => {
      const id = p.getId()
      const rtt = id ? (this._peerRtt.get(bytesToUnprefixedHex(id)) ?? 0) : 0
      let s = rtt
      if (!snapWanted && this._peerSpeaksSnap(p)) s += 10_000
      if (!this._peerSpeaksEthy(p)) s += 1000
      if (this._peerSpeaksEthy(p) && this._ethyPeerBucketsMask(p) === 0) s += 5000
      return s
    }

    const victims = [...connected].sort((a, b) => score(b) - score(a))
    for (const peer of victims) {
      if (surplus <= 0) break
      const isCustodianEthy = this._peerSpeaksEthy(peer) && this._ethyPeerBucketsMask(peer) !== 0
      const isEthHead = this._peerSpeaksEth(peer) || this._peerSpeaksSnap(peer)
      if (isCustodianEthy && custodianEthyCount <= this._minEthyPeers) continue
      if (isEthHead && ethHeadCount <= 1) continue
      peer.disconnect(DISCONNECT_REASON.TOO_MANY_PEERS)
      surplus--
      if (isCustodianEthy) custodianEthyCount--
      if (isEthHead) ethHeadCount--
    }
  }

  _syncDiscoveryThrottle(): void {
    if (!this._throttleDiscovery || this._dpt === null) return
    if (this._profileDiscoveryMode === 'off' || this._profileDiscoveryMode === 'quiet') {
      this._dpt.setDiscoveryMode(this._profileDiscoveryMode)
      return
    }
    const needSnapPeers =
      this._wireCapabilityNames.includes('snap1') && this._connectedSnapPeerCount() === 0
    if (needSnapPeers) {
      this._dpt.setDiscoveryMode('active')
      return
    }
    const connected = this._connectedPeerCount()
    if (connected >= this._maxPeers) {
      this._dpt.setDiscoveryMode('quiet')
    } else if (connected <= this._discoveryLowWaterMark) {
      this._dpt.setDiscoveryMode('active')
    }
  }

  /**
   * Re-feed ready retry peers (e.g. DNS peers whose `TOO_MANY_PEERS` hold expired)
   * and DPT k-bucket peers into the dial pipeline when the dial queue and deferred
   * list have drained.
   */
  _reseedReadyDptPeers(): void {
    if (this._peersQueue.length > 0 || this._peersDeferred.length > 0) return
    if (!this._canStartOutboundDial()) return
    const now = Date.now()
    const priority: PeerInfo[] = []
    const neighbors: PeerInfo[] = []
    const seenKeys = new Set<string>()

    for (const [key, peer] of this._retryPeers) {
      if (peer.id === undefined || peer.tcpPort === undefined || peer.tcpPort === null) {
        this._retryPeers.delete(key)
        continue
      }
      if (
        this._peers.has(key) ||
        this._pendingDials.has(key) ||
        this._crawlerBan.has(key) ||
        this._wrongChainBan.has(key)
      ) {
        this._retryPeers.delete(key)
        continue
      }
      if (this._peersLRU.has(key)) continue
      const holdUntil = this._peerDialHoldUntil.get(key)
      if (holdUntil !== undefined && holdUntil > now) continue
      this._retryPeers.delete(key)
      seenKeys.add(key)
      if (isPriorityDiscoveredPeer(peer)) priority.push(peer)
      else neighbors.push(peer)
    }

    if (this._dpt !== null && typeof this._dpt.getPeers === 'function') {
      const dptPeers = this._dpt.getPeers()
      for (const peer of dptPeers) {
        if (peer.id === undefined || peer.tcpPort === undefined || peer.tcpPort === null) continue
        const key = bytesToUnprefixedHex(peer.id as Uint8Array)
        if (seenKeys.has(key)) continue
        if (isPriorityDiscoveredPeer(peer)) priority.push(peer)
        else neighbors.push(peer)
      }
    }
    const ordered = priority.length > 0 ? [...priority, ...neighbors] : neighbors
    for (const peer of ordered) {
      const key = bytesToUnprefixedHex(peer.id! as Uint8Array)
      if (
        this._peers.has(key) ||
        this._pendingDials.has(key) ||
        this._peersLRU.has(key) ||
        this._crawlerBan.has(key) ||
        this._wrongChainBan.has(key)
      ) {
        continue
      }
      const holdUntil = this._peerDialHoldUntil.get(key)
      if (holdUntil !== undefined && holdUntil > now) continue
      this._onDiscoveredPeer(peer)
      if (!this._canStartOutboundDial() && this._peersQueue.length >= 32) break
    }
  }

  _refillConnections() {
    if (!this._isAlive()) return
    if (this._preferEthyDiscovery && this._peersQueue.length > 1) {
      this._peersQueue.sort((a, b) => {
        const ae = a.peer.ethyCapable === true ? 0 : 1
        const be = b.peer.ethyCapable === true ? 0 : 1
        return ae - be
      })
    }
    if (this._refillIntervalSelectionCounter === 0) {
      if (this.DEBUG) {
        this._debug(
          `Restart connection refill .. with selector ${
            this._refillIntervalSelectionCounter
          } peers: ${this._peers.size}, queue size: ${
            this._peersQueue.length
          }, open slots: ${this._getOpenSlots()}`,
        )
      }
    }
    // Rotating selection counter going in loop from 0..9
    this._refillIntervalSelectionCounter = (this._refillIntervalSelectionCounter + 1) % 10
    const underPeered = this._isUnderPeered()
    this._dialQueuedDirectoryPeers()
    this._promoteDeferredDials()
    if (
      this._peersQueue.length === 0 &&
      this._peersDeferred.length === 0 &&
      (underPeered || this._refillIntervalSelectionCounter === 0)
    ) {
      this._reseedReadyDptPeers()
    }
    if (this._hasReadyDirectoryPeer()) return

    this._peersQueue = this._peersQueue.filter((item) => {
      if (!this._canStartOutboundDial()) return true
      if (item.ts > Date.now()) return true

      // While severely under-peered, fill open dial slots directly without skipping 90% of the queue.
      if (underPeered) {
        this._connectToPeer(item.peer)
        return false
      }

      // Randomly distributed selector based on peer ID
      // to decide on subdivided execution
      const selector = bytesToInt((item.peer.id! as Uint8Array).subarray(0, 1)) % 10
      if (selector === this._refillIntervalSelectionCounter) {
        this._connectToPeer(item.peer)
        return false
      } else {
        // Still keep peer in queue
        return true
      }
    })
  }
}
