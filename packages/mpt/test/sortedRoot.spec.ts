import { RLP } from '@ethereumjs/rlp'
import { KECCAK256_RLP, bytesToHex, compareBytes } from '@ethereumjs/util'
import { keccak_256 } from '@noble/hashes/sha3.js'
import { assert, describe, it } from 'vitest'

import { MerklePatriciaTrie } from '../src/mpt.ts'
import { computeSortedTrieRoot } from '../src/sortedRoot.ts'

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

describe('[MPT/SortedRoot]: computeSortedTrieRoot', () => {
  it('matches KECCAK256_RLP on empty input', () => {
    assert.equal(bytesToHex(computeSortedTrieRoot([], [])), bytesToHex(KECCAK256_RLP))
  })

  it('matches MerklePatriciaTrie for assorted key counts', async () => {
    for (const count of [1, 2, 3, 5, 16, 64]) {
      const pairs: Array<{ k: Uint8Array; v: Uint8Array }> = []
      for (let i = 0; i < count; i++) {
        const k = keccak_256(seededBytes(count * 1000 + i, 12))
        const v = RLP.encode(BigInt(i + 1) * 0x123456789n)
        pairs.push({ k, v })
      }
      pairs.sort((a, b) => compareBytes(a.k, b.k))
      const keys = pairs.map((p) => p.k)
      const values = pairs.map((p) => p.v)
      const fast = computeSortedTrieRoot(keys, values)
      const ref = await mptRoot(keys, values)
      assert.equal(bytesToHex(fast), bytesToHex(ref), `count=${count}`)
    }
  })

  it('rejects unsorted or empty-value inputs', () => {
    const k1 = new Uint8Array(32).fill(0x01)
    const k2 = new Uint8Array(32).fill(0x02)
    const v = new Uint8Array([0x01])
    assert.throws(() => computeSortedTrieRoot([k2, k1], [v, v]), /invalid keys order/)
    assert.throws(() => computeSortedTrieRoot([k1], [new Uint8Array(0)]), /invalid values/)
  })
})
