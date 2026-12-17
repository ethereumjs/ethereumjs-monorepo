[**@ethereumjs/util**](../README.md)

***

[@ethereumjs/util](../README.md) / calculateSigRecovery

# Function: calculateSigRecovery()

> **calculateSigRecovery**(`v`, `chainId?`): `bigint`

Defined in: [packages/util/src/signature.ts:33](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/signature.ts#L33)

Derive the secp256k1 recovery id (`0` or `1`) from a legacy or typed `v`.

When `chainId` is set, undo EIP-155 encoding (`v = chainId * 2 + 35 + recovery`).
Pre-EIP-155 values use `v - 27`; EIP-1559 txs may pass `v` as `0` or `1` directly.

## Parameters

### v

`bigint`

### chainId?

`bigint`

## Returns

`bigint`
