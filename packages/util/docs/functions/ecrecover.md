[**@ethereumjs/util**](../README.md)

***

[@ethereumjs/util](../README.md) / ecrecover

# Function: ecrecover()

> **ecrecover**(`msgHash`, `v`, `r`, `s`, `chainId?`): `Uint8Array`

Defined in: [packages/util/src/signature.ts:53](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/signature.ts#L53)

Recover the uncompressed secp256k1 public key (64-byte x‖y) for a signed message hash.

Pass `chainId` when `v` is EIP-155-encoded.

## Parameters

### msgHash

`Uint8Array`

### v

`bigint`

### r

`Uint8Array`

### s

`Uint8Array`

### chainId?

`bigint`

## Returns

`Uint8Array`

## Throws

If `v` does not yield recovery id `0` or `1` after [calculateSigRecovery](calculateSigRecovery.md)
