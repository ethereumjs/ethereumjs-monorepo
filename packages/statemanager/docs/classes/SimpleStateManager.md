[**@ethereumjs/statemanager**](../README.md)

***

[@ethereumjs/statemanager](../README.md) / SimpleStateManager

# Class: SimpleStateManager

Defined in: [packages/statemanager/src/simpleStateManager.ts:67](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/simpleStateManager.ts#L67)

Simple and dependency-free state manager for basic state access use cases
where a merkle-patricia or binary tree backed state manager is too heavy-weight.

This state manager comes with the basic state access logic for
accounts, storage and code (put* and get* methods) as well as a simple
implementation of checkpointing but lacks methods implementations of
state root related logic as well as some other non-core functions.

Functionality provided is sufficient to be used for simple EVM use
cases and the state manager is used as default there.

For a more full fledged and MPT-backed state manager implementation
have a look at the [`@ethereumjs/statemanager` package docs](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/docs/README.md).

## Implements

- [`StateManagerInterface`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/docs/interfaces/StateManagerInterface.md)

## Constructors

### Constructor

> **new SimpleStateManager**(`opts?`): `SimpleStateManager`

Defined in: [packages/statemanager/src/simpleStateManager.ts:82](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/simpleStateManager.ts#L82)

#### Parameters

##### opts?

[`SimpleStateManagerOpts`](../interfaces/SimpleStateManagerOpts.md) = `{}`

#### Returns

`SimpleStateManager`

## Properties

### accountStack

> **accountStack**: `Map`\<`` `0x${string}` ``, `Account` \| `undefined`\>[] = `[]`

Defined in: [packages/statemanager/src/simpleStateManager.ts:69](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/simpleStateManager.ts#L69)

Index 0 is always the live account map; checkpoint depth is the private undo stack.

***

### codeStack

> **codeStack**: `Map`\<`` `0x${string}` ``, `Uint8Array`\<`ArrayBufferLike`\>\>[] = `[]`

Defined in: [packages/statemanager/src/simpleStateManager.ts:71](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/simpleStateManager.ts#L71)

Index 0 is always the live code map.

***

### common?

> `readonly` `optional` **common?**: [`Common`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/docs/classes/Common.md)

Defined in: [packages/statemanager/src/simpleStateManager.ts:80](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/simpleStateManager.ts#L80)

***

### originalStorageCache

> **originalStorageCache**: [`OriginalStorageCache`](OriginalStorageCache.md)

Defined in: [packages/statemanager/src/simpleStateManager.ts:78](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/simpleStateManager.ts#L78)

EIP-2929/EIP-2200 original storage values for the active transaction.

#### Implementation of

`StateManagerInterface.originalStorageCache`

***

### storageStack

> **storageStack**: `Map`\<`string`, `Uint8Array`\<`ArrayBufferLike`\>\>[] = `[]`

Defined in: [packages/statemanager/src/simpleStateManager.ts:73](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/simpleStateManager.ts#L73)

Index 0 is always the live storage map.

## Methods

### checkpoint()

> **checkpoint**(): `Promise`\<`void`\>

Defined in: [packages/statemanager/src/simpleStateManager.ts:332](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/simpleStateManager.ts#L332)

Open a reversible journal checkpoint (nested checkpoints supported).

#### Returns

`Promise`\<`void`\>

#### Implementation of

`StateManagerInterface.checkpoint`

***

### clearCaches()

> **clearCaches**(): `void`

Defined in: [packages/statemanager/src/simpleStateManager.ts:345](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/simpleStateManager.ts#L345)

Drop in-memory caches without changing committed trie state.

#### Returns

`void`

#### Implementation of

`StateManagerInterface.clearCaches`

***

### clearStorage()

> **clearStorage**(`address`): `Promise`\<`void`\>

Defined in: [packages/statemanager/src/simpleStateManager.ts:279](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/simpleStateManager.ts#L279)

Drop all slots for `address` (e.g. before `SELFDESTRUCT` cleanup).

#### Parameters

##### address

[`Address`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/docs/classes/Address.md)

#### Returns

`Promise`\<`void`\>

#### Implementation of

`StateManagerInterface.clearStorage`

***

### commit()

> **commit**(): `Promise`\<`void`\>

Defined in: [packages/statemanager/src/simpleStateManager.ts:335](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/simpleStateManager.ts#L335)

Persist the top checkpoint to the parent journal level.

#### Returns

`Promise`\<`void`\>

#### Implementation of

`StateManagerInterface.commit`

***

### consumeBAL()

> **consumeBAL**(`bal`, `optsOrExpectedStateRoot?`): `Promise`\<`void`\>

Defined in: [packages/statemanager/src/simpleStateManager.ts:372](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/simpleStateManager.ts#L372)

Apply an EIP-7928 BAL onto this state. See [consumeBAL](#consumebal).
Do not pass `expectedStateRoot` — this manager does not implement state roots.

#### Parameters

##### bal

`BALInput`

##### optsOrExpectedStateRoot?

`Uint8Array`\<`ArrayBufferLike`\> \| [`ConsumeBALOptions`](../type-aliases/ConsumeBALOptions.md)

#### Returns

`Promise`\<`void`\>

#### Implementation of

`StateManagerInterface.consumeBAL`

***

### consumeBALBatch()

> **consumeBALBatch**(`accessLists`, `optsOrExpectedStateRoot?`): `Promise`\<`void`\>

Defined in: [packages/statemanager/src/simpleStateManager.ts:379](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/simpleStateManager.ts#L379)

Apply multiple consecutive block access lists in one pass (compacted when possible).

#### Parameters

##### accessLists

`BALInput`[]

##### optsOrExpectedStateRoot?

`Uint8Array`\<`ArrayBufferLike`\> \| [`ConsumeBALOptions`](../type-aliases/ConsumeBALOptions.md)

#### Returns

`Promise`\<`void`\>

#### Implementation of

`StateManagerInterface.consumeBALBatch`

***

### deleteAccount()

> **deleteAccount**(`address`): `Promise`\<`void`\>

Defined in: [packages/statemanager/src/simpleStateManager.ts:236](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/simpleStateManager.ts#L236)

Remove the account and its storage from the trie overlay.

#### Parameters

##### address

[`Address`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/docs/classes/Address.md)

#### Returns

`Promise`\<`void`\>

#### Implementation of

`StateManagerInterface.deleteAccount`

***

### flush()

> **flush**(): `Promise`\<`void`\>

Defined in: [packages/statemanager/src/simpleStateManager.ts:344](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/simpleStateManager.ts#L344)

No-op: SimpleStateManager keeps state in memory maps only.

#### Returns

`Promise`\<`void`\>

***

### getAccount()

> **getAccount**(`address`): `Promise`\<`Account` \| `undefined`\>

Defined in: [packages/statemanager/src/simpleStateManager.ts:225](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/simpleStateManager.ts#L225)

Read account header fields, or `undefined` if absent.

#### Parameters

##### address

[`Address`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/docs/classes/Address.md)

#### Returns

`Promise`\<`Account` \| `undefined`\>

#### Implementation of

`StateManagerInterface.getAccount`

***

### getBinaryAccountSync()

> **getBinaryAccountSync**(`addressBytes`, `target?`, `offset?`): `BinaryAccount` \| `null` \| `undefined`

Defined in: [packages/statemanager/src/simpleStateManager.ts:290](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/simpleStateManager.ts#L290)

Resident 104-byte account, written at `target[offset]` when `target` is passed.

`BinaryAccount` view on a hit (aliases `target` when passed).
`null` when the account is known absent (tombstone, proven empty, closed bucket, or missing in a closed world).
`undefined` when the caller must await `getAccount` (cold lookup or open-world resolver).

#### Parameters

##### addressBytes

`Uint8Array`

##### target?

`Uint8Array`\<`ArrayBufferLike`\>

##### offset?

`number` = `0`

#### Returns

`BinaryAccount` \| `null` \| `undefined`

#### Implementation of

`StateManagerInterface.getBinaryAccountSync`

***

### getCode()

> **getCode**(`address`): `Promise`\<`Uint8Array`\<`ArrayBufferLike`\>\>

Defined in: [packages/statemanager/src/simpleStateManager.ts:246](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/simpleStateManager.ts#L246)

Return deployed bytecode (empty when none).

#### Parameters

##### address

[`Address`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/docs/classes/Address.md)

#### Returns

`Promise`\<`Uint8Array`\<`ArrayBufferLike`\>\>

#### Implementation of

`StateManagerInterface.getCode`

***

### getCodeSize()

> **getCodeSize**(`address`): `Promise`\<`number`\>

Defined in: [packages/statemanager/src/simpleStateManager.ts:262](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/simpleStateManager.ts#L262)

Byte length of code at `address` (may avoid loading full bytecode).

#### Parameters

##### address

[`Address`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/docs/classes/Address.md)

#### Returns

`Promise`\<`number`\>

#### Implementation of

`StateManagerInterface.getCodeSize`

***

### getCodeSync()

> **getCodeSync**(`addressBytes`): `Uint8Array`

Defined in: [packages/statemanager/src/simpleStateManager.ts:319](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/simpleStateManager.ts#L319)

Resident bytecode. Empty `Uint8Array` means known empty code.
`undefined` means await `getCode`. The returned buffer aliases manager memory; callers must not write to it.

#### Parameters

##### addressBytes

`Uint8Array`

#### Returns

`Uint8Array`

#### Implementation of

`StateManagerInterface.getCodeSync`

***

### getOriginalStorageSync()

> **getOriginalStorageSync**(`addressBytes`, `slotBytes32`): `Uint8Array`

Defined in: [packages/statemanager/src/simpleStateManager.ts:311](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/simpleStateManager.ts#L311)

Cached pre-transaction storage value. `undefined` on a cache miss (do not read the trie or the network).

#### Parameters

##### addressBytes

`Uint8Array`

##### slotBytes32

`Uint8Array`

#### Returns

`Uint8Array`

#### Implementation of

`StateManagerInterface.getOriginalStorageSync`

***

### getStateRoot()

> **getStateRoot**(): `Promise`\<`Uint8Array`\<`ArrayBufferLike`\>\>

Defined in: [packages/statemanager/src/simpleStateManager.ts:387](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/simpleStateManager.ts#L387)

Current world-state root hash.

#### Returns

`Promise`\<`Uint8Array`\<`ArrayBufferLike`\>\>

#### Implementation of

`StateManagerInterface.getStateRoot`

***

### getStorage()

> **getStorage**(`address`, `key`): `Promise`\<`Uint8Array`\<`ArrayBufferLike`\>\>

Defined in: [packages/statemanager/src/simpleStateManager.ts:267](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/simpleStateManager.ts#L267)

Read one 32-byte storage slot.

#### Parameters

##### address

[`Address`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/docs/classes/Address.md)

##### key

`Uint8Array`

#### Returns

`Promise`\<`Uint8Array`\<`ArrayBufferLike`\>\>

#### Implementation of

`StateManagerInterface.getStorage`

***

### getStorageSync()

> **getStorageSync**(`addressBytes`, `slotBytes32`): `Uint8Array`

Defined in: [packages/statemanager/src/simpleStateManager.ts:300](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/simpleStateManager.ts#L300)

Resident storage value. Empty `Uint8Array` means a known zero.
`undefined` means await `getStorage`. The returned buffer aliases manager memory; callers must not write to it.

#### Parameters

##### addressBytes

`Uint8Array`

##### slotBytes32

`Uint8Array`

#### Returns

`Uint8Array`

#### Implementation of

`StateManagerInterface.getStorageSync`

***

### hasStateRoot()

> **hasStateRoot**(): `Promise`\<`boolean`\>

Defined in: [packages/statemanager/src/simpleStateManager.ts:393](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/simpleStateManager.ts#L393)

Whether `root` is available locally (client sync helper).

#### Returns

`Promise`\<`boolean`\>

#### Implementation of

`StateManagerInterface.hasStateRoot`

***

### modifyAccountFields()

> **modifyAccountFields**(`address`, `accountFields`): `Promise`\<`void`\>

Defined in: [packages/statemanager/src/simpleStateManager.ts:242](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/simpleStateManager.ts#L242)

Patch selected account fields without a full read-modify-write.

#### Parameters

##### address

[`Address`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/docs/classes/Address.md)

##### accountFields

`AccountFields`

#### Returns

`Promise`\<`void`\>

#### Implementation of

`StateManagerInterface.modifyAccountFields`

***

### putAccount()

> **putAccount**(`address`, `account?`): `Promise`\<`void`\>

Defined in: [packages/statemanager/src/simpleStateManager.ts:230](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/simpleStateManager.ts#L230)

Create or replace the account at `address`; omit `account` to clear it.

#### Parameters

##### address

[`Address`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/docs/classes/Address.md)

##### account?

`Account`

#### Returns

`Promise`\<`void`\>

#### Implementation of

`StateManagerInterface.putAccount`

***

### putBinaryAccount()

> **putBinaryAccount**(`addressBytes`, `binary?`): `Promise`\<`void`\>

Defined in: [packages/statemanager/src/simpleStateManager.ts:323](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/simpleStateManager.ts#L323)

Write a 104-byte account, or delete when `binary` is omitted.
Materialize an `Account` only inside this method. Not used by the binary `SLOAD` / `SSTORE` loop.

#### Parameters

##### addressBytes

`Uint8Array`

##### binary?

`BinaryAccount`

#### Returns

`Promise`\<`void`\>

#### Implementation of

`StateManagerInterface.putBinaryAccount`

***

### putCode()

> **putCode**(`address`, `value`): `Promise`\<`void`\>

Defined in: [packages/statemanager/src/simpleStateManager.ts:250](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/simpleStateManager.ts#L250)

Store runtime bytecode and update `codeHash` / `codeSize` for `address`.

#### Parameters

##### address

[`Address`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/docs/classes/Address.md)

##### value

`Uint8Array`

#### Returns

`Promise`\<`void`\>

#### Implementation of

`StateManagerInterface.putCode`

***

### putStorage()

> **putStorage**(`address`, `key`, `value`): `Promise`\<`void`\>

Defined in: [packages/statemanager/src/simpleStateManager.ts:273](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/simpleStateManager.ts#L273)

Write one 32-byte storage slot.

#### Parameters

##### address

[`Address`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/docs/classes/Address.md)

##### key

`Uint8Array`

##### value

`Uint8Array`

#### Returns

`Promise`\<`void`\>

#### Implementation of

`StateManagerInterface.putStorage`

***

### putStorageSync()

> **putStorageSync**(`addressBytes`, `slotBytes32`, `value`): `boolean`

Defined in: [packages/statemanager/src/simpleStateManager.ts:304](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/simpleStateManager.ts#L304)

In-memory storage write. `true` when the write completed. `false` means await `putStorage`
(missing method, cold account, or an account that is known absent — the async path still throws).
Throws the same key/value length errors as `putStorage`.

#### Parameters

##### addressBytes

`Uint8Array`

##### slotBytes32

`Uint8Array`

##### value

`Uint8Array`

#### Returns

`boolean`

#### Implementation of

`StateManagerInterface.putStorageSync`

***

### revert()

> **revert**(): `Promise`\<`void`\>

Defined in: [packages/statemanager/src/simpleStateManager.ts:339](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/simpleStateManager.ts#L339)

Discard changes back to the last [checkpoint](#checkpoint).

#### Returns

`Promise`\<`void`\>

#### Implementation of

`StateManagerInterface.revert`

***

### setStateRoot()

> **setStateRoot**(): `Promise`\<`void`\>

Defined in: [packages/statemanager/src/simpleStateManager.ts:390](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/simpleStateManager.ts#L390)

Switch the manager to `stateRoot`, optionally clearing warm caches.

#### Returns

`Promise`\<`void`\>

#### Implementation of

`StateManagerInterface.setStateRoot`

***

### shallowCopy()

> **shallowCopy**(): [`StateManagerInterface`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/docs/interfaces/StateManagerInterface.md)

Defined in: [packages/statemanager/src/simpleStateManager.ts:347](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/simpleStateManager.ts#L347)

Lightweight duplicate sharing underlying storage; optional colder caches when `downlevelCaches` is true.

#### Returns

[`StateManagerInterface`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/docs/interfaces/StateManagerInterface.md)

#### Implementation of

`StateManagerInterface.shallowCopy`
