import { MerklePatriciaTrie, verifyMerkleRangeProof } from '@ethereumjs/mpt'
import { RLP } from '@ethereumjs/rlp'
import { KECCAK256_RLP, bytesToHex, compareBytes } from '@ethereumjs/util'
import { keccak_256 } from '@noble/hashes/sha3.js'
import { assert, describe, it } from 'vitest'

import { computeSortedTrieRoot } from '../src/sync/fastTrieRoot.ts'

function seededBytes(seed: number, len: number): Uint8Array {
  const out = new Uint8Array(len)
  let x = (seed ^ 0x9e3779b9) >>> 0
  for (let i = 0; i < len; i++) {
    x = Math.imul(x ^ (x >>> 15), 0x85ebca6b) >>> 0
    x = (x ^ (x >>> 13)) >>> 0
    out[i] = x & 0xff
  }
  return out
}

async function mptRoot(keys: Uint8Array[], values: Uint8Array[]): Promise<Uint8Array> {
  const trie = new MerklePatriciaTrie({ useKeyHashingFunction: keccak_256 })
  for (let i = 0; i < keys.length; i++) {
    await trie.put(keys[i]!, values[i]!)
  }
  return trie.root()
}

describe('[Ethy/Sync]: computeSortedTrieRoot (fast synchronous MPT root)', () => {
  it('matches KECCAK256_RLP on empty input', () => {
    assert.equal(bytesToHex(computeSortedTrieRoot([], [], keccak_256)), bytesToHex(KECCAK256_RLP))
  })

  it('matches MerklePatriciaTrie for 1, 2, 3, 5, 16, 17, 64, and 500 random 32-byte keys', async () => {
    for (const count of [1, 2, 3, 5, 16, 17, 64, 500]) {
      const pairs: Array<{ k: Uint8Array; v: Uint8Array }> = []
      for (let i = 0; i < count; i++) {
        const k = keccak_256(seededBytes(count * 1000 + i, 12))
        const v = RLP.encode(BigInt(i + 1) * 0x123456789n)
        pairs.push({ k, v })
      }
      pairs.sort((a, b) => compareBytes(a.k, b.k))
      const keys = pairs.map((p) => p.k)
      const values = pairs.map((p) => p.v)

      const fast = computeSortedTrieRoot(keys, values, keccak_256)
      const ref = await mptRoot(keys, values)
      assert.equal(bytesToHex(fast), bytesToHex(ref), `count=${count}`)

      // Also verify interoperability with verifyMerkleRangeProof
      const hasRight = await verifyMerkleRangeProof(ref, null, null, keys, values, null, keccak_256)
      assert.isFalse(hasRight)
    }
  })

  it('matches MerklePatriciaTrie on deeply shared prefixes (extension + branch + odd/even paths)', async () => {
    const base = new Uint8Array(32).fill(0xab)
    const keys: Uint8Array[] = []
    const values: Uint8Array[] = []
    // Keys sharing 31 bytes + odd/even nibble divergence at byte 15, byte 30, and byte 31
    const variants: Uint8Array[] = [
      (() => {
        const k = new Uint8Array(base)
        k[15] = 0xa0
        return k
      })(),
      (() => {
        const k = new Uint8Array(base)
        k[15] = 0xa1
        return k
      })(),
      (() => {
        const k = new Uint8Array(base)
        k[30] = 0x10
        return k
      })(),
      (() => {
        const k = new Uint8Array(base)
        k[30] = 0x11
        return k
      })(),
      (() => {
        const k = new Uint8Array(base)
        k[31] = 0x01
        return k
      })(),
      (() => {
        const k = new Uint8Array(base)
        k[31] = 0x02
        return k
      })(),
      (() => {
        const k = new Uint8Array(base)
        k[31] = 0xf0
        return k
      })(),
    ]
    variants.sort(compareBytes)
    for (let i = 0; i < variants.length; i++) {
      keys.push(variants[i]!)
      values.push(RLP.encode(new Uint8Array([i + 1])))
    }
    const fast = computeSortedTrieRoot(keys, values, keccak_256)
    const ref = await mptRoot(keys, values)
    assert.equal(bytesToHex(fast), bytesToHex(ref))
  })

  it('matches MerklePatriciaTrie when child nodes are < 32 bytes (inline RLP nodes)', async () => {
    // 2-byte keys with 1-byte values produce inline leaf and inline branch/extension children (< 32B)
    const keys = [
      new Uint8Array([0x12, 0x34]),
      new Uint8Array([0x12, 0x35]),
      new Uint8Array([0x12, 0x40]),
      new Uint8Array([0x9a, 0xbc]),
    ]
    const values = [
      new Uint8Array([0x01]),
      new Uint8Array([0x02]),
      new Uint8Array([0x03]),
      new Uint8Array([0x04]),
    ]
    const fast = computeSortedTrieRoot(keys, values, keccak_256)
    const ref = await mptRoot(keys, values)
    assert.equal(bytesToHex(fast), bytesToHex(ref))
  })

  it('rejects unsorted, duplicate, or empty-value inputs', () => {
    const k1 = new Uint8Array(32).fill(0x01)
    const k2 = new Uint8Array(32).fill(0x02)
    const v = new Uint8Array([0x01])
    assert.throws(() => computeSortedTrieRoot([k2, k1], [v, v], keccak_256), /invalid keys order/)
    assert.throws(() => computeSortedTrieRoot([k1, k1], [v, v], keccak_256), /invalid keys order/)
    assert.throws(
      () => computeSortedTrieRoot([k1], [new Uint8Array(0)], keccak_256),
      /invalid values/,
    )
    assert.throws(() => computeSortedTrieRoot([k1, k2], [v], keccak_256), /invalid keys length/)
  })
})

