import { concatBytes } from '@ethereumjs/util'
import { secp256k1 } from '@noble/curves/secp256k1.js'
import { keccak_256 } from '@noble/hashes/sha3.js'

import type { Common } from '@ethereumjs/common'

/** Pure-JS crypto primitives used by DevP2P transport and discovery layers. */
export interface Devp2pCrypto {
  keccak256: (msg: Uint8Array) => Uint8Array
  ecsign: (msg: Uint8Array, pk: Uint8Array) => Uint8Array
  ecdsaRecover: (
    sig: Uint8Array,
    recId: number,
    hash: Uint8Array,
    compressed?: boolean,
  ) => Uint8Array
}

function defaultEcsign(msg: Uint8Array, pk: Uint8Array): Uint8Array {
  // noble/curves returns: recovery[1] + r[32] + s[32]
  // DevP2P (ECIES / Discv4) expects: r[32] + s[32] + recovery[1]
  const sigBytes = secp256k1.sign(msg, pk, { format: 'recovered', prehash: false })
  const recovery = sigBytes[0]!
  const r = sigBytes.subarray(1, 33)
  const s = sigBytes.subarray(33, 65)
  return concatBytes(r, s, new Uint8Array([recovery]))
}

function defaultEcdsaRecover(
  sig: Uint8Array,
  recId: number,
  hash: Uint8Array,
  compressed = false,
): Uint8Array {
  // sig is: r[32] + s[32] (64 bytes compact), recId is separate
  const signature = secp256k1.Signature.fromBytes(sig)
  const point = signature.addRecoveryBit(recId).recoverPublicKey(hash)
  return point.toBytes(compressed)
}

/**
 * Extract DevP2P crypto primitives from an optional {@link Common}, falling back to
 * pure-JS `@noble/hashes` / `@noble/curves` implementations when `common` or a given
 * `customCrypto` hook is omitted.
 */
export function extractDevp2pCrypto(common?: Common): Devp2pCrypto {
  return {
    keccak256: common?.customCrypto.keccak256 ?? keccak_256,
    ecsign: common?.customCrypto.ecsign ?? defaultEcsign,
    ecdsaRecover: common?.customCrypto.ecdsaRecover ?? defaultEcdsaRecover,
  }
}

/**
 * Clone a {@link Common} instance when possible so DevP2P owns an isolated copy that
 * external caller mutations (`setHardforkBy`, etc.) cannot corrupt mid-session.
 */
export function cloneCommon(common: Common): Common {
  return typeof common.copy === 'function' ? common.copy() : common
}
