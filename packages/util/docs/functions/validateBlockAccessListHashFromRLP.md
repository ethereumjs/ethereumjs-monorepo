[**@ethereumjs/util**](../README.md)

***

[@ethereumjs/util](../README.md) / validateBlockAccessListHashFromRLP

# Function: validateBlockAccessListHashFromRLP()

> **validateBlockAccessListHashFromRLP**(`balRlp`, `expectedHash`, `keccak256Fn?`): `void`

Defined in: [packages/util/src/bal/validation.ts:129](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/bal/validation.ts#L129)

Verifies the header hash against raw RLP wire bytes.

## Parameters

### balRlp

`Uint8Array`

### expectedHash

`Uint8Array`

### keccak256Fn?

(`data`) => `Uint8Array`

## Returns

`void`
