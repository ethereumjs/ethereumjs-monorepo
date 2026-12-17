import { assert, describe, it } from 'vitest'

import { EpochAccumulator, HeaderRecord, readEntry, sszHeaderWithProof } from '../src/index.ts'
import { sszUint256 } from '../src/ssz.ts'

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

describe('[E2Store]: SSZ codecs', () => {
  it('sszUint256 round-trips boundary values and rejects out-of-range inputs', () => {
    const max = (1n << 256n) - 1n
    for (const v of [0n, 1n, 0x0102030405060708n, max]) {
      const encoded = sszUint256.encode(v)
      assert.strictEqual(encoded.length, 32)
      assert.strictEqual(sszUint256.decode(encoded), v)
    }
    assert.throws(() => sszUint256.encode(-1n))
    assert.throws(() => sszUint256.encode(1n << 256n))
    assert.throws(() => sszUint256.decode(new Uint8Array(31)))
  })

  it('HeaderRecord and EpochAccumulator round-trip and reject invalid lengths', () => {
    const record = { blockHash: new Uint8Array(32).fill(0xab), totalDifficulty: 123456n }
    const encoded = HeaderRecord.encode(record)
    assert.strictEqual(encoded.length, 64)
    assert.deepEqual(HeaderRecord.decode(encoded), record)

    const acc = EpochAccumulator.encode([record])
    assert.deepEqual(EpochAccumulator.decode(acc), [record])
    assert.strictEqual(EpochAccumulator.merkleRoot([]).length, 32)
    assert.strictEqual(EpochAccumulator.merkleRoot([record]).length, 32)

    assert.throws(() => HeaderRecord.encode({ blockHash: new Uint8Array(31), totalDifficulty: 0n }))
    assert.throws(() => EpochAccumulator.decode(new Uint8Array(63)))
  })

  it('sszHeaderWithProof round-trips and rejects malformed offsets', () => {
    const sample = {
      header: new Uint8Array([1, 2, 3, 4, 5]),
      proof: new Uint8Array([9, 8, 7]),
    }
    const encoded = sszHeaderWithProof.encode(sample)
    assert.deepEqual(sszHeaderWithProof.decode(encoded), sample)

    assert.throws(() => sszHeaderWithProof.decode(new Uint8Array(4)))
    const badOffset = encoded.slice()
    badOffset[0] = 16 // headerOffset !== 8
    assert.throws(() => sszHeaderWithProof.decode(badOffset))
  })
})
