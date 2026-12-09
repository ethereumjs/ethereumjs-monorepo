import * as snappy from 'snappyjs'
import { assert, describe, it } from 'vitest'

import {
  MAX_RLPX_CONTROL_UNCOMPRESSED_BYTES,
  readSnappyUncompressedLength,
} from '../../src/rlpx/snappyBounds.ts'

describe('[Devp2p/RLPx]: snappy bounds', () => {
  it('readSnappyUncompressedLength() matches snappy.compress payload length', () => {
    const raw = new Uint8Array(512)
    raw.fill(0x61)
    const compressed = snappy.compress(raw)
    assert.equal(readSnappyUncompressedLength(compressed), raw.length)
  })

  it('readSnappyUncompressedLength() returns undefined on empty input', () => {
    assert.equal(readSnappyUncompressedLength(new Uint8Array(0)), undefined)
  })

  it('declared length above control cap exceeds MAX_RLPX_CONTROL_UNCOMPRESSED_BYTES', () => {
    const want = MAX_RLPX_CONTROL_UNCOMPRESSED_BYTES + 1
    const compressed = snappy.compress(new Uint8Array(want))
    const declared = readSnappyUncompressedLength(compressed)
    assert.equal(declared, want)
    assert.ok(declared! > MAX_RLPX_CONTROL_UNCOMPRESSED_BYTES)
  })
})
