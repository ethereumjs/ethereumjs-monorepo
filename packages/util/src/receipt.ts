import { type Input, RLP } from '@ethereumjs/rlp'
import { keccak_256 } from '@noble/hashes/sha3.js'

import { buildLogsBloom } from './bloom.ts'
import { bytesToInt, concatBytes } from './bytes.ts'

/** Parsed fields from an `eth/68` or `eth/69` wire receipt entry. */
export type WireReceipt = {
  txType: number
  postStateOrStatus: Uint8Array
  cumulativeGasUsed: Uint8Array
  /** Present on `eth/68` wire tuples that include a 256-byte bloom. */
  logsBloom?: Uint8Array
  logs: unknown[]
}

function decodeReceiptTuple(
  raw: readonly unknown[],
  forcedTxType?: number,
): WireReceipt | undefined {
  if (raw.length !== 4) return undefined

  // eth/68 receipt tuple: [postStateOrStatus, cumulativeGasUsed, logsBloom(256), logs]
  if (raw[2] instanceof Uint8Array && raw[2].length === 256) {
    if (
      !(raw[0] instanceof Uint8Array) ||
      !(raw[1] instanceof Uint8Array) ||
      !Array.isArray(raw[3])
    ) {
      return undefined
    }
    return {
      txType: forcedTxType ?? 0,
      postStateOrStatus: raw[0],
      cumulativeGasUsed: raw[1],
      logsBloom: raw[2],
      logs: raw[3],
    }
  }

  // Typed canonical receipt bytes (type || rlp(...)) must always carry a 256-byte bloom.
  if (forcedTxType !== undefined) return undefined

  // eth/69 receipt tuple: [txType, postStateOrStatus, cumulativeGasUsed, logs]
  const [txTypeRaw, statusRaw, cumGasRaw, logsRaw] = raw
  if (
    !(txTypeRaw instanceof Uint8Array) ||
    txTypeRaw.length > 1 ||
    !(statusRaw instanceof Uint8Array) ||
    !(cumGasRaw instanceof Uint8Array) ||
    !Array.isArray(logsRaw)
  ) {
    return undefined
  }
  const txType = txTypeRaw.length === 0 ? 0 : bytesToInt(txTypeRaw)
  if (txType > 0x7f) return undefined
  return {
    txType,
    postStateOrStatus: statusRaw,
    cumulativeGasUsed: cumGasRaw,
    logs: logsRaw,
  }
}

/**
 * Decode one wire receipt without throwing.
 *
 * Supports legacy RLP lists, typed `type || rlp`, and raw canonical trie leaf bytes.
 */
export function decodeWireReceipt(raw: unknown): WireReceipt | undefined {
  if (raw instanceof Uint8Array) {
    if (raw.length === 0) return undefined
    const first = raw[0]!
    if (first >= 0x01 && first <= 0x7f) {
      let payload: unknown
      try {
        payload = RLP.decode(raw.subarray(1))
      } catch {
        return undefined
      }
      if (!Array.isArray(payload)) return undefined
      return decodeReceiptTuple(payload, first)
    }
    if (first >= 0xc0) {
      let payload: unknown
      try {
        payload = RLP.decode(raw)
      } catch {
        return undefined
      }
      if (!Array.isArray(payload)) return undefined
      return decodeReceiptTuple(payload)
    }
    return undefined
  }
  if (!Array.isArray(raw)) return undefined
  return decodeReceiptTuple(raw)
}

/**
 * Encode the canonical receipt-trie leaf bytes for hashing into `header.receiptTrie`.
 *
 * Rebuilds the 256-byte bloom for `eth/69` receipts that omit it on the wire.
 */
export function encodeCanonicalReceiptLeaf(
  raw: unknown,
  keccak256Fn: (msg: Uint8Array) => Uint8Array = keccak_256,
): Uint8Array | undefined {
  if (raw instanceof Uint8Array) {
    return raw.length > 0 ? raw : undefined
  }
  if (!Array.isArray(raw) || raw.length !== 4) return undefined

  if (raw[2] instanceof Uint8Array && raw[2].length === 256) {
    if (
      !(raw[0] instanceof Uint8Array) ||
      !(raw[1] instanceof Uint8Array) ||
      !Array.isArray(raw[3])
    ) {
      return undefined
    }
    return RLP.encode(raw as Input)
  }

  const decoded = decodeWireReceipt(raw)
  if (decoded === undefined) return undefined
  const bloom = decoded.logsBloom ?? buildLogsBloom(decoded.logs, keccak256Fn)
  if (bloom === undefined) return undefined
  const inner = RLP.encode([
    decoded.postStateOrStatus,
    decoded.cumulativeGasUsed,
    bloom,
    decoded.logs as Input,
  ])
  return decoded.txType === 0 ? inner : concatBytes(Uint8Array.from([decoded.txType]), inner)
}
