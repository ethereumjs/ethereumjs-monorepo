[**@ethereumjs/common**](../README.md)

***

[@ethereumjs/common](../README.md) / Common

# Class: Common

Defined in: [common.ts:46](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/common.ts#L46)

Common class to access chain and hardfork parameters and to provide
a unified and shared view on the network and hardfork state.

Use [createCustomCommon](../functions/createCustomCommon.md) for simple custom-chain setups and
[createCommonFromGethGenesis](../functions/createCommonFromGethGenesis.md) to build a `Common` instance from a Geth genesis file.
For full control over chain parameters, pass a [ChainConfig](../interfaces/ChainConfig.md) to the constructor below.

## Constructors

### Constructor

> **new Common**(`opts`): `Common`

Defined in: [common.ts:73](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/common.ts#L73)

Create a `Common` instance for a chain configuration and optional hardfork/EIP overrides.

#### Parameters

##### opts

[`CommonOpts`](../interfaces/CommonOpts.md)

#### Returns

`Common`

## Properties

### customCrypto

> `readonly` **customCrypto**: [`CustomCrypto`](../interfaces/CustomCrypto.md)

Defined in: [common.ts:56](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/common.ts#L56)

Optional crypto overrides from [BaseOpts.customCrypto](../interfaces/BaseOpts.md#customcrypto).

***

### DEFAULT\_HARDFORK

> `readonly` **DEFAULT\_HARDFORK**: `string`

Defined in: [common.ts:48](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/common.ts#L48)

Default hardfork from chain config (falls back to [Hardfork.Prague](../variables/Hardfork.md#prague)).

***

### events

> **events**: `EventEmitter`\<[`CommonEvent`](../interfaces/CommonEvent.md)\>

Defined in: [common.ts:70](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/common.ts#L70)

Emits `hardforkChanged` when the active hardfork updates.

## Accessors

### configVersion

#### Get Signature

> **get** **configVersion**(): `number`

Defined in: [common.ts:160](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/common.ts#L160)

Monotonic counter incremented whenever the active hardfork, activated EIPs,
or parameter table changes on this Common instance.

Consumers that cache derived per-fork views (such as opcode tables or gas
schedules) can compare this counter instead of wrapping mutator methods.

##### Returns

`number`

## Methods

### activeOnBlock()

> **activeOnBlock**(`blockNumber`): `boolean`

Defined in: [common.ts:595](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/common.ts#L595)

Alias to hardforkIsActiveOnBlock when hardfork is set

#### Parameters

##### blockNumber

`BigIntLike`

#### Returns

`boolean`

True if HF is active on block number

***

### beaconLightClient()

> **beaconLightClient**(): [`BeaconLightClientConfig`](../interfaces/BeaconLightClientConfig.md) \| `undefined`

Defined in: [common.ts:1013](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/common.ts#L1013)

Beacon Chain light-client parameters for this network, when configured.

#### Returns

[`BeaconLightClientConfig`](../interfaces/BeaconLightClientConfig.md) \| `undefined`

***

### bootstrapNodes()

> **bootstrapNodes**(): [`BootstrapNodeConfig`](../interfaces/BootstrapNodeConfig.md)[]

Defined in: [common.ts:880](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/common.ts#L880)

Returns bootstrap nodes for the current chain.

#### Returns

[`BootstrapNodeConfig`](../interfaces/BootstrapNodeConfig.md)[]

Array of bootstrap node configs

***

### chainId()

> **chainId**(): `bigint`

Defined in: [common.ts:917](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/common.ts#L917)

Returns the Id of current chain

#### Returns

`bigint`

chain Id

***

### chainName()

> **chainName**(): `string`

Defined in: [common.ts:925](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/common.ts#L925)

Returns the name of current chain

#### Returns

`string`

chain name (lower case)

***

### consensusAlgorithm()

> **consensusAlgorithm**(): `string`

Defined in: [common.ts:966](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/common.ts#L966)

Returns the concrete consensus implementation
algorithm or protocol for the network
e.g. "ethash" for "pow" consensus type,
"clique" for "poa" consensus type or
"casper" for "pos" consensus type.

Note: This value can update along a Hardfork.

#### Returns

`string`

***

### consensusConfig()

> **consensusConfig**(): `object`

Defined in: [common.ts:992](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/common.ts#L992)

Returns a dictionary with consensus configuration
parameters based on the consensus algorithm

Expected returns (parameters must be present in
the respective chain JSON files):

ethash: empty object
clique: period, epoch
casper: empty object

Note: This value can update along a Hardfork.

#### Returns

`object`

***

### consensusType()

> **consensusType**(): `string`

Defined in: [common.ts:944](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/common.ts#L944)

Returns the consensus type of the network
Possible values: "pow"|"poa"|"pos"

Note: This value can update along a Hardfork.

#### Returns

`string`

***

### copy()

> **copy**(): `Common`

Defined in: [common.ts:1055](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/common.ts#L1055)

Returns a deep copy of this Common instance.

#### Returns

`Common`

***

### dnsNetworks()

> **dnsNetworks**(): `string`[]

Defined in: [common.ts:887](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/common.ts#L887)

Returns DNS ENR URLs for the current chain.

#### Returns

`string`[]

***

### eipBlock()

> **eipBlock**(`eip`): `bigint` \| `null`

Defined in: [common.ts:665](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/common.ts#L665)

Returns the hardfork change block for eip

#### Parameters

##### eip

`number`

EIP number

#### Returns

`bigint` \| `null`

Block number or null if unscheduled

***

### eips()

> **eips**(): `number`[]

Defined in: [common.ts:934](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/common.ts#L934)

Returns the additionally activated EIPs
(by using the `eips` constructor option)

#### Returns

`number`[]

List of EIPs

***

### eipTimestamp()

> **eipTimestamp**(`eip`): `bigint` \| `null`

Defined in: [common.ts:683](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/common.ts#L683)

Returns the scheduled timestamp of the EIP (if scheduled and scheduled by timestamp)

#### Parameters

##### eip

`number`

EIP number

#### Returns

`bigint` \| `null`

Scheduled timestamp. If this EIP is unscheduled, or the EIP is scheduled by block number, then it returns `null`.

***

### ethyBootstrapNodes()

> **ethyBootstrapNodes**(): [`BootstrapNodeConfig`](../interfaces/BootstrapNodeConfig.md)[]

Defined in: [common.ts:894](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/common.ts#L894)

Returns optional Ethy-specific bootstrap nodes for the current chain.

#### Returns

[`BootstrapNodeConfig`](../interfaces/BootstrapNodeConfig.md)[]

***

### ethyDnsNetworks()

> **ethyDnsNetworks**(): `string`[]

Defined in: [common.ts:901](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/common.ts#L901)

Returns optional Ethy-specific EIP-1459 DNS ENR tree URLs for the current chain.

#### Returns

`string`[]

***

### forkHash()

> **forkHash**(`hardfork?`, `genesisHash?`): `` `0x${string}` ``

Defined in: [common.ts:799](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/common.ts#L799)

Returns an eth/64 compliant fork hash (EIP-2124)

#### Parameters

##### hardfork?

`string`

Hardfork name, optional if HF set

##### genesisHash?

`Uint8Array`\<`ArrayBufferLike`\>

Genesis block hash of the network, optional if already defined and not needed to be calculated

#### Returns

`` `0x${string}` ``

Fork hash as a hex string

***

### forkVersionAtEpoch()

> **forkVersionAtEpoch**(`epoch`): `` `0x${string}` ``

Defined in: [common.ts:1022](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/common.ts#L1022)

Consensus fork version active at the given Beacon epoch.

#### Parameters

##### epoch

`number`

#### Returns

`` `0x${string}` ``

#### Throws

When this chain has no [ChainConfig.beaconLightClient](../interfaces/ChainConfig.md#beaconlightclient) block

***

### genesis()

> **genesis**(): [`GenesisBlockConfig`](../interfaces/GenesisBlockConfig.md)

Defined in: [common.ts:852](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/common.ts#L852)

Returns the Genesis parameters of the current chain

#### Returns

[`GenesisBlockConfig`](../interfaces/GenesisBlockConfig.md)

Genesis dictionary

***

### getBlobGasSchedule()

> **getBlobGasSchedule**(): [`BpoSchedule`](../type-aliases/BpoSchedule.md)

Defined in: [common.ts:546](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/common.ts#L546)

Returns the blob gas schedule for the current hardfork

#### Returns

[`BpoSchedule`](../type-aliases/BpoSchedule.md)

The blob gas schedule

***

### getHardforkBy()

> **getHardforkBy**(`opts`): `string`

Defined in: [common.ts:198](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/common.ts#L198)

Resolve the active hardfork at a block height or Unix timestamp.

Pre-Shanghai chains use `opts.blockNumber`; Shanghai and later use `opts.timestamp`
when the chain config defines timestamp forks.

#### Parameters

##### opts

[`HardforkByOpts`](../interfaces/HardforkByOpts.md)

#### Returns

`string`

***

### gteHardfork()

> **gteHardfork**(`hardfork`): `boolean`

Defined in: [common.ts:628](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/common.ts#L628)

Alias to hardforkGteHardfork when hardfork is set

#### Parameters

##### hardfork

`string`

Hardfork name

#### Returns

`boolean`

True if hardfork set is greater than hardfork provided

***

### hardfork()

> **hardfork**(): `string`

Defined in: [common.ts:909](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/common.ts#L909)

Returns the hardfork set

#### Returns

`string`

Hardfork name

***

### hardforkBlock()

> **hardforkBlock**(`hardfork?`): `bigint` \| `null`

Defined in: [common.ts:637](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/common.ts#L637)

Returns the hardfork change block for hardfork provided or set

#### Parameters

##### hardfork?

`string`

Hardfork name, optional if HF set

#### Returns

`bigint` \| `null`

Block number or null if unscheduled

***

### hardforkForForkHash()

> **hardforkForForkHash**(`forkHash`): [`HardforkTransitionConfig`](../interfaces/HardforkTransitionConfig.md) \| `null`

Defined in: [common.ts:824](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/common.ts#L824)

Look up the hardfork transition entry for a fork hash.

#### Parameters

##### forkHash

`string`

EIP-2124 fork hash as a hex string

#### Returns

[`HardforkTransitionConfig`](../interfaces/HardforkTransitionConfig.md) \| `null`

The matching transition config, or `null` when unknown

***

### hardforkGteHardfork()

> **hardforkGteHardfork**(`hardfork1`, `hardfork2`): `boolean`

Defined in: [common.ts:616](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/common.ts#L616)

Sequence based check if given or set HF1 is greater than or equal HF2

#### Parameters

##### hardfork1

`string` \| `null`

Hardfork name or null (if set)

##### hardfork2

`string`

Hardfork name

#### Returns

`boolean`

True if HF1 gte HF2

***

### hardforkIsActiveOnBlock()

> **hardforkIsActiveOnBlock**(`hardfork`, `blockNumber`): `boolean`

Defined in: [common.ts:580](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/common.ts#L580)

Checks if set or provided hardfork is active on block number

#### Parameters

##### hardfork

`string` \| `null`

Hardfork name or null (for HF set)

##### blockNumber

`BigIntLike`

#### Returns

`boolean`

True if HF is active on block number

***

### hardforkRank()

> **hardforkRank**(`hardfork?`): `number`

Defined in: [common.ts:603](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/common.ts#L603)

Returns the zero-based sequence rank of the given (or currently active)
hardfork in this chain's hardfork schedule, or `-1` if unknown.

#### Parameters

##### hardfork?

`string`

#### Returns

`number`

***

### hardforks()

> **hardforks**(): [`HardforkTransitionConfig`](../interfaces/HardforkTransitionConfig.md)[]

Defined in: [common.ts:860](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/common.ts#L860)

Returns the hardfork definitions for the current chain.

#### Returns

[`HardforkTransitionConfig`](../interfaces/HardforkTransitionConfig.md)[]

Array of hardfork transition configs

***

### hardforkTimestamp()

> **hardforkTimestamp**(`hardfork?`): `bigint` \| `null`

Defined in: [common.ts:651](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/common.ts#L651)

Returns the timestamp at which a given hardfork is scheduled (if any).

#### Parameters

##### hardfork?

`string`

Hardfork name, optional if HF set

#### Returns

`bigint` \| `null`

Timestamp or null if the hardfork is not timestamp-based

***

### isActivatedEIP()

> **isActivatedEIP**(`eip`): `boolean`

Defined in: [common.ts:570](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/common.ts#L570)

Checks if an EIP is activated by either being included in the EIPs
manually passed in with the [CommonOpts.eips](../interfaces/BaseOpts.md#eips) or in a
hardfork currently being active

Note: this method only works for EIPs being supported
by the [CommonOpts.eips](../interfaces/BaseOpts.md#eips) constructor option

#### Parameters

##### eip

`number`

#### Returns

`boolean`

***

### nextHardforkBlockOrTimestamp()

> **nextHardforkBlockOrTimestamp**(`hardfork?`): `bigint` \| `null`

Defined in: [common.ts:704](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/common.ts#L704)

Returns the block number or timestamp at which the next hardfork will occur.
For pre-merge hardforks, returns the block number.
For post-merge hardforks, returns the timestamp.
Returns null if there is no next hardfork.

#### Parameters

##### hardfork?

`string`

Hardfork name, optional if HF set

#### Returns

`bigint` \| `null`

Block number or timestamp, or null if not available

***

### param()

> **param**(`name`): `bigint`

Defined in: [common.ts:440](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/common.ts#L440)

Returns a parameter for the current chain setup

If the parameter is present in an EIP, the EIP always takes precedence.
Otherwise the parameter is taken from the latest applied HF with
a change on the respective parameter.

#### Parameters

##### name

`string`

Parameter name (e.g. 'minGasLimit')

#### Returns

`bigint`

The value requested (throws if not found)

***

### paramByBlock()

> **paramByBlock**(`name`, `blockNumber`, `timestamp?`): `bigint`

Defined in: [common.ts:537](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/common.ts#L537)

Returns a parameter for the hardfork active on block number or
optional provided total difficulty (Merge HF)

#### Parameters

##### name

`string`

Parameter name

##### blockNumber

`BigIntLike`

Block number

##### timestamp?

`BigIntLike`

#### Returns

`bigint`

The value requested or `BigInt(0)` if not found

***

### paramByEIP()

> **paramByEIP**(`name`, `eip`): `bigint` \| `undefined`

Defined in: [common.ts:517](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/common.ts#L517)

Returns a parameter corresponding to an EIP

#### Parameters

##### name

`string`

Parameter name (e.g. 'minGasLimit' for 'gasConfig' topic)

##### eip

`number`

Number of the EIP

#### Returns

`bigint` \| `undefined`

The value requested (throws if not found)

***

### paramByHardfork()

> **paramByHardfork**(`name`, `hardfork`): `bigint`

Defined in: [common.ts:483](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/common.ts#L483)

Returns the parameter corresponding to a hardfork

#### Parameters

##### name

`string`

Parameter name (e.g. 'minGasLimit')

##### hardfork

`string`

Hardfork name

#### Returns

`bigint`

The value requested (throws if not found)

***

### paramNumber()

> **paramNumber**(`name`): `number`

Defined in: [common.ts:461](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/common.ts#L461)

Returns a parameter for the current chain setup as a safe JS `number`.

Throws if the parameter is missing or cannot be represented accurately as a
safe integer (`Number.isSafeInteger`).

#### Parameters

##### name

`string`

Parameter name (e.g. 'memoryGas')

#### Returns

`number`

The cached numeric parameter value

***

### resetParams()

> **resetParams**(`params`): `void`

Defined in: [common.ts:147](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/common.ts#L147)

Fully resets the internal Common EIP params set with the values provided.

Example Format:

```ts
{
  1559: {
    initialBaseFee: 1000000000,
  }
}
```

#### Parameters

##### params

[`ParamsDict`](../type-aliases/ParamsDict.md)

#### Returns

`void`

***

### setEIPs()

> **setEIPs**(`eips?`): `void`

Defined in: [common.ts:308](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/common.ts#L308)

Replace the optional EIP activation list on this instance (mutates in place).

Validates minimum hardfork, [EIPConfig.requiredEIPs](../type-aliases/EIPConfig.md#requiredeips), and
[EIPConfig.conflictsWith](../type-aliases/EIPConfig.md#conflictswith) against eipsDict. Pass `[]` to clear
opt-in EIPs. Rebuilds caches and increments [configVersion](#configversion).

#### Parameters

##### eips?

`number`[] = `[]`

#### Returns

`void`

#### Throws

When an EIP is unknown, below the current hardfork, missing a dependency,
or conflicts with another listed or chain-activated EIP

***

### setForkHashes()

> **setForkHashes**(`genesisHash`): `void`

Defined in: [common.ts:835](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/common.ts#L835)

Sets any missing forkHashes on this Common instance.

#### Parameters

##### genesisHash

`Uint8Array`

The genesis block hash

#### Returns

`void`

***

### setHardfork()

> **setHardfork**(`hardfork`): `void`

Defined in: [common.ts:172](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/common.ts#L172)

Set the active hardfork on this instance (mutates in place).

Rebuilds the parameter and EIP activation caches and increments [configVersion](#configversion).
Emits `hardforkChanged` on [events](#events) when the hardfork value changes.

#### Parameters

##### hardfork

`string`

#### Returns

`void`

#### Throws

When `hardfork` is not listed in this chain's `hardforks` config

***

### setHardforkBy()

> **setHardforkBy**(`opts`): `string`

Defined in: [common.ts:279](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/common.ts#L279)

Resolve and apply the hardfork at a block height or timestamp, then return its name.

Uses the same rules as [getHardforkBy](#gethardforkby) and calls [setHardfork](#sethardfork) (in-place).

#### Parameters

##### opts

[`HardforkByOpts`](../interfaces/HardforkByOpts.md)

#### Returns

`string`

***

### syncCommitteePeriodAtSlot()

> **syncCommitteePeriodAtSlot**(`slot`): `number`

Defined in: [common.ts:1043](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/common.ts#L1043)

Sync committee period index for a Beacon slot.

#### Parameters

##### slot

`number`

#### Returns

`number`

#### Throws

When this chain has no [ChainConfig.beaconLightClient](../interfaces/ChainConfig.md#beaconlightclient) block

***

### updateParams()

> **updateParams**(`params`): `void`

Defined in: [common.ts:120](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/common.ts#L120)

Update the internal Common EIP params set. Existing values
will get preserved unless there is a new value for a parameter
provided with params.

Example Format:

```ts
{
  1559: {
    initialBaseFee: 1000000000,
  }
}
```

#### Parameters

##### params

[`ParamsDict`](../type-aliases/ParamsDict.md)

#### Returns

`void`
