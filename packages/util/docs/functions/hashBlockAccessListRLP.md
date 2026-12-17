[**@ethereumjs/util**](../README.md)

***

[@ethereumjs/util](../README.md) / hashBlockAccessListRLP

# Function: hashBlockAccessListRLP()

> **hashBlockAccessListRLP**(`balRlp`, `keccak256Fn?`): `Uint8Array`

Defined in: [packages/util/src/bal/validation.ts:119](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/bal/validation.ts#L119)

`keccak256(balRlp)` without decoding or re-encoding the wire bytes.

## Parameters

### balRlp

`Uint8Array`

### keccak256Fn?

(`data`) => `Uint8Array`

## Returns

`Uint8Array`
