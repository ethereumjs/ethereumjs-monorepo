[**@ethereumjs/util**](../README.md)

***

[@ethereumjs/util](../README.md) / utf8ToBytes

# Function: utf8ToBytes()

> **utf8ToBytes**(`str`): `Uint8Array`\<`ArrayBuffer`\>

Defined in: packages/util/node\_modules/@noble/hashes/utils.d.ts:369

Converts string to bytes using UTF8 encoding.
Built-in doesn't validate input to be string: we do the check.
Non-ASCII details are delegated to the platform `TextEncoder`.

## Parameters

### str

`string`

string to encode

## Returns

`Uint8Array`\<`ArrayBuffer`\>

UTF-8 encoded bytes.

## Throws

On wrong argument types. TypeError

## Example

Encode a string as UTF-8 bytes.
```ts
utf8ToBytes('abc'); // Uint8Array.from([97, 98, 99])
```
