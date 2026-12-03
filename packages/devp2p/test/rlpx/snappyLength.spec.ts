import { assert, describe, it } from 'vitest'

import {
  MAX_UNCOMPRESSED_MESSAGE_SIZE,
  snappyUncompressedLength,
} from '../../src/rlpx/snappyLength.ts'

describe('[Devp2p/RLPx]: snappy uncompressed length', () => {
  it('reads the varint preamble', () => {
    assert.equal(snappyUncompressedLength(Uint8Array.from([0x00])), 0)
    assert.equal(snappyUncompressedLength(Uint8Array.from([0x40, 0x61])), 64)
    assert.equal(snappyUncompressedLength(Uint8Array.from([0xfe, 0xff, 0x7f])), 2097150)
    assert.equal(
      snappyUncompressedLength(Uint8Array.from([0x81, 0x80, 0x80, 0x08])),
      MAX_UNCOMPRESSED_MESSAGE_SIZE + 1,
    )
    assert.equal(
      snappyUncompressedLength(Uint8Array.from([0xff, 0xff, 0xff, 0xff, 0x0f])),
      2 ** 32 - 1,
    )
  })

  it('returns undefined when the preamble does not end', () => {
    assert.equal(snappyUncompressedLength(new Uint8Array()), undefined)
    assert.equal(snappyUncompressedLength(Uint8Array.from([0x80, 0x80])), undefined)
    assert.equal(
      snappyUncompressedLength(Uint8Array.from([0x80, 0x80, 0x80, 0x80, 0x80, 0x01])),
      undefined,
    )
  })
})
