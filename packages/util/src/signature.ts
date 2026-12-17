import { secp256k1 } from '@noble/curves/secp256k1.js'
import { keccak_256 } from '@noble/hashes/sha3.js'

import {
  bigIntToBytes,
  bytesToBigInt,
  bytesToHex,
  bytesToInt,
  concatBytes,
  hexToBytes,
  setLengthLeft,
  utf8ToBytes,
} from './bytes.ts'
import {
  BIGINT_0,
  BIGINT_1,
  BIGINT_2,
  BIGINT_27,
  SECP256K1_ORDER,
  SECP256K1_ORDER_DIV_2,
} from './constants.ts'
import { EthereumJSErrorWithoutCode } from './errors.ts'
import { assertIsBytes } from './helpers.ts'

import type { PrefixedHexString } from './types.ts'

/**
 * Derive the secp256k1 recovery id (`0` or `1`) from a legacy or typed `v`.
 *
 * When `chainId` is set, undo EIP-155 encoding (`v = chainId * 2 + 35 + recovery`).
 * Pre-EIP-155 values use `v - 27`; EIP-1559 txs may pass `v` as `0` or `1` directly.
 */
export function calculateSigRecovery(v: bigint, chainId?: bigint): bigint {
  if (v === BIGINT_0 || v === BIGINT_1) return v

  if (chainId === undefined) {
    return v - BIGINT_27
  }
  return v - (chainId * BIGINT_2 + BigInt(35))
}

function isValidSigRecovery(recovery: bigint): boolean {
  return recovery === BIGINT_0 || recovery === BIGINT_1
}

/**
 * Recover the uncompressed secp256k1 public key (64-byte x‖y) for a signed message hash.
 *
 * Pass `chainId` when `v` is EIP-155-encoded.
 *
 * @throws If `v` does not yield recovery id `0` or `1` after {@link calculateSigRecovery}
 */
export const ecrecover = function (
  msgHash: Uint8Array,
  v: bigint,
  r: Uint8Array,
  s: Uint8Array,
  chainId?: bigint,
): Uint8Array {
  const signature = concatBytes(setLengthLeft(r, 32), setLengthLeft(s, 32))
  const recovery = calculateSigRecovery(v, chainId)
  if (!isValidSigRecovery(recovery)) {
    throw EthereumJSErrorWithoutCode('Invalid signature v value')
  }

  const sig = secp256k1.Signature.fromBytes(signature).addRecoveryBit(Number(recovery))
  const senderPubKey = sig.recoverPublicKey(msgHash)
  return senderPubKey.toBytes(false).slice(1)
}

/**
 * Pack `(r, s, v)` into the 65-byte `eth_sign` / Bitcoin-style hex signature string.
 *
 * @throws If `v` does not yield recovery id `0` or `1` after {@link calculateSigRecovery}
 */
export const toRPCSig = function (
  v: bigint,
  r: Uint8Array,
  s: Uint8Array,
  chainId?: bigint,
): string {
  const recovery = calculateSigRecovery(v, chainId)
  if (!isValidSigRecovery(recovery)) {
    throw EthereumJSErrorWithoutCode('Invalid signature v value')
  }

  // geth (and the RPC eth_sign method) uses the 65 byte format used by Bitcoin

  return bytesToHex(concatBytes(setLengthLeft(r, 32), setLengthLeft(s, 32), bigIntToBytes(v)))
}

/**
 * Pack `(r, s, v)` into the 64-byte EIP-2098 compact signature (parity in the high bit of `s`).
 *
 * @throws If `v` does not yield recovery id `0` or `1` after {@link calculateSigRecovery}
 */
export const toCompactSig = function (
  v: bigint,
  r: Uint8Array,
  s: Uint8Array,
  chainId?: bigint,
): string {
  const recovery = calculateSigRecovery(v, chainId)
  if (!isValidSigRecovery(recovery)) {
    throw EthereumJSErrorWithoutCode('Invalid signature v value')
  }

  const ss = setLengthLeft(s, 32).slice()
  if (recovery === BIGINT_1) {
    ss[0] |= 0x80
  }

  return bytesToHex(concatBytes(setLengthLeft(r, 32), ss))
}

/**
 * Parse a 65-byte `eth_sign` or 64-byte EIP-2098 compact signature into `(v, r, s)`.
 *
 * Normalizes historic `v < 27` values by adding `27` (see [go-ethereum#2053](https://github.com/ethereum/go-ethereum/issues/2053)).
 *
 * @throws If the hex body length is not 64 or 65 bytes
 */
export const fromRPCSig = function (sig: PrefixedHexString): {
  v: bigint
  r: Uint8Array
  s: Uint8Array
} {
  const bytes: Uint8Array = hexToBytes(sig)

  let r: Uint8Array
  let s: Uint8Array
  let v: bigint
  if (bytes.length >= 65) {
    r = bytes.subarray(0, 32)
    s = bytes.subarray(32, 64)
    v = bytesToBigInt(bytes.subarray(64))
  } else if (bytes.length === 64) {
    // Compact Signature Representation (https://eips.ethereum.org/EIPS/eip-2098)
    r = bytes.subarray(0, 32)
    s = bytes.subarray(32, 64)
    v = BigInt(bytesToInt(bytes.subarray(32, 33)) >> 7)
    s[0] &= 0x7f
  } else {
    throw EthereumJSErrorWithoutCode('Invalid signature length')
  }

  // support both versions of `eth_sign` responses
  if (v < 27) {
    // TODO: verify this behavior, and verify in which context this method (`fromRPCSig`) is used
    v = v + BIGINT_27
  }

  return {
    v,
    r,
    s,
  }
}

/**
 * Return whether `(v, r, s)` satisfies Ethereum ECDSA constraints.
 *
 * When `homesteadOrLater` is true, rejects high-`s` malleable signatures per Homestead rules.
 * Pass `chainId` when `v` is EIP-155-encoded.
 */
export const isValidSignature = function (
  v: bigint,
  r: Uint8Array,
  s: Uint8Array,
  homesteadOrLater: boolean = true,
  chainId?: bigint,
): boolean {
  if (r.length !== 32 || s.length !== 32) {
    return false
  }

  if (!isValidSigRecovery(calculateSigRecovery(v, chainId))) {
    return false
  }

  const rBigInt = bytesToBigInt(r)
  const sBigInt = bytesToBigInt(s)

  if (
    rBigInt === BIGINT_0 ||
    rBigInt >= SECP256K1_ORDER ||
    sBigInt === BIGINT_0 ||
    sBigInt >= SECP256K1_ORDER
  ) {
    return false
  }

  if (homesteadOrLater && sBigInt > SECP256K1_ORDER_DIV_2) {
    return false
  }

  return true
}

/**
 * Returns the keccak-256 hash of `message`, prefixed with the header used by the `eth_sign` RPC call.
 * The output of this function can be fed into `ecsign` to produce the same signature as the `eth_sign`
 * call for a given `message`, or fed to `ecrecover` along with a signature to recover the public key
 * used to produce the signature.
 */
export const hashPersonalMessage = function (message: Uint8Array): Uint8Array {
  assertIsBytes(message)
  const prefix = utf8ToBytes(`\u0019Ethereum Signed Message:\n${message.length}`)
  return keccak_256(concatBytes(prefix, message))
}
