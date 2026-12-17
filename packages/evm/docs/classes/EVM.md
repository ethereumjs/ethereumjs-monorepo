[**@ethereumjs/evm**](../README.md)

***

[@ethereumjs/evm](../README.md) / EVM

# Class: EVM

Defined in: [evm.ts:172](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/evm.ts#L172)

Executes EVM bytecode: contract calls, creates, precompiles, and fork-specific semantics.

Instantiate via [createEVM](../functions/createEVM.md) (preferred). Listen on [EVM.events](#events) for `step`,
`beforeMessage`, `afterMessage`, and `log`. With [EVMOpts.binary](../interfaces/EVMOpts.md#binary) enabled, most frames use
the synchronous interpreter unless tracing, debug, custom opcodes, Verkle code charging, or unsafe
gas limits require classic fallback.

## Implements

- [`EVMInterface`](../interfaces/EVMInterface.md)

## Constructors

### Constructor

> **new EVM**(`opts`): `EVM`

Defined in: [evm.ts:354](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/evm.ts#L354)

#### Parameters

##### opts

[`EVMOpts`](../interfaces/EVMOpts.md)

#### Returns

`EVM`

#### Deprecated

Use async [createEVM](../functions/createEVM.md) — it applies default blockchain, state manager, and BN254 backend.

## Properties

### accessGasSchedule

> **accessGasSchedule**: `AccessGasSchedule`

Defined in: [evm.ts:234](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/evm.ts#L234)

Resolved access-gas pricing (EIP-2929 / 8038 / witness).

***

### allowUnlimitedContractSize

> `readonly` **allowUnlimitedContractSize**: `boolean`

Defined in: [evm.ts:225](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/evm.ts#L225)

***

### allowUnlimitedInitCodeSize

> `readonly` **allowUnlimitedInitCodeSize**: `boolean`

Defined in: [evm.ts:226](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/evm.ts#L226)

***

### balRecorder

> **balRecorder**: `BlockAccessListRecorder`

Defined in: [evm.ts:243](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/evm.ts#L243)

EIP-7928 block access list recorder (no-op when inactive).

***

### binary

> `readonly` **binary**: `boolean`

Defined in: [evm.ts:220](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/evm.ts#L220)

Whether frames run on the opt-in `BinaryInterpreter` (see [EVMOpts.binary](../interfaces/EVMOpts.md#binary)).

***

### binaryAccessWitness?

> `optional` **binaryAccessWitness?**: [`BinaryTreeAccessWitness`](BinaryTreeAccessWitness.md)

Defined in: [evm.ts:214](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/evm.ts#L214)

***

### blockchain

> **blockchain**: [`EVMMockBlockchainInterface`](../interfaces/EVMMockBlockchainInterface.md)

Defined in: [evm.ts:212](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/evm.ts#L212)

***

### blockLevelAccessList?

> `readonly` `optional` **blockLevelAccessList?**: `BlockLevelAccessList`

Defined in: [evm.ts:231](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/evm.ts#L231)

Accumulated block access list when EIP-7928 is active.

#### Implementation of

[`EVMInterface`](../interfaces/EVMInterface.md).[`blockLevelAccessList`](../interfaces/EVMInterface.md#blocklevelaccesslist)

***

### common

> `readonly` **common**: [`Common`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/docs/classes/Common.md)

Defined in: [evm.ts:208](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/evm.ts#L208)

#### Implementation of

[`EVMInterface`](../interfaces/EVMInterface.md).[`common`](../interfaces/EVMInterface.md#common)

***

### createdAccountIntrinsicStateGas

> **createdAccountIntrinsicStateGas**: `Map`\<`` `0x${string}` ``, `bigint`\>

Defined in: [evm.ts:310](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/evm.ts#L310)

EIP-8037 (v7): previously tracked intrinsic new-account state gas for
depth=0 creation txs. New-account state gas is now charged at access
(same map as inner CREATE: `createdAccountStateGas`). Kept for API
compatibility; reset per tx, not written on the v7 path.

***

### createdAccountStateGas

> **createdAccountStateGas**: `Map`\<`` `0x${string}` ``, `bigint`\>

Defined in: [evm.ts:303](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/evm.ts#L303)

EIP-8037 SELFDESTRUCT deferred refund support.
Per-address record of the state-gas charged for account creation
(stateBytesPerNewAccount × costPerStateByte) plus code deposit
(L × costPerStateByte) at successful CREATE/CREATE2 frame exit.
Reset at the start of each tx and consulted by runTx to refund
state-gas for accounts that were both created and SELFDESTRUCTed
in the same tx (per EIP-6780 + EIP-8037).
Storage-slot state-gas is not tracked here yet; that is a separate
follow-up.

***

### createTxTargetAlive

> **createTxTargetAlive**: `boolean` = `false`

Defined in: [evm.ts:275](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/evm.ts#L275)

EIP-8037: whether the target account of a top-level creation transaction
was already alive (EIP-161 non-empty) before creation. runTx refunds the
intrinsic new-account state gas when this is true or the creation failed.

#### Implementation of

[`EVMInterface`](../interfaces/EVMInterface.md).[`createTxTargetAlive`](../interfaces/EVMInterface.md#createtxtargetalive)

***

### eip2780PrepOog

> **eip2780PrepOog**: `boolean` = `false`

Defined in: [evm.ts:269](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/evm.ts#L269)

EIP-2780 / EIP-8037: set when a top-frame access charge (new-account
state or 7702 delegation resolution) OOGs before opcodes run. runTx uses this to
revert 7702 delegations applied in the prepare region.

#### Implementation of

[`EVMInterface`](../interfaces/EVMInterface.md).[`eip2780PrepOog`](../interfaces/EVMInterface.md#eip2780prepoog)

***

### eip7928CallPostTargetOog

> **eip7928CallPostTargetOog**: `boolean` = `false`

Defined in: [evm.ts:263](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/evm.ts#L263)

EIP-7928 CALL post-state OOG: set while handling post-target access failure so
`runTx` drains the state-gas reservoir and the sender pays the full tx gas limit.

#### Implementation of

[`EVMInterface`](../interfaces/EVMInterface.md).[`eip7928CallPostTargetOog`](../interfaces/EVMInterface.md#eip7928callposttargetoog)

***

### events

> `readonly` **events**: `EventEmitter`\<`EVMEvent`\>

Defined in: [evm.ts:209](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/evm.ts#L209)

#### Implementation of

[`EVMInterface`](../interfaces/EVMInterface.md).[`events`](../interfaces/EVMInterface.md#events)

***

### executionStateGasUsed

> **executionStateGasUsed**: `bigint` = `BIGINT_0`

Defined in: [evm.ts:258](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/evm.ts#L258)

EIP-8037 cumulative state-gas used by the current transaction.

#### Implementation of

[`EVMInterface`](../interfaces/EVMInterface.md).[`executionStateGasUsed`](../interfaces/EVMInterface.md#executionstategasused)

***

### featureFlags

> **featureFlags**: `EVMFeatureFlags`

Defined in: [evm.ts:240](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/evm.ts#L240)

Hot-path feature gates derived from the active EIP set.

***

### journal

> **journal**: `Journal`

Defined in: [evm.ts:213](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/evm.ts#L213)

#### Implementation of

[`EVMInterface`](../interfaces/EVMInterface.md).[`journal`](../interfaces/EVMInterface.md#journal)

***

### stateGasAccountant

> **stateGasAccountant**: `StateGasAccountant`

Defined in: [evm.ts:237](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/evm.ts#L237)

EIP-8037 state-gas parameters when active.

***

### stateGasReservoir

> **stateGasReservoir**: `bigint` = `BIGINT_0`

Defined in: [evm.ts:254](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/evm.ts#L254)

EIP-8037 transaction-level state-gas reservoir.
Holds gas paid by the user that exceeds the EIP-7825 regular-gas budget
and is reserved exclusively for state-creation charges. State-gas charges
draw from `stateGasReservoir` first; once exhausted, they fall through to
the regular `gasLeft`. Refunds (revert / exceptional halt / SELFDESTRUCT
of same-tx-created accounts) refill it.
Initialized by `runTx` at the start of each transaction; `0` when EIP-8037 is inactive.

#### Implementation of

[`EVMInterface`](../interfaces/EVMInterface.md).[`stateGasReservoir`](../interfaces/EVMInterface.md#stategasreservoir)

***

### stateManager

> **stateManager**: [`StateManagerInterface`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/docs/interfaces/StateManagerInterface.md)

Defined in: [evm.ts:211](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/evm.ts#L211)

#### Implementation of

[`EVMInterface`](../interfaces/EVMInterface.md).[`stateManager`](../interfaces/EVMInterface.md#statemanager)

***

### systemBinaryAccessWitness?

> `optional` **systemBinaryAccessWitness?**: [`BinaryTreeAccessWitness`](BinaryTreeAccessWitness.md)

Defined in: [evm.ts:215](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/evm.ts#L215)

***

### transientStorage

> `readonly` **transientStorage**: `TransientStorage`

Defined in: [evm.ts:217](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/evm.ts#L217)

## Accessors

### opcodes

#### Get Signature

> **get** **opcodes**(): `OpcodeList`

Defined in: [evm.ts:331](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/evm.ts#L331)

##### Returns

`OpcodeList`

***

### precompiles

#### Get Signature

> **get** **precompiles**(): `Map`\<`string`, [`PrecompileFunc`](../interfaces/PrecompileFunc.md)\>

Defined in: [evm.ts:327](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/evm.ts#L327)

##### Returns

`Map`\<`string`, [`PrecompileFunc`](../interfaces/PrecompileFunc.md)\>

#### Implementation of

[`EVMInterface`](../interfaces/EVMInterface.md).[`precompiles`](../interfaces/EVMInterface.md#precompiles)

## Methods

### chargeSystemStateGas()

> **chargeSystemStateGas**(`amount`, `regularGasLimit`): \{ `remaining`: `bigint`; `spilled`: `bigint`; \} \| `undefined`

Defined in: [evm.ts:501](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/evm.ts#L501)

EIP-8037 state-gas charge for block-level system operations (4788 / 2935).
Draws from [stateGasReservoir](#stategasreservoir) first, then spills into `regularGasLimit`.

#### Parameters

##### amount

`bigint`

##### regularGasLimit

`bigint`

#### Returns

\{ `remaining`: `bigint`; `spilled`: `bigint`; \} \| `undefined`

***

### clearPerformanceLogs()

> **clearPerformanceLogs**(): `void`

Defined in: [evm.ts:1838](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/evm.ts#L1838)

#### Returns

`void`

***

### emitLog()

> **emitLog**(`event`): `Promise`\<`void`\>

Defined in: [evm.ts:453](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/evm.ts#L453)

Emits a `log` tracing event when listeners are registered.

#### Parameters

##### event

[`LogEvent`](../interfaces/LogEvent.md)

#### Returns

`Promise`\<`void`\>

#### Implementation of

[`EVMInterface`](../interfaces/EVMInterface.md).[`emitLog`](../interfaces/EVMInterface.md#emitlog)

***

### getActiveOpcodes()

> **getActiveOpcodes**(): `OpcodeList`

Defined in: [evm.ts:464](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/evm.ts#L464)

Returns a list with the currently activated opcodes
available for EVM execution

#### Returns

`OpcodeList`

***

### getForkContext()

> **getForkContext**(): `EVMForkContext`

Defined in: [evm.ts:479](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/evm.ts#L479)

**`Internal`**

Returns the cached EVM-derived fork context, refreshing automatically if
[@ethereumjs/common!Common](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/docs/classes/Common.md) `configVersion` has advanced.

#### Returns

`EVMForkContext`

***

### getPerformanceLogs()

> **getPerformanceLogs**(): `object`

Defined in: [evm.ts:1834](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/evm.ts#L1834)

#### Returns

`object`

##### opcodes

> **opcodes**: [`EVMPerformanceLogOutput`](../type-aliases/EVMPerformanceLogOutput.md)[]

##### precompiles

> **precompiles**: [`EVMPerformanceLogOutput`](../type-aliases/EVMPerformanceLogOutput.md)[]

***

### getPrecompile()

> **getPrecompile**(`address`): [`PrecompileFunc`](../interfaces/PrecompileFunc.md) \| `undefined`

Defined in: [evm.ts:1681](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/evm.ts#L1681)

Returns the precompile function registered at the given address,
or `undefined` if no precompile is active there.

Accepts either an `Address` instance or a `0x`-prefixed hex string.

```ts
const evm = await createEVM({
  customPrecompiles: [{ address: '0x000000000000000000000000000000000000ff01', function: myFn }],
})
const fn = evm.getPrecompile('0x000000000000000000000000000000000000ff01')
```

#### Parameters

##### address

`` `0x${string}` `` \| [`Address`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/docs/classes/Address.md)

#### Returns

[`PrecompileFunc`](../interfaces/PrecompileFunc.md) \| `undefined`

#### Implementation of

[`EVMInterface`](../interfaces/EVMInterface.md).[`getPrecompile`](../interfaces/EVMInterface.md#getprecompile)

***

### runCall()

> **runCall**(`opts`): `Promise`\<[`EVMResult`](../interfaces/EVMResult.md)\>

Defined in: [evm.ts:1409](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/evm.ts#L1409)

Execute one message (CALL, CREATE, DELEGATECALL) with journal checkpoint on entry.

Prefer this over [runCode](#runcode) when world state must commit: depth-0 nonce increment
(unless [EVMRunCallOpts.skipNonceIncrement](../interfaces/EVMRunCallOpts.md#skipnonceincrement)), value transfer, logs, and revert
semantics match transaction execution. On failure, journal, transient storage (EIP-1153),
block access list (EIP-7928), and EIP-8037 state-gas snapshots roll back.

#### Parameters

##### opts

[`EVMRunCallOpts`](../interfaces/EVMRunCallOpts.md)

#### Returns

`Promise`\<[`EVMResult`](../interfaces/EVMResult.md)\>

#### Example

```ts
const result = await evm.runCall({ to, data, gasLimit, caller, value })
```

#### Implementation of

[`EVMInterface`](../interfaces/EVMInterface.md).[`runCall`](../interfaces/EVMInterface.md#runcall)

***

### runCode()

> **runCode**(`opts`): `Promise`\<[`ExecResult`](../interfaces/ExecResult.md)\>

Defined in: [evm.ts:1644](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/evm.ts#L1644)

Run bytecode for a single synthetic [Message](Message.md) without the outer `runCall` wrapper.

Does not perform the full checkpoint / `beforeMessage` / `afterMessage` lifecycle of
[runCall](#runcall). @ethereumjs/vm!runTx routes transaction execution through
`runCall`; use `runCode` only for isolated opcode tests or when you manage state yourself.

#### Parameters

##### opts

[`EVMRunCodeOpts`](../interfaces/EVMRunCodeOpts.md)

#### Returns

`Promise`\<[`ExecResult`](../interfaces/ExecResult.md)\>

#### Implementation of

[`EVMInterface`](../interfaces/EVMInterface.md).[`runCode`](../interfaces/EVMInterface.md#runcode)

***

### shallowCopy()

> **shallowCopy**(): `EVM`

Defined in: [evm.ts:1820](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/evm.ts#L1820)

This method copies the EVM, current HF and EIP settings
and returns a new EVM instance.

Note: this is only a shallow copy and both EVM instances
will point to the same underlying state DB.

#### Returns

`EVM`
