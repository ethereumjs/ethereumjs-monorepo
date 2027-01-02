import {
  EthereumJSErrorWithoutCode,
  bytesToHex,
  bytesToUnprefixedHex,
  randomBytes,
} from '@ethereumjs/util'
import debugDefault from 'debug'
import * as dgram from 'dgram'
import { EventEmitter } from 'eventemitter3'
import { LRUCache } from 'lru-cache'

import { ethForkIdFromDiscv4Record, ethyCapableFromDiscv4Record } from '../dns/enrPeerFields.ts'
import { isLoopbackNormalized } from '../rlpx/subnet.ts'
import { createDeferred, devp2pDebug, formatLogId, pickAdvertisedIPv4, pk2id } from '../util.ts'

import { discv4ENRList, tcpPortFromDiscv4Enr, verifyDiscv4EnrRecord } from './discv4Enr.ts'
import { ExternalEndpointTracker } from './externalEndpoint.ts'
import { decode, encode } from './message.ts'
import { discv4ExpirationValid } from './packetExpiry.ts'

import type { Common } from '@ethereumjs/common'
import type { Debugger } from 'debug'
import type { Socket as DgramSocket, RemoteInfo } from 'dgram'
import type { DPTServerOptions, PeerInfo, ServerEvent } from '../types.ts'
import type { DPT } from './dpt.ts'

const DEBUG_BASE_NAME = 'dpt:server'
const verbose = debugDefault('verbose').enabled

const VERSION = 0x04

export class Server {
  public events: EventEmitter<ServerEvent>
  protected _dpt: DPT
  protected _privateKey: Uint8Array
  protected _timeout: number
  protected _endpoint: PeerInfo
  protected _requests: Map<string, any>
  protected _requestsCache: LRUCache<string, Promise<any>>
  protected _udpBonds: LRUCache<string, boolean>
  protected _outboundEnrRequestHashes: LRUCache<string, boolean>
  protected _socket: DgramSocket | null
  private _debug: Debugger

  protected _common?: Common
  protected _discoveryMetrics: import('../discovery/metrics.ts').DiscoveryMetrics | undefined
  protected _ethyDiscoveryTag: boolean
  protected readonly _externalTracker = new ExternalEndpointTracker()
  protected _enrSeq = 1n
  protected _advertisedForkHash?: string
  protected _ipv6Endpoint?: { address: string; udpPort?: number; tcpPort?: number }

  private DEBUG: boolean

  constructor(dpt: DPT, privateKey: Uint8Array, options: DPTServerOptions) {
    this.events = new EventEmitter<ServerEvent>()
    this._dpt = dpt
    this._privateKey = privateKey

    this._timeout = options.timeout ?? 4000 // 4 * 1000
    this._endpoint = options.endpoint ?? { address: '0.0.0.0', udpPort: null, tcpPort: null }
    this._requests = new Map()
    this._requestsCache = new LRUCache({ max: 1000, ttl: 1000 }) // 1 sec * 1000
    this._udpBonds = new LRUCache({ max: 4096, ttl: 12 * 60 * 60 * 1000 })
    this._outboundEnrRequestHashes = new LRUCache({ max: 4096, ttl: 60_000 })

    const createSocket = options.createSocket ?? dgram.createSocket.bind(null, { type: 'udp4' })
    this._socket = createSocket()
    this._debug = devp2pDebug.extend(DEBUG_BASE_NAME)
    if (this._socket) {
      this._socket.once('listening', () => this.events.emit('listening'))
      this._socket.once('close', () => this.events.emit('close'))
      this._socket.on('error', (err) => this.events.emit('error', err))
      this._socket.on('message', (msg: Uint8Array, rinfo: RemoteInfo) => {
        try {
          this._handler(msg, rinfo)
        } catch (err: any) {
          this.events.emit('error', err)
        }
      })
    }

    this._common = options.common
    this._advertisedForkHash = options.common?.forkHash()
    this._discoveryMetrics = options.discoveryMetrics
    this._ethyDiscoveryTag = options.ethyDiscoveryTag === true

    this.DEBUG = globalThis.process?.env?.DEBUG?.includes('ethjs') ?? false
  }

  setEthyDiscoveryTag(enabled: boolean): void {
    this._ethyDiscoveryTag = enabled
  }

  externalEndpointTracker(): ExternalEndpointTracker {
    return this._externalTracker
  }

  advertisedEndpointFields(): { address: string; udpPort: number; tcpPort: number } {
    const udpPort = this._endpoint.udpPort ?? 0
    return {
      address: this._advertisedIpv4(),
      udpPort,
      tcpPort: this._endpoint.tcpPort ?? udpPort,
    }
  }

  setNatPin(ip: string, udpPort?: number): void {
    this._externalTracker.pin(ip, udpPort)
    this._noteAdvertisedEndpointChange()
  }

