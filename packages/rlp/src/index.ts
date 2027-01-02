import { EthereumJSErrorWithoutCode } from './errors.ts'

export * from './errors.ts'

/**
 * Value accepted by {@link encode} and {@link decode}: bytes, unsigned integers, nested lists, or nullish scalars.
 *
 * `0x`-prefixed strings are hex; other strings are UTF-8. `null` and `undefined` encode as empty byte strings.
 */
export type Input = string | number | bigint | Uint8Array | Array<Input> | null | undefined

/** Tree of byte strings produced when {@link decode} expands RLP lists (leaves are `Uint8Array`). */
export type NestedUint8Array = Array<Uint8Array | NestedUint8Array>

/** One decoded RLP item plus any following bytes ({@link decode} with `stream: true`). */
export interface Decoded {
  /** Top-level payload: raw bytes for a string item, or nested arrays for a list. */
  data: Uint8Array | NestedUint8Array
  /** Bytes after the decoded item; empty when the input ended exactly on an item boundary. */
  remainder: Uint8Array
}

/**
 * Parse integers. Check if there is no leading zeros
 * @param v The value to parse
 */
function decodeLength(v: Uint8Array): number {
  if (v[0] === 0) {
    throw EthereumJSErrorWithoutCode('invalid RLP: extra zeros')
  }
  return parseHexByte(bytesToHex(v))
}

function encodeLength(len: number, offset: number): Uint8Array {
  if (len < 56) {
    return Uint8Array.from([len + offset])
  }
  const hexLength = numberToHex(len)
  const lLength = hexLength.length / 2
  const firstByte = numberToHex(offset + 55 + lLength)
  return Uint8Array.from(hexToBytes(firstByte + hexLength))
}

/**
 * Slices a Uint8Array, throws if the slice goes out-of-bounds of the Uint8Array.
 * E.g. `safeSlice(hexToBytes('aa'), 1, 2)` will throw.
 */
function safeSlice(input: Uint8Array, start: number, end: number) {
  if (end > input.length) {
    throw EthereumJSErrorWithoutCode(
      'invalid RLP (safeSlice): end slice of Uint8Array out-of-bounds',
    )
  }
  return input.slice(start, end)
}

/**
 * Like {@link safeSlice}, but returns a view instead of a copy.
 *
 * Used for list payloads: copying them would duplicate all nested data once per nesting level.
 */
function safeSubarray(input: Uint8Array, start: number, end: number) {
  if (end > input.length) {
    throw EthereumJSErrorWithoutCode(
      'invalid RLP (safeSlice): end slice of Uint8Array out-of-bounds',
    )
  }
  return input.subarray(start, end)
}

/** Maximum list nesting accepted by {@link decode}, so crafted input cannot exhaust the call stack. */
const MAX_DECODE_DEPTH = 1024

/** Decode an input with RLP. `depth` is the number of lists the input is nested in. */
function _decode(input: Uint8Array, depth = 0): Decoded {
  let length: number, lLength: number, data: Uint8Array, innerRemainder: Uint8Array, d: Decoded
  const decoded = []
  const firstByte = input[0]

  if (firstByte <= 0x7f) {
    // a single byte whose value is in the [0x00, 0x7f] range, that byte is its own RLP encoding.
    return {
      data: input.slice(0, 1),
      remainder: input.subarray(1),
    }
  } else if (firstByte <= 0xb7) {
    // string is 0-55 bytes long. A single byte with value 0x80 plus the length of the string followed by the string
    // The range of the first byte is [0x80, 0xb7]
    length = firstByte - 0x7f

    // set 0x80 null to 0
    if (firstByte === 0x80) {
      data = Uint8Array.from([])
    } else {
      data = safeSlice(input, 1, length)
    }

    if (length === 2 && data[0] < 0x80) {
      throw EthereumJSErrorWithoutCode(
        'invalid RLP encoding: invalid prefix, single byte < 0x80 are not prefixed',
      )
    }

    return {
      data,
      remainder: input.subarray(length),
    }
  } else if (firstByte <= 0xbf) {
    // string is greater than 55 bytes long. A single byte with the value (0xb7 plus the length of the length),
    // followed by the length, followed by the string
    lLength = firstByte - 0xb6
    if (input.length - 1 < lLength) {
      throw EthereumJSErrorWithoutCode('invalid RLP: not enough bytes for string length')
    }
    length = decodeLength(safeSlice(input, 1, lLength))
    if (length <= 55) {
      throw EthereumJSErrorWithoutCode('invalid RLP: expected string length to be greater than 55')
    }
    data = safeSlice(input, lLength, length + lLength)

    return {
      data,
      remainder: input.subarray(length + lLength),
    }
  }

  if (depth >= MAX_DECODE_DEPTH) {
    throw EthereumJSErrorWithoutCode(
      `invalid RLP: lists nested deeper than ${MAX_DECODE_DEPTH} levels`,
    )
  }

  if (firstByte <= 0xf7) {
    // a list between 0-55 bytes long
    length = firstByte - 0xbf
    innerRemainder = safeSubarray(input, 1, length)
    while (innerRemainder.length) {
      d = _decode(innerRemainder, depth + 1)
      decoded.push(d.data)
      innerRemainder = d.remainder
    }

    return {
      data: decoded,
      remainder: input.subarray(length),
    }
  } else {
    // a list over 55 bytes long
    lLength = firstByte - 0xf6
    length = decodeLength(safeSlice(input, 1, lLength))
    if (length < 56) {
      throw EthereumJSErrorWithoutCode('invalid RLP: encoded list too short')
    }
    const totalLength = lLength + length
    if (totalLength > input.length) {
      throw EthereumJSErrorWithoutCode('invalid RLP: total length is larger than the data')
    }

    innerRemainder = safeSubarray(input, lLength, totalLength)

    while (innerRemainder.length) {
      d = _decode(innerRemainder, depth + 1)
      decoded.push(d.data)
      innerRemainder = d.remainder
    }

    return {
      data: decoded,
      remainder: input.subarray(totalLength),
    }
  }
}

