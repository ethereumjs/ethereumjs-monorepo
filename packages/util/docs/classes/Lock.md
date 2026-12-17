[**@ethereumjs/util**](../README.md)

***

[@ethereumjs/util](../README.md) / Lock

# Class: Lock

Defined in: [packages/util/src/lock.ts:3](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/lock.ts#L3)

Simple async mutex for serializing concurrent operations.

## Constructors

### Constructor

> **new Lock**(): `Lock`

#### Returns

`Lock`

## Methods

### acquire()

> **acquire**(): `Promise`\<`boolean`\>

Defined in: [packages/util/src/lock.ts:8](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/lock.ts#L8)

Wait until this lock is free, then reserve it until [Lock.release](#release).

#### Returns

`Promise`\<`boolean`\>

***

### release()

> **release**(): `void`

Defined in: [packages/util/src/lock.ts:23](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/lock.ts#L23)

Increases the number of permits by one. If there are other functions waiting, one of them will
continue to execute in a future iteration of the event loop.

#### Returns

`void`
