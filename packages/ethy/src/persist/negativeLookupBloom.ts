import { keccak_256 } from '@noble/hashes/sha3.js'

const BLOOM_HASH_COUNT = 4

/**
 * Fixed-size Bloom filter for negative-only membership hints (WP-19).
 * `mightContain === false` is definitive; `true` requires an on-disk confirm.
 */
export class NegativeLookupBloom {
  private readonly words: Uint32Array

  constructor(bitCount = 8_388_608) {
    const wordCount = Math.ceil(bitCount / 32)
    this.words = new Uint32Array(wordCount)
  }

  mightContain(key: string): boolean {
    for (const bit of this.hashBits(key)) {
      const word = bit >> 5
      const mask = 1 << (bit & 31)
      if ((this.words[word]! & mask) === 0) return false
    }
    return true
  }

  add(key: string): void {
    for (const bit of this.hashBits(key)) {
      const word = bit >> 5
      const mask = 1 << (bit & 31)
      this.words[word]! |= mask
    }
  }

  clear(): void {
    this.words.fill(0)
  }

  /** Approximate number of set bits (diagnostics only). */
  estimatedFillRatio(): number {
    let bits = 0
    for (const w of this.words) {
      let x = w
      while (x !== 0) {
        bits += x & 1
        x >>>= 1
      }
    }
    return bits / (this.words.length * 32)
  }

  private hashBits(key: string): number[] {
    const bits: number[] = []
    const totalBits = this.words.length * 32
    for (let i = 0; i < BLOOM_HASH_COUNT; i++) {
      const seed = new TextEncoder().encode(`${key}:${i}`)
      const digest = keccak_256(seed)
      const n = ((digest[0]! << 24) | (digest[1]! << 16) | (digest[2]! << 8) | digest[3]!) >>> 0
      bits.push(n % totalBits)
    }
    return bits
  }
}
