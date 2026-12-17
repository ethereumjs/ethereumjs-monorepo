[**@ethereumjs/evm**](../README.md)

***

[@ethereumjs/evm](../README.md) / hasEip1967ProxySlots

# Function: hasEip1967ProxySlots()

> **hasEip1967ProxySlots**(`code`): `object`

Defined in: [bytecodeStatic.ts:72](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/bytecodeStatic.ts#L72)

Report whether bytecode pushes the standard EIP-1967 implementation, beacon, or admin slots.

## Parameters

### code

`Uint8Array`

## Returns

`object`

### admin

> **admin**: `boolean`

### beacon

> **beacon**: `boolean`

### implementation

> **implementation**: `boolean`
