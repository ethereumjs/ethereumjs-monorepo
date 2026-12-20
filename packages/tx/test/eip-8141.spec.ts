import { Common, Hardfork, Mainnet, createCustomCommon } from '@ethereumjs/common'
import { RLP } from '@ethereumjs/rlp'
import { bytesToHex, equalsBytes, hexToBytes } from '@ethereumjs/util'
import { assert, describe, it } from 'vitest'

import {
  Capability,
  FrameMode,
  TransactionType,
  createFrame8141Tx,
  createFrame8141TxFromBytesArray,
  createFrame8141TxFromRLP,
  createTx,
  createTxFromBlockBodyData,
  createTxFromRLP,
  isFrame8141Tx,
} from '../src/index.ts'

import { HEGOTA_DEVNET_0_CHAIN_ID, frameTxFixtures } from './testData/eip8141HegotaDevnet0.ts'

import type { Frame8141TxData, FrameData } from '../src/index.ts'
import type { FrameTxFixture } from './testData/eip8141HegotaDevnet0.ts'

const common = createCustomCommon({ chainId: HEGOTA_DEVNET_0_CHAIN_ID }, Mainnet, {
  hardfork: Hardfork.Hegota,
})

function txDataFromRPC(tx: FrameTxFixture['tx']): Frame8141TxData {
  return {
    type: TransactionType.FrameEIP8141,
    chainId: BigInt(tx.chainId),
    nonce: BigInt(tx.nonce),
    sender: tx.sender,
    nonceKeys: [],
    frames: tx.frames.map(
      (f): FrameData => ({
        mode: BigInt(f.mode),
        flags: BigInt(f.flags),
        target: f.target,
        executionGas: BigInt(f.executionGas),
        stateGas: BigInt(f.stateGas),
        value: BigInt(f.value),
        data: f.data,
      }),
    ),
    maxFee: BigInt(tx.maxFee),
    maxPriorityFeePerGas: BigInt(tx.maxPriorityFeePerGas),
    blobVersionedHashes: tx.blobVersionedHashes,
  }
}

/** A minimal statically valid frame tx: one SENDER frame targeting the sender. */
function minimalTxData(overrides: Partial<Frame8141TxData> = {}): Frame8141TxData {
  return {
    sender: `0x${'11'.repeat(20)}`,
    nonce: 1n,
    frames: [{ mode: FrameMode.Sender, executionGas: 50000n }],
    maxFee: 10n ** 15n,
    maxPriorityFeePerGas: 1n,
    ...overrides,
  }
}

describe('[EIP-8141 frame tx]: hegota-devnet-0 vectors', () => {
  for (const fixture of frameTxFixtures) {
    const label = `block ${fixture.blockNumber} tx ${fixture.index}`

    it(`${label}: hash, gas and encoding match geth`, () => {
      const tx = createTx(txDataFromRPC(fixture.tx), { common })
      assert.isTrue(isFrame8141Tx(tx))
      assert.strictEqual(bytesToHex(tx.hash()), fixture.hash, 'tx hash')
      assert.strictEqual(tx.gasLimit, BigInt(fixture.gas), 'derived gas equals RPC gas')
      assert.deepEqual(tx.getValidationErrors(), [], 'statically valid')

      const serialized = tx.serialize()
      assert.strictEqual(serialized[0], 0x06)
      const decoded = createTxFromRLP(serialized, { common })
      assert.isTrue(equalsBytes(decoded.serialize(), serialized), 'RLP round-trip')
      assert.strictEqual(bytesToHex(decoded.hash()), fixture.hash)
      const fromBody = createTxFromBlockBodyData(serialized, { common })
      assert.strictEqual(bytesToHex(fromBody.hash()), fixture.hash, 'block body decoding')
    })
  }

  it('signature hash elides proofs and differs from the tx hash', () => {
    const fixture = frameTxFixtures[0]
    const tx = createFrame8141Tx(txDataFromRPC(fixture.tx), { common })
    const sigHash = tx.getHashedMessageToSign()
    assert.notStrictEqual(bytesToHex(sigHash), fixture.hash)

    // Changing a proof (same length) keeps the signature hash but changes the tx hash
    const frames = tx.toJSON().frames!
    const proofData = hexToBytes(frames[0].data as `0x${string}`)
    proofData[proofData.length - 1] ^= 0xff
    const swapped = createFrame8141Tx(
      {
        ...txDataFromRPC(fixture.tx),
        frames: txDataFromRPC(fixture.tx).frames!.map((f, i) =>
          i === 0 ? { ...(f as FrameData), data: proofData } : f,
        ),
      },
      { common },
    )
    assert.isTrue(equalsBytes(swapped.getHashedMessageToSign(), sigHash), 'same sig hash')
    assert.isFalse(equalsBytes(swapped.hash(), tx.hash()), 'different tx hash')
  })

  it('exposes the explicit sender and shared-interface values', () => {
    const fixture = frameTxFixtures[1]
    const tx = createFrame8141Tx(txDataFromRPC(fixture.tx), { common })
    assert.strictEqual(tx.getSenderAddress().toString(), fixture.tx.sender)
    assert.isTrue(tx.isSigned())
    assert.strictEqual(tx.to, undefined)
    assert.strictEqual(tx.value, 0n)
    assert.isTrue(tx.supports(Capability.EIP8141FrameTx))
    assert.strictEqual(tx.maxFeePerGas, BigInt(fixture.tx.maxFee) / tx.gasLimit)
    assert.throws(() => tx.getSenderPublicKey(), /no sender public key/)
    assert.throws(() => tx.sign(), /cannot be signed/)
  })
})

