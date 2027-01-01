import { RLP } from '@ethereumjs/rlp'
import {
  EthereumJSErrorWithoutCode,
  bytesToHex,
  bytesToInt,
  bytesToUtf8,
  concatBytes,
  equalsBytes,
  hexToBytes,
  intToBytes,
  intToUnpaddedBytes,
  utf8ToBytes,
} from '@ethereumjs/util'
import debugDefault from 'debug'
import { EventEmitter } from 'eventemitter3'
import * as snappy from 'snappyjs'

import { MAX_ETHY_MESSAGE_BYTES } from '../protocol/ethy/codec.ts'
import { DISCONNECT_REASON, DisconnectReasonNames } from '../types.ts'
import { devp2pDebug, formatLogData } from '../util.ts'

import { ECIES } from './ecies.ts'
import {
  MAX_RLPX_COMPRESSED_FRAME_BYTES,
  MAX_RLPX_CONTROL_UNCOMPRESSED_BYTES,
  MAX_RLPX_SUBPROTOCOL_UNCOMPRESSED_BYTES,
  readSnappyUncompressedLength,
} from './snappyBounds.ts'
import { SocketByteQueue } from './socketByteQueue.ts'
import { subprotocolErrorDropsPeer } from './subprotocolError.ts'

import type { Common } from '@ethereumjs/common'
import type { Debugger } from 'debug'
import type { Socket } from 'net'
import type { Protocol } from '../protocol/protocol.ts'
import type { Capabilities, PeerOptions } from '../types.ts'

const DEBUG_BASE_NAME = 'rlpx:peer'

const verbose = debugDefault('verbose').enabled

const BASE_PROTOCOL_VERSION = 5
const BASE_PROTOCOL_LENGTH = 16
const MAX_INBOUND_SOCKET_QUEUE_BYTES = 24 * 1024 * 1024
const MAX_HELLO_CAPABILITIES = 64

const PING_INTERVAL = 15000 // 15 sec * 1000
const MAX_HELLO_CLIENT_ID_CHARS = 256

/** Strip ASCII control / ESC from untrusted HELLO clientId strings. */
export function sanitizeHelloClientId(raw: string): string {
  let out = ''
  for (let i = 0; i < raw.length && out.length < MAX_HELLO_CLIENT_ID_CHARS; i++) {
    const code = raw.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) continue
    out += raw[i]
  }
  return out
}

export type PREFIXES = (typeof PREFIXES)[keyof typeof PREFIXES]

export const PREFIXES = {
  HELLO: 0x00,
  DISCONNECT: 0x01,
  PING: 0x02,
  PONG: 0x03,
} as const

// Reverse mapping: numeric value -> key name
export const PrefixesNames: { [key in PREFIXES]: string } = Object.entries(PREFIXES).reduce(
  (acc, [key, value]) => {
    acc[value as PREFIXES] = key
    return acc
  },
  {} as { [key in PREFIXES]: string },
)

type HelloMsg = {
  0: Uint8Array
  1: Uint8Array
  2: Uint8Array[][]
  3: Uint8Array
  4: Uint8Array
  length: 5
}

interface ProtocolDescriptor {
  protocol: Protocol
  offset: number
  length?: number
}

interface HelloWireCapability {
  name: string
  version: number
}

interface Hello {
  protocolVersion: number
  clientId: string
  capabilities: HelloWireCapability[]
  port: number
  id: Uint8Array
}

/** One RLPx TCP session: ECIES transport, HELLO capability negotiation, and sub-protocol multiplexing. */
export class Peer {
  public events: EventEmitter
  public readonly clientId: Uint8Array
  protected _capabilities?: Capabilities[]
  public common: Common
  protected _port: number
  public readonly id: Uint8Array
  public readonly inbound: boolean
  protected _remoteClientIdFilter?: string[]
  protected _remoteId: Uint8Array
  protected _EIP8: Uint8Array | boolean
  protected _eciesSession: ECIES
  protected _state: string
  protected _weHello: HelloMsg | null
  protected _hello: Hello | null
  protected _nextPacketSize: number
  protected _socket: Socket
  protected _socketQueue: SocketByteQueue
  protected _lastPingSentAt: number | null
  protected _pingIntervalId: NodeJS.Timeout | null
  protected _pingTimeoutId: NodeJS.Timeout | null
  protected _closed: boolean
  protected _connected: boolean
  protected _disconnectReason?: DISCONNECT_REASON
  protected _disconnectWe: null | boolean
  protected _pingTimeout: number
  private _logger: Debugger

