[**@ethereumjs/common**](../README.md)

***

[@ethereumjs/common](../README.md) / CommonOpts

# Interface: CommonOpts

Defined in: [types.ts:200](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/types.ts#L200)

Options for instantiating a [Common](../classes/Common.md) instance.

## Extends

- [`BaseOpts`](BaseOpts.md)

## Properties

### chain

> **chain**: [`ChainConfig`](ChainConfig.md)

Defined in: [types.ts:206](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/types.ts#L206)

Chain metadata: genesis header, hardfork schedule, consensus, and bootstrap nodes.
Use bundled presets from `chains.ts` (e.g. [Mainnet](../variables/Mainnet.md)) or a custom object from
[createCustomCommon](../functions/createCustomCommon.md) / [parseGethGenesis](../functions/parseGethGenesis.md).

***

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

#### Inherited from

[`BaseOpts`](BaseOpts.md).[`customCrypto`](BaseOpts.md#customcrypto)

***

### eips?

> `optional` **eips?**: `number`[]

Defined in: [types.ts:165](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/types.ts#L165)

Selected EIPs which can be activated, please use an array for instantiation
(e.g. `eips: [ 2537, ]`)

Currently supported:

- [EIP-2537](https://eips.ethereum.org/EIPS/eip-2537) - BLS12-381 precompiles

#### Inherited from

[`BaseOpts`](BaseOpts.md).[`eips`](BaseOpts.md#eips)

***

### hardfork?

> `optional` **hardfork?**: `string`

Defined in: [types.ts:156](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/types.ts#L156)

Active hardfork name or [Hardfork](../variables/Hardfork.md) enum member.

Default: the chain's [ChainConfig.defaultHardfork](ChainConfig.md#defaulthardfork), or [Hardfork.Prague](../variables/Hardfork.md#prague)
when that field is unset (see [Common.DEFAULT\_HARDFORK](../classes/Common.md#default_hardfork)).

#### Inherited from

[`BaseOpts`](BaseOpts.md).[`hardfork`](BaseOpts.md#hardfork)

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

#### Inherited from

[`BaseOpts`](BaseOpts.md).[`params`](BaseOpts.md#params)
