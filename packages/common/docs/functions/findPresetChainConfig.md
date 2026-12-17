[**@ethereumjs/common**](../README.md)

***

[@ethereumjs/common](../README.md) / findPresetChainConfig

# Function: findPresetChainConfig()

> **findPresetChainConfig**(`chain`): [`ChainConfig`](../interfaces/ChainConfig.md) \| `undefined`

Defined in: [utils.ts:331](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/utils.ts#L331)

Strict case-insensitive lookup of a bundled preset ([PRESET\_CHAIN\_CONFIGS](../variables/PRESET_CHAIN_CONFIGS.md)) by name or chain ID.

Returns `undefined` for unknown names, empty strings, or unlisted chain IDs (no Mainnet fallback).

## Parameters

### chain

`string` \| `number`

## Returns

[`ChainConfig`](../interfaces/ChainConfig.md) \| `undefined`
