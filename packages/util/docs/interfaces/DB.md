[**@ethereumjs/util**](../README.md)

***

[@ethereumjs/util](../README.md) / DB

# Interface: DB\<TKey, TValue\>

Defined in: [packages/util/src/db.ts:55](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/db.ts#L55)

Minimal async key/value database interface used across EthereumJS.

## Type Parameters

### TKey

`TKey` *extends* `Uint8Array` \| `string` \| `number` = `Uint8Array`

### TValue

`TValue` *extends* `Uint8Array` \| `string` \| [`DBObject`](../type-aliases/DBObject.md) = `Uint8Array`

## Methods

### batch()

> **batch**(`opStack`): `Promise`\<`void`\>

Defined in: [packages/util/src/db.ts:69](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/db.ts#L69)

Apply put/delete operations atomically when the backend supports it.

#### Parameters

##### opStack

[`BatchDBOp`](../type-aliases/BatchDBOp.md)\<`TKey`, `TValue`\>[]

#### Returns

`Promise`\<`void`\>

***

### del()

> **del**(`key`, `opts?`): `Promise`\<`void`\>

Defined in: [packages/util/src/db.ts:66](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/db.ts#L66)

Delete `key` if present.

#### Parameters

##### key

`TKey`

##### opts?

[`EncodingOpts`](../type-aliases/EncodingOpts.md)

#### Returns

`Promise`\<`void`\>

***

### get()

> **get**(`key`, `opts?`): `Promise`\<`TValue` \| `undefined`\>

Defined in: [packages/util/src/db.ts:60](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/db.ts#L60)

Load a value by key, or `undefined` when missing.

#### Parameters

##### key

`TKey`

##### opts?

[`EncodingOpts`](../type-aliases/EncodingOpts.md)

#### Returns

`Promise`\<`TValue` \| `undefined`\>

***

### open()

> **open**(): `Promise`\<`void`\>

Defined in: [packages/util/src/db.ts:75](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/db.ts#L75)

Open the backend when required (no-op for in-memory implementations).

#### Returns

`Promise`\<`void`\>

***

### put()

> **put**(`key`, `val`, `opts?`): `Promise`\<`void`\>

Defined in: [packages/util/src/db.ts:63](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/db.ts#L63)

Store a value under `key`.

#### Parameters

##### key

`TKey`

##### val

`TValue`

##### opts?

[`EncodingOpts`](../type-aliases/EncodingOpts.md)

#### Returns

`Promise`\<`void`\>

***

### shallowCopy()

> **shallowCopy**(): `DB`\<`TKey`, `TValue`\>

Defined in: [packages/util/src/db.ts:72](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/db.ts#L72)

Shallow clone sharing the same underlying storage.

#### Returns

`DB`\<`TKey`, `TValue`\>
