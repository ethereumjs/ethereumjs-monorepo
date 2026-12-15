// Utility helpers to convert authorization lists from the byte format and JSON format and vice versa

import { EthereumJSErrorWithoutCode, RLP } from '@ethereumjs/rlp'
import { secp256k1 } from '@noble/curves/secp256k1.js'
import { keccak_256 } from '@noble/hashes/sha3.js'

import { publicToAddress } from './account.ts'
import { Address } from './address.ts'
import {
  bigIntToUnpaddedBytes,
  bytesToBigInt,
  bytesToHex,
  concatBytes,
  hexToBytes,
  setLengthLeft,
  unpadBytes,
} from './bytes.ts'
import { BIGINT_1, SECP256K1_ORDER_DIV_2 } from './constants.ts'
import { ecrecover } from './signature.ts'

import type {
  EOACode7702AuthorizationListBytesItem,
  EOACode7702AuthorizationListBytesItemUnsigned,
  EOACode7702AuthorizationListItem,
  EOACode7702AuthorizationListItemUnsigned,
} from './types.ts'

/** EIP-7702 authority signing prefix byte (`0x05`). */
export const EOA_CODE_7702_AUTHORITY_SIGNING_MAGIC = hexToBytes('0x05')

/**
 * Converts an authorization list to a JSON format

 * @returns authorizationList in JSON format
 */
export function eoaCode7702AuthorizationListBytesItemToJSON(
  authorizationList: EOACode7702AuthorizationListBytesItem,
): EOACode7702AuthorizationListItem {
  const [chainId, address, nonce, yParity, r, s] = authorizationList
  return {
    chainId: bytesToHex(chainId),
    address: bytesToHex(address),
    nonce: bytesToHex(nonce),
    yParity: bytesToHex(yParity),
    r: bytesToHex(r),
    s: bytesToHex(s),
  }
}

/**
 * Converts an authority list in JSON to a bytes format

 * @returns bytes format of the authority list
 */
export function eoaCode7702AuthorizationListJSONItemToBytes(
  authorizationList: EOACode7702AuthorizationListItem,
): EOACode7702AuthorizationListBytesItem {
  const requiredFields = ['chainId', 'address', 'nonce', 'yParity', 'r', 's'] as const

  // Validate all required fields are present
  for (const field of requiredFields) {
    if (authorizationList[field] === undefined) {
      throw EthereumJSErrorWithoutCode(
        `EIP-7702 authorization list invalid: ${field} is not defined`,
      )
    }
  }

  return [
    unpadBytes(hexToBytes(authorizationList.chainId)),
    hexToBytes(authorizationList.address),
    unpadBytes(hexToBytes(authorizationList.nonce)),
    unpadBytes(hexToBytes(authorizationList.yParity)),
    unpadBytes(hexToBytes(authorizationList.r)),
    unpadBytes(hexToBytes(authorizationList.s)),
  ]
}

/** Authorization signing utility methods */
function unsignedAuthorizationListToBytes(input: EOACode7702AuthorizationListItemUnsigned) {
  const { chainId: chainIdHex, address: addressHex, nonce: nonceHex } = input
  const chainId = unpadBytes(hexToBytes(chainIdHex))
  const address = setLengthLeft(hexToBytes(addressHex), 20)
  const nonce = unpadBytes(hexToBytes(nonceHex))
  return [chainId, address, nonce]
}

/**
 * Returns the bytes (RLP-encoded) to sign
 * @param input Either the bytes or the object format of the authorization list item
 * @returns
 */
export function eoaCode7702AuthorizationMessageToSign(
  input: EOACode7702AuthorizationListItemUnsigned | EOACode7702AuthorizationListBytesItemUnsigned,
) {
  if (Array.isArray(input)) {
    // The address is validated, the chainId and nonce will be `unpadBytes` such that these are valid
    const [chainId, address, nonce] = input
    if (address.length !== 20) {
      throw EthereumJSErrorWithoutCode('Cannot sign authority: address length should be 20 bytes')
    }
    return concatBytes(
      EOA_CODE_7702_AUTHORITY_SIGNING_MAGIC,
      RLP.encode([unpadBytes(chainId), address, unpadBytes(nonce)]),
    )
  } else {
    const [chainId, address, nonce] = unsignedAuthorizationListToBytes(input)
    return concatBytes(EOA_CODE_7702_AUTHORITY_SIGNING_MAGIC, RLP.encode([chainId, address, nonce]))
  }
}

