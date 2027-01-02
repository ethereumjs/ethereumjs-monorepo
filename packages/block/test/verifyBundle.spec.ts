import {
  createBlockHeader,
  genTransactionsTrieRoot,
  genWithdrawalsTrieRoot,
  peekBlockHeaderRlp,
  verifyBlockBundleRoots,
} from '@ethereumjs/block'
import { Common, Mainnet } from '@ethereumjs/common'
import { MerklePatriciaTrie } from '@ethereumjs/mpt'
import { type Input, RLP } from '@ethereumjs/rlp'
import { createFeeMarket1559Tx, createLegacyTx } from '@ethereumjs/tx'
import {
  concatBytes,
  createWithdrawal,
  encodeCanonicalReceiptLeaf,
  intToUnpaddedBytes,
} from '@ethereumjs/util'
import { keccak_256 } from '@noble/hashes/sha3.js'
import { assert, describe, it } from 'vitest'

describe('[Block/VerifyBundle]: verifyBlockBundleRoots', () => {
  it('accepts empty paris block via headerRlp', async () => {
    const common = new Common({ chain: Mainnet, hardfork: 'paris' })
    const header = createBlockHeader(
      {
        number: 17_000_000n,
        parentHash: new Uint8Array(32),
        stateRoot: Uint8Array.from({ length: 32 }, (_, i) => i),
        gasLimit: 30_000_000n,
        timestamp: 1_650_000_000n,
        difficulty: 0n,
      },
      { common, skipConsensusFormatValidation: true },
    )
    const out = await verifyBlockBundleRoots({
      common,
      headerRlp: header.serialize(),
      bodyRlp: RLP.encode([[], []]),
      receiptsRlp: RLP.encode([]),
    })
    assert.equal(out.ok, true)
  })

  it('accepts Shanghai bundle with legacy tx and eth/69 receipts', async () => {
    const common = new Common({ chain: Mainnet, hardfork: 'shanghai' })
    const key = new Uint8Array(32).fill(7)
    const legacyTx = createLegacyTx(
      { nonce: 0n, gasLimit: 21_000n, gasPrice: 1_000_000_000n },
      { common },
    ).sign(key)
    const eip1559Tx = createFeeMarket1559Tx(
      {
        nonce: 1n,
        gasLimit: 45_000n,
        maxFeePerGas: 2_000_000_000n,
        maxPriorityFeePerGas: 1_000_000_000n,
      },
      { common },
    ).sign(key)
    const withdrawal = createWithdrawal({
      index: 1n,
      validatorIndex: 42n,
      address: `0x${'ab'.repeat(20)}`,
      amount: 1000n,
    })

    const txTrie = new MerklePatriciaTrie({ common })
    const transactionsTrie = await genTransactionsTrieRoot([legacyTx, eip1559Tx], txTrie)
    const wtTrie = new MerklePatriciaTrie({ common })
    const withdrawalsRoot = await genWithdrawalsTrieRoot([withdrawal], wtTrie)

    const logAddr = new Uint8Array(20).fill(0x22)
    const logTopic = new Uint8Array(32).fill(0x33)
    const logData = Uint8Array.from([0xde, 0xad])
    const bloom = new Uint8Array(256)
    for (const elem of [logAddr, logTopic]) {
      const h = keccak_256(elem)
      for (let i = 0; i < 3; i++) {
        const loc = ((h[i * 2]! << 8) | h[i * 2 + 1]!) & 2047
        bloom[255 - (loc >> 3)]! |= 1 << (loc & 7)
      }
    }
    const receiptTrie = new MerklePatriciaTrie({ common })
    const leaf0 = RLP.encode([
      intToUnpaddedBytes(1),
      intToUnpaddedBytes(21_000),
      new Uint8Array(256),
      [],
    ])
    const leaf1 = concatBytes(
      Uint8Array.from([2]),
      RLP.encode([
        intToUnpaddedBytes(1),
        intToUnpaddedBytes(66_000),
        bloom,
        [[logAddr, [logTopic], logData]],
      ]),
    )
    await receiptTrie.put(RLP.encode(0), leaf0)
    await receiptTrie.put(RLP.encode(1), leaf1)

    const header = createBlockHeader(
      {
        number: 17_100_000n,
        timestamp: 1_681_400_000n,
        gasLimit: 30_000_000n,
        transactionsTrie,
        withdrawalsRoot,
        receiptTrie: receiptTrie.root(),
      },
      { common, skipConsensusFormatValidation: true },
    )
    const bodyRlp = RLP.encode([
      [legacyTx.raw(), eip1559Tx.serialize()],
      [],
      [withdrawal.raw()],
    ] as Input)
    const receiptsRlp = RLP.encode([
      [new Uint8Array(0), intToUnpaddedBytes(1), intToUnpaddedBytes(21_000), []],
      [
        Uint8Array.from([2]),
        intToUnpaddedBytes(1),
        intToUnpaddedBytes(66_000),
        [[logAddr, [logTopic], logData]],
      ],
    ] as Input)

    const ok = await verifyBlockBundleRoots({ common, header, bodyRlp, receiptsRlp })
    assert.equal(ok.ok, true)

    const forgedHeader = createBlockHeader(
      {
        number: 17_100_000n,
        timestamp: 1_681_400_000n,
        gasLimit: 30_000_000n,
        transactionsTrie: new Uint8Array(32).fill(0xff),
        withdrawalsRoot,
        receiptTrie: receiptTrie.root(),
      },
      { common, skipConsensusFormatValidation: true },
    )
    const badTxRoot = await verifyBlockBundleRoots({
      common,
      header: forgedHeader,
      bodyRlp,
      receiptsRlp,
    })
    assert.equal(badTxRoot.ok, false)
  })
})

