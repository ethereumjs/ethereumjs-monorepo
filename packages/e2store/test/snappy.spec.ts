import { type PrefixedHexString, hexToBytes } from '@ethereumjs/util'
import { assert, beforeAll, describe, it } from 'vitest'

import { compressData, decompressData } from '../src/snappy.ts'

const test: { compressed: PrefixedHexString; decompressed: PrefixedHexString } = {
  compressed:
    '0xff060000734e6150705900cb0000ec6da9a6970410f90214a0007a010088a01dcc4de8dec75d7aab85b567b6ccd41ad312451b948a7413f0a142fd40d4934794004a4200f043a0d7f8974fb5ac78d9ac099b9ad5018bedc2ce0a72dad1827a1709da30580f0544a056e81f171bcc55a6ff8345e692c0f86e5b48e01b996cadc001622fb5e363b421a0567a210004b9014a7800fe0100fe0100fe0100b6010004850401f098808213888080a011bbe8db4e347b4e8c937c1c8370e4b5ed33adb3db69cbdb7a38e1e50b1b82fa82ea0120880000000000000042',
  decompressed:
    '0xf90214a00000000000000000000000000000000000000000000000000000000000000000a01dcc4de8dec75d7aab85b567b6ccd41ad312451b948a7413f0a142fd40d49347940000000000000000000000000000000000000000a0d7f8974fb5ac78d9ac099b9ad5018bedc2ce0a72dad1827a1709da30580f0544a056e81f171bcc55a6ff8345e692c0f86e5b48e01b996cadc001622fb5e363b421a056e81f171bcc55a6ff8345e692c0f86e5b48e01b996cadc001622fb5e363b421b9010000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000850400000000808213888080a011bbe8db4e347b4e8c937c1c8370e4b5ed33adb3db69cbdb7a38e1e50b1b82faa00000000000000000000000000000000000000000000000000000000000000000880000000000000042',
}

describe('[E2Store/Snappy]: compress and decompress', () => {
  let decompressed: Uint8Array
  let recompressed: Uint8Array

  beforeAll(async () => {
    decompressed = await decompressData(hexToBytes(test.compressed))
    recompressed = await compressData(decompressed)
  })

  it('decompress() matches fixture payload', () => {
    assert.deepEqual(decompressed, hexToBytes(test.decompressed))
  })

  it('compress() output differs from fixture (non-deterministic)', () => {
    assert.notDeepEqual(recompressed, hexToBytes(test.compressed))
  })

  it('decompress(compress(x)) round-trips to original bytes', async () => {
    const decompressedTest = await decompressData(recompressed)
    assert.deepEqual(decompressedTest, hexToBytes(test.decompressed))
    assert.deepEqual(decompressedTest, decompressed)
  })

  it('rejects a compressed frame with a tampered CRC32C checksum', async () => {
    const tampered = hexToBytes(test.compressed)
    // Stream identifier is 10 bytes, frame header is 4 bytes (0x00 + 3-byte length), followed by 4-byte checksum
    tampered[14] ^= 0xff
    let threw = false
    try {
      await decompressData(tampered)
    } catch (err) {
      threw = true
      assert.include((err as Error).message, 'checksum mismatch')
    }
    assert.strictEqual(threw, true)
  })

  it('rejects an uncompressed frame with a tampered CRC32C checksum', async () => {
    // Stream identifier (10B) + uncompressed chunk type 0x01 + length 8 (4B checksum + 4B payload)
    const uncompressedFrame = new Uint8Array([
      0xff, 0x06, 0x00, 0x00, 0x73, 0x4e, 0x61, 0x50, 0x70, 0x59, 0x01, 0x08, 0x00, 0x00, 0xde,
      0xad, 0xbe, 0xef, 0x01, 0x02, 0x03, 0x04,
    ])
    let threw = false
    try {
      await decompressData(uncompressedFrame)
    } catch (err) {
      threw = true
      assert.include((err as Error).message, 'checksum mismatch')
    }
    assert.strictEqual(threw, true)
  })
})
