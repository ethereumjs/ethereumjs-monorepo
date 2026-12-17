[**@ethereumjs/util**](../README.md)

***

[@ethereumjs/util](../README.md) / decodeWireReceipt

# Function: decodeWireReceipt()

> **decodeWireReceipt**(`raw`): [`WireReceipt`](../type-aliases/WireReceipt.md) \| `undefined`

Defined in: [packages/util/src/receipt.ts:70](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/receipt.ts#L70)

Decode one wire receipt without throwing.

Supports legacy RLP lists, typed `type || rlp`, and raw canonical trie leaf bytes.

## Parameters

### raw

`unknown`

## Returns

[`WireReceipt`](../type-aliases/WireReceipt.md) \| `undefined`
