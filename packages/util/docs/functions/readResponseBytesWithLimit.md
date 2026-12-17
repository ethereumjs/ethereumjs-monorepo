[**@ethereumjs/util**](../README.md)

***

[@ethereumjs/util](../README.md) / readResponseBytesWithLimit

# Function: readResponseBytesWithLimit()

> **readResponseBytesWithLimit**(`res`, `maxBytes`): `Promise`\<`Uint8Array`\<`ArrayBufferLike`\>\>

Defined in: [packages/util/src/httpBody.ts:6](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/httpBody.ts#L6)

Read a `fetch` response body with a hard byte ceiling, canceling the stream on overflow.

## Parameters

### res

`Response`

### maxBytes

`number`

## Returns

`Promise`\<`Uint8Array`\<`ArrayBufferLike`\>\>