  private DEBUG: boolean

  /**
   * Subprotocols (e.g. `ETH`) derived from the exchange on
   * capabilities
   */
  _protocols: ProtocolDescriptor[]

  /**
   * When set, subprotocol frames (not base `Peer` messages) are routed here first.
   * Return `handled` to skip {@link Protocol._handleMessage}; `default` keeps legacy dispatch.
   */
  subprotocolDispatch?: (
    protocolName: string,
    msgCode: number,
    payload: Uint8Array,
  ) => 'handled' | 'default'

  constructor(options: PeerOptions) {
    this.events = new EventEmitter()

    // hello data
    this.clientId = options.clientId
    this._capabilities = options.capabilities
    this.common = options.common
    this._port = options.port
    this.id = options.id
    this.inbound = options.inbound ?? false
    this._remoteClientIdFilter = options.remoteClientIdFilter

    // ECIES session
    this._remoteId = options.remoteId
    this._EIP8 = options.EIP8 ?? true
    this._eciesSession = new ECIES(options.privateKey, this.id, this._remoteId, this.common)

    // Auth, Ack, Header, Body
    this._state = 'Auth'
    this._weHello = null
    this._hello = null
    this._nextPacketSize = 307

    // socket
    this._socket = options.socket
    this._socketQueue = new SocketByteQueue()
    this._lastPingSentAt = null
    this._socket.on('data', this._onSocketData.bind(this))
    this._socket.on('error', (err: Error) => this.events.emit('error', err))
    this._socket.once('close', this._onSocketClose.bind(this))
    this._logger =
      this._socket.remoteAddress !== undefined
        ? devp2pDebug.extend(this._socket.remoteAddress).extend(DEBUG_BASE_NAME)
        : devp2pDebug.extend(DEBUG_BASE_NAME)
    this._connected = false
    this._closed = false
    this._disconnectWe = null
    this._pingIntervalId = null
    this._pingTimeout = options.pingTimeout ?? options.timeout
    this._pingTimeoutId = null

    // sub-protocols
    this._protocols = []

    // send AUTH if outgoing connection
    if (this._remoteId !== null) {
      this._sendAuth()
    }
    this.DEBUG = globalThis.process?.env?.DEBUG?.includes('ethjs') ?? false
  }

  /**
   * Send AUTH message
   */
  _sendAuth() {
    if (this._closed) return
    this.DEBUG &&
      this._logger(
        `Send auth (EIP8: ${this._EIP8}) to ${this._socket.remoteAddress}:${this._socket.remotePort}`,
      )
    if (this._EIP8 === true) {
      const authEIP8 = this._eciesSession.createAuthEIP8()
      if (!authEIP8) return
      this._socket.write(authEIP8)
    } else {
      const authNonEIP8 = this._eciesSession.createAuthNonEIP8()
      if (!authNonEIP8) return
      this._socket.write(authNonEIP8)
    }
    this._state = 'Ack'
    this._nextPacketSize = 210
  }

  /**
   * Send ACK message
   */
  _sendAck() {
    if (this._closed) return
    this.DEBUG &&
      this._logger(
        `Send ack (EIP8: ${this._eciesSession['_gotEIP8Auth']}) to ${this._socket.remoteAddress}:${this._socket.remotePort}`,
      )

    if (this._eciesSession['_gotEIP8Auth']) {
      const ackEIP8 = this._eciesSession.createAckEIP8()
      if (!ackEIP8) return
      this._socket.write(ackEIP8)
    } else {
      const ackOld = this._eciesSession.createAckOld()
      if (!ackOld) return
      this._socket.write(ackOld)
    }
    this._state = 'Header'
    this._nextPacketSize = 32
    this._sendHello()
  }

