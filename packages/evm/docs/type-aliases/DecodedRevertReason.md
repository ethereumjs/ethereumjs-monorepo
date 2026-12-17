[**@ethereumjs/evm**](../README.md)

***

[@ethereumjs/evm](../README.md) / DecodedRevertReason

# Type Alias: DecodedRevertReason

> **DecodedRevertReason** = \{ `kind`: `"Empty"`; \} \| \{ `kind`: `"Error"`; `message`: `string`; \} \| \{ `code`: `bigint`; `kind`: `"Panic"`; `label?`: `string`; \} \| \{ `data`: `Uint8Array`; `kind`: `"Custom"`; `selector`: `PrefixedHexString`; \}

Defined in: [revert.ts:22](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/revert.ts#L22)

Structured result from decoding EVM revert data.
