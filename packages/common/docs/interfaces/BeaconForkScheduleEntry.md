[**@ethereumjs/common**](../README.md)

***

[@ethereumjs/common](../README.md) / BeaconForkScheduleEntry

# Interface: BeaconForkScheduleEntry

Defined in: [types.ts:62](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/types.ts#L62)

Consensus fork row for Beacon light-client domain and proof layout

## Properties

### epoch

> **epoch**: `number`

Defined in: [types.ts:66](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/types.ts#L66)

Activation epoch on the Beacon Chain

***

### name

> **name**: `string`

Defined in: [types.ts:64](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/types.ts#L64)

Consensus fork name (`phase0`, `altair`, `bellatrix`, `capella`, `deneb`, `electra`, `osaka`, …)

***

### version

> **version**: `` `0x${string}` ``

Defined in: [types.ts:68](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/types.ts#L68)

4-byte fork version hex (e.g. `0x90000070`)
