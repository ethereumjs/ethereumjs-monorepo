[**@ethereumjs/statemanager**](../README.md)

***

[@ethereumjs/statemanager](../README.md) / StateMissUnavailableError

# Class: StateMissUnavailableError

Defined in: [packages/statemanager/src/stateMiss.ts:10](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/stateMiss.ts#L10)

Thrown when an open-world bucket cannot resolve a key (false-zero safety).

## Extends

- `Error`

## Constructors

### Constructor

> **new StateMissUnavailableError**(`kind`, `key`, `message?`): `StateMissUnavailableError`

Defined in: [packages/statemanager/src/stateMiss.ts:15](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/stateMiss.ts#L15)

#### Parameters

##### kind

[`StateMissKind`](../type-aliases/StateMissKind.md)

##### key

`Uint8Array`

##### message?

`string`

#### Returns

`StateMissUnavailableError`

#### Overrides

`Error.constructor`

## Properties

### code

> `readonly` **code**: `"STATE_MISS_UNAVAILABLE"`

Defined in: [packages/statemanager/src/stateMiss.ts:11](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/stateMiss.ts#L11)

***

### key

> `readonly` **key**: `Uint8Array`

Defined in: [packages/statemanager/src/stateMiss.ts:13](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/stateMiss.ts#L13)

***

### kind

> `readonly` **kind**: [`StateMissKind`](../type-aliases/StateMissKind.md)

Defined in: [packages/statemanager/src/stateMiss.ts:12](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/stateMiss.ts#L12)

***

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
