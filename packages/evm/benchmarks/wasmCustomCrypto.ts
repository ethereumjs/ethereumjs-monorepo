import { keccak_256, sha256 } from '@awasm/noble'
import { ecrecover } from '@ethereumjs/util'
import { secp256k1 } from '@noble/curves/secp256k1.js'

import type { CustomCrypto } from '@ethereumjs/common'

/**
 * Opt-in `@awasm/noble` WASM hashing hooks (`keccak256`, `sha256`) paired with
 * wrapped `@noble/curves` `secp256k1` hooks for local benches and differential tests.
 */
export function wasmCustomCrypto(): CustomCrypto {
  return {
    keccak256: keccak_256,
    sha256,
    ecsign: (msg, pk, opts) => secp256k1.sign(msg, pk, opts),
    ecrecover: (msgHash, v, r, s, chainID) => ecrecover(msgHash, v, r, s, chainID),
  }
}
