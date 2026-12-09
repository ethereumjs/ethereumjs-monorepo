import { RLP } from '@ethereumjs/rlp'
import { intToUnpaddedBytes } from '@ethereumjs/util'
import { assert, describe, it } from 'vitest'

import {
  tryDecodeEthBlockAccessLists,
  tryDecodeEthBlockBodies,
  tryDecodeEthBlockHeaders,
  tryDecodeEthReceipts,
  tryDecodeSnapAccountRange,
  tryDecodeSnapByteCodes,
  tryDecodeSnapStorageRanges,
} from '../../src/index.ts'

import type { Input } from '@ethereumjs/rlp'

function encoded(input: Input): Uint8Array {
  return RLP.encode(input)
}

function truncated(input: Input): Uint8Array {
  const bytes = encoded(input)
  return bytes.subarray(0, bytes.length - 1)
}

describe('[DevP2P/Wire]: non-throwing response decoders', () => {
  const requestId = intToUnpaddedBytes(1)

  it('decodes ETH responses and rejects truncated payloads', () => {
    const cases = [
      {
        input: [requestId, [[new Uint8Array(32)]]],
        decode: (payload: Uint8Array) => tryDecodeEthBlockHeaders(68, payload),
      },
      {
        input: [requestId, [[[], []]]],
        decode: (payload: Uint8Array) => tryDecodeEthBlockBodies(68, payload),
      },
      {
        input: [requestId, [[[]]]],
        decode: (payload: Uint8Array) => tryDecodeEthReceipts(68, payload),
      },
      {
        input: [requestId, [new Uint8Array([1])]],
        decode: (payload: Uint8Array) => tryDecodeEthBlockAccessLists(71, payload),
      },
    ] satisfies Array<{ input: Input; decode: (payload: Uint8Array) => unknown }>

    for (const testCase of cases) {
      assert.isDefined(testCase.decode(encoded(testCase.input)))
      assert.isUndefined(testCase.decode(truncated(testCase.input)))
    }
  })

  it('decodes SNAP responses and rejects truncated payloads', () => {
    const accountRange: Input = [
      requestId,
      [[new Uint8Array(32), [new Uint8Array()]]],
      [new Uint8Array([1])],
    ]
    const storageRanges: Input = [
      requestId,
      [[[new Uint8Array(32), new Uint8Array(32)]]],
      [new Uint8Array([1])],
    ]
    const byteCodes: Input = [requestId, [new Uint8Array([0x60, 0x00])]]
    const cases = [
      { input: accountRange, decode: tryDecodeSnapAccountRange },
      { input: storageRanges, decode: tryDecodeSnapStorageRanges },
      { input: byteCodes, decode: tryDecodeSnapByteCodes },
    ]
    for (const testCase of cases) {
      assert.isDefined(testCase.decode(encoded(testCase.input)))
      assert.isUndefined(testCase.decode(truncated(testCase.input)))
    }
    // Malformed slot tuple inside StorageRanges must be rejected
    const badStorageSlots: Input = [requestId, [[[new Uint8Array(32)]]], []]
    assert.isUndefined(tryDecodeSnapStorageRanges(encoded(badStorageSlots)))
  })
})