/**
 * Hashes the RLP-encoded message to sign

 * @returns
 */
export function eoaCode7702AuthorizationHashedMessageToSign(
  input: EOACode7702AuthorizationListItemUnsigned | EOACode7702AuthorizationListBytesItemUnsigned,
) {
  return keccak_256(eoaCode7702AuthorizationMessageToSign(input))
}

/**
 * Signs an authorization list item and returns it in `bytes` format.
 * To get the JSON format, use `authorizationListBytesToJSON([signed])[0] to convert it`



 * @returns
 */
export function eoaCode7702SignAuthorization(
  input: EOACode7702AuthorizationListItemUnsigned | EOACode7702AuthorizationListBytesItemUnsigned,
  privateKey: Uint8Array,
  ecSign?: (
    msg: Uint8Array,
    pk: Uint8Array,
    ecSignOpts?: { extraEntropy?: Uint8Array | boolean },
  ) => Pick<ReturnType<typeof secp256k1.Signature.fromBytes>, 'recovery' | 'r' | 's'>,
): EOACode7702AuthorizationListBytesItem {
  const msgHash = eoaCode7702AuthorizationHashedMessageToSign(input)
  const secp256k1Sign = (msgHash: Uint8Array, pk: Uint8Array) => {
    return (
      ecSign?.(msgHash, pk) ??
      secp256k1.Signature.fromBytes(
        secp256k1.sign(msgHash, pk, { prehash: false, format: 'recovered' }),
        'recovered',
      )
    )
  }

  const signed = secp256k1Sign(msgHash, privateKey)

  const [chainId, address, nonce] = Array.isArray(input)
    ? input
    : unsignedAuthorizationListToBytes(input)

  return [
    unpadBytes(chainId),
    address,
    unpadBytes(nonce),
    bigIntToUnpaddedBytes(BigInt(signed.recovery!)),
    bigIntToUnpaddedBytes(signed.r),
    bigIntToUnpaddedBytes(signed.s),
  ]
}

/**
 * Recover the authority address from a signed EIP-7702 authorization tuple.
 * @throws If `yParity` is not 0 or 1, or `s` is above `secp256k1n / 2` (EIP-7702, Behavior step 3)
 */
export function eoaCode7702RecoverAuthority(
  input: EOACode7702AuthorizationListItem | EOACode7702AuthorizationListBytesItem,
): Address {
  const inputBytes = Array.isArray(input)
    ? input
    : eoaCode7702AuthorizationListJSONItemToBytes(input)
  const [chainId, address, nonce, yParity, r, s] = [
    unpadBytes(inputBytes[0]),
    inputBytes[1],
    unpadBytes(inputBytes[2]),
    unpadBytes(inputBytes[3]),
    unpadBytes(inputBytes[4]),
    unpadBytes(inputBytes[5]),
  ]
  // EIP-7702 recovers with the raw recovery id: 27 and 28 are not accepted aliases
  const yParityBigInt = bytesToBigInt(yParity)
  if (yParityBigInt > BIGINT_1) {
    throw EthereumJSErrorWithoutCode(`Invalid authorization yParity=${yParityBigInt}`)
  }
  // EIP-2 low-s rule, required by EIP-7702 for the authority signature
  if (bytesToBigInt(s) > SECP256K1_ORDER_DIV_2) {
    throw EthereumJSErrorWithoutCode('Invalid authorization s value: above secp256k1n / 2')
  }
  const msgHash = eoaCode7702AuthorizationHashedMessageToSign([chainId, address, nonce])
  const pubKey = ecrecover(msgHash, yParityBigInt, r, s)
  return new Address(publicToAddress(pubKey))
}
