[**@ethereumjs/util**](../README.md)

***

[@ethereumjs/util](../README.md) / PrioritizedTaskExecutor

# Class: PrioritizedTaskExecutor

Defined in: [packages/util/src/tasks.ts:7](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/tasks.ts#L7)

Run async tasks with priority ordering and concurrency limits.

## Constructors

### Constructor

> **new PrioritizedTaskExecutor**(`maxPoolSize`): `PrioritizedTaskExecutor`

Defined in: [packages/util/src/tasks.ts:16](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/tasks.ts#L16)

#### Parameters

##### maxPoolSize

`number`

Maximum concurrent tasks; additional work waits in a priority queue.

#### Returns

`PrioritizedTaskExecutor`

## Methods

### executeOrQueue()

> **executeOrQueue**(`priority`, `fn`): `void`

Defined in: [packages/util/src/tasks.ts:27](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/tasks.ts#L27)

Run `fn` immediately when pool capacity allows; otherwise enqueue by `priority`.

`fn` receives a callback that must run when the async work finishes to free a pool slot.

#### Parameters

##### priority

`number`

##### fn

`Function`

#### Returns

`void`

***

### finished()

> **finished**(): `boolean`

Defined in: [packages/util/src/tasks.ts:44](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/tasks.ts#L44)

True when no tasks are currently executing (queue may still hold pending work).

#### Returns

`boolean`