  noteAdvertisedEndpoint(
    next: { address: string; udpPort: number; tcpPort: number },
    opts?: { ipv6Endpoint?: { address: string; udpPort?: number; tcpPort?: number } },
  ): void {
    const forkHash = this._common?.forkHash()
    const prevV6 = this._ipv6Endpoint
    const nextV6 = opts?.ipv6Endpoint
    const v6Changed =
      nextV6 !== undefined &&
      (prevV6?.address !== nextV6.address ||
        (prevV6?.udpPort ?? this._endpoint.udpPort ?? 0) !== (nextV6.udpPort ?? next.udpPort) ||
        (prevV6?.tcpPort ?? this._endpoint.tcpPort ?? 0) !== (nextV6.tcpPort ?? next.tcpPort))
    const changed =
      this._endpoint.address !== next.address ||
      (this._endpoint.udpPort ?? 0) !== next.udpPort ||
      (this._endpoint.tcpPort ?? 0) !== next.tcpPort ||
      this._advertisedForkHash !== forkHash ||
      v6Changed
    if (nextV6 !== undefined) {
      this._ipv6Endpoint = nextV6
    }
    this._endpoint = {
      ...this._endpoint,
      address: next.address,
      udpPort: next.udpPort,
      tcpPort: next.tcpPort,
    }
    this._advertisedForkHash = forkHash
    if (changed) this._enrSeq += 1n
  }

  private _advertisedIpv4(): string {
    const confirmed = this._externalTracker.snapshot().address
    if (confirmed !== undefined && confirmed.length > 0) return confirmed
    const ep = this._endpoint.address
    if (ep !== undefined && ep !== '0.0.0.0' && ep !== '') return ep
    return pickAdvertisedIPv4()
  }

  private _noteAdvertisedEndpointChange(): void {
    const snap = this._externalTracker.snapshot()
    const udp = snap.udpPort ?? this._endpoint.udpPort ?? 0
    const tcp = this._endpoint.tcpPort ?? udp
    const address = this._advertisedIpv4()
    const before = this._enrSeq
    this.noteAdvertisedEndpoint({ address, udpPort: udp, tcpPort: tcp })
    if (this._enrSeq !== before || snap.address !== undefined) {
      this.events.emit('endpoint:updated', this._externalTracker.snapshot())
    }
  }

  syncEndpointFromSocket(tcpListenPort: number): PeerInfo {
    let bound: ReturnType<DgramSocket['address']> | undefined
    try {
      bound = this._socket?.address()
    } catch {
      // socket not bound in synthetic tests
    }
    let udpPort = this._endpoint.udpPort ?? 0
    let address = this._endpoint.address ?? '0.0.0.0'
    if (bound !== undefined && typeof bound === 'object') {
      udpPort = bound.port
      if (address === '0.0.0.0' || address === '') {
        address =
          bound.address !== '0.0.0.0' && bound.address.length > 0
            ? bound.address
            : pickAdvertisedIPv4()
      }
    }
    const tcpPort = tcpListenPort > 0 ? tcpListenPort : udpPort
    this._endpoint = { address, udpPort, tcpPort }
    return this._endpoint
  }

  bind(...args: any[]) {
    this._isAliveCheck()
    if (this.DEBUG) {
      this._debug('call .bind')
    }

    if (this._socket) this._socket.bind(...args)
  }

  destroy(...args: any[]) {
    this._isAliveCheck()
    if (this.DEBUG) {
      this._debug('call .destroy')
    }

    if (this._socket) {
      this._socket.close(...args)
      this._socket = null
    }
  }

  async ping(peer: PeerInfo): Promise<any> {
    this._isAliveCheck()

    const rcKey = `${peer.address}:${peer.udpPort}`
    const promise = this._requestsCache.get(rcKey)
    if (promise !== undefined) return promise

    const hash = this._send(peer, 'ping', {
      version: VERSION,
      from: this._endpoint,
      to: peer,
    })

    const deferred = createDeferred()
    // Using deprecated bytesToUnprefixedHex for performance: used as Map keys for request tracking.
    const rKey = bytesToUnprefixedHex(hash)
    this._requests.set(rKey, {
      peer,
      deferred,
      timeoutId: setTimeout(() => {
        if (this._requests.get(rKey) !== undefined) {
          if (this.DEBUG) {
            this._debug(
              `ping timeout: ${peer.address}:${peer.udpPort} ${
                peer.id ? formatLogId(bytesToHex(peer.id), verbose) : '-'
              }`,
            )
          }
          this._requests.delete(rKey)
          deferred.reject(
            EthereumJSErrorWithoutCode(`Timeout error: ping ${peer.address}:${peer.udpPort}`),
          )
        } else {
          return deferred.promise
        }
      }, this._timeout),
    })
    this._requestsCache.set(rcKey, deferred.promise)
    return deferred.promise
  }