  /**
   * Snappy-compress, encrypt, and write a base-protocol or sub-protocol frame.
   *
   * @hidden Called from {@link Protocol} send shim and base PING/PONG/HELLO handlers.
   */
  _sendMessage(code: number, data: Uint8Array) {
    if (this._closed) return false

    const msg = concatBytes(RLP.encode(code), data)
    const header = this._eciesSession.createBlockHeader(msg.length)
    if (!header || this._socket.destroyed) return
    this._socket.write(header)

    const body = this._eciesSession.createBody(msg)
    // this._socket.destroyed added here and above to safeguard against
    // occasional "Cannot call write after a stream was destroyed" errors.
    // Eventually this can be caught earlier down the line.
    if (!body || this._socket.destroyed) return
    this._socket.write(body)
    return true
  }

  /**
   * Send HELLO message
   */
  _sendHello() {
    if (this.DEBUG) {
      this.debug(
        'HELLO',
        `Send HELLO to ${this._socket.remoteAddress}:${
          this._socket.remotePort
        }  protocolVersion=${BASE_PROTOCOL_VERSION} capabilities=${(this._capabilities ?? [])
          // Filter out snap because we can't yet provide snap endpoints to the peers
          // TODO: Remove when we can also serve snap requests from other peers
          .filter((c) => c.name !== 'snap')
          .map((c) => `${c.name}${c.version}`)
          .join(',')} clientId=${bytesToUtf8(this.clientId)}`,
      )
    }
    const payload: HelloMsg = [
      intToBytes(BASE_PROTOCOL_VERSION),
      this.clientId,
      this._capabilities!.map((c) => [utf8ToBytes(c.name), intToUnpaddedBytes(c.version)]),
      !this._port ? new Uint8Array(0) : intToUnpaddedBytes(this._port),
      this.id,
    ]

    if (!this._closed) {
      if (
        this._sendMessage(PREFIXES.HELLO, RLP.encode(payload as never as Uint8Array[])) === true
      ) {
        this._weHello = payload
      }
      if (this._hello) {
        this.events.emit('connect')
      }
    }
  }

  /**
   * Send DISCONNECT and mark the session closed.
   *
   * @hidden
   */
  _sendDisconnect(reason: DISCONNECT_REASON) {
    const reasonName = this.getDisconnectPrefix(reason)
    if (this.DEBUG) {
      this.debug(
        'DISCONNECT',
        `Send DISCONNECT to ${this._socket.remoteAddress}:${this._socket.remotePort} (reason: ${reasonName})`,
        reasonName,
      )
    }
    const data = RLP.encode(reason)
    if (this._sendMessage(PREFIXES.DISCONNECT, data) !== true) return

    this._disconnectReason = reason
    this._disconnectWe = true
    this._closed = true
    this._socketQueue.clear()
    setTimeout(() => {
      try {
        this._socket.end()
      } catch {
        /* ignore */
      }
      setTimeout(() => {
        if (!this._socket.destroyed) this._socket.destroy()
      }, 500)
    }, 2000)
  }

  /** Send a base-protocol PING (devp2p keepalive). */
  ping() {
    this._sendPing()
  }

  /**
   * Send PING message
   */
  _sendPing() {
    if (this.DEBUG) {
      this.debug('PING', `Send PING to ${this._socket.remoteAddress}:${this._socket.remotePort}`)
    }
    let data = RLP.encode([])
    if (this._hello !== null && this._hello.protocolVersion >= 5) {
      data = snappy.compress(data)
    }

    if (this._sendMessage(PREFIXES.PING, data) !== true) return

    this._lastPingSentAt = Date.now()
    clearTimeout(this._pingTimeoutId!)
    this._pingTimeoutId = setTimeout(() => {
      this.disconnect(DISCONNECT_REASON.TIMEOUT)
    }, this._pingTimeout)
  }

