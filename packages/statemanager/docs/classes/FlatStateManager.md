[**@ethereumjs/statemanager**](../README.md)

***

[@ethereumjs/statemanager](../README.md) / FlatStateManager

# Class: FlatStateManager

Defined in: [packages/statemanager/src/flatStateManager.ts:108](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/flatStateManager.ts#L108)

Hash-keyed in-memory state for snap sync and flat BAL application.
Implements [@ethereumjs/common!StateManagerInterface](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/docs/interfaces/StateManagerInterface.md) without Merkle roots.

## Remarks

Experimental: API and functionality are not yet stable and may change across releases.
Production usage should be evaluated with care depending on the use case.

## Implements

- [`StateManagerInterface`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/docs/interfaces/StateManagerInterface.md)

## Constructors

### Constructor

> **new FlatStateManager**(`opts?`, `parent?`): `FlatStateManager`

Defined in: [packages/statemanager/src/flatStateManager.ts:191](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/flatStateManager.ts#L191)

#### Parameters

##### opts?

[`FlatStateManagerOpts`](../interfaces/FlatStateManagerOpts.md) = `{}`

##### parent?

`FlatStateManager`

#### Returns

`FlatStateManager`

## Properties

### common?

> `readonly` `optional` **common?**: [`Common`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/docs/classes/Common.md)

Defined in: [packages/statemanager/src/flatStateManager.ts:109](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/flatStateManager.ts#L109)

***

### originalStorageCache

> **originalStorageCache**: [`OriginalStorageCache`](OriginalStorageCache.md)

Defined in: [packages/statemanager/src/flatStateManager.ts:110](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/flatStateManager.ts#L110)

EIP-2929/EIP-2200 original storage values for the active transaction.

#### Implementation of

`StateManagerInterface.originalStorageCache`

## Methods

### accountCount()

> **accountCount**(): `number`

Defined in: [packages/statemanager/src/flatStateManager.ts:1759](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/flatStateManager.ts#L1759)

Logical account total (includes cold-only snap rows).

#### Returns

`number`

***

### checkpoint()

> **checkpoint**(): `Promise`\<`void`\>

Defined in: [packages/statemanager/src/flatStateManager.ts:1277](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/flatStateManager.ts#L1277)

Open a reversible journal checkpoint (nested checkpoints supported).

#### Returns

`Promise`\<`void`\>

#### Implementation of

`StateManagerInterface.checkpoint`

***

### clearAccountsAndStorage()

> **clearAccountsAndStorage**(): `void`

Defined in: [packages/statemanager/src/flatStateManager.ts:1791](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/flatStateManager.ts#L1791)

Reset all in-memory accounts, storage, and code when discarding a stale snap pivot.

#### Returns

`void`

***

### clearCaches()

> **clearCaches**(): `void`

Defined in: [packages/statemanager/src/flatStateManager.ts:1370](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/flatStateManager.ts#L1370)

Drop in-memory caches without changing committed trie state.

#### Returns

`void`

#### Implementation of

`StateManagerInterface.clearCaches`

***

### clearStorage()

> **clearStorage**(`address`): `Promise`\<`void`\>

Defined in: [packages/statemanager/src/flatStateManager.ts:1267](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/flatStateManager.ts#L1267)

Drop all slots for `address` (e.g. before `SELFDESTRUCT` cleanup).

#### Parameters

##### address

[`Address`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/docs/classes/Address.md)

#### Returns

`Promise`\<`void`\>

#### Implementation of

`StateManagerInterface.clearStorage`

***

### closedBucketsMask()

> **closedBucketsMask**(): `number`

Defined in: [packages/statemanager/src/flatStateManager.ts:254](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/flatStateManager.ts#L254)

#### Returns

`number`

***

### commit()

> **commit**(): `Promise`\<`void`\>

Defined in: [packages/statemanager/src/flatStateManager.ts:1307](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/flatStateManager.ts#L1307)

Persist the top checkpoint to the parent journal level.

#### Returns

`Promise`\<`void`\>

#### Implementation of

`StateManagerInterface.commit`

***

### consumeBAL()

> **consumeBAL**(`bal`, `optsOrExpectedStateRoot?`): `Promise`\<`void`\>

Defined in: [packages/statemanager/src/flatStateManager.ts:1564](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/flatStateManager.ts#L1564)

Apply an EIP-7928 block-level access list onto this state (no EVM execution).
Implementations in `@ethereumjs/statemanager` forward to the shared `consumeBAL()` helper.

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

Defined in: [packages/statemanager/src/flatStateManager.ts:1580](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/flatStateManager.ts#L1580)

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

Defined in: [packages/statemanager/src/flatStateManager.ts:1113](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/flatStateManager.ts#L1113)

Remove the account and its storage from the trie overlay.

#### Parameters

##### address

[`Address`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/docs/classes/Address.md)

#### Returns

`Promise`\<`void`\>

#### Implementation of

`StateManagerInterface.deleteAccount`

***

### effectivePolicy()

> **effectivePolicy**(): [`StateResolutionPolicy`](../type-aliases/StateResolutionPolicy.md)

Defined in: [packages/statemanager/src/flatStateManager.ts:250](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/flatStateManager.ts#L250)

#### Returns

[`StateResolutionPolicy`](../type-aliases/StateResolutionPolicy.md)

***

### flush()

> **flush**(): `Promise`\<`void`\>

Defined in: [packages/statemanager/src/flatStateManager.ts:1368](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/flatStateManager.ts#L1368)

No-op: hot state lives in arena/maps until explicitly checkpointed.

#### Returns

`Promise`\<`void`\>

***

### forgetUnresolvedKeys()

> **forgetUnresolvedKeys**(`unresolved`): `void`

Defined in: [packages/statemanager/src/flatStateManager.ts:1123](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/flatStateManager.ts#L1123)

Evict open-world BAL undo keys from resident cache without tombstones or dirty flush.
Used after [revertBalUndo](../functions/revertBalUndo.md) when [BalUndoFrame.unresolved](../type-aliases/BalUndoFrame.md#unresolved) keys were left at post-block values.

#### Parameters

##### unresolved

[`BalUnresolvedUndo`](../type-aliases/BalUnresolvedUndo.md) \| `undefined`

#### Returns

`void`

***

### getAccount()

> **getAccount**(`address`): `Promise`\<`Account` \| `undefined`\>

Defined in: [packages/statemanager/src/flatStateManager.ts:1096](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/flatStateManager.ts#L1096)

Read account header fields, or `undefined` if absent.

#### Parameters

##### address

[`Address`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/docs/classes/Address.md)

#### Returns

`Promise`\<`Account` \| `undefined`\>

#### Implementation of

`StateManagerInterface.getAccount`

***

### getAccountByHash()

> **getAccountByHash**(`accountHash`): `Account` \| `undefined`

Defined in: [packages/statemanager/src/flatStateManager.ts:1612](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/flatStateManager.ts#L1612)

Lookup by 32-byte account hash (snap sync).

#### Parameters

##### accountHash

`Uint8Array`

#### Returns

`Account` \| `undefined`

***

### getBinaryAccountByHash()

> **getBinaryAccountByHash**(`accountHash`): `BinaryAccount` \| `undefined`

Defined in: [packages/statemanager/src/flatStateManager.ts:1705](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/flatStateManager.ts#L1705)

Lookup by account hash without materializing an Account.

#### Parameters

##### accountHash

`Uint8Array`

#### Returns

`BinaryAccount` \| `undefined`

***

### getBinaryAccountSync()

> **getBinaryAccountSync**(`addressBytes`, `target?`, `offset?`): `BinaryAccount` \| `null` \| `undefined`

Defined in: [packages/statemanager/src/flatStateManager.ts:1872](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/flatStateManager.ts#L1872)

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

Defined in: [packages/statemanager/src/flatStateManager.ts:1169](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/flatStateManager.ts#L1169)

Return deployed bytecode (empty when none).

#### Parameters

##### address

[`Address`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/docs/classes/Address.md)

#### Returns

`Promise`\<`Uint8Array`\<`ArrayBufferLike`\>\>

#### Implementation of

`StateManagerInterface.getCode`

***

### getCodeByHash()

> **getCodeByHash**(`codeHash`): `Uint8Array`\<`ArrayBufferLike`\> \| `undefined`

Defined in: [packages/statemanager/src/flatStateManager.ts:1730](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/flatStateManager.ts#L1730)

Bytecode blob keyed by snap `codeHash` (32 bytes).

#### Parameters

##### codeHash

`Uint8Array`

#### Returns

`Uint8Array`\<`ArrayBufferLike`\> \| `undefined`

***

### getCodeSize()

> **getCodeSize**(`address`): `Promise`\<`number`\>

Defined in: [packages/statemanager/src/flatStateManager.ts:1203](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/flatStateManager.ts#L1203)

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

> **getCodeSync**(`addressBytes`): `Uint8Array`\<`ArrayBufferLike`\> \| `undefined`

Defined in: [packages/statemanager/src/flatStateManager.ts:1933](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/flatStateManager.ts#L1933)

Resident bytecode. Empty `Uint8Array` means known empty code.
`undefined` means await `getCode`. The returned buffer aliases manager memory; callers must not write to it.

#### Parameters

##### addressBytes

`Uint8Array`

#### Returns

`Uint8Array`\<`ArrayBufferLike`\> \| `undefined`

#### Implementation of

`StateManagerInterface.getCodeSync`

***

### getOriginalStorageSync()

> **getOriginalStorageSync**(`addressBytes`, `slotBytes32`): `Uint8Array`\<`ArrayBufferLike`\> \| `undefined`

Defined in: [packages/statemanager/src/flatStateManager.ts:1921](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/flatStateManager.ts#L1921)

Cached pre-transaction storage value. `undefined` on a cache miss (do not read the trie or the network).

#### Parameters

##### addressBytes

`Uint8Array`

##### slotBytes32

`Uint8Array`

#### Returns

`Uint8Array`\<`ArrayBufferLike`\> \| `undefined`

#### Implementation of

`StateManagerInterface.getOriginalStorageSync`

***

### getStateRoot()

> **getStateRoot**(): `Promise`\<`Uint8Array`\<`ArrayBufferLike`\>\>

Defined in: [packages/statemanager/src/flatStateManager.ts:1599](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/flatStateManager.ts#L1599)

Current world-state root hash.

#### Returns

`Promise`\<`Uint8Array`\<`ArrayBufferLike`\>\>

#### Implementation of

`StateManagerInterface.getStateRoot`

***

### getStorage()

> **getStorage**(`address`, `key`): `Promise`\<`Uint8Array`\<`ArrayBufferLike`\>\>

Defined in: [packages/statemanager/src/flatStateManager.ts:1207](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/flatStateManager.ts#L1207)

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

### getStorageByHash()

> **getStorageByHash**(`accountHash`, `slotHash`): `Uint8Array`\<`ArrayBufferLike`\> \| `undefined`

Defined in: [packages/statemanager/src/flatStateManager.ts:1753](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/flatStateManager.ts#L1753)

Storage slot value keyed by `accountHash` (32B) and `slotHash` (32B), including cold disk hydrate.

#### Parameters

##### accountHash

`Uint8Array`

##### slotHash

`Uint8Array`

#### Returns

`Uint8Array`\<`ArrayBufferLike`\> \| `undefined`

***

### getStorageSync()

> **getStorageSync**(`addressBytes`, `slotBytes32`): `Uint8Array`\<`ArrayBufferLike`\> \| `undefined`

Defined in: [packages/statemanager/src/flatStateManager.ts:1886](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/flatStateManager.ts#L1886)

Resident storage value. Empty `Uint8Array` means a known zero.
`undefined` means await `getStorage`. The returned buffer aliases manager memory; callers must not write to it.

#### Parameters

##### addressBytes

`Uint8Array`

##### slotBytes32

`Uint8Array`

#### Returns

`Uint8Array`\<`ArrayBufferLike`\> \| `undefined`

#### Implementation of

`StateManagerInterface.getStorageSync`

***

### hasCodeInMemory()

> **hasCodeInMemory**(`codeHash`): `boolean`

Defined in: [packages/statemanager/src/flatStateManager.ts:1738](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/flatStateManager.ts#L1738)

True when bytecode for `codeHash` is already resident in RAM (this layer or
any parent frame), without triggering `coldCodeLookup` disk hydration.

#### Parameters

##### codeHash

`Uint8Array`

#### Returns

`boolean`

***

### hasStateRoot()

> **hasStateRoot**(): `Promise`\<`boolean`\>

Defined in: [packages/statemanager/src/flatStateManager.ts:1607](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/flatStateManager.ts#L1607)

Whether `root` is available locally (client sync helper).

#### Returns

`Promise`\<`boolean`\>

#### Implementation of

`StateManagerInterface.hasStateRoot`

***

### hydrateColdAccountsBatch()

> **hydrateColdAccountsBatch**(`entries`): `void`

Defined in: [packages/statemanager/src/flatStateManager.ts:1424](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/flatStateManager.ts#L1424)

Prefetch cold journal rows into the resident arena (hash keys are unprefixed hex).

#### Parameters

##### entries

`Iterable`\<\[`string`, `Uint8Array`\<`ArrayBufferLike`\> \| `undefined`\]\>

#### Returns

`void`

***

### markAccountEmpty()

> **markAccountEmpty**(`accountHash`): `void`

Defined in: [packages/statemanager/src/flatStateManager.ts:289](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/flatStateManager.ts#L289)

#### Parameters

##### accountHash

`Uint8Array`

#### Returns

`void`

***

### markBucketClosed()

> **markBucketClosed**(`bucketIndex`): `void`

Defined in: [packages/statemanager/src/flatStateManager.ts:266](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/flatStateManager.ts#L266)

#### Parameters

##### bucketIndex

`number`

#### Returns

`void`

***

### markStorageEmpty()

> **markStorageEmpty**(`accountHash`, `slotHash`): `void`

Defined in: [packages/statemanager/src/flatStateManager.ts:303](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/flatStateManager.ts#L303)

#### Parameters

##### accountHash

`Uint8Array`

##### slotHash

`Uint8Array`

#### Returns

`void`

***

### modifyAccountFields()

> **modifyAccountFields**(`address`, `accountFields`): `Promise`\<`void`\>

Defined in: [packages/statemanager/src/flatStateManager.ts:1164](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/flatStateManager.ts#L1164)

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

### overlayMutations()

> **overlayMutations**(): `object`

Defined in: [packages/statemanager/src/flatStateManager.ts:1394](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/flatStateManager.ts#L1394)

Overlay-only write set for sandbox microscopes ([FlatStateManager.shallowCopy](#shallowcopy) children).
Root managers return empty lists — no parent or disk scan.

#### Returns

`object`

##### accounts

> **accounts**: `object`[]

##### storage

> **storage**: `object`[]

***

### putAccount()

> **putAccount**(`address`, `account?`): `Promise`\<`void`\>

Defined in: [packages/statemanager/src/flatStateManager.ts:1104](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/flatStateManager.ts#L1104)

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

Defined in: [packages/statemanager/src/flatStateManager.ts:1949](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/flatStateManager.ts#L1949)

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

Defined in: [packages/statemanager/src/flatStateManager.ts:1193](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/flatStateManager.ts#L1193)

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

### putCodeByHash()

> **putCodeByHash**(`codeHash`, `code`, `opts?`): `void`

Defined in: [packages/statemanager/src/flatStateManager.ts:1725](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/flatStateManager.ts#L1725)

#### Parameters

##### codeHash

`Uint8Array`

##### code

`Uint8Array`

##### opts?

###### clean?

`boolean`

#### Returns

`void`

***

### putSnapAccountsBatch()

> **putSnapAccountsBatch**(`entries`): `void`

Defined in: [packages/statemanager/src/flatStateManager.ts:1616](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/flatStateManager.ts#L1616)

#### Parameters

##### entries

`object`[]

#### Returns

`void`

***

### putSnapBinaryAccountsBatch()

> **putSnapBinaryAccountsBatch**(`entries`): `void`

Defined in: [packages/statemanager/src/flatStateManager.ts:1635](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/flatStateManager.ts#L1635)

Batch-ingest snap accounts as 104-byte binary records (Binary EVM / snap sync fast path).

Prefer this over [FlatStateManager.putSnapAccountsBatch](#putsnapaccountsbatch) when upstream already ships
@ethereumjs/util!BinaryAccount slabs.

#### Parameters

##### entries

`object`[]

#### Returns

`void`

***

### putSnapBinaryAccountsFromSlab()

> **putSnapBinaryAccountsFromSlab**(`slab`): `void`

Defined in: [packages/statemanager/src/flatStateManager.ts:1658](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/flatStateManager.ts#L1658)

Ingest a contiguous slab of verified snap rows (`32`-byte hash + `104`-byte binary each).

#### Parameters

##### slab

`Uint8Array`

#### Returns

`void`

***

### putSnapStorageBatch()

> **putSnapStorageBatch**(`accountHash`, `slots`, `opts?`): `void`

Defined in: [packages/statemanager/src/flatStateManager.ts:1709](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/flatStateManager.ts#L1709)

#### Parameters

##### accountHash

`Uint8Array`

##### slots

`object`[]

##### opts?

###### clean?

`boolean`

#### Returns

`void`

***

### putStorage()

> **putStorage**(`address`, `key`, `value`): `Promise`\<`void`\>

Defined in: [packages/statemanager/src/flatStateManager.ts:1251](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/flatStateManager.ts#L1251)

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

Defined in: [packages/statemanager/src/flatStateManager.ts:1906](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/flatStateManager.ts#L1906)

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

### residentAccountCount()

> **residentAccountCount**(): `number`

Defined in: [packages/statemanager/src/flatStateManager.ts:1774](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/flatStateManager.ts#L1774)

Hot resident accounts in arena pages (root only).

#### Returns

`number`

***

### revert()

> **revert**(): `Promise`\<`void`\>

Defined in: [packages/statemanager/src/flatStateManager.ts:1315](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/flatStateManager.ts#L1315)

Discard changes back to the last [checkpoint](#checkpoint).

#### Returns

`Promise`\<`void`\>

#### Implementation of

`StateManagerInterface.revert`

***

### root()

> **root**(): `FlatStateManager`

Defined in: [packages/statemanager/src/flatStateManager.ts:244](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/flatStateManager.ts#L244)

Root manager (mask, hooks, proven-empty tombstones).

#### Returns

`FlatStateManager`

***

### sampleAccounts()

> **sampleAccounts**(`opts?`): [`FlatAccountSample`](../type-aliases/FlatAccountSample.md)[]

Defined in: [packages/statemanager/src/flatStateManager.ts:1971](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/flatStateManager.ts#L1971)

#### Parameters

##### opts?

###### limit?

`number`

###### prefixHex?

`string`

###### sortByBalanceDesc?

`boolean`

#### Returns

[`FlatAccountSample`](../type-aliases/FlatAccountSample.md)[]

***

### setClosedBucketsMask()

> **setClosedBucketsMask**(`mask`): `void`

Defined in: [packages/statemanager/src/flatStateManager.ts:258](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/flatStateManager.ts#L258)

#### Parameters

##### mask

`number`

#### Returns

`void`

***

### setDirtyEpoch()

> **setDirtyEpoch**(`blockNumber`): `void`

Defined in: [packages/statemanager/src/flatStateManager.ts:238](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/flatStateManager.ts#L238)

Ethy sets this immediately before applying a verified BAL at `blockNumber`.

#### Parameters

##### blockNumber

`number`

#### Returns

`void`

***

### setStateRoot()

> **setStateRoot**(): `Promise`\<`void`\>

Defined in: [packages/statemanager/src/flatStateManager.ts:1603](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/flatStateManager.ts#L1603)

Switch the manager to `stateRoot`, optionally clearing warm caches.

#### Returns

`Promise`\<`void`\>

#### Implementation of

`StateManagerInterface.setStateRoot`

***

### setSyncedAccountCount()

> **setSyncedAccountCount**(`count`): `void`

Defined in: [packages/statemanager/src/flatStateManager.ts:1782](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/flatStateManager.ts#L1782)

Set logical synced total after tail resume (does not double-count tail warmup).

#### Parameters

##### count

`number`

#### Returns

`void`

***

### shallowCopy()

> **shallowCopy**(`downlevelCachesOrOpts?`): [`StateManagerInterface`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/docs/interfaces/StateManagerInterface.md)

Defined in: [packages/statemanager/src/flatStateManager.ts:1374](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/flatStateManager.ts#L1374)

Lightweight duplicate sharing underlying storage; optional colder caches when `downlevelCaches` is true.

#### Parameters

##### downlevelCachesOrOpts?

`boolean` \| \{ `resolutionPolicy?`: [`StateResolutionPolicy`](../type-aliases/StateResolutionPolicy.md); \}

#### Returns

[`StateManagerInterface`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/docs/interfaces/StateManagerInterface.md)

#### Implementation of

`StateManagerInterface.shallowCopy`

***

### trimUnpinnedResident()

> **trimUnpinnedResident**(`maxKeep`): `number`

Defined in: [packages/statemanager/src/flatStateManager.ts:1966](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/flatStateManager.ts#L1966)

Evict unpinned residents down to `maxKeep` (memory watchdog). Returns slots freed.

#### Parameters

##### maxKeep

`number`

#### Returns

`number`