  findneighbours(peer: PeerInfo, id: Uint8Array) {
    this._isAliveCheck()
    this._send(peer, 'findneighbours', { id })
  }

  requestEnr(peer: PeerInfo) {
    this._isAliveCheck()
    const hash = this._send(peer, 'enrRequest', {})
    const rKey = bytesToUnprefixedHex(hash)
    this._outboundEnrRequestHashes.set(rKey, true)
  }

  _isAliveCheck() {
    if (this._socket === null) throw EthereumJSErrorWithoutCode('Server already destroyed')
  }

  private _bondKey(peerId: Uint8Array, address: string): string {
    return `${bytesToUnprefixedHex(peerId)}|${address}`
  }

  private _hasUdpBond(peerId: Uint8Array, address: string): boolean {
    if (isLoopbackNormalized(address)) return true
    return this._udpBonds.get(this._bondKey(peerId, address)) === true
  }

  private _noteUdpBond(peerId: Uint8Array, address: string): void {
    this._udpBonds.set(this._bondKey(peerId, address), true)
  }

  _send(peer: PeerInfo, typename: string, data: any) {
    if (this.DEBUG) {
      this.debug(
        typename,
        `send ${typename} to ${peer.address}:${peer.udpPort} (peerId: ${
          peer.id ? formatLogId(bytesToHex(peer.id), verbose) : '-'
        })`,
      )
    }

    const msg = encode(typename, data, this._privateKey, this._common)

    if (this._socket && typeof peer.udpPort === 'number')
      this._socket.send(msg, 0, msg.length, peer.udpPort, peer.address)
    return msg.subarray(0, 32) // message id
  }

