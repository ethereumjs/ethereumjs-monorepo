import { EthereumJSErrorWithoutCode } from '@ethereumjs/util'

const INITIAL_CAPACITY = 4096
const MAX_CAPACITY = 1 << 30
const MASK64 = 0xffffffffffffffffn
const EMPTY_BYTES = new Uint8Array(0)

function alignWordEnd(end: number): number {
  if (end <= 0) return 0
  return Math.ceil(end / 32) * 32
}

function nextPowerOfTwo(n: number): number {
  let p = 1
  while (p < n) {
    p <<= 1
  }
  return p
}

function rangeError(msg: string): never {
  throw EthereumJSErrorWithoutCode(`BinaryMemory offset out of range: ${msg}`)
}

function assertNonNegativeInt(name: string, value: number): void {
  if (!Number.isInteger(value) || value < 0) {
    rangeError(`${name} must be a non-negative integer`)
  }
}

/**
 * Geometric-growth memory buffer for the binary EVM interpreter.
 */
export class BinaryMemory {
  wordCount: number
  highestCost: number

  private _store: Uint8Array
  private _view: DataView

  constructor() {
    this.wordCount = 0
    this.highestCost = 0
    this._store = new Uint8Array(INITIAL_CAPACITY)
    this._view = new DataView(this._store.buffer, this._store.byteOffset, this._store.byteLength)
  }

  byteLength(): number {
    return this.wordCount * 32
  }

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
    const need = Math.max(INITIAL_CAPACITY, alignedEnd)
    if (need <= this._store.length) {
      return
    }
    if (need > MAX_CAPACITY) {
      throw EthereumJSErrorWithoutCode('BinaryMemory capacity exceeded')
    }
    const cap = nextPowerOfTwo(need)
    const next = new Uint8Array(cap)
    next.set(this._store)
    this._store = next
    this._view = new DataView(next.buffer, next.byteOffset, next.byteLength)
  }

  readWord32(offset: number): bigint {
    assertNonNegativeInt('offset', offset)
    this.ensure(offset + 32)
    const v = this._view
    const o = offset
    return (
      (v.getBigUint64(o, false) << 192n) |
      (v.getBigUint64(o + 8, false) << 128n) |
      (v.getBigUint64(o + 16, false) << 64n) |
      v.getBigUint64(o + 24, false)
    )
  }

  writeWord32(offset: number, value: bigint): void {
    assertNonNegativeInt('offset', offset)
    if (value < 0n || value >= 2n ** 256n) {
      throw EthereumJSErrorWithoutCode('BinaryMemory word out of range')
    }
    this.ensure(offset + 32)
    const v = this._view
    const o = offset
    v.setBigUint64(o, (value >> 192n) & MASK64, false)
    v.setBigUint64(o + 8, (value >> 128n) & MASK64, false)
    v.setBigUint64(o + 16, (value >> 64n) & MASK64, false)
    v.setBigUint64(o + 24, value & MASK64, false)
  }

  writeByte(offset: number, byte: number): void {
    assertNonNegativeInt('offset', offset)
    this.ensure(offset + 1)
    this._store[offset] = byte & 0xff
  }

  copyWithin(dst: number, src: number, len: number): void {
    assertNonNegativeInt('dst', dst)
    assertNonNegativeInt('src', src)
    assertNonNegativeInt('len', len)
    if (len === 0) {
      return
    }
    const end = Math.max(dst + len, src + len)
    this.ensure(end)
    this._store.copyWithin(dst, src, src + len)
  }

  writeSlice(offset: number, src: Uint8Array, srcOffset: number, len: number): void {
    assertNonNegativeInt('offset', offset)
    assertNonNegativeInt('srcOffset', srcOffset)
    assertNonNegativeInt('len', len)
    if (len === 0) {
      return
    }
    this.ensure(offset + len)
    const copyLen = Math.min(len, Math.max(0, src.length - srcOffset))
    if (copyLen > 0) {
      this._store.set(src.subarray(srcOffset, srcOffset + copyLen), offset)
    }
    if (copyLen < len) {
      this._store.fill(0, offset + copyLen, offset + len)
    }
  }

  readSliceCopy(offset: number, len: number): Uint8Array {
    return this.read(offset, len, false)
  }

  /**
   * Returns a subarray view; invalid after a later buffer grow.
   */
  readSliceView(offset: number, len: number): Uint8Array {
    return this.read(offset, len, true)
  }

  write(offset: number, size: number, value: Uint8Array): void {
    assertNonNegativeInt('offset', offset)
    assertNonNegativeInt('size', size)
    if (size === 0) {
      return
    }
    if (value.length !== size) {
      throw EthereumJSErrorWithoutCode('Invalid value size')
    }
    this.ensure(offset + size)
    this._store.set(value, offset)
  }

  read(offset: number, size: number, avoidCopy?: boolean): Uint8Array {
    assertNonNegativeInt('offset', offset)
    assertNonNegativeInt('size', size)
    if (size === 0) {
      return avoidCopy === true ? EMPTY_BYTES : new Uint8Array(0)
    }
    this.ensure(offset + size)
    const loaded = this._store.subarray(offset, offset + size)
    if (avoidCopy === true) {
      return loaded
    }
    const returnBytes = new Uint8Array(size)
    returnBytes.set(loaded)
    return returnBytes
  }
}
