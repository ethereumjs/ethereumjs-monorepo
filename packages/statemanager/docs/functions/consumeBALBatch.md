[**@ethereumjs/statemanager**](../README.md)

***

[@ethereumjs/statemanager](../README.md) / consumeBALBatch

# Function: consumeBALBatch()

> **consumeBALBatch**(`stateManager`, `accessLists`, `optsOrExpectedStateRoot?`): `Promise`\<`void`\>

Defined in: [packages/statemanager/src/consumeBAL.ts:119](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/consumeBAL.ts#L119)

Apply multiple consecutive block access lists in one state pass via [mergeBALs](mergeBALs.md).

## Parameters

### stateManager

[`StateManagerInterface`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/docs/interfaces/StateManagerInterface.md)

### accessLists

`BALInput`[]

### optsOrExpectedStateRoot?

`Uint8Array`\<`ArrayBufferLike`\> \| [`ConsumeBALOptions`](../type-aliases/ConsumeBALOptions.md)

## Returns

`Promise`\<`void`\>
