[**@ethereumjs/util**](../README.md)

***

[@ethereumjs/util](../README.md) / toCompactSig

# Function: toCompactSig()

> **toCompactSig**(`v`, `r`, `s`, `chainId?`): `string`

Defined in: [packages/util/src/signature.ts:97](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/signature.ts#L97)

Pack `(r, s, v)` into the 64-byte EIP-2098 compact signature (parity in the high bit of `s`).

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
