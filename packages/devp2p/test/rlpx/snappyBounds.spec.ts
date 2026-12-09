import * as snappy from 'snappyjs'
import { assert, describe, it } from 'vitest'

import { Peer, sanitizeHelloClientId } from '../../src/rlpx/peer.ts'
import {
  MAX_RLPX_CONTROL_UNCOMPRESSED_BYTES,
  MAX_RLPX_SUBPROTOCOL_UNCOMPRESSED_BYTES,
  readSnappyUncompressedLength,
} from '../../src/rlpx/snappyBounds.ts'
import { DISCONNECT_REASON } from '../../src/types.ts'

describe('[Devp2p/RLPx]: snappy bounds & HELLO sanitization', () => {
  it('readSnappyUncompressedLength() matches snappy.compress payload length', () => {
    const raw = new Uint8Array(512)
    raw.fill(0x61)
    const compressed = snappy.compress(raw)
    assert.equal(readSnappyUncompressedLength(compressed), raw.length)
  })

  it('readSnappyUncompressedLength() returns undefined on empty or truncated prefix', () => {
    assert.equal(readSnappyUncompressedLength(new Uint8Array(0)), undefined)
    assert.equal(readSnappyUncompressedLength(new Uint8Array([0x80, 0x80])), undefined)
  })

  it('readSnappyUncompressedLength() handles 32-bit unsigned max without negative overflow', () => {
    // 0xffffffff encoded as 5-byte base-128: [0xff, 0xff, 0xff, 0xff, 0x0f]
    const fourGiB = new Uint8Array([0xff, 0xff, 0xff, 0xff, 0x0f])
    assert.equal(readSnappyUncompressedLength(fourGiB), 0xffffffff)
    // 5th byte overflow (> uint32 max) or continuation bit set must be rejected
    assert.equal(
      readSnappyUncompressedLength(new Uint8Array([0xff, 0xff, 0xff, 0xff, 0x10])),
      undefined,
    )
    assert.equal(
      readSnappyUncompressedLength(new Uint8Array([0xff, 0xff, 0xff, 0xff, 0x80, 0x01])),
      undefined,
    )
  })

  it('Peer._uncompressSnappyPayload() rejects 4 GiB and 100 MiB bombs before allocation and disconnects', () => {
    const disconnected: DISCONNECT_REASON[] = []
    const peer = Object.create(Peer.prototype) as Peer
    ;(peer as any).disconnect = (reason: DISCONNECT_REASON) => {
      disconnected.push(reason)
    }

    // Crafted 5-byte 4 GiB Snappy bomb header with zero body bytes (would OOM if passed to snappy)
    const fourGiBBomb = new Uint8Array([0xff, 0xff, 0xff, 0xff, 0x0f])
    assert.equal(peer['_uncompressSnappyPayload'](fourGiBBomb, 'Peer'), undefined)
    assert.equal(peer['_uncompressSnappyPayload'](fourGiBBomb, 'ETHY'), undefined)
    assert.equal(peer['_uncompressSnappyPayload'](fourGiBBomb, 'ETH'), undefined)

    // 100 MiB declared uncompressed length
    const hundredMiB = new Uint8Array([0x80, 0x80, 0x80, 0x32]) // 104,857,600 bytes
    assert.equal(readSnappyUncompressedLength(hundredMiB), 100 * 1024 * 1024)
    assert.ok(readSnappyUncompressedLength(hundredMiB)! > MAX_RLPX_SUBPROTOCOL_UNCOMPRESSED_BYTES)
    assert.equal(peer['_uncompressSnappyPayload'](hundredMiB, 'ETH'), undefined)

    // Control message exceeding 64 KiB
    const overControl = snappy.compress(new Uint8Array(MAX_RLPX_CONTROL_UNCOMPRESSED_BYTES + 1))
    assert.equal(peer['_uncompressSnappyPayload'](overControl, 'Peer'), undefined)

    assert.deepEqual(disconnected, [
      DISCONNECT_REASON.PROTOCOL_ERROR,
      DISCONNECT_REASON.SUBPROTOCOL_ERROR,
      DISCONNECT_REASON.SUBPROTOCOL_ERROR,
      DISCONNECT_REASON.SUBPROTOCOL_ERROR,
      DISCONNECT_REASON.PROTOCOL_ERROR,
    ])
  })

  it('sanitizeHelloClientId() strips control/ESC bytes and caps at 256 chars', () => {
    const poisoned = `geth\x1b]52;c;\x07\x00/v1.0${'x'.repeat(400)}`
    const cleaned = sanitizeHelloClientId(poisoned)
    assert.equal(cleaned.length, 256)
    assert.ok(!cleaned.includes('\x1b'))
    assert.ok(!cleaned.includes('\x07'))
    assert.ok(!cleaned.includes('\x00'))
  })
})
