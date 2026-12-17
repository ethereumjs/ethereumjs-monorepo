[**@ethereumjs/tx**](../README.md)

***

[@ethereumjs/tx](../README.md) / TxAdmissionCtx

# Type Alias: TxAdmissionCtx

> **TxAdmissionCtx** = `object`

Defined in: [admission.ts:7](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/tx/src/admission.ts#L7)

## Properties

### balance

> **balance**: `bigint`

Defined in: [admission.ts:11](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/tx/src/admission.ts#L11)

***

### baseFee?

> `optional` **baseFee?**: `bigint`

Defined in: [admission.ts:13](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/tx/src/admission.ts#L13)

Optional block base fee; when provided, rejects transactions whose fee cap is below `baseFee`.

***

### blobBaseFee?

> `optional` **blobBaseFee?**: `bigint`

Defined in: [admission.ts:15](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/tx/src/admission.ts#L15)

Optional blob base fee; when provided, rejects blob transactions whose `maxFeePerBlobGas` is below it.

***

### blockGasLimit

> **blockGasLimit**: `bigint`

Defined in: [admission.ts:9](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/tx/src/admission.ts#L9)

***

### chainId

> **chainId**: `bigint`

Defined in: [admission.ts:8](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/tx/src/admission.ts#L8)

***

### nonce

> **nonce**: `bigint`

Defined in: [admission.ts:10](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/tx/src/admission.ts#L10)

***

### nonceWindow?

> `optional` **nonceWindow?**: `bigint`

Defined in: [admission.ts:21](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/tx/src/admission.ts#L21)

***

### rawByteLength?

> `optional` **rawByteLength?**: `number`

Defined in: [admission.ts:19](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/tx/src/admission.ts#L19)

Raw transaction size in bytes; defaults to `tx.serialize().length` (blob tx: without blobs).

***

### rawMaxBytes?

> `optional` **rawMaxBytes?**: `number`

Defined in: [admission.ts:20](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/tx/src/admission.ts#L20)

***

### requireReplayProtection?

> `optional` **requireReplayProtection?**: `boolean`

Defined in: [admission.ts:17](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/tx/src/admission.ts#L17)

Reject legacy transactions without EIP-155 replay protection (default: `false`).
