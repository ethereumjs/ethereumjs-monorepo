[**@ethereumjs/vm**](../README.md)

***

[@ethereumjs/vm](../README.md) / EstimateGasOpts

# Type Alias: EstimateGasOpts

> **EstimateGasOpts** = `Omit`\<[`RunTxOpts`](../interfaces/RunTxOpts.md), `"tx"` \| `"reportAccessList"`\> & `object`

Defined in: [vm/src/estimateGas.ts:20](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/vm/src/estimateGas.ts#L20)

Options for [estimateGas](../functions/estimateGas.md).

## Type Declaration

### gasCap?

> `optional` **gasCap?**: `bigint`

Highest gas limit to probe; defaults to the transaction gas limit.

### sender?

> `optional` **sender?**: [`Address`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/docs/classes/Address.md)

Sender to simulate from. Required for unsigned transactions (the usual
`eth_estimateGas` input); defaults to the recovered signer otherwise.

### tx

> **tx**: `TypedTransaction`