  /**
   * Send PONG message
   */
  _sendPong() {
    if (this.DEBUG) {
      this.debug('PONG', `Send PONG to ${this._socket.remoteAddress}:${this._socket.remotePort}`)
    }
    let data = RLP.encode([])

    if (this._hello !== null && this._hello.protocolVersion >= 5) {
      data = snappy.compress(data)
    }
    this._sendMessage(PREFIXES.PONG, data)
  }

  /**
   * AUTH message received
   */
  _handleAuth() {
    const bytesCount = this._nextPacketSize
    const parseData = this._socketQueue.peek(bytesCount)
    if (!this._eciesSession['_gotEIP8Auth']) {
      if (parseData.subarray(0, 1) === hexToBytes('0x04')) {
        this._eciesSession.parseAuthPlain(parseData)
      } else {
        this._eciesSession['_gotEIP8Auth'] = true
        this._nextPacketSize = bytesToInt(this._socketQueue.peek(2)) + 2
        return
      }
    } else {
      this._eciesSession.parseAuthEIP8(parseData)
    }
    this._state = 'Header'
    this._nextPacketSize = 32
    process.nextTick(() => this._sendAck())
    this._socketQueue.consume(bytesCount)
  }

  /**
   * ACK message received
   */
  _handleAck() {
    const bytesCount = this._nextPacketSize
    const parseData = this._socketQueue.peek(bytesCount)
    if (!this._eciesSession['_gotEIP8Ack']) {
      if (parseData.subarray(0, 1) === hexToBytes('0x04')) {
        this._eciesSession.parseAckPlain(parseData)
        this.DEBUG &&
          this._logger(
            `Received ack (old format) from ${this._socket.remoteAddress}:${this._socket.remotePort}`,
          )
      } else {
        this._eciesSession['_gotEIP8Ack'] = true
        this._nextPacketSize = bytesToInt(this._socketQueue.peek(2)) + 2
        return
      }
    } else {
      this._eciesSession.parseAckEIP8(parseData)
      this.DEBUG &&
        this._logger(
          `Received ack (EIP8) from ${this._socket.remoteAddress}:${this._socket.remotePort}`,
        )
    }
    this._state = 'Header'
    this._nextPacketSize = 32
    process.nextTick(() => this._sendHello())
    this._socketQueue.consume(bytesCount)
  }

