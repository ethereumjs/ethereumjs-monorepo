[**@ethereumjs/common**](../README.md)

***

[@ethereumjs/common](../README.md) / BeaconLightClientConfig

# Interface: BeaconLightClientConfig

Defined in: [types.ts:72](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/types.ts#L72)

Beacon Chain metadata for Altair+ light-client verification

## Properties

### defaultCheckpointRoot?

> `optional` **defaultCheckpointRoot?**: `` `0x${string}` ``

Defined in: [types.ts:88](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/types.ts#L88)

Optional weak-subjectivity checkpoint block root hex

***

### defaultEndpoints

> **defaultEndpoints**: `string`[]

Defined in: [types.ts:86](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/types.ts#L86)

Default untrusted Beacon REST endpoints (multi-provider fallback in WP-05b)

***

### epochsPerSyncCommitteePeriod

> **epochsPerSyncCommitteePeriod**: `number`

Defined in: [types.ts:82](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/types.ts#L82)

Epochs per sync committee period (256)

***

### forks

> **forks**: [`BeaconForkScheduleEntry`](BeaconForkScheduleEntry.md)[]

Defined in: [types.ts:84](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/types.ts#L84)

Consensus fork version schedule for `forkVersionAtEpoch` / sync committee domain

***

### genesisTime

> **genesisTime**: `number`

Defined in: [types.ts:74](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/types.ts#L74)

Genesis time (unix seconds) of the Beacon Chain

***

### genesisValidatorsRoot

> **genesisValidatorsRoot**: `` `0x${string}` ``

Defined in: [types.ts:76](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/types.ts#L76)

32-byte `genesis_validators_root` hex

***

### secondsPerSlot

> **secondsPerSlot**: `number`

Defined in: [types.ts:78](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/types.ts#L78)

Seconds per slot (12 on Mainnet and standard testnets)

***

### slotsPerEpoch

> **slotsPerEpoch**: `number`

Defined in: [types.ts:80](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/types.ts#L80)

Slots per epoch (32)
