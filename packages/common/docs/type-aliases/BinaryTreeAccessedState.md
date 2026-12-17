[**@ethereumjs/common**](../README.md)

***

[@ethereumjs/common](../README.md) / BinaryTreeAccessedState

# Type Alias: BinaryTreeAccessedState

> **BinaryTreeAccessedState** = \{ `type`: `Exclude`\<[`BinaryTreeAccessedStateType`](BinaryTreeAccessedStateType.md), *typeof* [`Code`](../variables/BinaryTreeAccessedStateType.md#code) \| *typeof* [`Storage`](../variables/BinaryTreeAccessedStateType.md#storage)\>; \} \| \{ `codeOffset`: `number`; `type`: *typeof* [`Code`](../variables/BinaryTreeAccessedStateType.md#code); \} \| \{ `slot`: `bigint`; `type`: *typeof* [`Storage`](../variables/BinaryTreeAccessedStateType.md#storage); \}

Defined in: [interfaces.ts:106](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/interfaces.ts#L106)

Normalized binary-tree access event emitted by the EVM.
