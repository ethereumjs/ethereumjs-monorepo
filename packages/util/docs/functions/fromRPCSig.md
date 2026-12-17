[**@ethereumjs/util**](../README.md)

***

[@ethereumjs/util](../README.md) / fromRPCSig

# Function: fromRPCSig()

> **fromRPCSig**(`sig`): `object`

Defined in: [packages/util/src/signature.ts:123](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/signature.ts#L123)

Parse a 65-byte `eth_sign` or 64-byte EIP-2098 compact signature into `(v, r, s)`.

Normalizes historic `v < 27` values by adding `27` (see [go-ethereum#2053](https://github.com/ethereum/go-ethereum/issues/2053)).

## Parameters

### sig

`` `0x${string}` ``

## Returns

`object`

### r

> **r**: `Uint8Array`

### s

> **s**: `Uint8Array`

### v

> **v**: `bigint`

## Throws

If the hex body length is not 64 or 65 bytes
