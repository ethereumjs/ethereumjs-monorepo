[**@ethereumjs/vm**](../README.md)

***

[@ethereumjs/vm](../README.md) / estimateGas

# Function: estimateGas()

> **estimateGas**(`vm`, `opts`): `Promise`\<`bigint`\>

Defined in: [vm/src/estimateGas.ts:72](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/vm/src/estimateGas.ts#L72)

Estimate the lowest transaction gas limit that executes successfully.

Every binary-search probe is reverted, leaving VM state unchanged. Transaction
intrinsic and calldata-floor gas are used as the lower bound. Success is assumed to be
monotonic in the gas limit, so the result can exceed the gas a successful run reports as
used (refunds, the EIP-150 63/64 call rule).

## Parameters

### vm

[`VM`](../classes/VM.md)

### opts

[`EstimateGasOpts`](../type-aliases/EstimateGasOpts.md)

## Returns

`Promise`\<`bigint`\>

## Throws

An [EstimateGasExecutionError](../type-aliases/EstimateGasExecutionError.md) carrying `returnValue` when the transaction
fails at `gasCap`, or the `runTx` validation error (nonce, balance, ...) at `gasCap`.
