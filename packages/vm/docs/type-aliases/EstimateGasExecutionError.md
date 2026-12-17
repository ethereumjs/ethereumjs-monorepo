[**@ethereumjs/vm**](../README.md)

***

[@ethereumjs/vm](../README.md) / EstimateGasExecutionError

# Type Alias: EstimateGasExecutionError

> **EstimateGasExecutionError** = `Error` & `object`

Defined in: [vm/src/estimateGas.ts:14](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/vm/src/estimateGas.ts#L14)

Error thrown by [estimateGas](../functions/estimateGas.md) when the transaction fails even at `gasCap`.

## Type Declaration

### exceptionError?

> `optional` **exceptionError?**: `EVMError`

### returnValue?

> `optional` **returnValue?**: `Uint8Array`
