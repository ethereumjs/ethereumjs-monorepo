[**@ethereumjs/evm**](../README.md)

***

[@ethereumjs/evm](../README.md) / LogOrigin

# Type Alias: LogOrigin

> **LogOrigin** = `"opcode"` \| `"callTransfer"` \| `"createTransfer"` \| `"selfdestructTransfer"` \| `"selfdestructBurn"` \| `"finalizationBurn"`

Defined in: [types.ts:179](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/types.ts#L179)

Origin of a log emission for the `log` tracing event.

`selfdestructBurn` and `finalizationBurn` occur only when EIP-7708 is active and EIP-8246
is not. Amsterdam activates both, so a self-selfdestruct there keeps the balance and emits
neither burn.
