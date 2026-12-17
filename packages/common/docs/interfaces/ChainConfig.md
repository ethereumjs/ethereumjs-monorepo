[**@ethereumjs/common**](../README.md)

***

[@ethereumjs/common](../README.md) / ChainConfig

# Interface: ChainConfig

Defined in: [types.ts:40](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/types.ts#L40)

Full chain specification consumed by [Common](../classes/Common.md).

## Properties

### beaconLightClient?

> `optional` **beaconLightClient?**: [`BeaconLightClientConfig`](BeaconLightClientConfig.md)

Defined in: [types.ts:58](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/types.ts#L58)

Ethereum consensus light-client parameters (Beacon Chain), when supported

***

### bootstrapNodes

> **bootstrapNodes**: [`BootstrapNodeConfig`](BootstrapNodeConfig.md)[]

Defined in: [types.ts:49](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/types.ts#L49)

***

### chainId

> **chainId**: `string` \| `number`

Defined in: [types.ts:42](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/types.ts#L42)

***

### comment?

> `optional` **comment?**: `string`

Defined in: [types.ts:44](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/types.ts#L44)

***

### consensus

> **consensus**: `ConsensusConfig`

Defined in: [types.ts:55](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/types.ts#L55)

***

### customHardforks?

> `optional` **customHardforks?**: [`HardforksDict`](../type-aliases/HardforksDict.md)

Defined in: [types.ts:48](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/types.ts#L48)

***

### defaultHardfork?

> `optional` **defaultHardfork?**: `string`

Defined in: [types.ts:43](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/types.ts#L43)

***

### depositContractAddress?

> `optional` **depositContractAddress?**: `` `0x${string}` ``

Defined in: [types.ts:56](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/types.ts#L56)

***

### dnsNetworks?

> `optional` **dnsNetworks?**: `string`[]

Defined in: [types.ts:50](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/types.ts#L50)

***

### ethyBootstrapNodes?

> `optional` **ethyBootstrapNodes?**: [`BootstrapNodeConfig`](BootstrapNodeConfig.md)[]

Defined in: [types.ts:52](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/types.ts#L52)

Optional Ethy-specific bootnodes (Day-0 discovery; omitted on built-in chains).

***

### ethyDnsNetworks?

> `optional` **ethyDnsNetworks?**: `string`[]

Defined in: [types.ts:54](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/types.ts#L54)

Optional Ethy-specific EIP-1459 DNS tree URLs.

***

### genesis

> **genesis**: [`GenesisBlockConfig`](GenesisBlockConfig.md)

Defined in: [types.ts:46](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/types.ts#L46)

***

### hardforks

> **hardforks**: [`HardforkTransitionConfig`](HardforkTransitionConfig.md)[]

Defined in: [types.ts:47](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/types.ts#L47)

***

### name

> **name**: `string`

Defined in: [types.ts:41](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/types.ts#L41)

***

### url?

> `optional` **url?**: `string`

Defined in: [types.ts:45](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/types.ts#L45)
