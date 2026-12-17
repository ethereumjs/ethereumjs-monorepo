[**@ethereumjs/vm**](../README.md)

***

[@ethereumjs/vm](../README.md) / RunTxResult

# Interface: RunTxResult

Defined in: [vm/src/types.ts:486](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/vm/src/types.ts#L486)

Execution result of a transaction

## Extends

- `EVMResult`

## Extended by

- [`AfterTxEvent`](AfterTxEvent.md)

## Properties

### accessList?

> `optional` **accessList?**: `AccessList`

Defined in: [vm/src/types.ts:537](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/vm/src/types.ts#L537)

EIP-2930 access list generated for the tx (see `reportAccessList` option)

***

### amountSpent

> **amountSpent**: `bigint`

Defined in: [vm/src/types.ts:495](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/vm/src/types.ts#L495)

The amount of ether used by this transaction

***

### blobGasUsed?

> `optional` **blobGasUsed?**: `bigint`

Defined in: [vm/src/types.ts:552](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/vm/src/types.ts#L552)

This is the blob gas units times the fee per blob gas for 4844 transactions

***

### blockGasSpent

> **blockGasSpent**: `bigint`

Defined in: [vm/src/types.ts:513](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/vm/src/types.ts#L513)

The amount of gas accounted for at block level.
Under EIP-7778 (Amsterdam) this excludes tx-level refund subtraction from header `gasUsed`.

***

### bloom

> **bloom**: [`Bloom`](../classes/Bloom.md)

Defined in: [vm/src/types.ts:490](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/vm/src/types.ts#L490)

Bloom filter resulted from transaction

***

### createdAddress?

> `optional` **createdAddress?**: [`Address`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/docs/classes/Address.md)

Defined in: [evm/src/types.ts:518](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/types.ts#L518)

Address of created account during transaction, if any

#### Inherited from

`EVMResult.createdAddress`

***

### execResult

> **execResult**: `ExecResult`

Defined in: [evm/src/types.ts:522](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/types.ts#L522)

Contains the results from running the code, if any, as described in [@ethereumjs/evm!EVM.runCode](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/docs/classes/EVM.md#runCode).

#### Inherited from

`EVMResult.execResult`

***

### gasRefund

> **gasRefund**: `bigint`

Defined in: [vm/src/types.ts:532](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/vm/src/types.ts#L532)

The amount of gas as that was refunded during the transaction (i.e. `gasUsed = totalGasConsumed - gasRefund`)

***

### minerValue

> **minerValue**: `bigint`

Defined in: [vm/src/types.ts:547](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/vm/src/types.ts#L547)

The value that accrues to the miner by this transaction

***

### preimages?

> `optional` **preimages?**: `Map`\<`` `0x${string}` ``, `Uint8Array`\<`ArrayBufferLike`\>\>

Defined in: [vm/src/types.ts:542](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/vm/src/types.ts#L542)

Preimages mapping of the touched accounts from the tx (see `reportPreimages` option)

***

### receipt

> **receipt**: [`TxReceipt`](../type-aliases/TxReceipt.md)

Defined in: [vm/src/types.ts:500](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/vm/src/types.ts#L500)

The tx receipt

***

### totalGasSpent

> **totalGasSpent**: `bigint`

Defined in: [vm/src/types.ts:507](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/vm/src/types.ts#L507)

The amount of gas used in this transaction, which is paid for
This contains the gas units that have been used on execution, plus the upfront cost,
which consists of calldata cost, intrinsic cost and optionally the access list costs

***

### txRegularGas?

> `optional` **txRegularGas?**: `bigint`

Defined in: [vm/src/types.ts:527](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/vm/src/types.ts#L527)

EIP-8037 per-tx regular-gas total (`intrinsic_regular_gas + execution_regular_gas_used`,
with the EIP-7623 calldata floor applied via `max(tx_regular_gas, calldata_floor_gas_cost)`
at the block level). Undefined when EIP-8037 is inactive.

***

### txStateGas?

> `optional` **txStateGas?**: `bigint`

Defined in: [vm/src/types.ts:520](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/vm/src/types.ts#L520)

EIP-8037 per-tx state-gas total (`intrinsic_state_gas + execution_state_gas_used`).
Undefined when EIP-8037 is inactive. Used by `runBlock` to track the block-level
state-gas dimension and compute `gas_used = max(block_regular_gas_used, block_state_gas_used)`.
