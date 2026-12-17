[**@ethereumjs/evm**](../README.md)

***

[@ethereumjs/evm](../README.md) / BinaryTreeAccessWitness

# Class: BinaryTreeAccessWitness

Defined in: [binaryTreeAccessWitness.ts:94](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/binaryTreeAccessWitness.ts#L94)

Tracks binary-tree stem and chunk accesses for EIP-7864 witness costing.

## Implements

- `BinaryTreeAccessWitnessInterface`

## Constructors

### Constructor

> **new BinaryTreeAccessWitness**(`opts`): `BinaryTreeAccessWitness`

Defined in: [binaryTreeAccessWitness.ts:100](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/binaryTreeAccessWitness.ts#L100)

#### Parameters

##### opts

###### chunks?

`Map`\<`` `0x${string}` ``, [`BinaryChunkAccessEvent`](../type-aliases/BinaryChunkAccessEvent.md)\>

###### hashFunction

(`msg`) => `Uint8Array`

###### stems?

`Map`\<`` `0x${string}` ``, [`BinaryStemAccessEvent`](../type-aliases/BinaryStemAccessEvent.md) & [`BinaryStemMeta`](../type-aliases/BinaryStemMeta.md)\>

#### Returns

`BinaryTreeAccessWitness`

## Properties

### chunkCache

> **chunkCache**: `ChunkCache`

Defined in: [binaryTreeAccessWitness.ts:98](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/binaryTreeAccessWitness.ts#L98)

***

### chunks

> **chunks**: `Map`\<`` `0x${string}` ``, [`BinaryChunkAccessEvent`](../type-aliases/BinaryChunkAccessEvent.md)\>

Defined in: [binaryTreeAccessWitness.ts:96](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/binaryTreeAccessWitness.ts#L96)

***

### hashFunction

> **hashFunction**: (`msg`) => `Uint8Array`

Defined in: [binaryTreeAccessWitness.ts:99](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/binaryTreeAccessWitness.ts#L99)

#### Parameters

##### msg

`Uint8Array`

#### Returns

`Uint8Array`

***

### stemCache

> **stemCache**: `StemCache`

Defined in: [binaryTreeAccessWitness.ts:97](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/binaryTreeAccessWitness.ts#L97)

***

### stems

> **stems**: `Map`\<`` `0x${string}` ``, [`BinaryStemAccessEvent`](../type-aliases/BinaryStemAccessEvent.md) & [`BinaryStemMeta`](../type-aliases/BinaryStemMeta.md)\>

Defined in: [binaryTreeAccessWitness.ts:95](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/binaryTreeAccessWitness.ts#L95)

## Methods

### accesses()

> **accesses**(): `Generator`\<`BinaryTreeAccessedStateWithAddress`\>

Defined in: [binaryTreeAccessWitness.ts:377](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/binaryTreeAccessWitness.ts#L377)

#### Returns

`Generator`\<`BinaryTreeAccessedStateWithAddress`\>

#### Implementation of

`BinaryTreeAccessWitnessInterface.accesses`

***

### commit()

> **commit**(): `void`

Defined in: [binaryTreeAccessWitness.ts:312](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/binaryTreeAccessWitness.ts#L312)

#### Returns

`void`

#### Implementation of

`BinaryTreeAccessWitnessInterface.commit`

***

### debugWitnessCost()

> **debugWitnessCost**(): `void`

Defined in: [binaryTreeAccessWitness.ts:329](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/binaryTreeAccessWitness.ts#L329)

#### Returns

`void`

#### Implementation of

`BinaryTreeAccessWitnessInterface.debugWitnessCost`

***

### merge()

> **merge**(`accessWitness`): `void`

Defined in: [binaryTreeAccessWitness.ts:287](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/binaryTreeAccessWitness.ts#L287)

#### Parameters

##### accessWitness

`BinaryTreeAccessWitness`

#### Returns

`void`

#### Implementation of

`BinaryTreeAccessWitnessInterface.merge`

***

### rawAccesses()

> **rawAccesses**(): `Generator`\<`RawBinaryTreeAccessedState`\>

Defined in: [binaryTreeAccessWitness.ts:362](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/binaryTreeAccessWitness.ts#L362)

#### Returns

`Generator`\<`RawBinaryTreeAccessedState`\>

#### Implementation of

`BinaryTreeAccessWitnessInterface.rawAccesses`

***

### readAccountBasicData()

> **readAccountBasicData**(`address`): `bigint`

Defined in: [binaryTreeAccessWitness.ts:110](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/binaryTreeAccessWitness.ts#L110)

#### Parameters

##### address

[`Address`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/docs/classes/Address.md)

#### Returns

`bigint`

#### Implementation of

`BinaryTreeAccessWitnessInterface.readAccountBasicData`

***

### readAccountCodeChunks()

> **readAccountCodeChunks**(`contract`, `startPc`, `endPc`): `bigint`

Defined in: [binaryTreeAccessWitness.ts:144](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/binaryTreeAccessWitness.ts#L144)

#### Parameters

##### contract

[`Address`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/docs/classes/Address.md)

##### startPc

`number`

##### endPc

`number`

#### Returns

`bigint`

#### Implementation of

`BinaryTreeAccessWitnessInterface.readAccountCodeChunks`

***

### readAccountCodeHash()

> **readAccountCodeHash**(`address`): `bigint`

Defined in: [binaryTreeAccessWitness.ts:118](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/binaryTreeAccessWitness.ts#L118)

#### Parameters

##### address

[`Address`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/docs/classes/Address.md)

#### Returns

`bigint`

#### Implementation of

`BinaryTreeAccessWitnessInterface.readAccountCodeHash`

***

### readAccountHeader()

> **readAccountHeader**(`address`): `bigint`

Defined in: [binaryTreeAccessWitness.ts:126](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/binaryTreeAccessWitness.ts#L126)

#### Parameters

##### address

[`Address`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/docs/classes/Address.md)

#### Returns

`bigint`

#### Implementation of

`BinaryTreeAccessWitnessInterface.readAccountHeader`

***

### readAccountStorage()

> **readAccountStorage**(`address`, `storageSlot`): `bigint`

Defined in: [binaryTreeAccessWitness.ts:162](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/binaryTreeAccessWitness.ts#L162)

#### Parameters

##### address

[`Address`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/docs/classes/Address.md)

##### storageSlot

`bigint`

#### Returns

`bigint`

#### Implementation of

`BinaryTreeAccessWitnessInterface.readAccountStorage`

***

### revert()

> **revert**(): `void`

Defined in: [binaryTreeAccessWitness.ts:324](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/binaryTreeAccessWitness.ts#L324)

#### Returns

`void`

#### Implementation of

`BinaryTreeAccessWitnessInterface.revert`

***

### touchAddress()

> **touchAddress**(`address`, `treeIndex`, `subIndex`, `__namedParameters?`): `AccessEventFlags`

Defined in: [binaryTreeAccessWitness.ts:231](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/binaryTreeAccessWitness.ts#L231)

#### Parameters

##### address

[`Address`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/docs/classes/Address.md)

##### treeIndex

`number` \| `bigint`

##### subIndex

`number` \| `Uint8Array`\<`ArrayBufferLike`\>

##### \_\_namedParameters?

###### isWrite?

`boolean`

#### Returns

`AccessEventFlags`

***

### touchAddressAndComputeGas()

> **touchAddressAndComputeGas**(`address`, `treeIndex`, `subIndex`, `__namedParameters`): `bigint`

Defined in: [binaryTreeAccessWitness.ts:192](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/binaryTreeAccessWitness.ts#L192)

#### Parameters

##### address

[`Address`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/docs/classes/Address.md)

##### treeIndex

`number` \| `bigint`

##### subIndex

`number` \| `Uint8Array`\<`ArrayBufferLike`\>

##### \_\_namedParameters

###### isWrite?

`boolean`

#### Returns

`bigint`

***

### touchAddressOnReadAndComputeGas()

> **touchAddressOnReadAndComputeGas**(`address`, `treeIndex`, `subIndex`): `bigint`

Defined in: [binaryTreeAccessWitness.ts:182](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/binaryTreeAccessWitness.ts#L182)

#### Parameters

##### address

[`Address`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/docs/classes/Address.md)

##### treeIndex

`number` \| `bigint`

##### subIndex

`number` \| `Uint8Array`\<`ArrayBufferLike`\>

#### Returns

`bigint`

***

### touchAddressOnWriteAndComputeGas()

> **touchAddressOnWriteAndComputeGas**(`address`, `treeIndex`, `subIndex`): `bigint`

Defined in: [binaryTreeAccessWitness.ts:172](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/binaryTreeAccessWitness.ts#L172)

#### Parameters

##### address

[`Address`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/docs/classes/Address.md)

##### treeIndex

`number` \| `bigint`

##### subIndex

`number` \| `Uint8Array`\<`ArrayBufferLike`\>

#### Returns

`bigint`

***

### writeAccountBasicData()

> **writeAccountBasicData**(`address`): `bigint`

Defined in: [binaryTreeAccessWitness.ts:114](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/binaryTreeAccessWitness.ts#L114)

#### Parameters

##### address

[`Address`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/docs/classes/Address.md)

#### Returns

`bigint`

#### Implementation of

`BinaryTreeAccessWitnessInterface.writeAccountBasicData`

***

### writeAccountCodeChunks()

> **writeAccountCodeChunks**(`contract`, `startPc`, `endPc`): `bigint`

Defined in: [binaryTreeAccessWitness.ts:153](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/binaryTreeAccessWitness.ts#L153)

#### Parameters

##### contract

[`Address`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/docs/classes/Address.md)

##### startPc

`number`

##### endPc

`number`

#### Returns

`bigint`

#### Implementation of

`BinaryTreeAccessWitnessInterface.writeAccountCodeChunks`

***

### writeAccountCodeHash()

> **writeAccountCodeHash**(`address`): `bigint`

Defined in: [binaryTreeAccessWitness.ts:122](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/binaryTreeAccessWitness.ts#L122)

#### Parameters

##### address

[`Address`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/docs/classes/Address.md)

#### Returns

`bigint`

#### Implementation of

`BinaryTreeAccessWitnessInterface.writeAccountCodeHash`

***

### writeAccountHeader()

> **writeAccountHeader**(`address`): `bigint`

Defined in: [binaryTreeAccessWitness.ts:135](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/binaryTreeAccessWitness.ts#L135)

#### Parameters

##### address

[`Address`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/docs/classes/Address.md)

#### Returns

`bigint`

#### Implementation of

`BinaryTreeAccessWitnessInterface.writeAccountHeader`

***

### writeAccountStorage()

> **writeAccountStorage**(`address`, `storageSlot`): `bigint`

Defined in: [binaryTreeAccessWitness.ts:167](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/binaryTreeAccessWitness.ts#L167)

#### Parameters

##### address

[`Address`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/docs/classes/Address.md)

##### storageSlot

`bigint`

#### Returns

`bigint`

#### Implementation of

`BinaryTreeAccessWitnessInterface.writeAccountStorage`
