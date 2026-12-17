[**@ethereumjs/statemanager**](../README.md)

***

[@ethereumjs/statemanager](../README.md) / RPCStateManagerOpts

# Interface: RPCStateManagerOpts

Defined in: [packages/statemanager/src/types.ts:105](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/types.ts#L105)

Options for constructing a [RPCStateManager](../classes/RPCStateManager.md).

## Extends

- `BaseStateManagerOpts`

## Properties

### blockTag

> **blockTag**: `bigint` \| `"earliest"`

Defined in: [packages/statemanager/src/types.ts:113](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/types.ts#L113)

Block number or `'earliest'` pinned on every `eth_getProof` / storage read.

Required at construction; change later via [RPCStateManager.setBlockTag](../classes/RPCStateManager.md#setblocktag) (clears caches).

***

### common?

> `optional` **common?**: [`Common`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/docs/classes/Common.md)

Defined in: [packages/statemanager/src/types.ts:14](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/types.ts#L14)

The common to use

#### Inherited from

`BaseStateManagerOpts.common`

***

### provider

> **provider**: `string`

Defined in: [packages/statemanager/src/types.ts:107](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/types.ts#L107)

HTTP(S) JSON-RPC endpoint URL
