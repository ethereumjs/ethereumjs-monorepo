[**@ethereumjs/evm**](../README.md)

***

[@ethereumjs/evm](../README.md) / EVMMockBlockchainInterface

# Interface: EVMMockBlockchainInterface

Defined in: [types.ts:644](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/types.ts#L644)

Lightweight blockchain interface used by stand-alone EVM execution.

## Methods

### getBlock()

> **getBlock**(`blockId`): `Promise`\<`EVMMockBlock`\>

Defined in: [types.ts:645](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/types.ts#L645)

#### Parameters

##### blockId

`number`

#### Returns

`Promise`\<`EVMMockBlock`\>

***

### putBlock()

> **putBlock**(`block`): `Promise`\<`void`\>

Defined in: [types.ts:646](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/types.ts#L646)

#### Parameters

##### block

`EVMMockBlock`

#### Returns

`Promise`\<`void`\>

***

### shallowCopy()

> **shallowCopy**(): `EVMMockBlockchainInterface`

Defined in: [types.ts:647](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/types.ts#L647)

#### Returns

`EVMMockBlockchainInterface`
