[**@ethereumjs/statemanager**](../README.md)

***

[@ethereumjs/statemanager](../README.md) / StatefulBinaryTreeStateManagerOpts

# Interface: StatefulBinaryTreeStateManagerOpts

Defined in: [packages/statemanager/src/types.ts:162](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/types.ts#L162)

Options for constructing a [StatefulBinaryTreeStateManager](../classes/StatefulBinaryTreeStateManager.md).

## Extends

- `BaseStateManagerOpts`

## Properties

### caches?

> `optional` **caches?**: [`Caches`](../classes/Caches.md)

Defined in: [packages/statemanager/src/types.ts:168](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/types.ts#L168)

Read-through caches for account, code, and storage.

***

### common?

> `optional` **common?**: [`Common`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/docs/classes/Common.md)

Defined in: [packages/statemanager/src/types.ts:14](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/types.ts#L14)

The common to use

#### Inherited from

`BaseStateManagerOpts.common`

***

### hashFunction?

> `optional` **hashFunction?**: (`data`) => `Uint8Array`

Defined in: [packages/statemanager/src/types.ts:164](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/types.ts#L164)

Node hash function (defaults to the tree's hash function).

#### Parameters

##### data

`Uint8Array`

#### Returns

`Uint8Array`

***

### tree?

> `optional` **tree?**: [`BinaryTree`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/binarytree/docs/classes/BinaryTree.md)

Defined in: [packages/statemanager/src/types.ts:166](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/types.ts#L166)

Pre-existing [BinaryTree](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/binarytree/docs/classes/BinaryTree.md) instance.