  _handler(msg: Uint8Array, rinfo: RemoteInfo) {
    const info = decode(msg, this._common) // Dgram serializes everything to `Uint8Array`
    const peerId = pk2id(info.publicKey)
    if (this.DEBUG) {
      this.debug(
        info.typename.toString(),
        `received ${info.typename} from ${rinfo.address}:${rinfo.port} (peerId: ${formatLogId(
          bytesToHex(peerId),
          verbose,
        )})`,
      )
    }

    const peer = this._dpt.getPeer(peerId)
    if (
      peer === null &&
      info.typename === 'ping' &&
      info.data.from.udpPort !== null &&
      this._common === undefined
    ) {
      setTimeout(() => this.events.emit('peers', [info.data.from]), 100)
    }

    if (
      (info.typename === 'findneighbours' ||
        info.typename === 'neighbours' ||
        info.typename === 'enrRequest' ||
        info.typename === 'ping' ||
        info.typename === 'pong') &&
      info.data.timestamp !== undefined &&
      !discv4ExpirationValid(info.data.timestamp)
    ) {
      return
    }

    switch (info.typename) {
      case 'ping': {
        const remote: PeerInfo = {
          id: peerId,
          udpPort: rinfo.port,
          address: rinfo.address,
        }
        this._send(remote, 'pong', {
          to: {
            address: rinfo.address,
            udpPort: rinfo.port,
            tcpPort: info.data.from.tcpPort,
          },
          hash: msg.subarray(0, 32),
        })
        // When a remote node pings us (completing its reverse-ping bond):
        // - With a chain Common set, do NOT confirm before EIP-868 forkHash verification:
        //   retry ENRRequest after our pong lands (many clients drop ENRRequest sent before
        //   the reverse-ping bond completes), or query findneighbours if already chain-confirmed.
        //   Retry even when the remote is not in our k-bucket (full bucket or ping-before-pong race)
        //   as long as we are actively awaiting its ENRResponse.
        // - Without Common, confirm and query findneighbours as before.
        const idHex = bytesToUnprefixedHex(peerId)
        if (this._dpt.id !== undefined) {
          if (this._common !== undefined) {
            if (peer !== null && this._dpt.isConfirmedPeer(idHex)) {
              const timer = setTimeout(() => {
                try {
                  if (this._dpt.shouldFindNeighbours) {
                    this.findneighbours(remote, randomBytes(64))
                  }
                } catch {
                  // ignore if destroyed
                }
              }, 250)
              timer.unref?.()
            } else if (
              !this._dpt.isConfirmedPeer(idHex) &&
              (peer !== null || this._dpt.isPendingEnrPeer(idHex))
            ) {
              const timer = setTimeout(() => {
                try {
                  this.requestEnr(remote)
                } catch {
                  // ignore if destroyed
                }
              }, 200)
              timer.unref?.()
            }
          } else if (peer !== null) {
            this._dpt.confirmPeer(idHex)
            const timer = setTimeout(() => {
              try {
                this.findneighbours(remote, this._dpt.id!)
              } catch {
                // ignore if destroyed
              }
            }, 250)
            timer.unref?.()
          }
        }
        break
      }

      case 'pong': {
        // Using deprecated bytesToUnprefixedHex for performance: used as Map keys for request lookups.
        const rKey = bytesToUnprefixedHex(info.data.hash)
        const request = this._requests.get(rKey)
        // Endpoint proof: only a Pong from the pinged IP answers the Ping and bonds that IP.
        if (request !== undefined && request.peer.address === rinfo.address) {
          this._requests.delete(rKey)
          this._noteUdpBond(peerId, rinfo.address)
          const to = info.data.to as PeerInfo | undefined
          if (to?.address !== undefined) {
            const changed = this._externalTracker.observe({
              remoteIp: rinfo.address,
              observedAddress: to.address,
              observedUdpPort: to.udpPort ?? 0,
              nowMs: Date.now(),
            })
            if (changed) this._noteAdvertisedEndpointChange()
          }
          request.deferred.resolve({
            id: peerId,
            address: request.peer.address,
            udpPort: request.peer.udpPort,
            tcpPort: request.peer.tcpPort,
          })
        }
        break
      }
      case 'findneighbours': {
        if (!this._hasUdpBond(peerId, rinfo.address)) break
        const remote: PeerInfo = {
          id: peerId,
          udpPort: rinfo.port,
          address: rinfo.address,
        }
        this._send(remote, 'neighbours', {
          peers: this._dpt.getClosestPeers(info.data.id),
        })
        break
      }

      case 'neighbours': {
        this.events.emit(
          'peers',
          info.data.peers.map((peer: any) => ({ ...peer.endpoint, id: peer.id })),
        )
        break
      }

      case 'enrRequest': {
        if (!this._hasUdpBond(peerId, rinfo.address)) break
        const remote: PeerInfo = {
          id: peerId,
          udpPort: rinfo.port,
          address: rinfo.address,
        }
        const bound = this._socket?.address()
        const udpPort = typeof bound === 'object' ? bound.port : (this._endpoint.udpPort ?? 0)
        const address = this._advertisedIpv4()
        const tcpPort = this._endpoint.tcpPort ?? udpPort
        this._send(remote, 'enrResponse', {
          requestHash: msg.subarray(0, 32),
          record: discv4ENRList(
            this._privateKey,
            {
              address,
              udpPort,
              tcpPort,
            },
            {
              includeEthyTag: this._ethyDiscoveryTag,
              common: this._common,
              seq: this._enrSeq,
              ipv6Endpoint: this._ipv6Endpoint,
            },
          ),
        })
        break
      }

      case 'enrResponse': {
        const reqHash = info.data.requestHash as Uint8Array | undefined
        if (
          reqHash === undefined ||
          this._outboundEnrRequestHashes.get(bytesToUnprefixedHex(reqHash)) !== true
        ) {
          break
        }
        this._outboundEnrRequestHashes.delete(bytesToUnprefixedHex(reqHash))
        const idHex = bytesToUnprefixedHex(peerId)
        this._dpt.clearPendingEnrPeer(idHex)
        const record = info.data.record as Uint8Array[]
        if (!verifyDiscv4EnrRecord(record, peerId, this._common)) break
        const ethForkId = ethForkIdFromDiscv4Record(record)
        if (this._common !== undefined) {
          if (
            ethForkId === undefined ||
            this._common.hardforkForForkHash(ethForkId.forkHash) === null
          ) {
            this._dpt.banPeer(peerId, 300000)
            break
          }
          this._dpt.confirmPeer(idHex)
        }
        const tcp = tcpPortFromDiscv4Enr(record)
        const ethyCapable = ethyCapableFromDiscv4Record(record)
        if (tcp !== undefined) {
          const verifiedPeer: PeerInfo = {
            id: peerId,
            address: rinfo.address,
            udpPort: rinfo.port,
            tcpPort: tcp,
            ethForkId,
            ...(ethyCapable ? { ethyCapable: true } : {}),
          }
          this._dpt.updatePeerEndpoint(peerId, verifiedPeer)
          this._dpt.noteVerifiedNode(verifiedPeer)
          if (this._common !== undefined) {
            this._dpt.events.emit('peer:new', verifiedPeer)
            if (this._dpt.shouldFindNeighbours && this._dpt.id !== undefined) {
              const timer = setTimeout(() => {
                try {
                  this.findneighbours(verifiedPeer, randomBytes(64))
                } catch {
                  // ignore if destroyed
                }
              }, 200)
              timer.unref?.()
            }
          }
        }
        break
      }
    }
  }

  /**
   * Debug message both on the generic as well as the
   * per-message debug logger
   * @param messageName Lower capital message name (e.g. `findneighbours`)
   * @param msg Message text to debug
   */
  private debug(messageName: string, msg: string) {
    this._debug.extend(messageName)(msg)
  }
}
