[**@ethereumjs/util**](../README.md)

***

[@ethereumjs/util](../README.md) / isValidSignature

# Function: isValidSignature()

> **isValidSignature**(`v`, `r`, `s`, `homesteadOrLater?`, `chainId?`): `boolean`

Defined in: [packages/util/src/signature.ts:166](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/signature.ts#L166)

Return whether `(v, r, s)` satisfies Ethereum ECDSA constraints.

When `homesteadOrLater` is true, rejects high-`s` malleable signatures per Homestead rules.
Pass `chainId` when `v` is EIP-155-encoded.

## Parameters

### v

`bigint`

### r

`Uint8Array`

### s

`Uint8Array`

### homesteadOrLater?

`boolean` = `true`

### chainId?

`bigint`

## Returns

`boolean`
