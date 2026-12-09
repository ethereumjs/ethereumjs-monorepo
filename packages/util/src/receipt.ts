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

/**
 * Decode one wire receipt without throwing.
 *
 * Supports legacy RLP lists, typed `type || rlp`, and raw canonical trie leaf bytes.
 */
export function decodeWireReceipt(raw: unknown): WireReceipt | undefined {
  if (raw instanceof Uint8Array) {
    if (raw.length === 0) return undefined
    let payload: unknown = raw
    let txType = 0
    if (raw[0]! <= 0x7f) {
      txType = raw[0]!
      try {
        payload = RLP.decode(raw.subarray(1))
      } catch {
        return undefined
      }
    }
    if (!Array.isArray(payload) || payload.length < 3) return undefined
    const isEth69 =
      payload.length === 4 &&
      payload[2] instanceof Uint8Array &&
      (payload[2] as Uint8Array).length !== 256
    if (isEth69) {
      const [txTypeRaw, status, cumGas, logs] = payload
      if (
        !(txTypeRaw instanceof Uint8Array) ||
        !(status instanceof Uint8Array) ||
        !(cumGas instanceof Uint8Array) ||
        !Array.isArray(logs)
      ) {
        return undefined
      }
      const type = txTypeRaw.length === 0 ? 0 : bytesToInt(txTypeRaw)
      return {
        txType: txType === 0 ? type : txType,
        postStateOrStatus: status,
        cumulativeGasUsed: cumGas,
        logs,
      }
    }
    const status = payload[0]
    const cumGas = payload[1]
    const bloomMaybe = payload[2]
    const logs = payload[payload.length - 1]
    if (
      !(status instanceof Uint8Array) ||
      !(cumGas instanceof Uint8Array) ||
      !Array.isArray(logs)
    ) {
      return undefined
    }
    const logsBloom =
      bloomMaybe instanceof Uint8Array && bloomMaybe.length === 256 ? bloomMaybe : undefined
    return {
      txType,
      postStateOrStatus: status,
      cumulativeGasUsed: cumGas,
      logsBloom,
      logs,
    }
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
    return {
      txType: 0,
      postStateOrStatus: raw[0],
      cumulativeGasUsed: raw[1],
      logsBloom: raw[2],
      logs: raw[3],
    }
  }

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
