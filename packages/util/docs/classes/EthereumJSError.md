[**@ethereumjs/util**](../README.md)

***

[@ethereumjs/util](../README.md) / EthereumJSError

# Class: EthereumJSError\<T\>

Defined in: [packages/rlp/src/errors.ts:22](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/rlp/src/errors.ts#L22)

`Error` subclass with structured `type` metadata (at least a `code` string).

Message defaults to `type.code` when omitted.

## Extends

- `Error`

## Type Parameters

### T

`T` *extends* `object`

## Constructors

### Constructor

> **new EthereumJSError**\<`T`\>(`type`, `message?`, `stack?`): `EthereumJSError`\<`T`\>

Defined in: [packages/rlp/src/errors.ts:24](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/rlp/src/errors.ts#L24)

#### Parameters

##### type

`T`

##### message?

`string`

##### stack?

`string`

#### Returns

`EthereumJSError`\<`T`\>

#### Overrides

`Error.constructor`

## Properties

### message

> **message**: `string`

Defined in: node\_modules/@typescript/old/lib/lib.es5.d.ts:1075

#### Inherited from

`Error.message`

***

### name

> **name**: `string`

Defined in: node\_modules/@typescript/old/lib/lib.es5.d.ts:1074

#### Inherited from

`Error.name`

***

### stack?

> `optional` **stack?**: `string`

Defined in: node\_modules/@typescript/old/lib/lib.es5.d.ts:1076

#### Inherited from

`Error.stack`

***

### type

> **type**: `T`

Defined in: [packages/rlp/src/errors.ts:23](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/rlp/src/errors.ts#L23)

***

### prepareStackTrace?

> `static` `optional` **prepareStackTrace?**: (`err`, `stackTraces`) => `any`

Defined in: node\_modules/@types/node/globals.d.ts:143

Optional override for formatting stack traces

#### Parameters

##### err

`Error`

##### stackTraces

`CallSite`[]

#### Returns

`any`

#### See

https://v8.dev/docs/stack-trace-api#customizing-stack-traces

#### Inherited from

`Error.prepareStackTrace`

***

### stackTraceLimit

> `static` **stackTraceLimit**: `number`

Defined in: node\_modules/@types/node/globals.d.ts:145

#### Inherited from

`Error.stackTraceLimit`

## Methods

### getMetadata()

> **getMetadata**(): [`EthereumJSErrorMetaData`](../type-aliases/EthereumJSErrorMetaData.md)

Defined in: [packages/rlp/src/errors.ts:31](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/rlp/src/errors.ts#L31)

Shallow copy of `type` for handlers that should not mutate the error.

#### Returns

[`EthereumJSErrorMetaData`](../type-aliases/EthereumJSErrorMetaData.md)

***

### toObject()

> **toObject**(): [`EthereumJSErrorObject`](../type-aliases/EthereumJSErrorObject.md)

Defined in: [packages/rlp/src/errors.ts:36](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/rlp/src/errors.ts#L36)

Flatten message, stack, constructor name, and metadata for logs or IPC.

#### Returns

[`EthereumJSErrorObject`](../type-aliases/EthereumJSErrorObject.md)

***

### captureStackTrace()

> `static` **captureStackTrace**(`targetObject`, `constructorOpt?`): `void`

Defined in: node\_modules/@types/node/globals.d.ts:136

Create .stack property on a target object

#### Parameters

##### targetObject

`object`

##### constructorOpt?

`Function`

#### Returns

`void`

#### Inherited from

`Error.captureStackTrace`
