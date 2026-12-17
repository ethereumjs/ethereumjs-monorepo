[**@ethereumjs/common**](../README.md)

***

[@ethereumjs/common](../README.md) / parseGethGenesis

# Function: parseGethGenesis()

> **parseGethGenesis**(`gethGenesis`, `name?`): `object`

Defined in: [utils.ts:291](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/utils.ts#L291)

Validate and convert Geth genesis JSON into a partial [ChainConfig](../interfaces/ChainConfig.md)-compatible object.

## Parameters

### gethGenesis

[`GethGenesis`](../interfaces/GethGenesis.md)

### name?

`string`

When set, overrides [GethGenesis.name](../interfaces/GethGenesis.md#name) on the parsed config.

## Returns

`object`

### bootstrapNodes

> **bootstrapNodes**: `never`[] = `[]`

### chainId

> **chainId**: `number`

### consensus

> **consensus**: \{ `algorithm`: `string`; `clique`: \{ `epoch`: `number` \| `undefined`; `period`: `number` \| `undefined`; \}; `ethash?`: `undefined`; `type`: `string`; \} \| \{ `algorithm`: `string`; `clique?`: `undefined`; `ethash`: \{ \}; `type`: `string`; \}

### customHardforks

> **customHardforks**: [`HardforksDict`](../type-aliases/HardforksDict.md) \| `undefined`

### depositContractAddress

> **depositContractAddress**: `string` \| `undefined`

### genesis

> **genesis**: `object`

#### genesis.baseFeePerGas

> **baseFeePerGas**: `number` \| `` `0x${string}` `` \| `null` \| `undefined`

#### genesis.blobGasUsed?

> `optional` **blobGasUsed?**: `` `0x${string}` ``

#### genesis.blockAccessListHash?

> `optional` **blockAccessListHash?**: `` `0x${string}` ``

#### genesis.coinbase

> **coinbase**: `` `0x${string}` `` \| `undefined`

#### genesis.difficulty

> **difficulty**: `` `0x${string}` `` \| `undefined`

#### genesis.excessBlobGas

> **excessBlobGas**: `string` \| `undefined`

#### genesis.extraData

> **extraData**: `` `0x${string}` ``

#### genesis.gasLimit

> **gasLimit**: `` `0x${string}` ``

#### genesis.mixHash

> **mixHash**: `` `0x${string}` `` \| `undefined`

#### genesis.nonce

> **nonce**: `` `0x${string}` ``

#### genesis.parentBeaconBlockRoot?

> `optional` **parentBeaconBlockRoot?**: `` `0x${string}` ``

#### genesis.requestsHash

> **requestsHash**: `string` \| `undefined`

#### genesis.slotNumber?

> `optional` **slotNumber?**: `` `0x${string}` ``

#### genesis.timestamp

> **timestamp**: `` `0x${string}` ``

### hardfork

> **hardfork**: `string` \| `undefined`

### hardforks

> **hardforks**: `ConfigHardfork`[]

### name

> **name**: `string` \| `undefined`

## Throws

When required fields are missing or fork/blob schedule data is inconsistent.
