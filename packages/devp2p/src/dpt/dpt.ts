import {
  EthereumJSErrorWithoutCode,
  bytesToInt,
  bytesToUnprefixedHex,
  randomBytes,
} from '@ethereumjs/util'
import { secp256k1 } from '@noble/curves/secp256k1.js'
import { EventEmitter } from 'eventemitter3'
import { LRUCache } from 'lru-cache'

import { cloneCommon, extractDevp2pCrypto } from '../crypto.ts'
import { markChainDirectoryPeer } from '../discovery/directoryPeer.ts'
import { DNS } from '../dns/index.ts'
import { devp2pDebug, pk2id } from '../util.ts'

import { BanList } from './ban-list.ts'
import { KBucket } from './kbucket.ts'
import { JSONNodeStore, MemoryNodeStore } from './nodeStore.ts'
import { Server as DPTServer } from './server.ts'

import type { Common } from '@ethereumjs/common'
import type { Debugger } from 'debug'
import type { DiscoveryMetrics } from '../discovery/metrics.ts'
import type {
  DPTEvent,
  DPTOptions,
  DiscoveryMode,
  ForkContextSnapshot,
  ForkContextUpdate,
  PeerInfo,
} from '../types.ts'
import type { ExternalEndpointSnapshot } from './externalEndpoint.ts'
import type { NodeStore } from './nodeStore.ts'

const DEBUG_BASE_NAME = 'dpt'

function routableDiscoveryAddress(address: string | undefined): boolean {
  return address !== undefined && address !== '' && address !== '0.0.0.0' && address !== '::'
}

function isTcpReadyDirectoryPeer(peer: PeerInfo): boolean {
  return (
    peer.id !== undefined &&
    routableDiscoveryAddress(peer.address) &&
    peer.tcpPort !== undefined &&
    peer.tcpPort !== null
  )
}

function peerMatchesChainFork(peer: PeerInfo, common: Common | undefined): boolean {
  if (common === undefined) return true
  if (peer.ethForkId === undefined) return false
  return common.hardforkForForkHash(peer.ethForkId.forkHash) !== null
}

/** Cap TCP dial fan-out per DNS refresh (EIP-1459 may return many ENRs). */
const MAX_DNS_PEER_NEW_PER_REFRESH = 16
/** Bound queued discv4 neighbour pings so alien-chain bursts cannot build unbounded backlogs. */
const MAX_PEER_BATCH_QUEUE = 256

/** UDP endpoint of a remote discovery node (never this process). */
function remoteDiscoveryLabel(peer: PeerInfo): string {
  const host = peer.address ?? 'unknown-host'
  const port = peer.udpPort ?? peer.tcpPort
  return port !== undefined ? `${host}:${port}` : host
}

/** Distributed peer table (DPT) for Ethereum UDP node discovery and DNS ENR refresh. */
export class DPT {
  public events: EventEmitter<DPTEvent>
  protected _privateKey: Uint8Array
  protected _banlist: BanList
  protected _dns: DNS
  private _debug: Debugger

  public readonly id: Uint8Array | undefined
  protected _kbucket: KBucket
  protected _server: DPTServer
  protected _refreshIntervalId: NodeJS.Timeout
  protected _refreshIntervalSelectionCounter: number = 0
  protected _shouldFindNeighbours: boolean
  protected _shouldGetDnsPeers: boolean
  protected _dnsRefreshQuantity: number
  protected _dnsNetworks: string[]
  protected _dnsAddr: string

  protected _onlyConfirmed: boolean
  protected _confirmedPeers: Set<string>
  /** Live peers probed when their k-bucket was already full; avoids repeat UDP pings without banning them from RLPx. */
  protected _recentlyProbed: LRUCache<string, PeerInfo>
  /** Peer IDs awaiting EIP-868 ENRResponse so reverse-ping retry works even when k-bucket is full or ping beats pong. */
  protected _pendingEnrPeers: LRUCache<string, boolean>

