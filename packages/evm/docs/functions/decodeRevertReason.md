[**@ethereumjs/evm**](../README.md)

***

[@ethereumjs/evm](../README.md) / decodeRevertReason

# Function: decodeRevertReason()

> **decodeRevertReason**(`returnValue`): [`DecodedRevertReason`](../type-aliases/DecodedRevertReason.md)

Defined in: [revert.ts:51](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/revert.ts#L51)

Decode standard Solidity `Error(string)` and `Panic(uint256)` revert data.

Unknown selectors and malformed standard payloads are returned as custom errors.

## Parameters

### returnValue

`Uint8Array`

## Returns

[`DecodedRevertReason`](../type-aliases/DecodedRevertReason.md)
