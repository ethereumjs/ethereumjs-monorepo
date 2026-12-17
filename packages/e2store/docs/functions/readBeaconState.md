[**@ethereumjs/e2store**](../README.md)

***

[@ethereumjs/e2store](../README.md) / readBeaconState

# Function: readBeaconState()

> **readBeaconState**(`eraData`): `Promise`\<`Uint8Array`\<`ArrayBufferLike`\>\>

Defined in: [era/era.ts:63](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/e2store/src/era/era.ts#L63)

Reads and decompresses the raw SSZ-encoded beacon state bytes from an era file.

Returns fork-agnostic SSZ bytes so callers can pass them to any consensus-layer SSZ decoder.

## Parameters

### eraData

`Uint8Array`

## Returns

`Promise`\<`Uint8Array`\<`ArrayBufferLike`\>\>

## Throws

If the state entry is missing or not CompressedBeaconState.
