[**@ethereumjs/evm**](../README.md)

***

[@ethereumjs/evm](../README.md) / EVMMockBlockchain

# Class: EVMMockBlockchain

Defined in: [types.ts:651](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/types.ts#L651)

In-memory mock blockchain for tests and stand-alone [createEVM](../functions/createEVM.md) defaults.

## Implements

- [`EVMMockBlockchainInterface`](../interfaces/EVMMockBlockchainInterface.md)

## Constructors

### Constructor

> **new EVMMockBlockchain**(): `EVMMockBlockchain`

#### Returns

`EVMMockBlockchain`

## Methods

### getBlock()

> **getBlock**(): `Promise`\<\{ `hash`: `Uint8Array`\<`ArrayBuffer`\>; \}\>

Defined in: [types.ts:652](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/types.ts#L652)

#### Returns

`Promise`\<\{ `hash`: `Uint8Array`\<`ArrayBuffer`\>; \}\>

#### Implementation of

[`EVMMockBlockchainInterface`](../interfaces/EVMMockBlockchainInterface.md).[`getBlock`](../interfaces/EVMMockBlockchainInterface.md#getblock)

***

### putBlock()

> **putBlock**(): `Promise`\<`void`\>

Defined in: [types.ts:659](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/types.ts#L659)

#### Returns

`Promise`\<`void`\>

#### Implementation of

[`EVMMockBlockchainInterface`](../interfaces/EVMMockBlockchainInterface.md).[`putBlock`](../interfaces/EVMMockBlockchainInterface.md#putblock)

***

### shallowCopy()

> **shallowCopy**(): `EVMMockBlockchain`

Defined in: [types.ts:660](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/types.ts#L660)

#### Returns

`EVMMockBlockchain`

#### Implementation of

[`EVMMockBlockchainInterface`](../interfaces/EVMMockBlockchainInterface.md).[`shallowCopy`](../interfaces/EVMMockBlockchainInterface.md#shallowcopy)
