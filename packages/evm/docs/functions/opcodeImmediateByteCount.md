[**@ethereumjs/evm**](../README.md)

***

[@ethereumjs/evm](../README.md) / opcodeImmediateByteCount

# Function: opcodeImmediateByteCount()

> **opcodeImmediateByteCount**(`opcode`): `number`

Defined in: [opcodes/immediateWidth.ts:7](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/opcodes/immediateWidth.ts#L7)

Number of immediate bytes following an opcode in legacy bytecode.
Used by the `step` event for trace output (PUSH1–PUSH32, EIP-8024).

## Parameters

### opcode

`number`

## Returns

`number`
