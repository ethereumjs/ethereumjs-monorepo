[**@ethereumjs/vm**](../README.md)

***

[@ethereumjs/vm](../README.md) / runTx

# Function: runTx()

> **runTx**(`vm`, `opts`): `Promise`\<[`RunTxResult`](../interfaces/RunTxResult.md)\>

Defined in: [vm/src/runTx/inner.ts:495](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/vm/src/runTx/inner.ts#L495)

Execute one signed transaction: intrinsic gas, EIP-7702 prep, nested @ethereumjs/evm!EVM.runCall, receipt.

Options live on [RunTxOpts](../interfaces/RunTxOpts.md). Emits `beforeTx` / `afterTx` on the VM. With EIP-8037 active,
[RunTxResult.txStateGas](../interfaces/RunTxResult.md#txstategas) and `txRegularGas` separate the two gas dimensions; use
[estimateTxGasDimensions](estimateTxGasDimensions.md) for wallet-side limits without full execution.

## Parameters

### vm

[`VM`](../classes/VM.md)

### opts

[`RunTxOpts`](../interfaces/RunTxOpts.md)

## Returns

`Promise`\<[`RunTxResult`](../interfaces/RunTxResult.md)\>

## Throws

If balance, nonce, or hardfork validation fails, or execution reverts

## Example

```ts
const { receipt, totalGasSpent } = await runTx(vm, { tx: signed })
```
