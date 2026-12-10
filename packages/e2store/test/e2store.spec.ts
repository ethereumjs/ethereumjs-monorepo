import { assert, describe, it } from 'vitest'

import { readEntry } from '../src/index.ts'

describe('[E2Store]: readEntry', () => {
  // Type 0x0300, length 4, data 01 02 03 04
  const entry = new Uint8Array([0x03, 0x00, 0x04, 0x00, 0x00, 0x00, 0x00, 0x00, 1, 2, 3, 4])

  it('reads an entry whose data is complete', () => {
    const { type, data } = readEntry(entry)
    assert.deepEqual(type, new Uint8Array([0x03, 0x00]))
    assert.deepEqual(data, new Uint8Array([1, 2, 3, 4]))
  })

  it('rejects an entry whose data ends early', () => {
    assert.throws(
      () => readEntry(entry.subarray(0, 10)),
      'invalid data length, got 4, expected max of 2',
    )
  })
})
