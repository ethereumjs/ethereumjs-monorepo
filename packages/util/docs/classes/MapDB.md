[**@ethereumjs/util**](../README.md)

***

[@ethereumjs/util](../README.md) / MapDB

# Class: MapDB\<TKey, TValue\>

Defined in: [packages/util/src/mapDB.ts:6](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/mapDB.ts#L6)

In-memory [DB](../interfaces/DB.md) backed by a JavaScript `Map`.

## Type Parameters

### TKey

`TKey` *extends* `Uint8Array` \| `string` \| `number`

### TValue

`TValue` *extends* `Uint8Array` \| `string` \| [`DBObject`](../type-aliases/DBObject.md)

## Implements

- [`DB`](../interfaces/DB.md)\<`TKey`, `TValue`\>

## Constructors

### Constructor

> **new MapDB**\<`TKey`, `TValue`\>(`database?`): `MapDB`\<`TKey`, `TValue`\>

Defined in: [packages/util/src/mapDB.ts:13](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/mapDB.ts#L13)

#### Parameters

##### database?

`Map`\<`TKey`, `TValue`\>

#### Returns

`MapDB`\<`TKey`, `TValue`\>

## Properties

### \_database

> **\_database**: `Map`\<`TKey`, `TValue`\>

Defined in: [packages/util/src/mapDB.ts:11](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/mapDB.ts#L11)

## Methods

### batch()

> **batch**(`opStack`): `Promise`\<`void`\>

Defined in: [packages/util/src/mapDB.ts:34](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/mapDB.ts#L34)

Apply put/delete operations atomically when the backend supports it.

#### Parameters

##### opStack

[`BatchDBOp`](../type-aliases/BatchDBOp.md)\<`TKey`, `TValue`\>[]

#### Returns

`Promise`\<`void`\>

#### Implementation of

[`DB`](../interfaces/DB.md).[`batch`](../interfaces/DB.md#batch)

***

### del()

> **del**(`key`): `Promise`\<`void`\>

Defined in: [packages/util/src/mapDB.ts:28](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/mapDB.ts#L28)

Delete `key` if present.

#### Parameters

##### key

`TKey`

#### Returns

`Promise`\<`void`\>

#### Implementation of

[`DB`](../interfaces/DB.md).[`del`](../interfaces/DB.md#del)

***

### get()

> **get**(`key`): `Promise`\<`TValue` \| `undefined`\>

Defined in: [packages/util/src/mapDB.ts:17](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/mapDB.ts#L17)

Load a value by key, or `undefined` when missing.

#### Parameters

##### key

`TKey`

#### Returns

`Promise`\<`TValue` \| `undefined`\>

#### Implementation of

[`DB`](../interfaces/DB.md).[`get`](../interfaces/DB.md#get)

***

### open()

> **open**(): `Promise`\<`void`\>

Defined in: [packages/util/src/mapDB.ts:51](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/mapDB.ts#L51)

Open the backend when required (no-op for in-memory implementations).

#### Returns

`Promise`\<`void`\>

#### Implementation of

[`DB`](../interfaces/DB.md).[`open`](../interfaces/DB.md#open)

***

### put()

> **put**(`key`, `val`): `Promise`\<`void`\>

Defined in: [packages/util/src/mapDB.ts:22](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/mapDB.ts#L22)

Store a value under `key`.

#### Parameters

##### key

`TKey`

##### val

`TValue`

#### Returns

`Promise`\<`void`\>

#### Implementation of

[`DB`](../interfaces/DB.md).[`put`](../interfaces/DB.md#put)

***

### shallowCopy()

> **shallowCopy**(): [`DB`](../interfaces/DB.md)\<`TKey`, `TValue`\>

Defined in: [packages/util/src/mapDB.ts:47](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/mapDB.ts#L47)

Shallow clone that shares the same underlying `Map` with this instance.

#### Returns

[`DB`](../interfaces/DB.md)\<`TKey`, `TValue`\>

#### Implementation of

[`DB`](../interfaces/DB.md).[`shallowCopy`](../interfaces/DB.md#shallowcopy)
