[**@ethereumjs/e2store**](../README.md)

***

[@ethereumjs/e2store](../README.md) / createBlockIndex

# Function: createBlockIndex()

> **createBlockIndex**(`blockTuples`, `startingNumber`, `otherEntriesLength?`): `Promise`\<`Uint8Array`\<`ArrayBuffer`\>\>

Defined in: [blockIndex.ts:48](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/e2store/src/blockIndex.ts#L48)

Build the block-index entry for block tuples that follow a version entry.

## Parameters

### blockTuples

`Uint8Array`\<`ArrayBufferLike`\>[]

### startingNumber

`bigint`

### otherEntriesLength?

`number` = `0`

Byte length of the entries between the last block tuple and the
block index, such as the accumulator root of an era1 file

## Returns

`Promise`\<`Uint8Array`\<`ArrayBuffer`\>\>
