import { RLP } from '@ethereumjs/rlp'
import { assert, describe, it } from 'vitest'

import { bytesToHex, hexToBytes } from '../src/bytes.ts'
import { decodeWireReceipt, encodeCanonicalReceiptLeaf } from '../src/receipt.ts'

describe('[Util/Receipt]: wire receipt codec', () => {
  it('decodeWireReceipt parses eth/69 tuple without bloom', () => {
    const status = Uint8Array.from([1])
    const cumGas = RLP.encode(21_000n)
    const logs: unknown[] = []
    const raw = [Uint8Array.from([0]), status, cumGas, logs]
    const decoded = decodeWireReceipt(raw)
    assert.isDefined(decoded)
    assert.equal(decoded!.txType, 0)
    assert.deepEqual(decoded!.postStateOrStatus, status)
  })

  it('encodeCanonicalReceiptLeaf rebuilds bloom for eth/69 receipts', () => {
    const status = Uint8Array.from([1])
    const cumGas = RLP.encode(21_000n)
    const addr = new Uint8Array(20).fill(0xaa)
    const logs = [[addr, [], new Uint8Array(0)]]
    const raw = [Uint8Array.from([0]), status, cumGas, logs]
    const leaf = encodeCanonicalReceiptLeaf(raw)
    assert.isDefined(leaf)
    const inner = RLP.decode(leaf!)
    assert.isTrue(Array.isArray(inner))
    assert.equal((inner as unknown[]).length, 4)
    assert.equal(((inner as unknown[])[2] as Uint8Array).length, 256)
  })

  it('encodeCanonicalReceiptLeaf preserves eth/68 legacy list with bloom', () => {
    const bloom = new Uint8Array(256)
    const inner = RLP.encode([Uint8Array.from([1]), RLP.encode(1000n), bloom, []])
    const leaf = encodeCanonicalReceiptLeaf(RLP.decode(inner))
    assert.isDefined(leaf)
    assert.deepEqual(leaf, inner)
  })

  it('decodeWireReceipt handles raw canonical legacy and typed leaf bytes and rejects malformed tuples', () => {
    const bloom = new Uint8Array(256).fill(0x01)
    const legacyLeaf = RLP.encode([Uint8Array.from([1]), Uint8Array.from([0x52, 0x08]), bloom, []])
    const decodedLegacy = decodeWireReceipt(legacyLeaf)
    assert.isDefined(decodedLegacy)
    assert.equal(decodedLegacy!.txType, 0)
    assert.deepEqual(decodedLegacy!.logsBloom, bloom)

    const typedLeaf = new Uint8Array(1 + legacyLeaf.length)
    typedLeaf[0] = 2
    typedLeaf.set(legacyLeaf, 1)
    const decodedTyped = decodeWireReceipt(typedLeaf)
    assert.isDefined(decodedTyped)
    assert.equal(decodedTyped!.txType, 2)
    assert.deepEqual(decodedTyped!.logsBloom, bloom)

    // Invalid prefix 0x00, truncated 3-element tuple, and typed leaf missing 256B bloom must fail
    const badPrefix = new Uint8Array(1 + legacyLeaf.length)
    badPrefix[0] = 0
    badPrefix.set(legacyLeaf, 1)
    assert.isUndefined(decodeWireReceipt(badPrefix))
    assert.isUndefined(decodeWireReceipt([Uint8Array.from([1]), Uint8Array.from([1]), []]))
    const badTypedNoBloom = new Uint8Array(
      1 + RLP.encode([Uint8Array.from([1]), Uint8Array.from([1]), new Uint8Array(32), []]).length,
    )
    badTypedNoBloom[0] = 2
    badTypedNoBloom.set(
      RLP.encode([Uint8Array.from([1]), Uint8Array.from([1]), new Uint8Array(32), []]),
      1,
    )
    assert.isUndefined(decodeWireReceipt(badTypedNoBloom))
  })
})

describe('[Util/Receipt]: EIP-8141 frame receipts', () => {
  // hegota-devnet-0 block 45870 tx 6: 6 frames, 2 logs (debug_getRawReceipts trie leaf)
  const leafHex =
    '0x06f901908318ffc59479c8688015b32f82f0c12e18163002dad010ef63f90174c701c4820c1c80c0c701c4820c1c80c0c701c4820cda80c0c701c4820bb880c0f8a801c7820bb88302cd30f89df89b94fffffffffffffffffffffffffffffffffffffffef863a0ddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3efa000000000000000000000000079c8688015b32f82f0c12e18163002dad010ef63a000000000000000000000000044350c988d6cad94f8b65a27938178571d6b7aa4a0000000000000000000000000000000000000000000000000008e1bc9bf040000f8a801c7820bb88302cd30f89df89b94fffffffffffffffffffffffffffffffffffffffef863a0ddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3efa000000000000000000000000079c8688015b32f82f0c12e18163002dad010ef63a000000000000000000000000069e02dbaba75865b91289c51872190266a9cde49a0000000000000000000000000000000000000000000000000008e1bc9bf040000'
  const leaf = hexToBytes(leafHex)
  const [cumGas, payer, frames] = RLP.decode(leaf.subarray(1)) as [
    Uint8Array,
    Uint8Array,
    unknown[],
  ]

  it('decodes the canonical leaf (no bloom) and derives status and logs', () => {
    const decoded = decodeWireReceipt(leaf)
    assert.isDefined(decoded)
    assert.equal(decoded!.txType, 6)
    assert.equal(decoded!.frameReceipts!.length, 6)
    assert.equal(bytesToHex(decoded!.payer!), '0x79c8688015b32f82f0c12e18163002dad010ef63')
    assert.deepEqual(decoded!.postStateOrStatus, Uint8Array.from([1]))
    assert.equal(decoded!.logs.length, 2, 'logs of all frames, in order')
    assert.isUndefined(decoded!.logsBloom)
  })

  it('re-encodes the eth/69 wire tuple [0x06, cumGas, payer, frames] into the same leaf', () => {
    const wire = [Uint8Array.from([6]), cumGas, payer, frames]
    const decoded = decodeWireReceipt(wire)
    assert.equal(decoded?.txType, 6)
    assert.equal(bytesToHex(encodeCanonicalReceiptLeaf(wire)!), leafHex)
  })

  it('reports a failed status when any frame did not succeed', () => {
    const failed = [...frames]
    failed[1] = [new Uint8Array(0), [Uint8Array.from([1]), new Uint8Array(0)], []]
    const decoded = decodeWireReceipt([Uint8Array.from([6]), cumGas, payer, failed])
    assert.deepEqual(decoded!.postStateOrStatus, new Uint8Array(0))
    const skipped = [...frames]
    skipped[1] = [Uint8Array.from([2]), [Uint8Array.from([1]), new Uint8Array(0)], []]
    const decodedSkipped = decodeWireReceipt([Uint8Array.from([6]), cumGas, payer, skipped])
    assert.deepEqual(decodedSkipped!.postStateOrStatus, new Uint8Array(0))
  })

  it('rejects malformed frame receipts', () => {
    assert.isUndefined(
      decodeWireReceipt([Uint8Array.from([6]), cumGas, payer.subarray(0, 19), frames]),
    )
    assert.isUndefined(
      decodeWireReceipt([Uint8Array.from([6]), cumGas, payer, [[Uint8Array.from([1]), [], []]]]),
    )
  })
})
