[**@ethereumjs/util**](../README.md)

***

[@ethereumjs/util](../README.md) / bytesToUnprefixedHex

# ~~Variable: bytesToUnprefixedHex~~

> `const` **bytesToUnprefixedHex**: (`bytes`) => `string` = `bytesToUnprefixedHexNoble`

Defined in: [packages/util/src/bytes.ts:18](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/bytes.ts#L18)

Convert byte array to hex string.
Uses the built-in function when available and assumes it matches the tested
fallback semantics.

## Parameters

### bytes

`Uint8Array`

bytes to encode

## Returns

`string`

Lowercase hexadecimal string.

## Throws

On wrong argument types. TypeError

## Example

Convert bytes to lowercase hexadecimal.
```ts
bytesToHex(Uint8Array.from([0xca, 0xfe, 0x01, 0x23])); // 'cafe0123'
```

## Deprecated

Use [bytesToHex](../functions/bytesToHex.md) from `@ethereumjs/util` or the unprefixed variant from `@noble/hashes/utils`.
