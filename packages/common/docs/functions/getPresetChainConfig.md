[**@ethereumjs/common**](../README.md)

***

[@ethereumjs/common](../README.md) / getPresetChainConfig

# Function: getPresetChainConfig()

> **getPresetChainConfig**(`chain`): [`ChainConfig`](../interfaces/ChainConfig.md)

Defined in: [utils.ts:352](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/utils.ts#L352)

Resolve a bundled preset [ChainConfig](../interfaces/ChainConfig.md) by network name or chain ID, defaulting to [Mainnet](../variables/Mainnet.md).

Prefer [findPresetChainConfig](findPresetChainConfig.md) when an unknown id should not silently map to mainnet.

## Parameters

### chain

`string` \| `number`

## Returns

[`ChainConfig`](../interfaces/ChainConfig.md)
