[**@ethereumjs/statemanager**](../README.md)

***

[@ethereumjs/statemanager](../README.md) / BalUndoStateManager

# Type Alias: BalUndoStateManager

> **BalUndoStateManager** = `object`

Defined in: [packages/statemanager/src/balUndo.ts:41](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/balUndo.ts#L41)

Minimal state manager surface for BAL undo (accounts + storage only).

## Methods

### deleteAccount()

> **deleteAccount**(`address`): `Promise`\<`void`\>

Defined in: [packages/statemanager/src/balUndo.ts:44](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/balUndo.ts#L44)

#### Parameters

##### address

[`Address`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/docs/classes/Address.md)

#### Returns

`Promise`\<`void`\>

***

### getAccount()

> **getAccount**(`address`): `Promise`\<`Account` \| `undefined`\>

Defined in: [packages/statemanager/src/balUndo.ts:42](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/balUndo.ts#L42)

#### Parameters

##### address

[`Address`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/docs/classes/Address.md)

#### Returns

`Promise`\<`Account` \| `undefined`\>

***

### getStorage()

> **getStorage**(`address`, `slot`): `Promise`\<`Uint8Array`\<`ArrayBufferLike`\>\>

Defined in: [packages/statemanager/src/balUndo.ts:45](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/balUndo.ts#L45)

#### Parameters

##### address

[`Address`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/docs/classes/Address.md)

##### slot

`Uint8Array`

#### Returns

`Promise`\<`Uint8Array`\<`ArrayBufferLike`\>\>

***

### putAccount()

> **putAccount**(`address`, `account`): `Promise`\<`void`\>

Defined in: [packages/statemanager/src/balUndo.ts:43](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/balUndo.ts#L43)

#### Parameters

##### address

[`Address`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/docs/classes/Address.md)

##### account

`Account`

#### Returns

`Promise`\<`void`\>

***

### putStorage()

> **putStorage**(`address`, `slot`, `value`): `Promise`\<`void`\>

Defined in: [packages/statemanager/src/balUndo.ts:46](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/balUndo.ts#L46)

#### Parameters

##### address

[`Address`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/docs/classes/Address.md)

##### slot

`Uint8Array`

##### value

`Uint8Array`

#### Returns

`Promise`\<`void`\>
