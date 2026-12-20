import { RLP } from '@ethereumjs/rlp'
import {
  EthereumJSErrorWithoutCode,
  bytesToBigInt,
  bytesToHex,
  equalsBytes,
  validateNoLeadingZeroes,
} from '@ethereumjs/util'

import { TransactionType } from '../types.ts'
import { txTypeBytes } from '../util/internal.ts'

import { Frame8141Tx } from './tx.ts'

import type { FrameBytes, TxOptions } from '../types.ts'
import type { TxData, TxValuesArray } from './tx.ts'

/**
 * Instantiate an EIP-8141 frame transaction from a plain data object.
 *
 * `chainId` defaults from {@link TxOptions.common} when omitted.
 *
 * @throws If EIP-8141 is not active on the Common
 * @throws If `nonceKeys` is non-empty, `sender` is missing, or a numeric field overflows
 */
export function createFrame8141Tx(txData: TxData, opts: TxOptions = {}) {
  return new Frame8141Tx(txData, opts)
}

function isBytes(value: unknown): value is Uint8Array {
  return value instanceof Uint8Array
}

/**
 * Instantiate an EIP-8141 frame transaction from devp2p byte-array encoding.
 *
 * Format: `[chainId, nonceKeys, nonce, sender, frames, [maxFee, maxPriorityFeePerGas],
 * blobVersionedHashes]`
 *
 * @throws If the values array does not have exactly 7 entries or a field has the wrong shape
 * @throws If numeric fields contain leading zeroes
 * @throws If constructor validation fails (see {@link createFrame8141Tx})
 */
export function createFrame8141TxFromBytesArray(values: TxValuesArray, opts: TxOptions = {}) {
  if (values.length !== 7) {
    throw EthereumJSErrorWithoutCode(
      'Invalid EIP-8141 transaction. Only expecting 7 values: [chainId, nonceKeys, nonce, sender, frames, fees, blobVersionedHashes].',
    )
  }
  const [chainId, nonceKeys, nonce, sender, frames, fees, blobVersionedHashes] = values

  if (
    !isBytes(chainId) ||
    !isBytes(nonce) ||
    !isBytes(sender) ||
    !Array.isArray(nonceKeys) ||
    !Array.isArray(frames) ||
    !Array.isArray(fees) ||
    fees.length !== 2 ||
    !isBytes(fees[0]) ||
    !isBytes(fees[1]) ||
    !Array.isArray(blobVersionedHashes) ||
    !blobVersionedHashes.every(isBytes)
  ) {
    throw EthereumJSErrorWithoutCode('Invalid EIP-8141 transaction: malformed field shape')
  }
  if (nonceKeys.length !== 0) {
    throw EthereumJSErrorWithoutCode('EIP-8141 nonce keys must be empty')
  }
  if (sender.length !== 20) {
    throw EthereumJSErrorWithoutCode('Invalid EIP-8141 transaction: sender must be 20 bytes')
  }
  validateNoLeadingZeroes({ chainId, nonce, maxFee: fees[0], maxPriorityFeePerGas: fees[1] })
  for (const frame of frames as FrameBytes[]) {
    if (!Array.isArray(frame) || frame.length !== 6 || !Array.isArray(frame[3])) {
      throw EthereumJSErrorWithoutCode('Invalid EIP-8141 transaction: malformed frame')
    }
    const [mode, flags, target, limits, value] = frame
    if (isBytes(target) && target.length !== 0 && target.length !== 20) {
      throw EthereumJSErrorWithoutCode('Invalid EIP-8141 frame: target must be empty or 20 bytes')
    }
    validateNoLeadingZeroes({
      mode,
      flags,
      executionGas: limits[0],
      stateGas: limits[1],
      value,
    })
  }

  return new Frame8141Tx(
    {
      chainId: bytesToBigInt(chainId),
      nonceKeys: [],
      nonce,
      sender,
      frames: frames as FrameBytes[],
      maxFee: fees[0],
      maxPriorityFeePerGas: fees[1],
      blobVersionedHashes,
    },
    opts,
  )
}

/**
 * Instantiate an EIP-8141 frame transaction from its serialized form.
 *
 * Format: `0x06 || rlp([chainId, nonceKeys, nonce, sender, frames, [maxFee,
 * maxPriorityFeePerGas], blobVersionedHashes])`
 *
 * @throws If the leading type byte is not `0x06`
 * @throws If RLP decode result is not an array
 * @throws If decoded values fail {@link createFrame8141TxFromBytesArray} checks
 */
export function createFrame8141TxFromRLP(serialized: Uint8Array, opts: TxOptions = {}) {
  if (!equalsBytes(serialized.subarray(0, 1), txTypeBytes(TransactionType.FrameEIP8141))) {
    throw EthereumJSErrorWithoutCode(
      `Invalid serialized tx input: not an EIP-8141 transaction (wrong tx type, expected: ${
        TransactionType.FrameEIP8141
      }, received: ${bytesToHex(serialized.subarray(0, 1))}`,
    )
  }
  const values = RLP.decode(serialized.subarray(1))
  if (!Array.isArray(values)) {
    throw EthereumJSErrorWithoutCode('Invalid serialized tx input: must be array')
  }
  return createFrame8141TxFromBytesArray(values as TxValuesArray, opts)
}
