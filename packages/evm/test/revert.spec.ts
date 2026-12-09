import { assert, describe, it } from 'vitest'

import { decodeRevertReason } from '../src/index.ts'

function word(value: bigint): Uint8Array {
  const out = new Uint8Array(32)
  let remaining = value
  for (let i = 31; i >= 0; i--) {
    out[i] = Number(remaining & 0xffn)
    remaining >>= 8n
  }
  return out
}

describe('decodeRevertReason', () => {
  it('decodes Error(string)', () => {
    const text = new TextEncoder().encode('not enough balance')
    const data = new Uint8Array(4 + 32 + 32 + text.length)
    data.set([0x08, 0xc3, 0x79, 0xa0])
    data.set(word(32n), 4)
    data.set(word(BigInt(text.length)), 36)
    data.set(text, 68)

    assert.deepEqual(decodeRevertReason(data), {
      kind: 'Error',
      message: 'not enough balance',
    })
  })

  it('decodes Panic(uint256) and preserves custom errors', () => {
    const panic = new Uint8Array(36)
    panic.set([0x4e, 0x48, 0x7b, 0x71])
    panic.set(word(0x11n), 4)
    assert.deepEqual(decodeRevertReason(panic), {
      kind: 'Panic',
      code: 0x11n,
      label: 'arithmetic overflow or underflow',
    })

    assert.deepEqual(decodeRevertReason(new Uint8Array([0xde, 0xad, 0xbe, 0xef, 1])), {
      kind: 'Custom',
      selector: '0xdeadbeef',
      data: new Uint8Array([1]),
    })
  })
})
