[**@ethereumjs/evm**](../README.md)

***

[@ethereumjs/evm](../README.md) / EVMInterface

# Interface: EVMInterface

Defined in: [types.ts:217](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/types.ts#L217)

Public EVM surface used by [@ethereumjs/vm!VM](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/vm/docs/classes/VM.md) and stand-alone callers.

## Properties

### binaryTreeAccessWitness?

> `optional` **binaryTreeAccessWitness?**: [`BinaryTreeAccessWitness`](../classes/BinaryTreeAccessWitness.md)

Defined in: [types.ts:241](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/types.ts#L241)

***

### blockLevelAccessList?

> `optional` **blockLevelAccessList?**: `BlockLevelAccessList`

Defined in: [types.ts:246](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/types.ts#L246)

Accumulated block access list when EIP-7928 is active.

***

### common

> **common**: [`Common`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/docs/classes/Common.md)

Defined in: [types.ts:218](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/types.ts#L218)

***

### createTxTargetAlive?

> `optional` **createTxTargetAlive?**: `boolean`

Defined in: [types.ts:271](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/types.ts#L271)

EIP-8037: whether the target account of a top-level creation transaction
was already alive (EIP-161 non-empty) before creation; `runTx` refunds
the intrinsic new-account state gas when true or the creation failed.
Optional for custom EVMInterface implementations.

***

### eip2780PrepOog?

> `optional` **eip2780PrepOog?**: `boolean`

Defined in: [types.ts:264](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/types.ts#L264)

EIP-2780 / EIP-8037: set when a top-frame access charge OOGs before opcodes.
runTx reverts prepare-region 7702 delegations when this is true.

***

### eip7928CallPostTargetOog?

> `optional` **eip7928CallPostTargetOog?**: `boolean`

Defined in: [types.ts:259](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/types.ts#L259)

EIP-7928: set during CALL post-target OOG so `runTx` can drain the state-gas reservoir
on exceptional halt. Optional for custom EVMInterface implementations.

***

### events?

> `optional` **events?**: `EventEmitter`\<`EVMEvent`, `any`\>

Defined in: [types.ts:240](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/types.ts#L240)

***

### executionStateGasUsed

> **executionStateGasUsed**: `bigint`

Defined in: [types.ts:254](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/types.ts#L254)

EIP-8037 per-tx cumulative state-gas used.

***

### journal

> **journal**: `object`

Defined in: [types.ts:219](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/types.ts#L219)

#### accessList?

> `optional` **accessList?**: `Map`\<`string`, `Set`\<`string`\>\>

#### preimages?

> `optional` **preimages?**: `Map`\<`` `0x${string}` ``, `Uint8Array`\<`ArrayBufferLike`\>\>

#### addAlwaysWarmAddress()

> **addAlwaysWarmAddress**(`address`, `addToAccessList?`): `void`

##### Parameters

###### address

`string`

###### addToAccessList?

`boolean`

##### Returns

`void`

#### addAlwaysWarmSlot()

> **addAlwaysWarmSlot**(`address`, `slot`, `addToAccessList?`): `void`

##### Parameters

###### address

`string`

###### slot

`string`

###### addToAccessList?

`boolean`

##### Returns

`void`

#### checkpoint()

> **checkpoint**(): `Promise`\<`void`\>

##### Returns

`Promise`\<`void`\>

#### cleanJournal()

> **cleanJournal**(): `void`

##### Returns

`void`

#### cleanup()

> **cleanup**(): `Promise`\<`void`\>

##### Returns

`Promise`\<`void`\>

#### commit()

> **commit**(): `Promise`\<`void`\>

##### Returns

`Promise`\<`void`\>

#### deleteAccount()

> **deleteAccount**(`address`): `Promise`\<`void`\>

##### Parameters

###### address

[`Address`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/docs/classes/Address.md)

##### Returns

`Promise`\<`void`\>

#### putAccount()

> **putAccount**(`address`, `account`): `Promise`\<`void`\>

##### Parameters

###### address

[`Address`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/docs/classes/Address.md)

###### account

`Account`

##### Returns

`Promise`\<`void`\>

#### revert()

> **revert**(): `Promise`\<`void`\>

##### Returns

`Promise`\<`void`\>

#### startReportingAccessList()

> **startReportingAccessList**(): `void`

##### Returns

`void`

#### startReportingPreimages()?

> `optional` **startReportingPreimages**(): `void`

##### Returns

`void`

***

### precompiles

> **precompiles**: `Map`\<`string`, [`PrecompileFunc`](PrecompileFunc.md)\>

Defined in: [types.ts:235](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/types.ts#L235)

***

### stateGasReservoir

> **stateGasReservoir**: `bigint`

Defined in: [types.ts:250](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/types.ts#L250)

EIP-8037 per-tx state-gas reservoir (set by `runTx`, read/written by opcodes).

***

### stateManager

> **stateManager**: [`StateManagerInterface`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/docs/interfaces/StateManagerInterface.md)

Defined in: [types.ts:234](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/types.ts#L234)

***

### systemBinaryTreeAccessWitness?

> `optional` **systemBinaryTreeAccessWitness?**: [`BinaryTreeAccessWitness`](../classes/BinaryTreeAccessWitness.md)

Defined in: [types.ts:242](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/types.ts#L242)

## Methods

### emitLog()

> **emitLog**(`event`): `Promise`\<`void`\>

Defined in: [types.ts:239](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/types.ts#L239)

#### Parameters

##### event

[`LogEvent`](LogEvent.md)

#### Returns

`Promise`\<`void`\>

***

### getPrecompile()?

> `optional` **getPrecompile**(`address`): [`PrecompileFunc`](PrecompileFunc.md) \| `undefined`

Defined in: [types.ts:236](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/types.ts#L236)

#### Parameters

##### address

`` `0x${string}` `` \| [`Address`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/docs/classes/Address.md)

#### Returns

[`PrecompileFunc`](PrecompileFunc.md) \| `undefined`

***

### runCall()

> **runCall**(`opts`): `Promise`\<[`EVMResult`](EVMResult.md)\>

Defined in: [types.ts:237](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/types.ts#L237)

#### Parameters

##### opts

[`EVMRunCallOpts`](EVMRunCallOpts.md)

#### Returns

`Promise`\<[`EVMResult`](EVMResult.md)\>

***

### runCode()

> **runCode**(`opts`): `Promise`\<[`ExecResult`](ExecResult.md)\>

Defined in: [types.ts:238](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/types.ts#L238)

#### Parameters

##### opts

[`EVMRunCodeOpts`](EVMRunCodeOpts.md)

#### Returns

`Promise`\<[`ExecResult`](ExecResult.md)\>