  protected _keccakFunction: (msg: Uint8Array) => Uint8Array
  protected _nodeStore: NodeStore
  protected _revalidateCounter = 0
  protected _revalidatePeers: boolean
  protected _maxInFlightPings: number | undefined
  protected _discoveryMode: DiscoveryMode = 'active'
  protected _peerBatchQueue: PeerInfo[] = []
  protected _inFlightPings = 0
  protected _discoveryMetrics: DiscoveryMetrics | undefined
  protected _common: Common | undefined

  private DEBUG: boolean

  /** Stored nodes loaded from disk at startup; verified into k-bucket once the UDP socket binds. */
  protected _storedBootstrapNodes: PeerInfo[] = []

  constructor(privateKey: Uint8Array, options: DPTOptions) {
    this.events = new EventEmitter<DPTEvent>()
    this._privateKey = privateKey
    this.id = pk2id(secp256k1.getPublicKey(this._privateKey, false))
    this._shouldFindNeighbours = options.shouldFindNeighbours ?? true
    this._shouldGetDnsPeers = options.shouldGetDnsPeers ?? false
    // By default, tries to connect to 12 new peers every 3s
    this._dnsRefreshQuantity = Math.floor((options.dnsRefreshQuantity ?? 25) / 2)
    this._dnsNetworks = options.dnsNetworks ?? []
    this._dnsAddr = options.dnsAddr ?? ''
    this._discoveryMetrics = options.discoveryMetrics
    this._common = options.common !== undefined ? cloneCommon(options.common) : undefined
    this._discoveryMetrics?.setDnsResolver(
      options.dnsAddr !== undefined && options.dnsAddr.length > 0 ? options.dnsAddr : 'system',
    )

    this._dns = new DNS({
      common: this._common,
      ...(options.dnsAddr !== undefined && options.dnsAddr.length > 0
        ? { dnsServerAddress: options.dnsAddr }
        : {}),
    })
    this._banlist = new BanList()
    this._nodeStore =
      options.nodeStore ??
      (options.nodeStorePath !== undefined
        ? new JSONNodeStore(options.nodeStorePath)
        : new MemoryNodeStore())

    this._revalidatePeers = options.revalidatePeers ?? true
    this._onlyConfirmed = options.onlyConfirmed ?? false
    this._confirmedPeers = new Set()
    this._recentlyProbed = new LRUCache({ max: 4096, ttl: 5 * 60_000 })
    this._pendingEnrPeers = new LRUCache({ max: 2048, ttl: 30_000 })
    this._maxInFlightPings = options.maxInFlightPings

    this._keccakFunction = extractDevp2pCrypto(this._common).keccak256

    this._kbucket = new KBucket(this.id)
    this._kbucket.events.on('added', (peer: PeerInfo) => this.events.emit('peer:added', peer))
    this._kbucket.events.on('removed', (peer: PeerInfo) => this.events.emit('peer:removed', peer))
    this._kbucket.events.on('ping', this._onKBucketPing.bind(this))

    if (this._shouldFindNeighbours) {
      const storedNodes = [...this._nodeStore.list()].sort(
        (a, b) => (b.lastPong ?? 0) - (a.lastPong ?? 0),
      )
      for (const n of storedNodes) {
        if (n.failCount >= 3 || !routableDiscoveryAddress(n.address) || !(n.udpPort > 0)) continue
        if (
          this._common !== undefined &&
          (n.forkHash === undefined || this._common.hardforkForForkHash(n.forkHash) === null)
        ) {
          continue
        }
        try {
          const idHex = n.id.startsWith('0x') ? n.id.slice(2) : n.id
          if (idHex.length !== 128) continue
          const id = new Uint8Array(64)
          for (let i = 0; i < 64; i++) {
            id[i] = Number.parseInt(idHex.slice(i * 2, i * 2 + 2), 16)
          }
          this._storedBootstrapNodes.push({
            id,
            address: n.address,
            udpPort: n.udpPort,
            tcpPort: n.tcpPort ?? n.udpPort,
            ...(n.forkHash !== undefined
              ? { ethForkId: { forkHash: n.forkHash, nextFork: 0n } }
              : {}),
          })
        } catch {
          // ignore malformed stored node
        }
      }
    }

    this._server = new DPTServer(this, this._privateKey, {
      timeout: options.timeout,
      endpoint: options.endpoint,
      createSocket: options.createSocket,
      common: this._common,
      discoveryMetrics: options.discoveryMetrics,
      ethyDiscoveryTag: options.ethyDiscoveryTag,
    })
    this._server.events.once('listening', () => {
      this._server.syncEndpointFromSocket(options.endpoint?.tcpPort ?? 0)
      this.events.emit('listening')
      if (this._shouldFindNeighbours && this._storedBootstrapNodes.length > 0) {
        const seeds = this._storedBootstrapNodes.splice(0, 8)
        for (const seed of seeds) {
          void this.bootstrap(seed).catch(() => {})
        }
        // Emit additional fork-verified stored peers immediately so RLPx can dial them without waiting for UDP bonds.
        const initialDirect = this._storedBootstrapNodes.splice(0, 24)
        for (const peer of initialDirect) {
          if (isTcpReadyDirectoryPeer(peer) && !this._banlist.has(peer)) {
            this.events.emit('peer:new', peer)
          }
        }
      }
    })
    this._server.events.once('close', () => this.events.emit('close'))
    this._server.events.on('error', (err) => this.events.emit('error', err))
    this._server.events.on('endpoint:updated', (snap) => this.events.emit('endpoint:updated', snap))
    this._debug = devp2pDebug.extend(DEBUG_BASE_NAME)
    // When not using peer neighbour discovery we don't add peers here
    // because it results in duplicate calls for the same targets
    this._server.events.on('peers', (peers) => {
      if (!this._shouldFindNeighbours) return
      this._addPeerBatch(peers)
    })

    // By default calls refresh every 3s
    const refreshIntervalSubdivided = Math.floor((options.refreshInterval ?? 60000) / 10) // 60 sec * 1000
    this._refreshIntervalId = setInterval(() => {
      void this.refresh().catch((err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err)
        if (this.DEBUG) {
          this._debug(`refresh failed: ${msg}`)
        }
      })
    }, refreshIntervalSubdivided)

