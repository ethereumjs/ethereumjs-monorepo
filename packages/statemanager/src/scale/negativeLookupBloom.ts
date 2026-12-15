/**
 * Fixed-size Bloom filter for negative-only membership hints.
 * `mightContain === false` is definitive; `true` requires a backing lookup to confirm.
 */
export class NegativeLookupBloom {
  private readonly words: Uint32Array
  private readonly totalBits: number

  constructor(bitCount = 33_554_432) {
    if (!Number.isFinite(bitCount) || bitCount < 1) {
      throw new RangeError(`bitCount must be a positive finite number, got ${bitCount}`)
    }
    const wordCount = Math.ceil(bitCount / 32)
    this.words = new Uint32Array(wordCount)
    this.totalBits = wordCount * 32
  }

  mightContain(key: string): boolean {
    const totalBits = this.totalBits
    let h0 = 0x811c9dc5
    let h1 = 0x9e3779b9
    let h2 = 0x85ebca6b
    let h3 = 0xc2b2ae35
    for (let i = 0; i < key.length; i++) {
      const c = key.charCodeAt(i)
      h0 = Math.imul(h0 ^ c, 0x01000193)
      h1 = Math.imul(h1 ^ c, 0x27d4eb2d)
      h2 = Math.imul(h2 ^ c, 0x165667b1)
      h3 = Math.imul(h3 ^ c, 0x9e3779b1)
    }
    const b0 = mix32(h0) % totalBits
    if ((this.words[b0 >>> 5]! & (1 << (b0 & 31))) === 0) return false
    const b1 = mix32(h1) % totalBits
    if ((this.words[b1 >>> 5]! & (1 << (b1 & 31))) === 0) return false
    const b2 = mix32(h2) % totalBits
    if ((this.words[b2 >>> 5]! & (1 << (b2 & 31))) === 0) return false
    const b3 = mix32(h3) % totalBits
    return (this.words[b3 >>> 5]! & (1 << (b3 & 31))) !== 0
  }

  add(key: string): void {
    const totalBits = this.totalBits
    let h0 = 0x811c9dc5
    let h1 = 0x9e3779b9
    let h2 = 0x85ebca6b
    let h3 = 0xc2b2ae35
    for (let i = 0; i < key.length; i++) {
      const c = key.charCodeAt(i)
      h0 = Math.imul(h0 ^ c, 0x01000193)
      h1 = Math.imul(h1 ^ c, 0x27d4eb2d)
      h2 = Math.imul(h2 ^ c, 0x165667b1)
      h3 = Math.imul(h3 ^ c, 0x9e3779b1)
    }
    const b0 = mix32(h0) % totalBits
    const b1 = mix32(h1) % totalBits
    const b2 = mix32(h2) % totalBits
    const b3 = mix32(h3) % totalBits
    this.words[b0 >>> 5]! |= 1 << (b0 & 31)
    this.words[b1 >>> 5]! |= 1 << (b1 & 31)
    this.words[b2 >>> 5]! |= 1 << (b2 & 31)
    this.words[b3 >>> 5]! |= 1 << (b3 & 31)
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
    return bits / this.totalBits
  }
}

function mix32(h: number): number {
  let x = h ^ (h >>> 16)
  x = Math.imul(x, 0x85ebca6b)
  x ^= x >>> 13
  x = Math.imul(x, 0xc2b2ae35)
  x ^= x >>> 16
  return x >>> 0
}
