import { Hardfork, createCommonFromGethGenesis } from '@ethereumjs/common'
import {
  bytesToBigInt,
  computeVersionedHash,
  concatBytes,
  hexToBytes,
  unpadBytes,
} from '@ethereumjs/util'
import { trustedSetup } from '@paulmillr/trusted-setups/fast-peerdas.js'
import { KZG as microEthKZG } from 'micro-eth-signer/kzg.js'
import { assert, describe, it } from 'vitest'

import { createEVM, getActivePrecompiles } from '../../src/index.ts'
import { precompile0a } from '../../src/precompiles/0a-kzg-point-evaluation.ts'

import type { PrefixedHexString } from '@ethereumjs/util'
import type { PrecompileInput } from '../../src/index.ts'

const kzg = new microEthKZG(trustedSetup)
const BLS_MODULUS = BigInt(
  '52435875175126190479447740508185965837690552500527637822603658699938581184513',
)

describe('[EVM/Precompile]: precompiles: point evaluation', () => {
  it('evaluates KZG point precompile and rejects invalid proofs', async () => {
    const { eip4844GethGenesis } = await import('@ethereumjs/testdata')

    const common = createCommonFromGethGenesis(eip4844GethGenesis, {
      chain: 'custom',
      hardfork: Hardfork.Cancun,
      customCrypto: { kzg },
    })

    const evm = await createEVM({
      common,
    })
    const addressStr = '000000000000000000000000000000000000000a'
    const pointEvaluation = getActivePrecompiles(common).get(addressStr)!

    const testCase = {
      commitment:
        '0xc00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000' as PrefixedHexString,
      z: '0x0000000000000000000000000000000000000000000000000000000000000002' as PrefixedHexString,
      y: '0x0000000000000000000000000000000000000000000000000000000000000000' as PrefixedHexString,
      proof:
        '0xc00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000' as PrefixedHexString,
    }
    const versionedHash = computeVersionedHash(testCase.commitment as PrefixedHexString, 1)

    const opts: PrecompileInput = {
      data: concatBytes(
        hexToBytes(versionedHash),
        hexToBytes(testCase.z),
        hexToBytes(testCase.y),
        hexToBytes(testCase.commitment),
        hexToBytes(testCase.proof),
      ),
      gasLimit: 0xfffffffffn,
      _EVM: evm,
      common,
    }

    let res = await pointEvaluation(opts)
    assert.strictEqual(
      bytesToBigInt(unpadBytes(res.returnValue.slice(32))),
      BLS_MODULUS,
      'point evaluation precompile returned expected output',
    )

    const optsWithInvalidCommitment: PrecompileInput = {
      data: concatBytes(
        concatBytes(Uint8Array.from([0]), hexToBytes(versionedHash as PrefixedHexString)),
        hexToBytes(testCase.z),
        hexToBytes(testCase.y),
        hexToBytes(testCase.commitment),
        hexToBytes(testCase.proof),
      ),
      gasLimit: 0xfffffffffn,
      _EVM: evm,
      common,
    }
    res = await pointEvaluation(optsWithInvalidCommitment)
    assert.include(res.exceptionError?.error, 'invalid input length', 'invalid input length')
  })

  it('rejects non-canonical G1 encodings of the commitment and proof', async () => {
    const { eip4844GethGenesis } = await import('@ethereumjs/testdata')

    const common = createCommonFromGethGenesis(eip4844GethGenesis, {
      chain: 'custom',
      hardfork: Hardfork.Cancun,
      customCrypto: { kzg },
    })
    const evm = await createEVM({ common })
    const pointEvaluation = getActivePrecompiles(common).get(
      '000000000000000000000000000000000000000a',
    )!

    // Each entry is a full point evaluation input (versionedHash || z || y || commitment || proof)
    // whose commitment or proof uses a BLS12-381 G1 encoding that is not canonical. A conforming
    // implementation (go-ethereum, revm, kzg-rs) rejects every one of these. The @noble/curves
    // version bundled by micro-eth-signer before 0.20.1 accepted all three: it ignored the sort
    // flag on the point at infinity and reduced the x coordinate modulo the field, so an attacker
    // could present several distinct byte strings for the same commitment or proof.
    const nonCanonicalInputs: { name: string; data: PrefixedHexString }[] = [
      // proof encoded as the point at infinity with the sort flag set (0xe0, canonical is 0xc0)
      {
        name: 'proof: infinity with the sort flag set',
        data: '0x0185dbd6412c68c516913d8bcca243ac18c2645d93c2efe48c3f66ebc93e96f800000000000000000000000000000000000000000000000000000000000000050000000000000000000000000000000000000000000000000000000000000007b928f3beb93519eecf0145da903b40a4c97dca00b21f12ac0df3be9116ef2ef27b2ae6bcd4c5bc2d54ef5a70627efcb7e00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000',
      },
      // commitment encoded as the point at infinity with the sort flag set
      {
        name: 'commitment: infinity with the sort flag set',
        data: '0x01d7b0f53eb74c51dffb427e2ead7fad7ea36e113aec7e9267c1502223c6a5c700000000000000000000000000000000000000000000000000000000000000050000000000000000000000000000000000000000000000000000000000000000e00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000c00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000',
      },
      // commitment whose x coordinate is not reduced (x + p decodes to the same point as x)
      {
        name: 'commitment: x coordinate not reduced (x + p)',
        data: '0x0112c172501dba76fa46605fb74796dd90bf77efb24e5b52ebf6b1ac6926e73300000000000000000000000000000000000000000000000000000000000000050000000000000000000000000000000000000000000000000000000000000002bf73ddd4c9cd4de0d32470a193f4f1e3fb9926b584ad13e4aac0ffabba099c4f013b75ba40707c427d998c5529beb9f9c00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000',
      },
    ]

    for (const { name, data } of nonCanonicalInputs) {
      const res = await pointEvaluation({
        data: hexToBytes(data as PrefixedHexString),
        gasLimit: 0xfffffffffn,
        _EVM: evm,
        common,
      })
      assert.isDefined(res.exceptionError, `non-canonical input rejected (${name})`)
    }
  })

  it('normalizes unexpected thrown values to revert', async () => {
    const common = createCommonFromGethGenesis(
      (await import('@ethereumjs/testdata')).eip4844GethGenesis,
      {
        chain: 'custom',
        hardfork: Hardfork.Cancun,
        customCrypto: {
          kzg: Object.assign(Object.create(kzg), {
            verifyProof: () => {
              throw 'boom'
            },
          }),
        },
      },
    )

    const evm = await createEVM({ common })
    const testCase = {
      commitment:
        '0xc00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000' as PrefixedHexString,
      z: '0x0000000000000000000000000000000000000000000000000000000000000002' as PrefixedHexString,
      y: '0x0000000000000000000000000000000000000000000000000000000000000000' as PrefixedHexString,
      proof:
        '0xc00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000' as PrefixedHexString,
    }
    const versionedHash = computeVersionedHash(testCase.commitment as PrefixedHexString, 1)
    const opts: PrecompileInput = {
      data: concatBytes(
        hexToBytes(versionedHash),
        hexToBytes(testCase.z),
        hexToBytes(testCase.y),
        hexToBytes(testCase.commitment),
        hexToBytes(testCase.proof),
      ),
      gasLimit: 0xfffffffffn,
      _EVM: evm,
      common,
    }

    const res = await precompile0a(opts)
    assert.strictEqual(res.exceptionError?.error, 'revert')
  })

  it('maps object errors with C_KZG_BADARGS message to invalid inputs', async () => {
    const common = createCommonFromGethGenesis(
      (await import('@ethereumjs/testdata')).eip4844GethGenesis,
      {
        chain: 'custom',
        hardfork: Hardfork.Cancun,
        customCrypto: {
          kzg: Object.assign(Object.create(kzg), {
            verifyProof: () => {
              throw { message: 'C_KZG_BADARGS: malformed proof' }
            },
          }),
        },
      },
    )

    const evm = await createEVM({ common })
    const testCase = {
      commitment:
        '0xc00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000' as PrefixedHexString,
      z: '0x0000000000000000000000000000000000000000000000000000000000000002' as PrefixedHexString,
      y: '0x0000000000000000000000000000000000000000000000000000000000000000' as PrefixedHexString,
      proof:
        '0xc00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000' as PrefixedHexString,
    }
    const versionedHash = computeVersionedHash(testCase.commitment as PrefixedHexString, 1)
    const opts: PrecompileInput = {
      data: concatBytes(
        hexToBytes(versionedHash),
        hexToBytes(testCase.z),
        hexToBytes(testCase.y),
        hexToBytes(testCase.commitment),
        hexToBytes(testCase.proof),
      ),
      gasLimit: 0xfffffffffn,
      _EVM: evm,
      common,
    }

    const res = await precompile0a(opts)
    assert.strictEqual(res.exceptionError?.error, 'kzg inputs invalid')
  })
})
