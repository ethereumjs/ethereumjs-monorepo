[**@ethereumjs/e2store**](../README.md)

***

[@ethereumjs/e2store](../README.md) / readBlocksFromEra

# Function: readBlocksFromEra()

> **readBlocksFromEra**(`eraFile`): `AsyncGenerator`\<`Uint8Array`\<`ArrayBufferLike`\>\>

Defined in: [era/era.ts:102](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/e2store/src/era/era.ts#L102)

Async generator over raw decompressed SSZ signed beacon blocks in an era file.

Skips slots whose offset is zero (empty slot placeholders).

## Parameters

### eraFile

`Uint8Array`

## Returns

`AsyncGenerator`\<`Uint8Array`\<`ArrayBufferLike`\>\>
