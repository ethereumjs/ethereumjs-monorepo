[**@ethereumjs/e2store**](../README.md)

***

[@ethereumjs/e2store](../README.md) / readBeaconBlock

# Function: readBeaconBlock()

> **readBeaconBlock**(`eraData`, `offset`): `Promise`\<`Uint8Array`\<`ArrayBufferLike`\>\>

Defined in: [era/era.ts:81](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/e2store/src/era/era.ts#L81)

Reads and decompresses one raw SSZ-encoded signed beacon block from an era file by slot offset index.

## Parameters

### eraData

`Uint8Array`

### offset

`number`

Index into the block slot index (not the consensus slot number).

## Returns

`Promise`\<`Uint8Array`\<`ArrayBufferLike`\>\>

## Throws

If the block entry is missing or not CompressedSignedBeaconBlockType.