describe('[EIP-8141 frame tx]: decoding and static validation', () => {
  it('requires EIP-8141 on the Common', () => {
    const amsterdam = new Common({ chain: Mainnet, hardfork: Hardfork.Amsterdam })
    assert.throws(() => createFrame8141Tx(minimalTxData(), { common: amsterdam }), /not enabled/)
  })

  it('round-trips a minimal tx through the bytes array constructor', () => {
    const tx = createFrame8141Tx(minimalTxData(), { common })
    const roundTrip = createFrame8141TxFromBytesArray(tx.raw(), { common })
    assert.isTrue(equalsBytes(roundTrip.serialize(), tx.serialize()))
    assert.strictEqual(roundTrip.frames[0].target, undefined, 'omitted target stays omitted')
    assert.strictEqual(tx.resolvedTarget(tx.frames[0]).toString(), `0x${'11'.repeat(20)}`)
  })

  it('rejects non-empty nonce keys and malformed payloads', () => {
    const raw = createFrame8141Tx(minimalTxData(), { common }).raw()
    const withNonceKey = [...raw] as typeof raw
    withNonceKey[1] = [Uint8Array.from([1])]
    assert.throws(() => createFrame8141TxFromBytesArray(withNonceKey, { common }), /nonce keys/)
    assert.throws(
      () => createFrame8141TxFromBytesArray(raw.slice(0, 6) as typeof raw, { common }),
      /7 values/,
    )
    const encoded = RLP.encode(raw)
    assert.throws(
      () => createFrame8141TxFromRLP(Uint8Array.from([0x05, ...encoded]), { common }),
      /not an EIP-8141/,
    )
  })

  it('reports static validation errors', () => {
    const cases: [Partial<Frame8141TxData>, RegExp][] = [
      [{ frames: [] }, /frame count/],
      [{ frames: [{ mode: FrameMode.Default, value: 1n }] }, /non-zero value outside SENDER/],
      [{ frames: [{ mode: 9n }] }, /unknown frame mode/],
      [{ frames: [{ mode: FrameMode.Sender, flags: 8n }] }, /reserved frame flags/],
      [
        {
          frames: [{ mode: FrameMode.Sender }, { mode: FrameMode.Proof, data: new Uint8Array(64) }],
        },
        /proof frames must lead/,
      ],
      [{ frames: [{ mode: FrameMode.Proof, data: new Uint8Array(10) }] }, /must hold a claim/],
      [{ frames: [{ mode: FrameMode.Sender, flags: 4n }] }, /atomic batch flag set on last frame/],
      [
        { frames: [{ mode: FrameMode.Default, target: `0x${'22'.repeat(20)}`, flags: 2n }] },
        /execution approval flag outside sender target/,
      ],
      [{ frames: [{ mode: FrameMode.Sender, executionGas: 2n ** 24n }] }, /gas limit too high/],
    ]
    for (const [overrides, expected] of cases) {
      const errors = createFrame8141Tx(minimalTxData(overrides), { common }).getValidationErrors()
      assert.isTrue(
        errors.some((e) => expected.test(e)),
        `expected ${expected} in ${JSON.stringify(errors)}`,
      )
    }
    assert.deepEqual(createFrame8141Tx(minimalTxData(), { common }).getValidationErrors(), [])
  })
})
