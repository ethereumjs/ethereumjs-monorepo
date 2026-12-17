[**@ethereumjs/util**](../README.md)

***

[@ethereumjs/util](../README.md) / bigIntToBytes

# Function: bigIntToBytes()

> **bigIntToBytes**(`num`, `littleEndian?`): `Uint8Array`

Defined in: [packages/util/src/bytes.ts:199](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/bytes.ts#L199)

Convert a non-negative bigint to minimal big-endian bytes (optionally little-endian).

## Parameters

### num

`bigint`

### littleEndian?

`boolean` = `false`

When true, reverse the output byte order

## Returns

`Uint8Array`

## Throws

If `num` is negative
