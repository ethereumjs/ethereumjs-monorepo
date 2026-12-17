[**@ethereumjs/util**](../README.md)

***

[@ethereumjs/util](../README.md) / toRPCSig

# Function: toRPCSig()

> **toRPCSig**(`v`, `r`, `s`, `chainId?`): `string`

Defined in: [packages/util/src/signature.ts:76](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/signature.ts#L76)

Pack `(r, s, v)` into the 65-byte `eth_sign` / Bitcoin-style hex signature string.

## Parameters

### v

`bigint`

### r

`Uint8Array`

### s

`Uint8Array`

### chainId?

`bigint`

## Returns

`string`

## Throws

If `v` does not yield recovery id `0` or `1` after [calculateSigRecovery](calculateSigRecovery.md)
