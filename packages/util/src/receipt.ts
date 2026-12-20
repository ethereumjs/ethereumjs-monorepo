import { type Input, RLP } from '@ethereumjs/rlp'
import { keccak_256 } from '@noble/hashes/sha3.js'

import { buildLogsBloom } from './bloom.ts'
import { bytesToInt, concatBytes } from './bytes.ts'

/** EIP-8141 frame transaction type byte. */
const FRAME_TX_TYPE = 0x06

/** One EIP-8141 frame receipt: `[status, [executionGas, stateGas], logs]`. */
export type WireFrameReceipt = {
  status: Uint8Array
  executionGasUsed: Uint8Array
  stateGasUsed: Uint8Array
  logs: unknown[]
}

/** Parsed fields from an `eth/68` or `eth/69` wire receipt entry. */
export type WireReceipt = {
  txType: number
  /**
   * Post-state root or status. For EIP-8141 frame receipts, which carry no
   * transaction-level status, this is derived: `0x01` only if every frame succeeded.
   */
  postStateOrStatus: Uint8Array
  cumulativeGasUsed: Uint8Array
  /** Present on `eth/68` wire tuples that include a 256-byte bloom. */
  logsBloom?: Uint8Array
  /** For EIP-8141 frame receipts: the logs of all frames, in order. */
  logs: unknown[]
  /** EIP-8141: account that paid the fees. */
  payer?: Uint8Array
  /** EIP-8141: per-frame receipts. */
  frameReceipts?: WireFrameReceipt[]
  /** EIP-8141: the frame receipt list as decoded, re-encoded verbatim into the trie leaf. */
  frameReceiptsRaw?: unknown[]
}

/**
 * Decode `[cumulativeGasUsed, payer, frameReceipts]`, the body of an EIP-8141 frame
 * receipt (trie leaf after the type byte, or wire tuple after the type field).
 */
function decodeFrameReceiptBody(
  cumGasRaw: unknown,
  payerRaw: unknown,
  framesRaw: unknown,
): WireReceipt | undefined {
  if (
    !(cumGasRaw instanceof Uint8Array) ||
    !(payerRaw instanceof Uint8Array) ||
    payerRaw.length !== 20 ||
    !Array.isArray(framesRaw)
  ) {
    return undefined
  }
  const frameReceipts: WireFrameReceipt[] = []
  const logs: unknown[] = []
  let success = true
  for (const frame of framesRaw) {
    if (!Array.isArray(frame) || frame.length !== 3) return undefined
    const [status, gasUsed, frameLogs] = frame
    if (
      !(status instanceof Uint8Array) ||
      !Array.isArray(gasUsed) ||
      gasUsed.length !== 2 ||
      !(gasUsed[0] instanceof Uint8Array) ||
      !(gasUsed[1] instanceof Uint8Array) ||
      !Array.isArray(frameLogs)
    ) {
      return undefined
    }
    if (!(status.length === 1 && status[0] === 1)) success = false
    frameReceipts.push({
      status,
      executionGasUsed: gasUsed[0],
      stateGasUsed: gasUsed[1],
      logs: frameLogs,
    })
    logs.push(...frameLogs)
  }
  return {
    txType: FRAME_TX_TYPE,
    postStateOrStatus: success ? Uint8Array.from([1]) : new Uint8Array(0),
    cumulativeGasUsed: cumGasRaw,
    logs,
    payer: payerRaw,
    frameReceipts,
    frameReceiptsRaw: framesRaw,
  }
}

function decodeReceiptTuple(
  raw: readonly unknown[],
  forcedTxType?: number,
): WireReceipt | undefined {
  // EIP-8141 canonical leaf body: [cumulativeGasUsed, payer, frameReceipts]
  if (forcedTxType === FRAME_TX_TYPE) {
    if (raw.length !== 3) return undefined
    return decodeFrameReceiptBody(raw[0], raw[1], raw[2])
  }
  // EIP-8141 wire tuple: [0x06, cumulativeGasUsed, payer, frameReceipts]
  if (
    forcedTxType === undefined &&
    raw.length === 4 &&
    raw[0] instanceof Uint8Array &&
    raw[0].length === 1 &&
    raw[0][0] === FRAME_TX_TYPE
  ) {
    return decodeFrameReceiptBody(raw[1], raw[2], raw[3])
  }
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
  // EIP-8141 frame receipts carry no bloom: type || rlp([cumulativeGasUsed, payer, frameReceipts])
  if (decoded.txType === FRAME_TX_TYPE && decoded.frameReceiptsRaw !== undefined) {
    return concatBytes(
      Uint8Array.from([FRAME_TX_TYPE]),
      RLP.encode([decoded.cumulativeGasUsed, decoded.payer!, decoded.frameReceiptsRaw as Input]),
    )
  }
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