  /**
   * HELLO message received
   */
  _handleHello(payload: any) {
    // HELLO is sent once per connection, so a second one is a protocol breach
    if (this._hello !== null) {
      return this.disconnect(DISCONNECT_REASON.PROTOCOL_ERROR)
    }
    if (
      !Array.isArray(payload) ||
      payload.length < 5 ||
      !(payload[0] instanceof Uint8Array) ||
      payload[0].length > 4 ||
      !(payload[1] instanceof Uint8Array) ||
      !Array.isArray(payload[2]) ||
      payload[2].length > MAX_HELLO_CAPABILITIES ||
      !(payload[3] instanceof Uint8Array) ||
      payload[3].length > 4 ||
      !(payload[4] instanceof Uint8Array) ||
      payload[4].length !== 64
    ) {
      return this.disconnect(DISCONNECT_REASON.PROTOCOL_ERROR)
    }
    const capabilities: HelloWireCapability[] = []
    for (const item of payload[2]) {
      if (!Array.isArray(item) || item.length < 2) {
        return this.disconnect(DISCONNECT_REASON.PROTOCOL_ERROR)
      }
      if (
        !(item[0] instanceof Uint8Array) ||
        item[0].length > 16 ||
        !(item[1] instanceof Uint8Array) ||
        item[1].length > 4
      ) {
        return this.disconnect(DISCONNECT_REASON.PROTOCOL_ERROR)
      }
      capabilities.push({ name: bytesToUtf8(item[0]), version: bytesToInt(item[1]) })
    }
    this._hello = {
      protocolVersion: bytesToInt(payload[0] as Uint8Array),
      clientId: sanitizeHelloClientId(bytesToUtf8(payload[1])),
      capabilities,
      port: bytesToInt(payload[3] as Uint8Array),
      id: payload[4],
    }

    if (this.DEBUG) {
      this.debug(
        'HELLO',
        `Received HELLO ${this._socket.remoteAddress}:${this._socket.remotePort} protocolVersion=${
          this._hello.protocolVersion
        } capabilities=${(this._hello.capabilities ?? [])
          .map((c) => `${c.name}${c.version}`)
          .join(',')} clientId=${this._hello.clientId}`,
      )
    }

    if (this._remoteId === null) {
      this._remoteId = this._hello.id
    } else if (!equalsBytes(this._remoteId, this._hello.id)) {
      return this.disconnect(DISCONNECT_REASON.INVALID_IDENTITY)
    }

    if (this._remoteClientIdFilter !== undefined) {
      for (const filterStr of this._remoteClientIdFilter) {
        if (this._hello.clientId.toLowerCase().includes(filterStr.toLowerCase())) {
          return this.disconnect(DISCONNECT_REASON.USELESS_PEER)
        }
      }
    }

    const shared: { [name: string]: Capabilities } = {}
    for (const item of this._hello.capabilities) {
      for (const c of this._capabilities!) {
        if (c.name !== item.name || c.version !== item.version) continue
        if (shared[c.name] !== undefined && shared[c.name].version > c.version) continue
        shared[c.name] = c
      }
    }

    let offset = BASE_PROTOCOL_LENGTH
    this._protocols = Object.keys(shared)
      .map((key) => shared[key])
      .sort((obj1, obj2) => (obj1.name < obj2.name ? -1 : 1))
      .map((obj) => {
        const _offset = offset
        offset += obj.length

        // The send method handed over to the subprotocol object (e.g. an `ETH` instance).
        // The subprotocol is then calling into the lower level method
        // (e.g. `ETH` calling into `Peer._sendMessage()`).
        const sendMethod = (code: number, data: Uint8Array) => {
          if (code > obj.length) throw EthereumJSErrorWithoutCode('Code out of range')
          this._sendMessage(_offset + code, data)
        }
        // Dynamically instantiate the subprotocol object
        // from the constructor
        const SubProtocol = obj.constructor
        const protocol = new SubProtocol(obj.version, this, sendMethod)

        return { protocol, offset: _offset, length: obj.length }
      })

    if (this._protocols.length === 0) {
      return this.disconnect(DISCONNECT_REASON.USELESS_PEER)
    }
    // snap/1 without eth cannot exchange STATUS. eth/68-only peers land here
    // once this node speaks eth/69 and later.
    const offeredEth = this._capabilities?.some((cap) => cap.name === 'eth') === true
    const negotiatedEth = this._protocols.some((item) => item.protocol.constructor.name === 'ETH')
    if (offeredEth && !negotiatedEth) {
      return this.disconnect(DISCONNECT_REASON.USELESS_PEER)
    }

    this._connected = true
    this._pingIntervalId = setInterval(() => this._sendPing(), PING_INTERVAL)
    if (this._weHello) {
      this.events.emit('connect')
    }
  }

  /**
   * @hidden Handle inbound DISCONNECT (RLP single byte or sub-protocol tuple).
   */
  _handleDisconnect(payload: any) {
    this._closed = true
    this._socketQueue.clear()
    // When `payload` is from rlpx it is `Uint8Array` and when from subprotocol it is `[Uint8Array]`
    this._disconnectReason = (
      payload instanceof Uint8Array
        ? bytesToInt(payload)
        : bytesToInt(payload[0] ?? Uint8Array.from([0]))
    ) as DISCONNECT_REASON
    if (this.DEBUG) {
      this.debug(
        'DISCONNECT',
        `DISCONNECT reason: ${DisconnectReasonNames[this._disconnectReason!]} ${
          this._socket.remoteAddress
        }:${this._socket.remotePort}`,
        DisconnectReasonNames[this._disconnectReason!],
      )
    }
    this._disconnectWe = false
    this._socket.end()
  }