const cachedHexes = Array.from({ length: 256 }, (_v, i) => i.toString(16).padStart(2, '0'))
function bytesToHex(uint8a: Uint8Array): string {
  // Pre-caching chars with `cachedHexes` speeds this up 6x
  let hex = ''
  for (let i = 0; i < uint8a.length; i++) {
    hex += cachedHexes[uint8a[i]]
  }
  return hex
}

function parseHexByte(hexByte: string): number {
  const byte = Number.parseInt(hexByte, 16)
  if (Number.isNaN(byte)) throw EthereumJSErrorWithoutCode('Invalid byte sequence')
  return byte
}

// Borrowed from @noble/curves to avoid dependency
// Original code here - https://github.com/paulmillr/noble-curves/blob/d0a8d2134c5737d9d0aa81be13581cd416ebdeb4/src/abstract/utils.ts#L63-L91
const asciis = { _0: 48, _9: 57, _A: 65, _F: 70, _a: 97, _f: 102 } as const
function asciiToBase16(char: number): number | undefined {
  if (char >= asciis._0 && char <= asciis._9) return char - asciis._0
  if (char >= asciis._A && char <= asciis._F) return char - (asciis._A - 10)
  if (char >= asciis._a && char <= asciis._f) return char - (asciis._a - 10)
  return
}

/**
 * Convert a hex string (with or without `0x`) into bytes.
 *
 * @example hexToBytes('0xcafe0123') // Uint8Array.from([0xca, 0xfe, 0x01, 0x23])
 * @throws If the input is not valid hex or has an odd number of nibbles
 */
export function hexToBytes(hex: string): Uint8Array {
  if (typeof hex !== 'string')
    throw EthereumJSErrorWithoutCode('hex string expected, got ' + typeof hex)
  if (hex.slice(0, 2) === '0x') hex = hex.slice(2)
  const hl = hex.length
  const al = hl / 2
  if (hl % 2)
    throw EthereumJSErrorWithoutCode('padded hex string expected, got unpadded hex of length ' + hl)
  const array = new Uint8Array(al)
  for (let ai = 0, hi = 0; ai < al; ai++, hi += 2) {
    const n1 = asciiToBase16(hex.charCodeAt(hi))
    const n2 = asciiToBase16(hex.charCodeAt(hi + 1))
    if (n1 === undefined || n2 === undefined) {
      const char = hex[hi] + hex[hi + 1]
      throw EthereumJSErrorWithoutCode(
        'hex string expected, got non-hex character "' + char + '" at index ' + hi,
      )
    }
    array[ai] = n1 * 16 + n2
  }
  return array
}

/** Concatenates two Uint8Arrays into one. */
function concatBytes(...arrays: Uint8Array[]): Uint8Array {
  if (arrays.length === 1) return arrays[0]
  const length = arrays.reduce((a, arr) => a + arr.length, 0)
  const result = new Uint8Array(length)
  for (let i = 0, pad = 0; i < arrays.length; i++) {
    const arr = arrays[i]
    result.set(arr, pad)
    pad += arr.length
  }
  return result
}

// Global symbols in both browsers and Node.js since v11
// See https://github.com/microsoft/TypeScript/issues/31535
declare const TextEncoder: any

function utf8ToBytes(utf: string): Uint8Array {
  return new TextEncoder().encode(utf)
}

/** Transform an integer into its hexadecimal value */
function numberToHex(integer: number | bigint): string {
  if (typeof integer === 'number') {
    // NaN / Infinity / floats must not fall through: `!NaN` is true, so the
    // empty-bytes shortcut in toBytes would otherwise encode them as 0x80.
    if (!Number.isInteger(integer) || !Number.isSafeInteger(integer) || integer < 0) {
      throw EthereumJSErrorWithoutCode('Invalid integer as argument, must be unsigned!')
    }
  } else if (integer < 0n) {
    throw EthereumJSErrorWithoutCode('Invalid integer as argument, must be unsigned!')
  }
  const hex = integer.toString(16)
  return hex.length % 2 ? `0${hex}` : hex
}

