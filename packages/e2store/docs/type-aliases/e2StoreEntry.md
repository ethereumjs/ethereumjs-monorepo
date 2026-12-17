[**@ethereumjs/e2store**](../README.md)

***

[@ethereumjs/e2store](../README.md) / e2StoreEntry

# Type Alias: e2StoreEntry

> **e2StoreEntry** = `object`

Defined in: [types.ts:6](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/e2store/src/types.ts#L6)

Parsed e2store entry header and payload bytes.

## Properties

### data

> **data**: `Uint8Array`

Defined in: [types.ts:10](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/e2store/src/types.ts#L10)

Entry payload (often Snappy-compressed).

***

### type

> **type**: `Uint8Array`

Defined in: [types.ts:8](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/e2store/src/types.ts#L8)

Two-byte type tag identifying the entry kind.
