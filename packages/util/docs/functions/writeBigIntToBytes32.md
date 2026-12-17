[**@ethereumjs/util**](../README.md)

***

[@ethereumjs/util](../README.md) / writeBigIntToBytes32

# Function: writeBigIntToBytes32()

> **writeBigIntToBytes32**(`value`, `target`, `offset?`): `void`

Defined in: [packages/util/src/bytes.ts:573](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/bytes.ts#L573)

Write a 256-bit unsigned integer into a 32-byte big-endian word.

## Parameters

### value

`bigint`

### target

`Uint8Array`

### offset?

`number` = `0`

Byte index into `target` (default 0)

## Returns

`void`

## Throws

If `value` is negative or wider than 256 bits, or `offset` is out of range