  /**
   * PING message received
   */
  _handlePing() {
    this._sendPong()
    this.events.emit('ping')
  }

  /**
   * PONG message received
   */
  _handlePong() {
    clearTimeout(this._pingTimeoutId!)
    const rttMs =
      this._lastPingSentAt !== null ? Math.max(0, Date.now() - this._lastPingSentAt) : undefined
    this._lastPingSentAt = null
    this.events.emit('pong', rttMs)
  }

  /**
   * @hidden Base-protocol message dispatcher (HELLO, DISCONNECT, PING, PONG).
   */
  _handleMessage(code: PREFIXES, msg: Uint8Array) {
    switch (code) {
      case PREFIXES.HELLO:
        this._handleHello(msg)
        break
      case PREFIXES.DISCONNECT:
        this._handleDisconnect(msg)
        break
      case PREFIXES.PING:
        this._handlePing()
        break
      case PREFIXES.PONG:
        this._handlePong()
        break
    }
  }

  /**
   * Handle message header
   */
  _handleHeader() {
    const bytesCount = this._nextPacketSize
    const parseData = this._socketQueue.peek(bytesCount)
    this.DEBUG &&
      this._logger(`Received header ${this._socket.remoteAddress}:${this._socket.remotePort}`)
    const size = this._eciesSession.parseHeader(parseData)
    if (size === undefined) {
      this.DEBUG && this._logger('invalid header size!')
      this.disconnect(DISCONNECT_REASON.PROTOCOL_ERROR)
      return
    }
    if (size > MAX_RLPX_COMPRESSED_FRAME_BYTES) {
      this.disconnect(DISCONNECT_REASON.PROTOCOL_ERROR)
      return
    }

    this._state = 'Body'
    this._nextPacketSize = size + 16
    if (size % 16 > 0) this._nextPacketSize += 16 - (size % 16)
    this._socketQueue.consume(bytesCount)
  }

  _snappyUncompressedLimit(protocolName: string): number {
    if (protocolName === 'Peer') return MAX_RLPX_CONTROL_UNCOMPRESSED_BYTES
    if (protocolName === 'ETHY') return MAX_ETHY_MESSAGE_BYTES
    return MAX_RLPX_SUBPROTOCOL_UNCOMPRESSED_BYTES
  }

  _uncompressSnappyPayload(compressed: Uint8Array, protocolName: string): Uint8Array | undefined {
    const limit = this._snappyUncompressedLimit(protocolName)
    const uncompressedLen = readSnappyUncompressedLength(compressed)
    if (uncompressedLen === undefined || uncompressedLen > limit) {
      this.disconnect(
        protocolName === 'Peer'
          ? DISCONNECT_REASON.PROTOCOL_ERROR
          : DISCONNECT_REASON.SUBPROTOCOL_ERROR,
      )
      return undefined
    }
    return snappy.uncompress(compressed)
  }

