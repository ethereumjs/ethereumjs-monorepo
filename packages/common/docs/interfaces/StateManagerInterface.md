[**@ethereumjs/common**](../README.md)

***

[@ethereumjs/common](../README.md) / StateManagerInterface

# Interface: StateManagerInterface

Defined in: [interfaces.ts:185](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/interfaces.ts#L185)

Core state access surface implemented by EthereumJS state managers.

Matches the `@ethereumjs/statemanager` package API.

## Properties

### originalStorageCache

> **originalStorageCache**: `object`

Defined in: [interfaces.ts:253](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/interfaces.ts#L253)

EIP-2929/EIP-2200 original storage values for the active transaction.

#### clear()

> **clear**(): `void`

##### Returns

`void`

#### get()

> **get**(`address`, `key`): `Promise`\<`Uint8Array`\<`ArrayBufferLike`\>\>

##### Parameters

###### address

[`Address`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/docs/classes/Address.md)

###### key

`Uint8Array`

##### Returns

`Promise`\<`Uint8Array`\<`ArrayBufferLike`\>\>

## Methods

### checkChunkWitnessPresent()?

> `optional` **checkChunkWitnessPresent**(`contract`, `programCounter`): `Promise`\<`boolean`\>

Defined in: [interfaces.ts:307](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/interfaces.ts#L307)

#### Parameters

##### contract

[`Address`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/docs/classes/Address.md)

##### programCounter

`number`

#### Returns

`Promise`\<`boolean`\>

***

### checkpoint()

> **checkpoint**(): `Promise`\<`void`\>

Defined in: [interfaces.ts:210](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/interfaces.ts#L210)

Open a reversible journal checkpoint (nested checkpoints supported).

#### Returns

`Promise`\<`void`\>

***

### clearCaches()

> **clearCaches**(): `void`

Defined in: [interfaces.ts:311](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/interfaces.ts#L311)

Drop in-memory caches without changing committed trie state.

#### Returns

`void`

***

### clearStorage()

> **clearStorage**(`address`): `Promise`\<`void`\>

Defined in: [interfaces.ts:207](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/interfaces.ts#L207)

Drop all slots for `address` (e.g. before `SELFDESTRUCT` cleanup).

#### Parameters

##### address

[`Address`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/docs/classes/Address.md)

#### Returns

`Promise`\<`void`\>

***

### commit()

> **commit**(): `Promise`\<`void`\>

Defined in: [interfaces.ts:212](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/interfaces.ts#L212)

Persist the top checkpoint to the parent journal level.

#### Returns

`Promise`\<`void`\>

***

### consumeBAL()?

> `optional` **consumeBAL**(`bal`, `optsOrExpectedStateRoot?`): `Promise`\<`void`\>

Defined in: [interfaces.ts:236](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/interfaces.ts#L236)

Apply an EIP-7928 block-level access list onto this state (no EVM execution).
Implementations in `@ethereumjs/statemanager` forward to the shared `consumeBAL()` helper.

#### Parameters

##### bal

`BALInput`

##### optsOrExpectedStateRoot?

`Uint8Array`\<`ArrayBufferLike`\> \| [`ConsumeBALOptions`](../type-aliases/ConsumeBALOptions.md)

#### Returns

`Promise`\<`void`\>

***

### consumeBALBatch()?

> `optional` **consumeBALBatch**(`accessLists`, `optsOrExpectedStateRoot?`): `Promise`\<`void`\>

Defined in: [interfaces.ts:244](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/interfaces.ts#L244)

Apply multiple consecutive block access lists in one pass (compacted when possible).

#### Parameters

##### accessLists

`BALInput`[]

##### optsOrExpectedStateRoot?

`Uint8Array`\<`ArrayBufferLike`\> \| [`ConsumeBALOptions`](../type-aliases/ConsumeBALOptions.md)

#### Returns

`Promise`\<`void`\>

***

### deleteAccount()

> **deleteAccount**(`address`): `Promise`\<`void`\>

Defined in: [interfaces.ts:191](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/interfaces.ts#L191)

Remove the account and its storage from the trie overlay.

#### Parameters

##### address

[`Address`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/docs/classes/Address.md)

#### Returns

`Promise`\<`void`\>

***

### dumpStorage()?

> `optional` **dumpStorage**(`address`): `Promise`\<[`StorageDump`](StorageDump.md)\>

Defined in: [interfaces.ts:230](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/interfaces.ts#L230)

#### Parameters

##### address

[`Address`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/docs/classes/Address.md)

#### Returns

`Promise`\<[`StorageDump`](StorageDump.md)\>

***

### dumpStorageRange()?

> `optional` **dumpStorageRange**(`address`, `startKey`, `limit`): `Promise`\<[`StorageRange`](StorageRange.md)\>

Defined in: [interfaces.ts:231](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/interfaces.ts#L231)

#### Parameters

##### address

[`Address`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/docs/classes/Address.md)

##### startKey

`bigint`

##### limit

`number`

#### Returns

`Promise`\<[`StorageRange`](StorageRange.md)\>

***

### generateCanonicalGenesis()?

> `optional` **generateCanonicalGenesis**(`initState`): `Promise`\<`void`\>

Defined in: [interfaces.ts:301](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/interfaces.ts#L301)

#### Parameters

##### initState

`any`

#### Returns

`Promise`\<`void`\>

***

### getAccount()

> **getAccount**(`address`): `Promise`\<`Account` \| `undefined`\>

Defined in: [interfaces.ts:187](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/interfaces.ts#L187)

Read account header fields, or `undefined` if absent.

#### Parameters

##### address

[`Address`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/docs/classes/Address.md)

#### Returns

`Promise`\<`Account` \| `undefined`\>

***

### getAppliedKey()?

> `optional` **getAppliedKey**(`address`): `Uint8Array`

Defined in: [interfaces.ts:308](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/interfaces.ts#L308)

#### Parameters

##### address

`Uint8Array`

#### Returns

`Uint8Array`

***

### getBinaryAccountSync()?

> `optional` **getBinaryAccountSync**(`addressBytes`, `target?`, `offset?`): `BinaryAccount` \| `null` \| `undefined`

Defined in: [interfaces.ts:265](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/interfaces.ts#L265)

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

`number`

#### Returns

`BinaryAccount` \| `null` \| `undefined`

***

### getCode()

> **getCode**(`address`): `Promise`\<`Uint8Array`\<`ArrayBufferLike`\>\>

Defined in: [interfaces.ts:198](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/interfaces.ts#L198)

Return deployed bytecode (empty when none).

#### Parameters

##### address

[`Address`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/docs/classes/Address.md)

#### Returns

`Promise`\<`Uint8Array`\<`ArrayBufferLike`\>\>

***

### getCodeSize()

> **getCodeSize**(`address`): `Promise`\<`number`\>

Defined in: [interfaces.ts:200](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/interfaces.ts#L200)

Byte length of code at `address` (may avoid loading full bytecode).

#### Parameters

##### address

[`Address`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/docs/classes/Address.md)

#### Returns

`Promise`\<`number`\>

***

### getCodeSync()?

> `optional` **getCodeSync**(`addressBytes`): `Uint8Array`\<`ArrayBufferLike`\> \| `undefined`

Defined in: [interfaces.ts:293](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/interfaces.ts#L293)

Resident bytecode. Empty `Uint8Array` means known empty code.
`undefined` means await `getCode`. The returned buffer aliases manager memory; callers must not write to it.

#### Parameters

##### addressBytes

`Uint8Array`

#### Returns

`Uint8Array`\<`ArrayBufferLike`\> \| `undefined`

***

### getOriginalStorageSync()?

> `optional` **getOriginalStorageSync**(`addressBytes`, `slotBytes32`): `Uint8Array`\<`ArrayBufferLike`\> \| `undefined`

Defined in: [interfaces.ts:287](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/interfaces.ts#L287)

Cached pre-transaction storage value. `undefined` on a cache miss (do not read the trie or the network).

#### Parameters

##### addressBytes

`Uint8Array`

##### slotBytes32

`Uint8Array`

#### Returns

`Uint8Array`\<`ArrayBufferLike`\> \| `undefined`

***

### getStateRoot()

> **getStateRoot**(): `Promise`\<`Uint8Array`\<`ArrayBufferLike`\>\>

Defined in: [interfaces.ts:217](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/interfaces.ts#L217)

Current world-state root hash.

#### Returns

`Promise`\<`Uint8Array`\<`ArrayBufferLike`\>\>

***

### getStorage()

> **getStorage**(`address`, `key`): `Promise`\<`Uint8Array`\<`ArrayBufferLike`\>\>

Defined in: [interfaces.ts:203](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/interfaces.ts#L203)

Read one 32-byte storage slot.

#### Parameters

##### address

[`Address`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/docs/classes/Address.md)

##### key

`Uint8Array`

#### Returns

`Promise`\<`Uint8Array`\<`ArrayBufferLike`\>\>

***

### getStorageSync()?

> `optional` **getStorageSync**(`addressBytes`, `slotBytes32`): `Uint8Array`\<`ArrayBufferLike`\> \| `undefined`

Defined in: [interfaces.ts:275](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/interfaces.ts#L275)

Resident storage value. Empty `Uint8Array` means a known zero.
`undefined` means await `getStorage`. The returned buffer aliases manager memory; callers must not write to it.

#### Parameters

##### addressBytes

`Uint8Array`

##### slotBytes32

`Uint8Array`

#### Returns

`Uint8Array`\<`ArrayBufferLike`\> \| `undefined`

***

### hasStateRoot()

> **hasStateRoot**(`root`): `Promise`\<`boolean`\>

Defined in: [interfaces.ts:221](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/interfaces.ts#L221)

Whether `root` is available locally (client sync helper).

#### Parameters

##### root

`Uint8Array`

#### Returns

`Promise`\<`boolean`\>

***

### initBinaryTreeExecutionWitness()?

> `optional` **initBinaryTreeExecutionWitness**(`blockNum`, `executionWitness?`): `void`

Defined in: [interfaces.ts:302](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/interfaces.ts#L302)

#### Parameters

##### blockNum

`bigint`

##### executionWitness?

[`BinaryTreeExecutionWitness`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/docs/interfaces/BinaryTreeExecutionWitness.md) \| `null`

#### Returns

`void`

***

### modifyAccountFields()

> **modifyAccountFields**(`address`, `accountFields`): `Promise`\<`void`\>

Defined in: [interfaces.ts:193](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/interfaces.ts#L193)

Patch selected account fields without a full read-modify-write.

#### Parameters

##### address

[`Address`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/docs/classes/Address.md)

##### accountFields

[`AccountFields`](../type-aliases/AccountFields.md)

#### Returns

`Promise`\<`void`\>

***

### putAccount()

> **putAccount**(`address`, `account?`): `Promise`\<`void`\>

Defined in: [interfaces.ts:189](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/interfaces.ts#L189)

Create or replace the account at `address`; omit `account` to clear it.

#### Parameters

##### address

[`Address`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/docs/classes/Address.md)

##### account?

`Account`

#### Returns

`Promise`\<`void`\>

***

### putBinaryAccount()?

> `optional` **putBinaryAccount**(`addressBytes`, `binary?`): `Promise`\<`void`\>

Defined in: [interfaces.ts:299](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/interfaces.ts#L299)

Write a 104-byte account, or delete when `binary` is omitted.
Materialize an `Account` only inside this method. Not used by the binary `SLOAD` / `SSTORE` loop.

#### Parameters

##### addressBytes

`Uint8Array`

##### binary?

`BinaryAccount`

#### Returns

`Promise`\<`void`\>

***

### putCode()

> **putCode**(`address`, `value`): `Promise`\<`void`\>

Defined in: [interfaces.ts:196](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/interfaces.ts#L196)

Store runtime bytecode and update `codeHash` / `codeSize` for `address`.

#### Parameters

##### address

[`Address`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/docs/classes/Address.md)

##### value

`Uint8Array`

#### Returns

`Promise`\<`void`\>

***

### putStorage()

> **putStorage**(`address`, `key`, `value`): `Promise`\<`void`\>

Defined in: [interfaces.ts:205](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/interfaces.ts#L205)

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

***

### putStorageSync()?

> `optional` **putStorageSync**(`addressBytes`, `slotBytes32`, `value`): `boolean`

Defined in: [interfaces.ts:282](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/interfaces.ts#L282)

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

***

### revert()

> **revert**(): `Promise`\<`void`\>

Defined in: [interfaces.ts:214](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/interfaces.ts#L214)

Discard changes back to the last [checkpoint](#checkpoint).

#### Returns

`Promise`\<`void`\>

***

### setStateRoot()

> **setStateRoot**(`stateRoot`, `clearCache?`): `Promise`\<`void`\>

Defined in: [interfaces.ts:219](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/interfaces.ts#L219)

Switch the manager to `stateRoot`, optionally clearing warm caches.

#### Parameters

##### stateRoot

`Uint8Array`

##### clearCache?

`boolean`

#### Returns

`Promise`\<`void`\>

***

### shallowCopy()

> **shallowCopy**(`downlevelCaches?`): `StateManagerInterface`

Defined in: [interfaces.ts:313](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/interfaces.ts#L313)

Lightweight duplicate sharing underlying storage; optional colder caches when `downlevelCaches` is true.

#### Parameters

##### downlevelCaches?

`boolean`

#### Returns

`StateManagerInterface`

***

### verifyBinaryTreePostState()?

> `optional` **verifyBinaryTreePostState**(`accessWitness`): `Promise`\<`boolean`\>

Defined in: [interfaces.ts:306](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/interfaces.ts#L306)

#### Parameters

##### accessWitness

[`BinaryTreeAccessWitnessInterface`](BinaryTreeAccessWitnessInterface.md)

#### Returns

`Promise`\<`boolean`\>
