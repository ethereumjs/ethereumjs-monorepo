[**@ethereumjs/evm**](../README.md)

***

[@ethereumjs/evm](../README.md) / AddPrecompile

# Type Alias: AddPrecompile

> **AddPrecompile** = `object`

Defined in: [precompiles/index.ts:267](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/precompiles/index.ts#L267)

Specifies a precompile to add to (or override in) the EVM.
The address can be an `Address` instance or a `0x`-prefixed hex string.

## Properties

### address

> **address**: [`Address`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/docs/classes/Address.md) \| `PrefixedHexString`

Defined in: [precompiles/index.ts:268](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/precompiles/index.ts#L268)

***

### function

> **function**: [`PrecompileFunc`](../interfaces/PrecompileFunc.md)

Defined in: [precompiles/index.ts:269](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/precompiles/index.ts#L269)
