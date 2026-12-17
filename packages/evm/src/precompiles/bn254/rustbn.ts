import { bytesToUnprefixedHex, hexToBytes } from '@ethereumjs/util'

import type { EVMBN254Interface } from '../../types.ts'

/**
 * Implementation of the `EVMBN254Interface` using a WASM wrapper https://github.com/ethereumjs/rustbn-wasm
 * around the Parity fork of the Zcash bn pairing cryptography library.
 *
 * This can be optionally used to replace the built-in Noble implementation (`NobleBN254`) with
 * a more performant WASM variant. See EVM `bn254` constructor option on how to use.
 */
export class RustBN254 implements EVMBN254Interface {
  protected readonly _rustbn: any

  constructor(rustbn: any) {
    this._rustbn = rustbn
  }

  add(input: Uint8Array): Uint8Array {
    // Using deprecated bytesToUnprefixedHex for performance: rustbn WASM library expects unprefixed hex strings.
    const inputStr = bytesToUnprefixedHex(input)
    return hexToBytes(this._rustbn.ec_add(inputStr))
  }

  mul(input: Uint8Array): Uint8Array {
    // Using deprecated bytesToUnprefixedHex for performance: rustbn WASM library expects unprefixed hex strings.
    const inputHex = bytesToUnprefixedHex(input)
    return hexToBytes(this._rustbn.ec_mul(inputHex))
  }
  pairing(input: Uint8Array): Uint8Array {
    // Using deprecated bytesToUnprefixedHex for performance: rustbn WASM library expects unprefixed hex strings.
    const inputStr = bytesToUnprefixedHex(input)
    return hexToBytes(this._rustbn.ec_pairing(inputStr))
  }
}
