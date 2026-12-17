[**@ethereumjs/tx**](../README.md)

***

[@ethereumjs/tx](../README.md) / validateTxAdmission

# Function: validateTxAdmission()

> **validateTxAdmission**(`tx`, `ctx`): [`TxAdmissionResult`](../type-aliases/TxAdmissionResult.md)

Defined in: [admission.ts:33](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/tx/src/admission.ts#L33)

Pure pool admission checks (size, signature, chain id, nonce window, gas, fees, balance).

Caller supplies account nonce and balance; this helper does not read state.
Legacy transactions without EIP-155 replay protection are accepted unless
`ctx.requireReplayProtection` is set (Geth rejects them over RPC by default).

## Parameters

### tx

[`TypedTransaction`](../type-aliases/TypedTransaction.md)

### ctx

[`TxAdmissionCtx`](../type-aliases/TxAdmissionCtx.md)

## Returns

[`TxAdmissionResult`](../type-aliases/TxAdmissionResult.md)
