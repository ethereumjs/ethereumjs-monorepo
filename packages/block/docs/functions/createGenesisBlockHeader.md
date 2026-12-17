[**@ethereumjs/block**](../README.md)

***

[@ethereumjs/block](../README.md) / createGenesisBlockHeader

# Function: createGenesisBlockHeader()

> **createGenesisBlockHeader**(`common`, `stateRoot`): [`BlockHeader`](../classes/BlockHeader.md)

Defined in: [header/constructors.ts:101](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/header/constructors.ts#L101)

Build a genesis [BlockHeader](../classes/BlockHeader.md) for `common` with the given state root.

Applies EIP-gated defaults when the genesis block config does not override them
(empty BAL hash is KECCAK256\_RLP, not 32 zero bytes).

## Parameters

### common

[`Common`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/docs/classes/Common.md)

### stateRoot

`Uint8Array`

## Returns

[`BlockHeader`](../classes/BlockHeader.md)