    this.DEBUG = globalThis.process?.env?.DEBUG?.includes('ethjs') ?? false
  }

  bind(...args: any[]): void {
    this._server.bind(...args)
  }

  destroy(...args: any[]): void {
    clearInterval(this._refreshIntervalId)
    this._nodeStore.flush?.()
    this._server.destroy(...args)
  }

  /** Discovery traffic mode (`off` skips UDP revalidation as well as neighbour/DNS refresh). */
  setDiscoveryMode(mode: DiscoveryMode): void {
    if (this._discoveryMode === mode) return
    this._discoveryMode = mode
    if (mode !== 'active') {
      this._peerBatchQueue = []
    } else {
      void this.refresh()
      this._drainPeerBatchQueue()
    }
    this._discoveryMetrics?.setDiscoveryMode(mode)
  }

  getDiscoveryMode(): DiscoveryMode {
    return this._discoveryMode
  }

  setEthyDiscoveryTag(enabled: boolean): void {
    this._server.setEthyDiscoveryTag(enabled)
  }

  _onKBucketPing(oldPeers: PeerInfo[], newPeer: PeerInfo): void {
    if (this._banlist.has(newPeer)) return

    let count = 0
    let err: Error | null = null
    for (const peer of oldPeers) {
      this._server
        .ping(peer)
        .then(() => {
          if (++count < oldPeers.length) return
          if (err === null) {
            // Standard Kademlia: leave newPeer out of the full bucket without banning it
            // from RLPx dial or ENR verification; cache it briefly to skip redundant UDP pings.
            if (newPeer.id !== undefined) {
              this._recentlyProbed.set(bytesToUnprefixedHex(newPeer.id), newPeer)
            }
          } else this._kbucket.add(newPeer)
        })
        .catch((_err: Error) => {
          this._banRemote(peer, 300000, `k-bucket ping failed: ${_err.message}`)
          this._kbucket.remove(peer)
          err = err ?? _err
        })
    }
  }

  _addPeerBatch(peers: PeerInfo[]): void {
    if (this._discoveryMode !== 'active') return
    if (this._maxInFlightPings === undefined) {
      const DIFF_TIME_MS = 200
      let ms = 0
      for (const peer of peers) {
        setTimeout(() => {
          this.addPeer(peer).catch((error) => {
            this.events.emit('error', error)
          })
        }, ms)
        ms += DIFF_TIME_MS
      }
      return
    }
    const remaining = MAX_PEER_BATCH_QUEUE - this._peerBatchQueue.length
    if (remaining > 0) {
      this._peerBatchQueue.push(...peers.slice(0, remaining))
    }
    this._drainPeerBatchQueue()
  }

  _drainPeerBatchQueue(): void {
    if (this._discoveryMode !== 'active' || this._maxInFlightPings === undefined) return
    while (this._inFlightPings < this._maxInFlightPings && this._peerBatchQueue.length > 0) {
      const peer = this._peerBatchQueue.shift()!
      this._inFlightPings++
      this.addPeer(peer)
        .catch((error) => {
          this.events.emit('error', error)
        })
        .finally(() => {
          this._inFlightPings--
          this._drainPeerBatchQueue()
        })
    }
  }

  async bootstrap(peer: PeerInfo): Promise<void> {
    this._discoveryMetrics?.recordBootstrapAttempt()
    try {
      peer = await this.addPeer(peer)
      if (peer.id !== undefined) {
        // Using deprecated bytesToUnprefixedHex for performance: used as Set keys for peer tracking.
        this._confirmedPeers.add(bytesToUnprefixedHex(peer.id))
      }
      this._discoveryMetrics?.recordBootstrapOk()
    } catch (error: any) {
      const msg = error instanceof Error ? error.message : String(error)
      this._discoveryMetrics?.recordBootstrapFail(msg)
      this.events.emit('error', error)
      return
    }
    if (!this.id) return
    if (this._shouldFindNeighbours && this._discoveryMode === 'active') {
      // Rotate random target IDs after the initial self-ID lookup so k-buckets fill across the full key space
      this._server.findneighbours(peer, this.id)
      setTimeout(() => {
        if (this._shouldFindNeighbours && this._discoveryMode === 'active') {
          this._server.findneighbours(peer, randomBytes(64))
        }
      }, 1500)
    }
  }

  /**
   * Ping `peer`, answer its ENR request, and return the neighbours it sends back.
   * Mainnet bootnodes reply with a peer list only after the ENR exchange.
   */
  async lookupNeighbours(peer: PeerInfo, waitMs = 2000): Promise<PeerInfo[]> {
    const bonded = await this.addPeer(peer)
    const found: PeerInfo[] = []
    const onPeers = (peers: PeerInfo[]) => {
      found.push(...peers)
    }
    this._server.events.on('peers', onPeers)
    try {
      if (this.id !== undefined) {
        // First query prompts the bootnode to ping us and request our ENR.
        this._server.findneighbours(bonded, this.id)
        await new Promise((resolve) => setTimeout(resolve, 1000))
        this._server.findneighbours(bonded, this.id)
      }
      await new Promise((resolve) => setTimeout(resolve, waitMs))
    } finally {
      this._server.events.off('peers', onPeers)
    }
    return found
  }

  async addPeer(obj: PeerInfo): Promise<PeerInfo> {
    if (!routableDiscoveryAddress(obj.address)) {
      throw EthereumJSErrorWithoutCode(
        `Skipped remote ${obj.address ?? 'unspecified'}:${String(obj.udpPort ?? '?')}: not a routable discovery address`,
      )
    }
    if (this._banlist.has(obj)) {
      const label = remoteDiscoveryLabel(obj)
      this._discoveryMetrics?.recordDptBanSkip(label)
      throw EthereumJSErrorWithoutCode(
        `Skipped remote ${label}: on our discovery ban list (not this node)`,
      )
    }
    if (this.DEBUG) {
      this._debug(`attempt adding peer ${obj.address}:${obj.udpPort}`)
    }

    // check k-bucket first
    const peer = this._kbucket.get(obj)
    if (peer !== null) return peer
    const objIdHex = obj.id instanceof Uint8Array ? bytesToUnprefixedHex(obj.id) : undefined
    if (objIdHex !== undefined) {
      const recent = this._recentlyProbed.get(objIdHex)
      if (recent !== undefined) return recent
      if (
        this._common !== undefined &&
        obj.chainDirectory !== true &&
        obj.ethForkId === undefined
      ) {
        this._pendingEnrPeers.set(objIdHex, true)
      }
    }

    // check that peer is alive
    try {
      const peer = (await this._server.ping(obj)) as PeerInfo
      if (obj.chainDirectory === true) peer.chainDirectory = true
      if (obj.ethForkId !== undefined) peer.ethForkId = obj.ethForkId
      if (
        peer.id !== undefined &&
        this._common !== undefined &&
        obj.chainDirectory !== true &&
        obj.ethForkId === undefined
      ) {
        this._pendingEnrPeers.set(bytesToUnprefixedHex(peer.id), true)
      }
      this._kbucket.add(peer)
      const chainVerified =
        this._common === undefined ||
        obj.chainDirectory === true ||
        (obj.ethForkId !== undefined &&
          this._common.hardforkForForkHash(obj.ethForkId.forkHash) !== null)
      if (peer.id !== undefined && chainVerified) {
        if (this._common !== undefined) {
          this.confirmPeer(bytesToUnprefixedHex(peer.id))
        }
        const forkHash =
          peer.ethForkId?.forkHash ??
          (this._common !== undefined ? this._common.forkHash() : undefined)
        this._nodeStore.put({
          id: bytesToUnprefixedHex(peer.id),
          address: peer.address!,
          udpPort: peer.udpPort!,
          tcpPort: peer.tcpPort,
          lastPong: Date.now(),
          failCount: 0,
          ...(forkHash !== undefined ? { forkHash } : {}),
        })
      }
      // When a Common instance is set, verify the neighbour's EIP-868 eth forkHash via ENRRequest
      // before emitting peer:new to RLPx so alien chains never touch TCP. If we are behind NAT
      // and the remote drops ENRRequest (missing reverse ping bond), fall back to TCP dial after 600ms
      // if the peer was not banned by a mismatched ENRResponse.
      if (
        this._common !== undefined &&
        obj.chainDirectory !== true &&
        obj.ethForkId === undefined
      ) {
        this._server.requestEnr(peer)
        if (peer.id !== undefined && typeof peer.tcpPort === 'number' && peer.tcpPort > 0) {
          const idHex = bytesToUnprefixedHex(peer.id)
          const timer = setTimeout(() => {
            if (this._discoveryMode !== 'active' || this._banlist.has(peer)) return
            if (this._confirmedPeers.has(idHex)) return
            this.events.emit('peer:new', peer)
          }, 1_200)
          timer.unref?.()
        }
      } else {
        this.events.emit('peer:new', peer)
      }
      return peer
    } catch (err: any) {
      this._recordFail(obj)
      const cause = err instanceof Error ? err.message : String(err)
      this._banRemote(obj, 300000, `ping failed: ${cause}`)
      throw EthereumJSErrorWithoutCode(
        `Banned remote ${remoteDiscoveryLabel(obj)} for 5 min after discovery ping failed (${cause})`,
      )
    }
  }

  updatePeerEndpoint(id: Uint8Array, endpoint: PeerInfo): void {
    const peer = this._kbucket.get(id)
    if (peer === null) return
    const updated = { ...peer, ...endpoint, id }
    this._kbucket.remove(id)
    this._kbucket.add(updated)
    this.noteVerifiedNode(updated)
  }

  /** Persist a forkHash-verified node to the node store even when its k-bucket is full. */
  noteVerifiedNode(peer: PeerInfo): void {
    if (peer.id === undefined || peer.address === undefined || typeof peer.udpPort !== 'number') {
      return
    }
    const forkHash =
      peer.ethForkId?.forkHash ?? (this._common !== undefined ? this._common.forkHash() : undefined)
    this._nodeStore.put({
      id: bytesToUnprefixedHex(peer.id),
      address: peer.address,
      udpPort: peer.udpPort,
      tcpPort: peer.tcpPort,
      lastPong: Date.now(),
      failCount: 0,
      ...(forkHash !== undefined ? { forkHash } : {}),
    })
  }

  isPendingEnrPeer(id: string): boolean {
    return this._pendingEnrPeers.has(id)
  }

  clearPendingEnrPeer(id: string): void {
    this._pendingEnrPeers.delete(id)
  }

  _recordFail(obj: PeerInfo): void {
    if (obj.id === undefined) return
    const id = bytesToUnprefixedHex(obj.id)
    const prev = this._nodeStore.get(id)
    if (prev === undefined) return
    const failCount = prev.failCount + 1
    if (failCount >= 3) {
      this._nodeStore.remove(id)
      return
    }
    this._nodeStore.put({
      id,
      address: obj.address ?? prev.address,
      udpPort: obj.udpPort ?? prev.udpPort,
      tcpPort: obj.tcpPort ?? prev.tcpPort,
      lastPong: prev.lastPong,
      failCount,
      ...(prev.forkHash !== undefined ? { forkHash: prev.forkHash } : {}),
    })
  }

  async _revalidateOnePeer(): Promise<void> {
    const peers = this.getPeers()
    if (peers.length === 0) return
    const stored = this._nodeStore
      .list()
      .filter((n) => peers.some((p) => p.id && bytesToUnprefixedHex(p.id) === n.id))
      .sort((a, b) => (a.lastPong ?? 0) - (b.lastPong ?? 0))
    const target = stored[0]
    if (!target) return
    const peer = peers.find((p) => p.id && bytesToUnprefixedHex(p.id) === target.id)
    if (!peer) return
    try {
      await this._server.ping(peer)
      this._nodeStore.put({ ...target, lastPong: Date.now(), failCount: 0 })
    } catch {
      this._recordFail(peer)
      this.removePeer(peer)
    }
  }

  /**
   * Add peer to a confirmed list of peers (peers meeting some
   * level of quality, e.g. being on the same network) to allow
   * for a more selective findNeighbours request and sending
   * (with activated `onlyConfirmed` setting)
   *
   * @param id Unprefixed hex id
   */
  confirmPeer(id: string) {
    if (this._confirmedPeers.size < 5000) {
      this._confirmedPeers.add(id)
    }
  }

  isConfirmedPeer(id: string): boolean {
    return this._confirmedPeers.has(id)
  }

  get shouldFindNeighbours(): boolean {
    return this._shouldFindNeighbours
  }

  getPeer(obj: string | Uint8Array | PeerInfo) {
    return this._kbucket.get(obj)
  }

  getPeers() {
    return this._kbucket.getAll()
  }

  numPeers() {
    return this._kbucket.getAll().length
  }

  getClosestPeers(id: Uint8Array) {
    let peers = this._kbucket.closest(id)
    if (this._onlyConfirmed && this._confirmedPeers.size > 0) {
      // Using deprecated bytesToUnprefixedHex for performance: used as Set keys for peer filtering.
      peers = peers.filter((peer) =>
        this._confirmedPeers.has(bytesToUnprefixedHex(peer.id as Uint8Array)) ? true : false,
      )
    }
    return peers
  }

  removePeer(obj: string | PeerInfo | Uint8Array) {
    const peer = this._kbucket.get(obj)
    if (peer?.id !== undefined) {
      // Using deprecated bytesToUnprefixedHex for performance: used as Set keys for peer tracking.
      this._confirmedPeers.delete(bytesToUnprefixedHex(peer.id as Uint8Array))
    }
    this._kbucket.remove(obj)
  }

  banPeer(obj: string | PeerInfo | Uint8Array, maxAge?: number) {
    this._banRemote(obj, maxAge, 'explicit ban')
    const idHex =
      typeof obj === 'string'
        ? obj
        : obj instanceof Uint8Array
          ? bytesToUnprefixedHex(obj)
          : obj.id instanceof Uint8Array
            ? bytesToUnprefixedHex(obj.id)
            : typeof obj.id === 'string'
              ? obj.id
              : undefined
    if (idHex !== undefined) {
      this._confirmedPeers.delete(idHex)
      this._nodeStore.remove(idHex)
    }
    this._kbucket.remove(obj)
  }

  _banRemote(obj: string | PeerInfo | Uint8Array, maxAge: number | undefined, cause: string): void {
    this._banlist.add(obj, maxAge)
    if (typeof obj !== 'string' && !(obj instanceof Uint8Array)) {
      this._discoveryMetrics?.recordDptBan(remoteDiscoveryLabel(obj), cause)
    }
  }

  /** Refresh discv4 `from` endpoint from the bound UDP socket and TCP listen port. */
  syncEndpointFromSocket(tcpListenPort: number): PeerInfo {
    const ep = this._server.syncEndpointFromSocket(tcpListenPort)
    this._server.noteAdvertisedEndpoint({
      address: ep.address ?? '0.0.0.0',
      udpPort: ep.udpPort ?? 0,
      tcpPort: ep.tcpPort ?? tcpListenPort,
    })
    return ep
  }

  setNatPin(ip: string, udpPort?: number): void {
    this._server.setNatPin(ip, udpPort)
  }

  externalEndpointSnapshot(): ExternalEndpointSnapshot {
    return this._server.externalEndpointTracker().snapshot()
  }

  async getDnsPeers(): Promise<PeerInfo[]> {
    return this._dns.getPeers(this._dnsRefreshQuantity, this._dnsNetworks)
  }

  async refresh(): Promise<void> {
    if (this._discoveryMode === 'off') {
      return
    }
    if (this._discoveryMode === 'quiet') {
      if (this._revalidatePeers) {
        this._revalidateCounter = (this._revalidateCounter + 1) % 10
        if (this._revalidateCounter === 0) {
          await this._revalidateOnePeer().catch(() => {})
        }
      }
      return
    }

    if (this._revalidatePeers) {
      this._revalidateCounter = (this._revalidateCounter + 1) % 10
      if (this._revalidateCounter === 0) {
        await this._revalidateOnePeer().catch(() => {})
      }
    }

    if (this._shouldFindNeighbours) {
      // Rotating selection counter going in loop from 0..9
      this._refreshIntervalSelectionCounter = (this._refreshIntervalSelectionCounter + 1) % 10

      const peers = this.getPeers()
      if (this.DEBUG) {
        this._debug(
          `call .refresh() (selector ${this._refreshIntervalSelectionCounter}) (${peers.length} peers in table)`,
        )
      }

      const fastConfirmedCrawl =
        this._onlyConfirmed && this._confirmedPeers.size > 0 && this._confirmedPeers.size < 32
      const selectorMod = fastConfirmedCrawl ? 3 : 10
      const activeSlot = this._refreshIntervalSelectionCounter % selectorMod

      for (const peer of peers) {
        // Randomly distributed selector based on peer ID
        // to decide on subdivided execution
        const selector = bytesToInt((peer.id as Uint8Array).subarray(0, 1)) % selectorMod
        let confirmed = true
        if (this._onlyConfirmed && this._confirmedPeers.size > 0) {
          // Using deprecated bytesToUnprefixedHex for performance: used as Set keys for peer filtering.
          const id = bytesToUnprefixedHex(peer.id as Uint8Array)
          if (!this._confirmedPeers.has(id)) {
            confirmed = false
          }
        }
        if (confirmed && selector === activeSlot) {
          this._server.findneighbours(peer, randomBytes(64))
        }
      }
    }

    if (this._shouldGetDnsPeers) {
      let dnsPeers: PeerInfo[] = []
      this._discoveryMetrics?.recordDnsAttempt()
      try {
        dnsPeers = await this.getDnsPeers()
        this._discoveryMetrics?.recordDnsPeersAdded(dnsPeers.length)
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err)
        this._discoveryMetrics?.recordDnsError(msg)
        if (this.DEBUG) {
          this._debug(`DNS peer lookup failed: ${msg}`)
        }
      }

      if (this.DEBUG) {
        this._debug(
          `.refresh() Adding ${dnsPeers.length} from DNS tree, (${
            this.getPeers().length
          } current peers in table)`,
        )
      }

      this._feedDnsDirectoryPeers(dnsPeers)
    }

    if (this._shouldFindNeighbours && this._storedBootstrapNodes.length > 0) {
      const batch = this._storedBootstrapNodes.splice(0, 16)
      let bonded = 0
      const needSeeds =
        this._common !== undefined
          ? this._confirmedPeers.size < 64
          : this._kbucket.getAll().length < 64
      for (const peer of batch) {
        if (this._banlist.has(peer)) continue
        if (isTcpReadyDirectoryPeer(peer)) {
          this.events.emit('peer:new', peer)
        }
        if (needSeeds && bonded < 4 && typeof peer.udpPort === 'number' && peer.udpPort > 0) {
          bonded++
          void this.bootstrap(peer).catch(() => {})
        }
      }
    }
  }

  /** Verified EIP-1459 peers dial on TCP directly; also bond up to 4 seeds per refresh into DPT when neighbour discovery is on. */
  _feedDnsDirectoryPeers(dnsPeers: PeerInfo[]): void {
    let emitted = 0
    let bondedSeeds = 0
    for (const raw of dnsPeers) {
      if (emitted >= MAX_DNS_PEER_NEW_PER_REFRESH) break
      const peer = markChainDirectoryPeer({ ...raw })
      if (!isTcpReadyDirectoryPeer(peer)) continue
      if (!peerMatchesChainFork(peer, this._common)) {
        this._discoveryMetrics?.recordDnsForkRejected()
        continue
      }
      emitted++
      this.events.emit('peer:new', peer)
      const needSeeds =
        this._common !== undefined
          ? this._confirmedPeers.size < 64
          : this._kbucket.getAll().length < 64
      if (
        this._shouldFindNeighbours &&
        bondedSeeds < 4 &&
        typeof peer.udpPort === 'number' &&
        peer.udpPort > 0 &&
        needSeeds
      ) {
        bondedSeeds++
        void this.bootstrap(peer).catch(() => {})
      }
    }
  }

  /** Active fork identity when DPT was initialized with a {@link Common} instance. */
  getForkContext(): ForkContextSnapshot | undefined {
    if (this._common === undefined) return undefined
    return {
      hardfork: this._common.hardfork(),
      forkHash: this._common.forkHash(),
      nextFork: this._common.nextHardforkBlockOrTimestamp(),
    }
  }

  /**
   * Advance DPT's isolated {@link Common} copy across a hardfork transition so
   * EIP-868 ENR `eth` advertisement and forkHash filtering stay current.
   */
  updateForkContext(update: ForkContextUpdate): ForkContextSnapshot | undefined {
    if (this._common === undefined) return undefined
    if (update.hardfork !== undefined) {
      this._common.setHardfork(update.hardfork)
    } else if (update.blockNumber !== undefined || update.timestamp !== undefined) {
      this._common.setHardforkBy({
        blockNumber: update.blockNumber,
        timestamp: update.timestamp,
      })
    }
    const ctx = this.getForkContext()
    this._server.noteAdvertisedEndpoint(this._server.advertisedEndpointFields())
    return ctx
  }
}
