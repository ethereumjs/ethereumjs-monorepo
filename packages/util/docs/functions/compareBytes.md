[**@ethereumjs/util**](../README.md)

***

[@ethereumjs/util](../README.md) / compareBytes

# Function: compareBytes()

> **compareBytes**(`value1`, `value2`): `number`

Defined in: [packages/util/src/bytes.ts:483](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/bytes.ts#L483)

Lexicographic byte-wise compare (like `Array.sort` comparators).

Shorter arrays sort before longer prefixes when one is a prefix of the other.

## Parameters

### value1

`Uint8Array`

### value2

`Uint8Array`

## Returns

`number`
