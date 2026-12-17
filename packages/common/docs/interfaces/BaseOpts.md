[**@ethereumjs/common**](../README.md)

***

[@ethereumjs/common](../README.md) / BaseOpts

# Interface: BaseOpts

Defined in: [types.ts:149](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/types.ts#L149)

Shared [Common](../classes/Common.md) constructor options (hardfork, EIPs, params, crypto overrides).

## Extended by

- [`CommonOpts`](CommonOpts.md)
- [`GethConfigOpts`](GethConfigOpts.md)

## Properties

### customCrypto?

> `optional` **customCrypto?**: [`CustomCrypto`](CustomCrypto.md)

Defined in: [types.ts:194](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/types.ts#L194)

This option can be used to replace the most common crypto primitives
(keccak256 hashing e.g.) within the EthereumJS ecosystem libraries
with alternative implementations (e.g. more performant WASM libraries).

Note: please be aware that this is adding new dependencies for your
system setup to be used for sensitive/core parts of the functionality
and a choice on the libraries to add should be handled with care
and be made with eventual security implications considered.

***

### eips?

> `optional` **eips?**: `number`[]

Defined in: [types.ts:165](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/types.ts#L165)

Selected EIPs which can be activated, please use an array for instantiation
(e.g. `eips: [ 2537, ]`)

Currently supported:

- [EIP-2537](https://eips.ethereum.org/EIPS/eip-2537) - BLS12-381 precompiles

***

### hardfork?

> `optional` **hardfork?**: `string`

Defined in: [types.ts:156](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/types.ts#L156)

Active hardfork name or [Hardfork](../variables/Hardfork.md) enum member.

Default: the chain's [ChainConfig.defaultHardfork](ChainConfig.md#defaulthardfork), or [Hardfork.Prague](../variables/Hardfork.md#prague)
when that field is unset (see [Common.DEFAULT\_HARDFORK](../classes/Common.md#default_hardfork)).

***

### params?

> `optional` **params?**: [`ParamsDict`](../type-aliases/ParamsDict.md)

Defined in: [types.ts:183](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/types.ts#L183)

Optionally pass in an EIP params dictionary, see one of the
EthereumJS library `params.ts` files for an example (e.g. tx, evm).
By default parameters are set by the respective library, so this
is only relevant if you want to use EthereumJS libraries with a
custom parameter set.

Example Format:

```ts
{
  1559: {
    initialBaseFee: 1000000000,
  }
}
```
