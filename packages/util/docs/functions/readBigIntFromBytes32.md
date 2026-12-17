[**@ethereumjs/util**](../README.md)

***

[@ethereumjs/util](../README.md) / readBigIntFromBytes32

# Function: readBigIntFromBytes32()

> **readBigIntFromBytes32**(`buf`, `offset?`): `bigint`

Defined in: [packages/util/src/bytes.ts:551](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/bytes.ts#L551)

Read a 32-byte big-endian unsigned 256-bit word from a buffer.

## Parameters

### buf

`Uint8Array`

### offset?

`number` = `0`

Byte index into `buf` (default 0)

## Returns

`bigint`

## Throws

If `offset` is out of range for a full word
