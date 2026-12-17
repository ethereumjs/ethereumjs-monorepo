[**@ethereumjs/util**](../README.md)

***

[@ethereumjs/util](../README.md) / buildLogsBloom

# Function: buildLogsBloom()

> **buildLogsBloom**(`logs`, `keccak256Fn?`): `Uint8Array`\<`ArrayBufferLike`\> \| `undefined`

Defined in: [packages/util/src/bloom.ts:25](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/bloom.ts#L25)

Build the canonical 256-byte Ethereum logs bloom from decoded receipt log entries.

Each log must be an RLP list `[address(20), topics[], data]` as on the wire.

## Parameters

### logs

readonly `unknown`[]

### keccak256Fn?

(`msg`) => `Uint8Array`

## Returns

`Uint8Array`\<`ArrayBufferLike`\> \| `undefined`

`undefined` when any log entry is malformed.
