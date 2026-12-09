import { keccak_256 } from '@noble/hashes/sha3.js'
import { assert, describe, it } from 'vitest'

import { buildLogsBloom } from '../src/bloom.ts'

describe('[Util/Bloom]: buildLogsBloom', () => {
  it('returns undefined on malformed log shape', () => {
    assert.isUndefined(buildLogsBloom([['not', 'bytes', new Uint8Array()]], keccak_256))
  })

  it('uses keccak output byteOffset correctly (slice into larger buffer)', () => {
    const addr = new Uint8Array(20).fill(0x11)
    const topic = new Uint8Array(32).fill(0x22)
    const logs = [[addr, [topic], new Uint8Array(0)]]
    const bloomDirect = buildLogsBloom(logs, keccak_256)
    const padded = new Uint8Array(100)
    padded.set(addr, 40)
    const topicPad = new Uint8Array(64)
    topicPad.set(topic, 16)
    const logsPadded = [[padded.subarray(40, 60), [topicPad.subarray(16, 48)], new Uint8Array(0)]]
    const bloomSlice = buildLogsBloom(logsPadded, (msg) => keccak_256(msg))
    assert.isDefined(bloomDirect)
    assert.isDefined(bloomSlice)
    assert.equal(
      Buffer.from(bloomDirect!).toString('hex'),
      Buffer.from(bloomSlice!).toString('hex'),
    )
  })
})
