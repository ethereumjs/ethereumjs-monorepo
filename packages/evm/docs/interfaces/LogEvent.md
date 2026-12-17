[**@ethereumjs/evm**](../README.md)

***

[@ethereumjs/evm](../README.md) / LogEvent

# Interface: LogEvent

Defined in: [types.ts:193](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/types.ts#L193)

Payload for the EVM `log` tracing event.

The `log` tuple uses the on-chain emitter address (for EIP-7708 synthetic logs this is the
system address). `address` is the executing call-frame address for attribution.

## Properties

### address

> **address**: [`Address`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/docs/classes/Address.md)

Defined in: [types.ts:199](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/types.ts#L199)

Executing frame address (contract context), not necessarily `log[0]`.

***

### depth

> **depth**: `number`

Defined in: [types.ts:197](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/types.ts#L197)

Call-frame depth (`-1` for post-tx finalization burns).

***

### log

> **log**: [`Log`](../type-aliases/Log.md)

Defined in: [types.ts:194](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/types.ts#L194)

***

### origin

> **origin**: [`LogOrigin`](../type-aliases/LogOrigin.md)

Defined in: [types.ts:195](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/types.ts#L195)