  /**
   * Handle message body
   */
  _handleBody() {
    const bytesCount = this._nextPacketSize
    const parseData = this._socketQueue.peek(bytesCount)
    const body = this._eciesSession.parseBody(parseData)
    if (!body) {
      this.DEBUG && this._logger('empty body!')
      this.disconnect(DISCONNECT_REASON.PROTOCOL_ERROR)
      return
    }
    // Consume the decrypted frame before dispatching so synchronous disconnect()
    // calls inside handlers (which clear `_socketQueue`) do not leave a stale
    // consume at the end of `_handleBody()`.
    this._socketQueue.consume(bytesCount)
    this.DEBUG &&
      this._logger(
        `Received body ${this._socket.remoteAddress}:${this._socket.remotePort} ${formatLogData(
          bytesToHex(body),
          verbose,
        )}`,
      )
    this._state = 'Header'
    this._nextPacketSize = 32

    // RLP hack
    let code = body[0]
    if (code === 0x80) code = 0

    if (code !== PREFIXES.HELLO && code !== PREFIXES.DISCONNECT && this._hello === null) {
      return this.disconnect(DISCONNECT_REASON.PROTOCOL_ERROR)
    }
    // Protocol object referencing either this Peer object or the
    // underlying subprotocol (e.g. `ETH`)
    const protocolObj = this._getProtocol(code)
    if (protocolObj === undefined) return this.disconnect(DISCONNECT_REASON.PROTOCOL_ERROR)

    const msgCode = (code - protocolObj.offset) as PREFIXES
    const protocolName = protocolObj.protocol.constructor.name

    const postAdd = `(code: ${code} - ${protocolObj.offset} = ${msgCode}) ${this._socket.remoteAddress}:${this._socket.remotePort}`
    if (protocolName === 'Peer') {
      const messageName = this.getMsgPrefix(msgCode)
      if (this.DEBUG) {
        this.debug(messageName, `Received ${messageName} message ${postAdd}`)
      }
    } else {
      this.DEBUG && this._logger(`Received ${protocolName} subprotocol message ${postAdd}`)
    }

    try {
      let payload: any = body.subarray(1)

      // Use snappy uncompression if peer supports DevP2P >=v5
      let compressed = false
      const origPayload = payload
      if (this._hello !== null && this._hello.protocolVersion >= 5) {
        const uncompressed = this._uncompressSnappyPayload(payload, protocolName)
        if (uncompressed === undefined) return
        payload = uncompressed
        compressed = true
      }
      // Hotfix, 2021-09-21
      // For a DISCONNECT message received it is often hard to
      // decide if received within or outside the scope of the
      // protocol handshake (both can happen).
      //
      // This lead to problems with unjustifiedly applying
      // the snappy compression which subsequently breaks the
      // RLP decoding.
      //
      // This is fixed by this hotfix by re-trying with the
      // respective compressed/non-compressed payload.
      //
      // Note: there might be a cleaner solution to apply here.
      //
      if (protocolName === 'Peer') {
        try {
          payload = RLP.decode(payload)
        } catch (e: any) {
          if (msgCode === PREFIXES.DISCONNECT) {
            if (compressed) {
              payload = RLP.decode(origPayload)
            } else {
              const uncompressed = this._uncompressSnappyPayload(payload, 'Peer')
              if (uncompressed === undefined) return
              payload = RLP.decode(uncompressed)
            }
          } else {
            throw EthereumJSErrorWithoutCode(e)
          }
        }
      }
      if (protocolName !== 'Peer' && this.subprotocolDispatch !== undefined) {
        const route = this.subprotocolDispatch(protocolName, msgCode, payload)
        if (route === 'handled') {
          return
        }
      }
      protocolObj.protocol._handleMessage?.(msgCode, payload)
    } catch (err: any) {
      this.events.emit('error', err)
      if (subprotocolErrorDropsPeer(protocolName, msgCode)) {
        this.disconnect(DISCONNECT_REASON.SUBPROTOCOL_ERROR)
      }
      this.DEBUG && this._logger(`Error on peer subprotocol message handling: ${err}`)
    }
  }

  /**
   * @hidden Append decrypted socket bytes to the packet reassembly queue.
   */
  _onSocketData(data: Uint8Array) {
    if (this._closed) return
    this._socketQueue.push(data)
    if (this._socketQueue.byteLength > MAX_INBOUND_SOCKET_QUEUE_BYTES) {
      this.disconnect(DISCONNECT_REASON.PROTOCOL_ERROR)
      return
    }
    try {
      while (!this._closed && this._socketQueue.byteLength >= this._nextPacketSize) {
        switch (this._state) {
          case 'Auth':
            this._handleAuth()
            break
          case 'Ack':
            this._handleAck()
            break
          case 'Header':
            this._handleHeader()
            break
          case 'Body':
            this._handleBody()
            break
        }
      }
    } catch (err: any) {
      this.disconnect(DISCONNECT_REASON.SUBPROTOCOL_ERROR)
      this.DEBUG && this._logger(`Error on peer socket data handling: ${err}`)
      this.events.emit('error', err)
    }
  }