/** Pad a string to be even */
function padToEven(a: string): string {
  return a.length % 2 ? `0${a}` : a
}

/** Check if a string is prefixed by 0x */
function isHexString(str: string): boolean {
  return str.length >= 2 && str[0] === '0' && str[1] === 'x'
}

/** Removes 0x from a given String */
function stripHexPrefix(str: string): string {
  if (typeof str !== 'string') {
    return str
  }
  return isHexString(str) ? str.slice(2) : str
}

/** Transform anything into a Uint8Array */
function toBytes(v: Input): Uint8Array {
  if (v instanceof Uint8Array) {
    return v
  }
  if (typeof v === 'string') {
    if (isHexString(v)) {
      return hexToBytes(padToEven(stripHexPrefix(v)))
    }
    return utf8ToBytes(v)
  }
  if (typeof v === 'number' || typeof v === 'bigint') {
    // Validate before the falsy shortcut: `!NaN === true` would otherwise
    // encode NaN as the empty byte string (0x80).
    if (typeof v === 'number') {
      if (!Number.isInteger(v) || !Number.isSafeInteger(v) || v < 0) {
        throw EthereumJSErrorWithoutCode('Invalid integer as argument, must be unsigned!')
      }
    } else if (v < 0n) {
      throw EthereumJSErrorWithoutCode('Invalid integer as argument, must be unsigned!')
    }
    if (!v) {
      return Uint8Array.from([])
    }
    return hexToBytes(numberToHex(v))
  }
  if (v === null || v === undefined) {
    return Uint8Array.from([])
  }
  throw EthereumJSErrorWithoutCode('toBytes: received unsupported type ' + typeof v)
}

/**
 * RLP-encode a scalar or nested list per the Ethereum RLP rules.
 *
 * Unsigned integers use minimal big-endian bytes (no leading zero bytes). Single bytes below `0x80` are unwrapped.
 *
 * @throws If a `number` is negative, non-integer, or outside `Number.isSafeInteger`
 * @see https://ethereum.org/en/developers/docs/data-structures-and-encoding/rlp/
 */
export function encode(input: Input): Uint8Array {
  if (Array.isArray(input)) {
    const output: Uint8Array[] = []
    let outputLength = 0
    for (let i = 0; i < input.length; i++) {
      const encoded = encode(input[i])
      output.push(encoded)
      outputLength += encoded.length
    }
    return concatBytes(encodeLength(outputLength, 192), ...output)
  }
  const inputBuf = toBytes(input)
  if (inputBuf.length === 1 && inputBuf[0] < 128) {
    return inputBuf
  }
  return concatBytes(encodeLength(inputBuf.length, 128), inputBuf)
}

/** RLP-decode exactly one top-level item; throws if trailing bytes remain (`stream` defaults to false). */
export function decode(input: Input, stream?: false): Uint8Array | NestedUint8Array
/** RLP-decode one top-level item and return {@link Decoded} so callers can parse concatenated payloads. */
export function decode(input: Input, stream?: true): Decoded
/**
 * RLP-decode a byte payload, optionally allowing trailing bytes after the first item.
 *
 * Does not accept raw `number` or `bigint` (use encoded bytes or `decode(encode(n))`). Empty/null input yields an empty `Uint8Array`.
 *
 * @param stream When `true`, return {@link Decoded}; when `false`, require `remainder` to be empty
 * @throws On invalid RLP, lists nested deeper than 1024 levels, numeric `input`, or non-stream mode with leftover bytes
 * @see https://ethereum.org/en/developers/docs/data-structures-and-encoding/rlp/
 */
export function decode(input: Input, stream = false): Uint8Array | NestedUint8Array | Decoded {
  // encode() accepts number/bigint as integer values. decode() must not treat them as
  // raw RLP byte streams via toBytes(); that made decode(128) look like empty string
  // (0x80) and decode(192) look like empty list (0xc0). See #4456.
  if (typeof input === 'number' || typeof input === 'bigint') {
    throw EthereumJSErrorWithoutCode(
      'RLP decode does not accept number/bigint; pass encoded bytes (or decode(encode(n)))',
    )
  }

  if (typeof input === 'undefined' || input === null || (input as any).length === 0) {
    return Uint8Array.from([])
  }

  const inputBytes = toBytes(input)
  const decoded = _decode(inputBytes)

  if (stream) {
    return {
      data: decoded.data,
      remainder: decoded.remainder.slice(),
    }
  }
  if (decoded.remainder.length !== 0) {
    throw EthereumJSErrorWithoutCode('invalid RLP: remainder must be zero')
  }

  return decoded.data
}

/**
 * Hex/UTF-8 helpers used internally by {@link encode} and {@link decode}.
 *
 * `hexToBytes` matches the standalone export; other entries are the same routines the codec uses.
 */
export const utils = {
  bytesToHex,
  concatBytes,
  hexToBytes,
  utf8ToBytes,
}

/** `{ encode, decode }` alias for default-import ergonomics. */
export const RLP = { encode, decode }
