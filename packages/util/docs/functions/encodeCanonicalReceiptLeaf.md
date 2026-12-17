[**@ethereumjs/util**](../README.md)

***

[@ethereumjs/util](../README.md) / encodeCanonicalReceiptLeaf

# Function: encodeCanonicalReceiptLeaf()

> **encodeCanonicalReceiptLeaf**(`raw`, `keccak256Fn?`): `Uint8Array`\<`ArrayBufferLike`\> \| `undefined`

Defined in: [packages/util/src/receipt.ts:105](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/receipt.ts#L105)

Encode the canonical receipt-trie leaf bytes for hashing into `header.receiptTrie`.

Rebuilds the 256-byte bloom for `eth/69` receipts that omit it on the wire.

## Parameters

### raw

`unknown`

### keccak256Fn?

(`msg`) => `Uint8Array`

## Returns

`Uint8Array`\<`ArrayBufferLike`\> \| `undefined`
