import { EthereumJSErrorWithoutCode } from '@ethereumjs/util'

const CONTAINER_SIZE = 8192
const MAX_CAPACITY = 1 << 30
const MASK64 = 0xffffffffffffffffn
const WORD_LIMIT = 1n << 256n
/** Copies up to this many bytes use a plain loop instead of a `subarray` view. */
const SMALL_COPY = 64
const EMPTY_BYTES = new Uint8Array(0)

function alignWordEnd(end: number): number {
  if (end <= 0) return 0
  return Math.ceil(end / 32) * 32
}

function nextPowerOfTwo(n: number): number {
  let p = CONTAINER_SIZE
  while (p < n) {
    p <<= 1
  }
  return p
}

function assertNonNegativeInt(name: string, value: number): void {
  if ((value | 0) === value && value >= 0) return
  if (!Number.isInteger(value) || value < 0) {
    throw EthereumJSErrorWithoutCode(
      `Memory offset out of range: ${name} must be a non-negative integer`,
    )
  }
}

/**
 * Geometric-growth memory buffer for the Ethereum Virtual Machine.
 */
export class Memory {
  _store: Uint8Array
  private _view: DataView

  /** Active memory size in 32-byte words (used by `expandGas` / `byteLength`). */
  wordCount: number = 0
  /** Highest cumulative memory expansion cost charged in this frame. */
  highestCost: number = 0

  constructor() {
    this._store = new Uint8Array(CONTAINER_SIZE)
    this._view = new DataView(this._store.buffer, this._store.byteOffset, this._store.byteLength)
  }

  /** Active memory length in bytes (`wordCount * 32`). */
  byteLength(): number {
    return this.wordCount * 32
  }

  /**
   * Computes incremental memory expansion gas for `[offset, offset + size)` and updates
   * `wordCount` / `highestCost` when finite. Returns `Infinity` on overflow.
   */
  expandGas(offset: number, size: number, memGas: number, quadDiv: number): number {
    assertNonNegativeInt('offset', offset)
    assertNonNegativeInt('size', size)
    if (size === 0) {
      return 0
    }
    const end = offset + size
    if (!Number.isSafeInteger(end)) {
      return Number.POSITIVE_INFINITY
    }
    const newWords = Math.ceil(end / 32)
    if (newWords > 2 ** 26) {
      return Number.POSITIVE_INFINITY
    }
    if (newWords <= this.wordCount) {
      return 0
    }
    const cost = newWords * memGas + Math.floor((newWords * newWords) / quadDiv)
    let incremental = cost
    if (cost > this.highestCost) {
      incremental = cost - this.highestCost
      this.highestCost = cost
    }
    this.wordCount = newWords
    return incremental
  }

  private ensure(end: number): void {
    assertNonNegativeInt('end', end)
    const alignedEnd = alignWordEnd(end)
    if (alignedEnd <= this._store.length) {
      return
    }
    if (alignedEnd > MAX_CAPACITY) {
      throw EthereumJSErrorWithoutCode('Memory capacity exceeded')
    }
    const cap = nextPowerOfTwo(alignedEnd)
    const next = new Uint8Array(cap)
    next.set(this._store)
    this._store = next
    this._view = new DataView(next.buffer, next.byteOffset, next.byteLength)
  }

  /**
   * Extends the memory given an offset and size. Rounds extended
   * memory to word-size and grows geometrically.
   */
  extend(offset: number, size: number): void {
    if (size === 0) {
      return
    }
    this.ensure(offset + size)
  }

  /** Reads a 32-byte big-endian word at `offset` with zero allocation. */
  readWord32(offset: number): bigint {
    assertNonNegativeInt('offset', offset)
    this.ensure(offset + 32)
    const v = this._view
    if (
      v.getUint32(offset, false) === 0 &&
      v.getUint32(offset + 4, false) === 0 &&
      v.getUint32(offset + 8, false) === 0 &&
      v.getUint32(offset + 12, false) === 0 &&
      v.getUint32(offset + 16, false) === 0 &&
      v.getUint32(offset + 20, false) === 0
    ) {
      return v.getBigUint64(offset + 24, false)
    }
    return (
      (v.getBigUint64(offset, false) << 192n) |
      (v.getBigUint64(offset + 8, false) << 128n) |
      (v.getBigUint64(offset + 16, false) << 64n) |
      v.getBigUint64(offset + 24, false)
    )
  }

