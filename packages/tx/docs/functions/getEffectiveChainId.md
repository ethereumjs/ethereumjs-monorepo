[**@ethereumjs/tx**](../README.md)

***

[@ethereumjs/tx](../README.md) / getEffectiveChainId

# Function: getEffectiveChainId()

> **getEffectiveChainId**(`tx`): `bigint` \| `undefined`

Defined in: [chainId.ts:6](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/tx/src/chainId.ts#L6)

EIP-155 chain ID from a signed legacy transaction `v`, or `tx.chainId` on typed txs.

## Parameters

### tx

[`TypedTransaction`](../type-aliases/TypedTransaction.md)

## Returns

`bigint` \| `undefined`
