import { Common, Hardfork, Mainnet } from '@ethereumjs/common'
import { hexToBytes } from '@ethereumjs/util'
import { assert, describe, it } from 'vitest'

import { createFeeMarket1559Tx } from '../src/1559/constructors.ts'
import { createBlob4844Tx } from '../src/4844/constructors.ts'
import { validateTxAdmission } from '../src/admission.ts'
import { getEffectiveChainId } from '../src/chainId.ts'
import { createLegacyTx } from '../src/legacy/constructors.ts'

const pk = hexToBytes('0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80')
const to = '0x0000000000000000000000000000000000000022' as const

describe('[Tx/Admission]: validateTxAdmission', () => {
  const london = new Common({ chain: Mainnet, hardfork: Hardfork.London })
  const prague = new Common({ chain: Mainnet, hardfork: Hardfork.Prague })
  const cancun = new Common({
    chain: Mainnet,
    hardfork: Hardfork.Cancun,
    customCrypto: { kzg: {} as never },
  })

  const baseCtx = {
    chainId: 1n,
    blockGasLimit: 30_000_000n,
    nonce: 0n,
    balance: 10n ** 20n,
  }

  it('accepts a valid signed EIP-1559 transaction', () => {
    const tx = createFeeMarket1559Tx(
      {
        chainId: 1n,
        to,
        gasLimit: 21_000n,
        maxFeePerGas: 10n,
        maxPriorityFeePerGas: 2n,
      },
      { common: london },
    ).sign(pk)
    assert.deepEqual(validateTxAdmission(tx, baseCtx), { ok: true })
    assert.deepEqual(validateTxAdmission(tx, { ...baseCtx, baseFee: 10n }), { ok: true })
    const lowFee = validateTxAdmission(tx, { ...baseCtx, baseFee: 11n })
    assert.isFalse(lowFee.ok)
  })

  it('rejects raw byte cap, unsigned tx, chainId mismatch, nonce window, and block gas limit', () => {
    const unsigned = createFeeMarket1559Tx(
      { chainId: 1n, to, gasLimit: 21_000n, maxFeePerGas: 1n, maxPriorityFeePerGas: 1n },
      { common: london },
    )
    assert.isFalse(validateTxAdmission(unsigned, baseCtx).ok)

    const signed = unsigned.sign(pk)
    const oversized = validateTxAdmission(signed, { ...baseCtx, rawByteLength: 200_000 })
    assert.isFalse(oversized.ok)

    const wrongChain = validateTxAdmission(signed, { ...baseCtx, chainId: 11155111n })
    assert.isFalse(wrongChain.ok)

    const lowNonce = validateTxAdmission(signed, { ...baseCtx, nonce: 1n })
    assert.isFalse(lowNonce.ok)

    const highNonce = validateTxAdmission(
      createFeeMarket1559Tx(
        {
          chainId: 1n,
          to,
          nonce: 20n,
          gasLimit: 21_000n,
          maxFeePerGas: 1n,
          maxPriorityFeePerGas: 1n,
        },
        { common: london },
      ).sign(pk),
      baseCtx,
    )
    assert.isFalse(highNonce.ok)

    const overBlockGas = validateTxAdmission(
      createFeeMarket1559Tx(
        {
          chainId: 1n,
          to,
          gasLimit: 50_000_000n,
          maxFeePerGas: 1n,
          maxPriorityFeePerGas: 1n,
        },
        { common: london },
      ).sign(pk),
      baseCtx,
    )
    assert.isFalse(overBlockGas.ok)
    if (!overBlockGas.ok) assert.match(overBlockGas.reason, /block gas limit/)
  })

  it('enforces EIP-7623 minimum calldata floor on Prague+ transactions', () => {
    const data = new Uint8Array(200).fill(0xff)
    const tx = createFeeMarket1559Tx(
      {
        chainId: 1n,
        to,
        data,
        gasLimit: 24_500n, // above intrinsic (21_000 + 200*16 = 24_200), below EIP-7623 floor (21_000 + 200*40 = 29_000)
        maxFeePerGas: 1n,
        maxPriorityFeePerGas: 1n,
      },
      { common: prague },
    ).sign(pk)
    assert.isTrue(tx.gasLimit >= tx.getIntrinsicGas())
    assert.isTrue(tx.gasLimit < tx.getMinimumGasLimit())
    const res = validateTxAdmission(tx, baseCtx)
    assert.isFalse(res.ok)
    if (!res.ok) assert.match(res.reason, /intrinsic gas too low/)
  })

  it('includes EIP-4844 blob fee cost in upfront balance check via getBlobFeeCost()', () => {
    const blobHash = `0x01${'ab'.repeat(31)}` as const
    const tx = createBlob4844Tx(
      {
        chainId: 1n,
        to,
        gasLimit: 21_000n,
        maxFeePerGas: 1n,
        maxPriorityFeePerGas: 1n,
        maxFeePerBlobGas: 100n,
        blobVersionedHashes: [blobHash, blobHash],
      },
      { common: cancun },
    ).sign(pk)
    const blobGasPerBlob = tx.common.param('blobGasPerBlob')
    const expectedBlobCost = 2n * blobGasPerBlob * 100n
    assert.equal(tx.getBlobFeeCost(), expectedBlobCost)

    const execCostOnly = tx.gasLimit * tx.maxFeePerGas
    assert.isFalse(validateTxAdmission(tx, { ...baseCtx, balance: execCostOnly }).ok)
    assert.isFalse(
      validateTxAdmission(tx, { ...baseCtx, balance: execCostOnly + expectedBlobCost - 1n }).ok,
    )
    assert.deepEqual(
      validateTxAdmission(tx, { ...baseCtx, balance: execCostOnly + expectedBlobCost }),
      { ok: true },
    )
    assert.deepEqual(validateTxAdmission(tx, { ...baseCtx, blobBaseFee: 100n }), { ok: true })
    const lowBlobFee = validateTxAdmission(tx, { ...baseCtx, blobBaseFee: 101n })
    assert.isFalse(lowBlobFee.ok)
    if (!lowBlobFee.ok) assert.match(lowBlobFee.reason, /blob base fee/)
  })

  it('applies the raw byte cap without rawByteLength and can require replay protection', () => {
    const big = createFeeMarket1559Tx(
      {
        chainId: 1n,
        to,
        data: new Uint8Array(2_000),
        gasLimit: 1_000_000n,
        maxFeePerGas: 1n,
        maxPriorityFeePerGas: 1n,
      },
      { common: london },
    ).sign(pk)
    assert.isTrue(validateTxAdmission(big, baseCtx).ok)
    const capped = validateTxAdmission(big, { ...baseCtx, rawMaxBytes: 1_000 })
    assert.isFalse(capped.ok)
    if (!capped.ok) assert.match(capped.reason, /byte cap/)

    const homestead = new Common({ chain: Mainnet, hardfork: Hardfork.Homestead })
    const unprotected = createLegacyTx(
      { to, gasLimit: 21_000n, gasPrice: 1n },
      { common: homestead },
    ).sign(pk)
    assert.deepEqual(validateTxAdmission(unprotected, baseCtx), { ok: true })
    const strict = validateTxAdmission(unprotected, { ...baseCtx, requireReplayProtection: true })
    assert.isFalse(strict.ok)
    if (!strict.ok) assert.match(strict.reason, /replay protected/)
  })
})

describe('[Tx/ChainId]: getEffectiveChainId', () => {
  it('reads typed tx chainId and EIP-155 legacy v chainId', () => {
    const london = new Common({ chain: Mainnet, hardfork: Hardfork.London })
    const homestead = new Common({ chain: Mainnet, hardfork: Hardfork.Homestead })

    const typed = createFeeMarket1559Tx({ chainId: 1n, gasLimit: 21_000n }, { common: london })
    assert.equal(getEffectiveChainId(typed), 1n)

    const unsignedLegacy = createLegacyTx({ gasLimit: 21_000n, gasPrice: 1n }, { common: london })
    assert.isUndefined(getEffectiveChainId(unsignedLegacy))

    const eip155Legacy = unsignedLegacy.sign(pk)
    assert.equal(getEffectiveChainId(eip155Legacy), 1n)

    const preEip155Legacy = createLegacyTx(
      { gasLimit: 21_000n, gasPrice: 1n },
      { common: homestead },
    ).sign(pk)
    assert.isUndefined(getEffectiveChainId(preEip155Legacy))
  })
})
