import { Common, Mainnet } from '@ethereumjs/common'
import { intToBytes, utf8ToBytes } from '@ethereumjs/util'
import { EventEmitter } from 'eventemitter3'
import { afterEach, assert, describe, it, vi } from 'vitest'

import { ETH } from '../../src/protocol/index.ts'
import { PREFIXES, Peer } from '../../src/rlpx/peer.ts'
import { SocketByteQueue } from '../../src/rlpx/socketByteQueue.ts'
import { DISCONNECT_REASON } from '../../src/types.ts'

const PING_INTERVAL = 15000

function helloPayload() {
  return [
    intToBytes(5),
    utf8ToBytes('remote'),
    [[utf8ToBytes('eth'), intToBytes(68)]],
    new Uint8Array(0),
    new Uint8Array(64).fill(0x22),
  ]
}

describe('[Devp2p/RLPx]: second HELLO', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('disconnects on a HELLO after the handshake and leaves no ping timer after close', () => {
    vi.useFakeTimers()
    const peer = Object.create(Peer.prototype) as Peer
    const disconnected: DISCONNECT_REASON[] = []
    const sendPing = vi.fn()
    Object.assign(peer as unknown as Record<string, unknown>, {
      DEBUG: false,
      events: new EventEmitter(),
      common: new Common({ chain: Mainnet }),
      _socketQueue: new SocketByteQueue(),
      _closed: false,
      _connected: false,
      _hello: null,
      _weHello: null,
      _remoteId: null,
      _protocols: [],
      _capabilities: [ETH.eth68],
      _pingIntervalId: null,
      _pingTimeoutId: null,
      _socket: { remoteAddress: '127.0.0.1', remotePort: 30303 },
      _sendPing: sendPing,
      disconnect: (reason: DISCONNECT_REASON) => disconnected.push(reason),
    })

    peer._handleMessage(PREFIXES.HELLO, helloPayload() as never)
    assert.deepStrictEqual(disconnected, [])

    peer._handleMessage(PREFIXES.HELLO, helloPayload() as never)
    assert.deepStrictEqual(disconnected, [DISCONNECT_REASON.PROTOCOL_ERROR])

    peer._onSocketClose()
    vi.advanceTimersByTime(PING_INTERVAL * 2)
    assert.strictEqual(sendPing.mock.calls.length, 0, 'no ping timer may fire after close')
  })
})
