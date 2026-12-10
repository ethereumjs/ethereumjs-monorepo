import { RLP } from '@ethereumjs/rlp'
import { assert, describe, it } from 'vitest'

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
