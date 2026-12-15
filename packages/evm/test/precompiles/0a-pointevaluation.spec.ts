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