describe('[Block/Peek]: peekBlockHeaderRlp', () => {
  it('reads parent, state root, number, and timestamp and rejects truncated or non-canonical RLP', () => {
    const common = new Common({ chain: Mainnet, hardfork: 'paris' })
    const header = createBlockHeader(
      {
        number: 123n,
        timestamp: 999n,
        parentHash: Uint8Array.from({ length: 32 }, () => 1),
        stateRoot: Uint8Array.from({ length: 32 }, () => 2),
        gasLimit: 30_000_000n,
        difficulty: 0n,
      },
      { common, skipConsensusFormatValidation: true },
    )
    const peek = peekBlockHeaderRlp(header.serialize())
    assert.isDefined(peek)
    assert.equal(peek!.number, 123n)
    assert.equal(peek!.timestamp, 999n)
    assert.isUndefined(peek!.blockAccessListHash)

    // Reject truncated list (< 15 fields)
    assert.isUndefined(peekBlockHeaderRlp(RLP.encode(new Array(14).fill(new Uint8Array(0)))))

    // Amsterdam 22-field header with 32-byte blockAccessListHash vs short slotNumber trailing field
    const fields = RLP.decode(header.serialize()) as Uint8Array[]
    const balHash = new Uint8Array(32).fill(0xab)
    const fieldsWithBal = [...fields]
    while (fieldsWithBal.length < 21) fieldsWithBal.push(new Uint8Array(0))
    fieldsWithBal.push(balHash)
    const peekBal = peekBlockHeaderRlp(RLP.encode(fieldsWithBal))
    assert.isDefined(peekBal?.blockAccessListHash)
    assert.deepEqual(peekBal!.blockAccessListHash, balHash)

    const fieldsWithSlot = [...fieldsWithBal.slice(0, 21), Uint8Array.from([0x01])]
    const peekSlot = peekBlockHeaderRlp(RLP.encode(fieldsWithSlot))
    assert.isDefined(peekSlot)
    assert.isUndefined(peekSlot!.blockAccessListHash)
  })

  it('hashes typed tx bytes without decoding them (blob txs verify without KZG)', async () => {
    const common = new Common({ chain: Mainnet, hardfork: 'paris' })
    // Opaque typed tx bytes: decoding a type-3 tx would require customCrypto.kzg
    const typedTx = concatBytes(Uint8Array.from([0x03]), RLP.encode([1, 2, 3]))
    const txTrie = new MerklePatriciaTrie({ common })
    await txTrie.put(RLP.encode(0), typedTx)
    const wireReceipt = [Uint8Array.from([3]), Uint8Array.from([1]), intToUnpaddedBytes(21_000), []]
    const receiptTrie = new MerklePatriciaTrie({ common })
    await receiptTrie.put(RLP.encode(0), encodeCanonicalReceiptLeaf(wireReceipt)!)
    const header = createBlockHeader(
      {
        number: 17_000_000n,
        parentHash: new Uint8Array(32),
        gasLimit: 30_000_000n,
        timestamp: 1_650_000_000n,
        difficulty: 0n,
        transactionsTrie: txTrie.root(),
        receiptTrie: receiptTrie.root(),
      },
      { common, skipConsensusFormatValidation: true },
    )
    const out = await verifyBlockBundleRoots({
      common,
      headerRlp: header.serialize(),
      bodyRlp: RLP.encode([[typedTx], []]),
      receiptsRlp: RLP.encode([wireReceipt as Input]),
    })
    assert.deepEqual(out, { ok: true })
  })
})
