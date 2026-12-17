[**@ethereumjs/util**](../README.md)

***

[@ethereumjs/util](../README.md) / bigIntToUnpaddedBytes

# Function: bigIntToUnpaddedBytes()

> **bigIntToUnpaddedBytes**(`value`): `Uint8Array`

Defined in: [packages/util/src/bytes.ts:453](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/bytes.ts#L453)

Encode a non-negative bigint as minimal big-endian bytes (no leading zero bytes; `0n` → empty).

Matches RLP integer rules and pairs with [unpadBytes](unpadBytes.md).

## Parameters

### value

`bigint`

## Returns

`Uint8Array`