  /**
   * React to socket being closed
   */
  _onSocketClose() {
    clearInterval(this._pingIntervalId!)
    clearTimeout(this._pingTimeoutId!)

    this._closed = true
    this._socketQueue.clear()
    if (this._connected) this.events.emit('close', this._disconnectReason, this._disconnectWe)
  }

  /**
   * Returns either a protocol object with a `protocol` parameter
   * reference to this Peer instance or to a subprotocol instance (e.g. `ETH`)
   * (depending on the `code` provided)
   */
  _getProtocol(code: number): ProtocolDescriptor | undefined {
    if (code < BASE_PROTOCOL_LENGTH) return { protocol: this as unknown as Protocol, offset: 0 }
    for (const obj of this._protocols) {
      if (code >= obj.offset && code < obj.offset + obj.length!) return obj
    }
  }

  getId() {
    if (this._remoteId === null) return null
    return this._remoteId
  }

  /** TCP address of the remote node. This process is the other end of the socket. */
  remoteTcpLabel(): string {
    const host = this._socket.remoteAddress ?? '?'
    const port = this._socket.remotePort ?? '?'
    return `${host}:${port}`
  }

  /** Remote TCP endpoint after connect (for client peer books). */
  endpointTcp(): { address: string; tcpPort: number } | undefined {
    const address = this._socket.remoteAddress
    const tcpPort = this._socket.remotePort
    if (address === undefined || address === '' || tcpPort === undefined) return undefined
    return { address, tcpPort }
  }

  /**
   * TCP endpoint for peer exchange (HELLO `port` when advertised, else socket).
   */
  advertisedTcpEndpoint(): { address: string; tcpPort: number } | undefined {
    const socketEp = this.endpointTcp()
    if (socketEp === undefined) return undefined
    let { address } = socketEp
    if (address.startsWith('::ffff:')) {
      address = address.slice('::ffff:'.length)
    }
    if (address === '0.0.0.0') {
      address = '127.0.0.1'
    }
    const helloPort = this._hello?.port ?? 0
    if (helloPort > 0) {
      return { address, tcpPort: helloPort }
    }
    return socketEp
  }

  getHelloMessage() {
    return this._hello
  }

  getProtocols(): Protocol[] {
    return this._protocols.map((obj) => obj.protocol)
  }

  getMsgPrefix(code: PREFIXES): string {
    return PrefixesNames[code]
  }

  getDisconnectPrefix(code: DISCONNECT_REASON): string {
    return DisconnectReasonNames[code]
  }

  disconnect(reason: DISCONNECT_REASON = DISCONNECT_REASON.DISCONNECT_REQUESTED) {
    this._sendDisconnect(reason)
  }

  /**
   * Called once from the subprotocol (e.g. `ETH`) on the peer
   * where a first successful `STATUS` msg exchange could be achieved.
   *
   * Can be used together with the `devp2p:FIRST_PEER` debugger.
   */
  _addFirstPeerDebugger() {
    const ip = this._socket.remoteAddress
    if (typeof ip === 'string') {
      this._logger = devp2pDebug.extend(ip).extend(`FIRST_PEER`).extend(DEBUG_BASE_NAME)
    }
  }

  /**
   * Debug message both on the generic as well as the
   * per-message debug logger
   * @param messageName Capitalized message name (e.g. `HELLO`)
   * @param msg Message text to debug
   * @param disconnectReason Capitalized disconnect reason (e.g. 'TIMEOUT')
   */
  private debug(messageName: string, msg: string, disconnectReason?: string) {
    if (disconnectReason !== undefined) {
      this._logger.extend(messageName).extend(disconnectReason)(msg)
    } else {
      this._logger.extend(messageName)(msg)
    }
  }
}
