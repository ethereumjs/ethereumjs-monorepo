const INITIAL_CAPACITY = 1024
const MAX_CAPACITY = 1 << 28

function parseHexNibble(code: number): number {
  if (code >= 48 && code <= 57) return code - 48
  if (code >= 97 && code <= 102) return code - 87
  if (code >= 65 && code <= 70) return code - 55
  return -1
}

function parseHexWord32(hex: string, offset: number): number {
  let acc = 0
  for (let i = 0; i < 8; i++) {
    const n = parseHexNibble(hex.charCodeAt(offset + i))
    if (n < 0) return -1
    acc = (acc << 4) | n
  }
  return acc >>> 0
}

/** MurmurHash3 32-bit finalizer. */
function mix32(h: number): number {
  let x = h ^ (h >>> 16)
  x = Math.imul(x, 0x85ebca6b)
  x ^= x >>> 13
  x = Math.imul(x, 0xc2b2ae35)
  x ^= x >>> 16
  return x >>> 0
}

function randomSeed(): number {
  const buf = new Uint32Array(1)
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(buf)
    return buf[0]!
  }
  return (Math.random() * 0x100000000) >>> 0
}

/**
 * Zero-GC open-addressed 128-bit hash set backed by a single flat `Uint32Array`.
 *
 * Stores the first 16 bytes (128 bits) of 32-byte keccak256 hashes (code hashes / account
 * hashes) with zero JS heap objects and zero per-lookup allocations. At 2.6M Sepolia entries
 * the table occupies a flat 64 MiB `ArrayBuffer` (4,194,304 slots x 16 bytes, ~62% load),
 * eliminating V8 Map GC churn and shard-index disk thrashing on resume scans.
 *
 * Slots are chosen from the first two key words mixed with a random per-instance seed, so
 * keys ground to share low hash bits cannot be aimed at one probe chain.
 */
export class CompactHash128Set {
  private readonly initialCapacity: number
  private readonly seed = randomSeed()
  private capacity: number
  private table: Uint32Array
  private tableCount = 0
  private hasZero = false
  private count = 0

  constructor(initialCapacity = INITIAL_CAPACITY) {
    if (
      !Number.isFinite(initialCapacity) ||
      initialCapacity < 0 ||
      initialCapacity > MAX_CAPACITY
    ) {
      throw new RangeError(
        `initialCapacity must be a finite number in [0, ${MAX_CAPACITY}], got ${initialCapacity}`,
      )
    }
    let cap = 16
    while (cap < initialCapacity) cap *= 2
    this.initialCapacity = cap
    this.capacity = cap
    this.table = new Uint32Array(cap * 4)
  }

  private slotFor(w0: number, w1: number, mask: number): number {
    return mix32(mix32((w0 ^ this.seed) >>> 0) ^ w1) & mask
  }

  get size(): number {
    return this.count
  }

  byteLength(): number {
    return this.table.byteLength
  }

  clear(): void {
    if (this.capacity !== this.initialCapacity) {
      this.capacity = this.initialCapacity
      this.table = new Uint32Array(this.initialCapacity * 4)
    } else if (this.tableCount > 0) {
      this.table.fill(0)
    }
    this.tableCount = 0
    this.hasZero = false
    this.count = 0
  }

  addBytes(bytes: Uint8Array, offset = 0): boolean {
    if (offset < 0 || offset + 16 > bytes.length) return false
    const w0 =
      ((bytes[offset]! << 24) |
        (bytes[offset + 1]! << 16) |
        (bytes[offset + 2]! << 8) |
        bytes[offset + 3]!) >>>
      0
    const w1 =
      ((bytes[offset + 4]! << 24) |
        (bytes[offset + 5]! << 16) |
        (bytes[offset + 6]! << 8) |
        bytes[offset + 7]!) >>>
      0
    const w2 =
      ((bytes[offset + 8]! << 24) |
        (bytes[offset + 9]! << 16) |
        (bytes[offset + 10]! << 8) |
        bytes[offset + 11]!) >>>
      0
    const w3 =
      ((bytes[offset + 12]! << 24) |
        (bytes[offset + 13]! << 16) |
        (bytes[offset + 14]! << 8) |
        bytes[offset + 15]!) >>>
      0
    return this.addWords(w0, w1, w2, w3)
  }

