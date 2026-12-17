import { keccak_256 } from '@awasm/noble'
import { Common, Mainnet } from '@ethereumjs/common'
import { createLegacyTx } from '@ethereumjs/tx'
import { bytesToHex, ecrecover } from '@ethereumjs/util'
import { secp256k1 } from '@noble/curves/secp256k1.js'
import { assert, describe, it } from 'vitest'

import type { CustomCrypto } from '@ethereumjs/common'

describe('[Tx]: customCrypto WASM backend (legacy tx)', () => {
  it('matches noble hash, sender, and public key on a signed legacy tx', () => {
    const pk = new Uint8Array(32)
    pk[31] = 1

    let keccakCalls = 0
    let ecsignCalls = 0
    let ecrecoverCalls = 0
    const customCrypto: CustomCrypto = {
      keccak256: (msg) => {
        keccakCalls++
        return keccak_256(msg)
      },
      ecsign: (msg, privateKey, opts) => {
        ecsignCalls++
        return secp256k1.sign(msg, privateKey, opts)
      },
      ecrecover: (msgHash, v, r, s, chainID) => {
        ecrecoverCalls++
        return ecrecover(msgHash, v, r, s, chainID)
      },
    }

    const nobleCommon = new Common({ chain: Mainnet })
    const wasmCommon = new Common({ chain: Mainnet, customCrypto })

    const nobleTx = createLegacyTx({ nonce: 0, gasLimit: 21_000n }, { common: nobleCommon }).sign(
      pk,
      false,
    )
    const wasmTx = createLegacyTx({ nonce: 0, gasLimit: 21_000n }, { common: wasmCommon }).sign(
      pk,
      false,
    )

    assert.strictEqual(bytesToHex(wasmTx.hash()), bytesToHex(nobleTx.hash()))
    assert.strictEqual(wasmTx.getSenderAddress().toString(), nobleTx.getSenderAddress().toString())
    assert.strictEqual(
      bytesToHex(wasmTx.getSenderPublicKey()),
      bytesToHex(nobleTx.getSenderPublicKey()),
    )
    assert.isAbove(keccakCalls, 0, 'customCrypto.keccak256 must be invoked')
    assert.isAbove(ecsignCalls, 0, 'customCrypto.ecsign must be invoked')
    assert.isAbove(ecrecoverCalls, 0, 'customCrypto.ecrecover must be invoked')
  })
})
