[**@ethereumjs/common**](../README.md)

***

[@ethereumjs/common](../README.md) / createCommonFromGethGenesis

# Function: createCommonFromGethGenesis()

> **createCommonFromGethGenesis**(`genesisJSON`, `__namedParameters`): [`Common`](../classes/Common.md)

Defined in: [constructors.ts:37](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/constructors.ts#L37)

Build a [Common](../classes/Common.md) from a Geth `genesis.json` export.

Parses fork schedule, consensus, and genesis header fields via [parseGethGenesis](parseGethGenesis.md).
See [GethConfigOpts](../interfaces/GethConfigOpts.md) for `chain`, `hardfork`, `genesisHash`, and other overrides.

## Parameters

### genesisJSON

[`GethGenesis`](../interfaces/GethGenesis.md)

### \_\_namedParameters

[`GethConfigOpts`](../interfaces/GethConfigOpts.md)

## Returns

[`Common`](../classes/Common.md)