  hasBytes(bytes: Uint8Array, offset = 0): boolean {
    if (this.count === 0 || offset < 0 || offset + 16 > bytes.length) return false
    const w0 =
      ((bytes[offset]! << 24) |
        (bytes[offset + 1]! << 16) |
        (bytes[offset + 2]! << 8) |
        bytes[offset + 3]!) >>>
      0
    const w1 =
      ((bytes[offset + 4]! << 24) |
        (bytes[offset + 5]! << 16) |
        (bytes[offset + 6]! << 8) |
        bytes[offset + 7]!) >>>
      0
    const w2 =
      ((bytes[offset + 8]! << 24) |
        (bytes[offset + 9]! << 16) |
        (bytes[offset + 10]! << 8) |
        bytes[offset + 11]!) >>>
      0
    const w3 =
      ((bytes[offset + 12]! << 24) |
        (bytes[offset + 13]! << 16) |
        (bytes[offset + 14]! << 8) |
        bytes[offset + 15]!) >>>
      0
    return this.hasWords(w0, w1, w2, w3)
  }

  addHex(hex: string): boolean {
    const start = hex.length >= 2 && hex[0] === '0' && (hex[1] === 'x' || hex[1] === 'X') ? 2 : 0
    if (hex.length - start < 32) return false
    const w0 = parseHexWord32(hex, start)
    const w1 = parseHexWord32(hex, start + 8)
    const w2 = parseHexWord32(hex, start + 16)
    const w3 = parseHexWord32(hex, start + 24)
    if (w0 < 0 || w1 < 0 || w2 < 0 || w3 < 0) return false
    return this.addWords(w0, w1, w2, w3)
  }

  hasHex(hex: string): boolean {
    if (this.count === 0) return false
    const start = hex.length >= 2 && hex[0] === '0' && (hex[1] === 'x' || hex[1] === 'X') ? 2 : 0
    if (hex.length - start < 32) return false
    const w0 = parseHexWord32(hex, start)
    const w1 = parseHexWord32(hex, start + 8)
    const w2 = parseHexWord32(hex, start + 16)
    const w3 = parseHexWord32(hex, start + 24)
    if (w0 < 0 || w1 < 0 || w2 < 0 || w3 < 0) return false
    return this.hasWords(w0, w1, w2, w3)
  }

  private addWords(w0: number, w1: number, w2: number, w3: number): boolean {
    if ((w0 | w1 | w2 | w3) === 0) {
      if (this.hasZero) return false
      this.hasZero = true
      this.count += 1
      return true
    }
    if ((this.tableCount + 1) * 10 > this.capacity * 7) {
      this.grow()
    }
    const table = this.table
    const mask = this.capacity - 1
    let slot = this.slotFor(w0, w1, mask)
    while (true) {
      const base = slot * 4
      const t0 = table[base]!
      const t1 = table[base + 1]!
      const t2 = table[base + 2]!
      const t3 = table[base + 3]!
      if ((t0 | t1 | t2 | t3) === 0) {
        table[base] = w0
        table[base + 1] = w1
        table[base + 2] = w2
        table[base + 3] = w3
        this.tableCount += 1
        this.count += 1
        return true
      }
      if (t0 === w0 && t1 === w1 && t2 === w2 && t3 === w3) {
        return false
      }
      slot = (slot + 1) & mask
    }
  }

  private hasWords(w0: number, w1: number, w2: number, w3: number): boolean {
    if ((w0 | w1 | w2 | w3) === 0) return this.hasZero
    const table = this.table
    const mask = this.capacity - 1
    let slot = this.slotFor(w0, w1, mask)
    while (true) {
      const base = slot * 4
      const t0 = table[base]!
      const t1 = table[base + 1]!
      const t2 = table[base + 2]!
      const t3 = table[base + 3]!
      if ((t0 | t1 | t2 | t3) === 0) return false
      if (t0 === w0 && t1 === w1 && t2 === w2 && t3 === w3) return true
      slot = (slot + 1) & mask
    }
  }

  private grow(): void {
    const oldTable = this.table
    const oldCap = this.capacity
    const nextCap = oldCap * 2
    const nextTable = new Uint32Array(nextCap * 4)
    const mask = nextCap - 1
    for (let i = 0; i < oldCap; i++) {
      const oldBase = i * 4
      const w0 = oldTable[oldBase]!
      const w1 = oldTable[oldBase + 1]!
      const w2 = oldTable[oldBase + 2]!
      const w3 = oldTable[oldBase + 3]!
      if ((w0 | w1 | w2 | w3) === 0) continue
      let slot = this.slotFor(w0, w1, mask)
      while (true) {
        const base = slot * 4
        if (
          (nextTable[base]! |
            nextTable[base + 1]! |
            nextTable[base + 2]! |
            nextTable[base + 3]!) ===
          0
        ) {
          nextTable[base] = w0
          nextTable[base + 1] = w1
          nextTable[base + 2] = w2
          nextTable[base + 3] = w3
          break
        }
        slot = (slot + 1) & mask
      }
    }
    this.capacity = nextCap
    this.table = nextTable
  }
}
