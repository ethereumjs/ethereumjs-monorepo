[**@ethereumjs/evm**](../README.md)

***

[@ethereumjs/evm](../README.md) / walkBytecode

# Function: walkBytecode()

> **walkBytecode**(`code`): `Generator`\<[`BytecodeInstruction`](../type-aliases/BytecodeInstruction.md)\>

Defined in: [bytecodeStatic.ts:34](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/bytecodeStatic.ts#L34)

Walk legacy EVM bytecode without interpreting immediate operands as opcodes.

Immediate widths come from every opcode EIP module in this build (for example EIP-8024
`DUPN` / `SWAPN` / `EXCHANGE` at `0xe6`-`0xe8`), regardless of hardfork. In code written
for a fork without those EIPs, these bytes are invalid opcodes with no immediate, so the
walk can drift out of step with execution. Use for static heuristics, not jump analysis.

## Parameters

### code

`Uint8Array`

## Returns

`Generator`\<[`BytecodeInstruction`](../type-aliases/BytecodeInstruction.md)\>
