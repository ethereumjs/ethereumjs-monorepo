import { calculateSigRecovery, concatBytes, setLengthLeft } from '@ethereumjs/util'
import { secp256k1 } from '@noble/curves/secp256k1.js'
import {
  secp256k1Expand,
  secp256k1Recover,
  secp256k1Sign,
  waitReady,
  keccak256 as wasmKeccak256,
  sha256 as wasmSha256,
} from '@polkadot/wasm-crypto'

import type { CustomCrypto } from '@ethereumjs/common'

/** Opt-in `@polkadot/wasm-crypto` hooks for local benches and differential tests. */
export async function wasmCustomCrypto(): Promise<CustomCrypto> {
  await waitReady()
  return {
    keccak256: wasmKeccak256,
    sha256: wasmSha256,
    ecsign: (msg, pk) => {
      const wasmSig = secp256k1Sign(msg, pk)
      return secp256k1.Signature.fromBytes(wasmSig.subarray(0, 64), 'compact')
        .addRecoveryBit(wasmSig[64])
        .toBytes('recovered')
    },
    ecrecover: (msgHash, v, r, s, chainID) =>
      secp256k1Expand(
        secp256k1Recover(
          msgHash,
          concatBytes(setLengthLeft(r, 32), setLengthLeft(s, 32)),
          Number(calculateSigRecovery(v, chainID)),
        ),
      ).slice(1),
  }
}