import { verifyByteCodesJob, verifyStorageRangeJob } from '../src/sync/snapVerifyJob.ts'

describe('[Ethy/Sync]: off-thread verifyByteCodesJob & worker-packed storage slabs', () => {
  it('verifyByteCodesJob decodes, hashes, matches, and packs bytecodes cleanly', async () => {
    const c1 = new Uint8Array([0x60, 0x01, 0x60, 0x02])
    const c2 = new Uint8Array([0x60, 0x80, 0x60, 0x40, 0x52])
    const bogus = new Uint8Array([0xde, 0xad, 0xbe, 0xef])
    const h1 = keccak_256(c1)
    const hMissing = keccak_256(new Uint8Array([0x00, 0xff]))
    const h2 = keccak_256(c2)
    const payload = RLP.encode([new Uint8Array([1]), [bogus, c2, c1, c1]] as never)

    const res = await verifyByteCodesJob(
      { expectedHashes: [h1, hMissing, h2], replyPayload: payload },
      keccak_256,
    )
    assert.isTrue(res.ok)
    if (!res.ok) return
    assert.equal(res.receivedCount, 4)
    assert.deepEqual([...res.matchedIndices], [2, 0])
    const got2 = res.packedCodes.subarray(res.offsets[0]!, res.offsets[0]! + res.lengths[0]!)
    const got1 = res.packedCodes.subarray(res.offsets[1]!, res.offsets[1]! + res.lengths[1]!)
    assert.deepEqual(got2, c2)
    assert.deepEqual(got1, c1)
  })

  it('verifyStorageRangeJob with packSlabs builds zero-copy sorted 64B slabs for multiple accounts', async () => {
    const k1 = new Uint8Array(32).fill(0x10)
    const k2 = new Uint8Array(32).fill(0x20)
    const v1 = RLP.encode(0x01n)
    const v2 = RLP.encode(0x0de0b6b3a7640000n)
    const rootA = computeSortedTrieRoot([k1, k2], [v1, v2], keccak_256)
    const rootB = computeSortedTrieRoot([k2], [v1], keccak_256)
    const payload = RLP.encode([
      new Uint8Array([7]),
      [
        [
          [k1, v1],
          [k2, v2],
        ],
        [[k2, v1]],
      ],
      [],
    ] as never)

    const res = await verifyStorageRangeJob(
      {
        accounts: [
          { accountHash: new Uint8Array(32).fill(0xaa), storageRoot: rootA },
          { accountHash: new Uint8Array(32).fill(0xbb), storageRoot: rootB },
        ],
        origin: new Uint8Array(32),
        replyPayload: payload,
        packSlabs: true,
      },
      keccak_256,
    )
    assert.isTrue(res.ok)
    assert.isDefined(res.packedSlotsSlab)
    assert.equal(res.packedSlotsSlab!.byteLength, 3 * 64)
    assert.equal(res.perAccount?.length, 2)
    assert.equal(res.perAccount![0]!.slotCount, 2)
    assert.equal(res.perAccount![0]!.slabOffset, 0)
    assert.equal(res.perAccount![0]!.slabLength, 128)
    assert.equal(res.perAccount![1]!.slotCount, 1)
    assert.equal(res.perAccount![1]!.slabOffset, 128)
    assert.equal(res.perAccount![1]!.slabLength, 64)
    // Verify left-padded 32B value for 1e18 (0x0de0b6b3a7640000) in row 1
    const valRow1 = res.packedSlotsSlab!.subarray(64 + 32, 64 + 64)
    assert.equal(bytesToHex(valRow1.subarray(24)), '0x0de0b6b3a7640000')
  })
})