  /** Writes a 256-bit unsigned word as 32 big-endian bytes at `offset` with zero allocation. */
  writeWord32(offset: number, value: bigint): void {
    assertNonNegativeInt('offset', offset)
    if (value < 0n || value >= WORD_LIMIT) {
      throw EthereumJSErrorWithoutCode('Memory word out of range')
    }
    this.ensure(offset + 32)
    const v = this._view
    if (value <= MASK64) {
      v.setUint32(offset, 0)
      v.setUint32(offset + 4, 0)
      v.setUint32(offset + 8, 0)
      v.setUint32(offset + 12, 0)
      v.setUint32(offset + 16, 0)
      v.setUint32(offset + 20, 0)
      v.setBigUint64(offset + 24, value, false)
      return
    }
    // setBigUint64 keeps the low 64 bits, so the shifted words need no mask.
    v.setBigUint64(offset, value >> 192n, false)
    v.setBigUint64(offset + 8, value >> 128n, false)
    v.setBigUint64(offset + 16, value >> 64n, false)
    v.setBigUint64(offset + 24, value, false)
  }

  /** Writes the low 8 bits of `byte` at `offset`. */
  writeByte(offset: number, byte: number): void {
    assertNonNegativeInt('offset', offset)
    this.ensure(offset + 1)
    this._store[offset] = byte & 0xff
  }

  /** Overlap-safe intra-memory copy (`MCOPY`). */
  copyWithin(dst: number, src: number, len: number): void {
    assertNonNegativeInt('dst', dst)
    assertNonNegativeInt('src', src)
    assertNonNegativeInt('len', len)
    if (len === 0) {
      return
    }
    this.ensure(Math.max(dst + len, src + len))
    this._store.copyWithin(dst, src, src + len)
  }

  /** Copies `len` bytes from `src[srcOffset..]` into memory at `offset`, zero-padding past `src.length`. */
  writeSlice(offset: number, src: Uint8Array, srcOffset: number, len: number): void {
    assertNonNegativeInt('offset', offset)
    assertNonNegativeInt('srcOffset', srcOffset)
    assertNonNegativeInt('len', len)
    if (len === 0) {
      return
    }
    this.ensure(offset + len)
    const copyLen = Math.min(len, Math.max(0, src.length - srcOffset))
    const store = this._store
    if (len <= SMALL_COPY) {
      for (let i = 0; i < copyLen; i++) store[offset + i] = src[srcOffset + i]
      for (let i = copyLen; i < len; i++) store[offset + i] = 0
      return
    }
    if (copyLen > 0) {
      store.set(src.subarray(srcOffset, srcOffset + copyLen), offset)
    }
    if (copyLen < len) {
      store.fill(0, offset + copyLen, offset + len)
    }
  }

  /** Copies `len` bytes starting at `offset` into a fresh `Uint8Array`. */
  readSliceCopy(offset: number, len: number): Uint8Array<ArrayBuffer> {
    return this.read(offset, len, false)
  }

  /**
   * Returns a zero-copy subarray view of `len` bytes at `offset`.
   * Invalidated if a subsequent write/extend grows the backing buffer.
   */
  readSliceView(offset: number, len: number): Uint8Array<ArrayBuffer> {
    return this.read(offset, len, true)
  }

  /**
   * Writes a byte array with length `size` to memory, starting from `offset`.
   * @param offset - Starting position
   * @param size - How many bytes to write
   * @param value - Value
   */
  write(offset: number, size: number, value: Uint8Array): void {
    assertNonNegativeInt('offset', offset)
    assertNonNegativeInt('size', size)
    if (size === 0) {
      return
    }

    if (value.length !== size) throw EthereumJSErrorWithoutCode('Invalid value size')
    this.ensure(offset + size)
    if (offset + size > this._store.length)
      throw EthereumJSErrorWithoutCode('Value exceeds memory capacity')

    this._store.set(value, offset)
  }

  /**
   * Reads a memory slice from `offset` through `offset + size`, zero-filling past the current length.
   *
   * @param avoidCopy - When true, return a subarray view instead of copying (caller must not mutate)
   */
  read(offset: number, size: number, avoidCopy?: boolean): Uint8Array<ArrayBuffer> {
    assertNonNegativeInt('offset', offset)
    assertNonNegativeInt('size', size)
    if (size === 0) {
      return (avoidCopy === true ? EMPTY_BYTES : new Uint8Array(0)) as Uint8Array<ArrayBuffer>
    }
    this.ensure(offset + size)

    const loaded = this._store.subarray(offset, offset + size) as Uint8Array<ArrayBuffer>
    if (avoidCopy === true) {
      return loaded
    }
    const returnBytes = new Uint8Array(size)
    // Copy the stored "buffer" from memory into the return Uint8Array
    returnBytes.set(loaded)

    return returnBytes
  }
}
