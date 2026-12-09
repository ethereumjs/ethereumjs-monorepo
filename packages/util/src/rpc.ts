import { bytesToHex, hexToBigInt, hexToBytes } from './bytes.ts'
import { isHexString } from './internal.ts'
import type { PrefixedHexString } from './types.ts'

/** Canonical JSON-RPC `QUANTITY` encoding (`0x0` for zero, no leading zero digits). */
export function toRpcQuantity(n: bigint | number): PrefixedHexString {
  const v = typeof n === 'number' ? BigInt(n) : n
  if (v <= 0n) return '0x0'
  return `0x${v.toString(16)}` as PrefixedHexString
}

export type ParseRpcQuantityOpts = {
  max?: bigint
}

/**
 * Strict Ethereum JSON-RPC `QUANTITY` parsing (`0x`-prefixed, no leading zeros except `0x0`).
 */
export function parseRpcQuantity(hex: unknown, opts?: ParseRpcQuantityOpts): bigint | undefined {
  if (typeof hex !== 'string' || !hex.startsWith('0x')) return undefined
  if (hex === '0x') return undefined
  if (hex.length > 3 && hex[2] === '0') return undefined
  if (!isHexString(hex)) return undefined
  let value: bigint
  try {
    value = hexToBigInt(hex as PrefixedHexString)
  } catch {
    return undefined
  }
  if (value < 0n) return undefined
  if (opts?.max !== undefined && value > opts.max) return undefined
  return value
}

/** Canonical JSON-RPC `DATA` encoding (empty byte string is `0x`). */
export function toRpcData(bytes: Uint8Array): PrefixedHexString {
  if (bytes.length === 0) return '0x'
  return bytesToHex(bytes)
}

export type ParseRpcDataOpts = {
  maxBytes?: number
  exactBytes?: number
}

/**
 * Strict JSON-RPC `DATA` parsing (`0x`-prefixed hex).
 */
export function parseRpcData(hex: unknown, opts?: ParseRpcDataOpts): Uint8Array | undefined {
  if (typeof hex !== 'string' || !hex.startsWith('0x')) return undefined
  if (!isHexString(hex)) return undefined
  try {
    const raw = hexToBytes(hex as PrefixedHexString)
    if (opts?.exactBytes !== undefined && raw.length !== opts.exactBytes) return undefined
    if (opts?.maxBytes !== undefined && raw.length > opts.maxBytes) return undefined
    return raw
  } catch {
    return undefined
  }
}
