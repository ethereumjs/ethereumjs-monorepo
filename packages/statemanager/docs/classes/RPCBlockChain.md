[**@ethereumjs/statemanager**](../README.md)

***

[@ethereumjs/statemanager](../README.md) / RPCBlockChain

# Class: RPCBlockChain

Defined in: [packages/statemanager/src/rpcStateManager.ts:390](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/rpcStateManager.ts#L390)

Minimal block-hash helper for RPC workflows (not a full [@ethereumjs/blockchain!Blockchain](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/blockchain/docs/classes/Blockchain.md)).

## Constructors

### Constructor

> **new RPCBlockChain**(`provider`): `RPCBlockChain`

Defined in: [packages/statemanager/src/rpcStateManager.ts:392](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/rpcStateManager.ts#L392)

#### Parameters

##### provider

`string`

#### Returns

`RPCBlockChain`

## Properties

### provider

> `readonly` **provider**: `string`

Defined in: [packages/statemanager/src/rpcStateManager.ts:391](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/rpcStateManager.ts#L391)

## Methods

### getBlock()

> **getBlock**(`blockId`): `Promise`\<\{ `hash`: () => `Uint8Array`\<`ArrayBufferLike`\>; \}\>

Defined in: [packages/statemanager/src/rpcStateManager.ts:397](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/rpcStateManager.ts#L397)

#### Parameters

##### blockId

`number`

#### Returns

`Promise`\<\{ `hash`: () => `Uint8Array`\<`ArrayBufferLike`\>; \}\>

***

### shallowCopy()

> **shallowCopy**(): `RPCBlockChain`

Defined in: [packages/statemanager/src/rpcStateManager.ts:407](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/rpcStateManager.ts#L407)

#### Returns

`RPCBlockChain`
