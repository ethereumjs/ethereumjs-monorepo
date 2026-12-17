[**@ethereumjs/statemanager**](../README.md)

***

[@ethereumjs/statemanager](../README.md) / OriginalStorageCache

# Class: OriginalStorageCache

Defined in: [packages/statemanager/src/cache/originalStorageCache.ts:16](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/cache/originalStorageCache.ts#L16)

Helper class to cache original storage values (so values already being present in
the pre-state of a call), mainly for correct gas cost calculation in EVM/VM.

TODO: Usage of this class is very implicit through the injected `getStorage()`
method bound to the calling state manager. It should be examined if there are alternative
designs being more transparent and direct along the next breaking release round.

## Constructors

### Constructor

> **new OriginalStorageCache**(`getStorage`): `OriginalStorageCache`

Defined in: [packages/statemanager/src/cache/originalStorageCache.ts:19](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/cache/originalStorageCache.ts#L19)

#### Parameters

##### getStorage

`getStorage`

#### Returns

`OriginalStorageCache`

## Methods

### clear()

> **clear**(): `void`

Defined in: [packages/statemanager/src/cache/originalStorageCache.ts:76](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/cache/originalStorageCache.ts#L76)

#### Returns

`void`

***

### forget()

> **forget**(`address`, `key`): `void`

Defined in: [packages/statemanager/src/cache/originalStorageCache.ts:81](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/cache/originalStorageCache.ts#L81)

Drop a cached original value for one address/slot pair (reorg open-world eviction).

#### Parameters

##### address

[`Address`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/docs/classes/Address.md)

##### key

`Uint8Array`

#### Returns

`void`

***

### get()

> **get**(`address`, `key`): `Promise`\<`Uint8Array`\<`ArrayBufferLike`\>\>

Defined in: [packages/statemanager/src/cache/originalStorageCache.ts:49](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/cache/originalStorageCache.ts#L49)

#### Parameters

##### address

[`Address`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/docs/classes/Address.md)

##### key

`Uint8Array`

#### Returns

`Promise`\<`Uint8Array`\<`ArrayBufferLike`\>\>

***

### peek()

> **peek**(`addressBytes`, `key`): `Uint8Array`\<`ArrayBufferLike`\> \| `undefined`

Defined in: [packages/statemanager/src/cache/originalStorageCache.ts:27](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/cache/originalStorageCache.ts#L27)

Returns a cached original value without inserting or calling `getStorage`.

#### Parameters

##### addressBytes

`Uint8Array`

##### key

`Uint8Array`

#### Returns

`Uint8Array`\<`ArrayBufferLike`\> \| `undefined`

***

### put()

> **put**(`address`, `key`, `value`): `void`

Defined in: [packages/statemanager/src/cache/originalStorageCache.ts:63](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/cache/originalStorageCache.ts#L63)

#### Parameters

##### address

[`Address`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/docs/classes/Address.md)

##### key

`Uint8Array`

##### value

`Uint8Array`

#### Returns

`void`

***

### remember()

> **remember**(`addressBytes`, `key`, `value`): `void`

Defined in: [packages/statemanager/src/cache/originalStorageCache.ts:36](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/cache/originalStorageCache.ts#L36)

Records an original value with the same "set only if absent" rule as [put](#put).

#### Parameters

##### addressBytes

`Uint8Array`

##### key

`Uint8Array`

##### value

`Uint8Array`

#### Returns

`void`
