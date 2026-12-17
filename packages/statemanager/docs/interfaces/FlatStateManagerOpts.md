[**@ethereumjs/statemanager**](../README.md)

***

[@ethereumjs/statemanager](../README.md) / FlatStateManagerOpts

# Interface: FlatStateManagerOpts

Defined in: [packages/statemanager/src/types.ts:30](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/types.ts#L30)

Options for constructing a [FlatStateManager](../classes/FlatStateManager.md).

## Remarks

Experimental: API and functionality are not yet stable and may change across releases.
Production usage should be evaluated with care depending on the use case.

## Extends

- `BaseStateManagerOpts`

## Properties

### closedBucketsMask?

> `optional` **closedBucketsMask?**: `number`

Defined in: [packages/statemanager/src/types.ts:86](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/types.ts#L86)

Bit `b` set = nibble bucket `b` is closed-world (no miss resolvers; absent key = empty).
Default `0xffff` keeps legacy full-state behavior.

***

### coldAccountBatchLookup?

> `optional` **coldAccountBatchLookup?**: (`accountHashes`) => `Promise`\<`Map`\<`string`, `Uint8Array`\<`ArrayBufferLike`\> \| `undefined`\>\>

Defined in: [packages/statemanager/src/types.ts:69](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/types.ts#L69)

Resolve many cold accounts in parallel (e.g. Ethy async journal reads) before BAL apply.

#### Parameters

##### accountHashes

`Uint8Array`\<`ArrayBufferLike`\>[]

#### Returns

`Promise`\<`Map`\<`string`, `Uint8Array`\<`ArrayBufferLike`\> \| `undefined`\>\>

***

### coldAccountLookup?

> `optional` **coldAccountLookup?**: (`accountHash`) => `Uint8Array`\<`ArrayBufferLike`\> \| `undefined`

Defined in: [packages/statemanager/src/types.ts:65](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/types.ts#L65)

Synchronous fallback when a hash is not in the hot resident set (Ethy disk journals).
Must return a 104-byte binary account or `undefined`.

#### Parameters

##### accountHash

`Uint8Array`

#### Returns

`Uint8Array`\<`ArrayBufferLike`\> \| `undefined`

***

### coldCodeLookup?

> `optional` **coldCodeLookup?**: (`codeHash`) => `Uint8Array`\<`ArrayBufferLike`\> \| `undefined`

Defined in: [packages/statemanager/src/types.ts:76](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/types.ts#L76)

Synchronous fallback when bytecode is not in the in-memory code map (Ethy disk code shards).
Must return contract bytecode or `undefined`.

#### Parameters

##### codeHash

`Uint8Array`

#### Returns

`Uint8Array`\<`ArrayBufferLike`\> \| `undefined`

***

### coldStorageLookup?

> `optional` **coldStorageLookup?**: (`accountHash`, `slotHash`) => `Uint8Array`\<`ArrayBufferLike`\> \| `undefined`

Defined in: [packages/statemanager/src/types.ts:81](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/types.ts#L81)

Synchronous fallback when a storage slot is not in the in-memory map (Ethy disk storage shards).
`slotHash` is keccak256 of the 32-byte slot key. Must return slot value bytes (≤32) or `undefined`.

#### Parameters

##### accountHash

`Uint8Array`

##### slotHash

`Uint8Array`

#### Returns

`Uint8Array`\<`ArrayBufferLike`\> \| `undefined`

***

### common?

> `optional` **common?**: [`Common`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/docs/classes/Common.md)

Defined in: [packages/statemanager/src/types.ts:14](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/types.ts#L14)

The common to use

#### Inherited from

`BaseStateManagerOpts.common`

***

### maxAccountTombstones?

> `optional` **maxAccountTombstones?**: `number`

Defined in: [packages/statemanager/src/types.ts:43](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/types.ts#L43)

Cap cached account tombstones when resident caps are enabled.

***

### maxHashToAddressEntries?

> `optional` **maxHashToAddressEntries?**: `number`

Defined in: [packages/statemanager/src/types.ts:41](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/types.ts#L41)

Cap `hash → address` reverse index when resident caps are enabled (default `200_000`).

***

### maxResidentAccounts?

> `optional` **maxResidentAccounts?**: `number`

Defined in: [packages/statemanager/src/types.ts:35](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/types.ts#L35)

Cap hot resident snap accounts (evicts unpinned keys FIFO).
Unset keeps every ingested account in memory (default for unit tests).

***

### maxResidentCodeBytes?

> `optional` **maxResidentCodeBytes?**: `number`

Defined in: [packages/statemanager/src/types.ts:39](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/types.ts#L39)

Cap total resident bytecode bytes when resident caps are enabled (default `64 MiB`).

***

### maxResidentStorageSlots?

> `optional` **maxResidentStorageSlots?**: `number`

Defined in: [packages/statemanager/src/types.ts:37](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/types.ts#L37)

Cap in-memory storage slot entries when resident caps are enabled (default `200_000`).

***

### maxStorageTombstones?

> `optional` **maxStorageTombstones?**: `number`

Defined in: [packages/statemanager/src/types.ts:45](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/types.ts#L45)

Cap cached storage tombstones when resident caps are enabled.

***

### onEvictDirtyAccount?

> `optional` **onEvictDirtyAccount?**: (`ev`) => `void`

Defined in: [packages/statemanager/src/types.ts:50](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/types.ts#L50)

Invoked synchronously before evicting a post-pivot dirty account from the arena.
Throwing aborts eviction (fail closed).

#### Parameters

##### ev

###### accountHashHex

`string`

###### binary

`Uint8Array`\<`ArrayBufferLike`\> \| `undefined`

###### epoch

`number`

#### Returns

`void`

***

### onEvictDirtyCode?

> `optional` **onEvictDirtyCode?**: (`ev`) => `void`

Defined in: [packages/statemanager/src/types.ts:60](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/types.ts#L60)

#### Parameters

##### ev

###### bytecode

`Uint8Array`

###### codeHashHex

`string`

###### epoch

`number`

#### Returns

`void`

***

### onEvictDirtyStorage?

> `optional` **onEvictDirtyStorage?**: (`ev`) => `void`

Defined in: [packages/statemanager/src/types.ts:55](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/types.ts#L55)

#### Parameters

##### ev

###### epoch

`number`

###### storageKey

`string`

###### value

`Uint8Array`\<`ArrayBufferLike`\> \| `undefined`

#### Returns

`void`

***

### resolutionPolicy?

> `optional` **resolutionPolicy?**: [`StateResolutionPolicy`](../type-aliases/StateResolutionPolicy.md)

Defined in: [packages/statemanager/src/types.ts:88](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/types.ts#L88)

Overlay / sandbox resolution policy (default `'full'`).

***

### resolveAccountMiss?

> `optional` **resolveAccountMiss?**: (`accountHash`, `policy`) => `Promise`\<[`AccountMissResult`](../type-aliases/AccountMissResult.md)\>

Defined in: [packages/statemanager/src/types.ts:89](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/types.ts#L89)

#### Parameters

##### accountHash

`Uint8Array`

##### policy

[`StateResolutionPolicy`](../type-aliases/StateResolutionPolicy.md)

#### Returns

`Promise`\<[`AccountMissResult`](../type-aliases/AccountMissResult.md)\>

***

### resolveCodeMiss?

> `optional` **resolveCodeMiss?**: (`codeHash`, `policy`) => `Promise`\<[`CodeMissResult`](../type-aliases/CodeMissResult.md)\>

Defined in: [packages/statemanager/src/types.ts:98](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/types.ts#L98)

#### Parameters

##### codeHash

`Uint8Array`

##### policy

[`StateResolutionPolicy`](../type-aliases/StateResolutionPolicy.md)

#### Returns

`Promise`\<[`CodeMissResult`](../type-aliases/CodeMissResult.md)\>

***

### resolveStorageMiss?

> `optional` **resolveStorageMiss?**: (`accountHash`, `slotHash`, `policy`) => `Promise`\<[`StorageMissResult`](../type-aliases/StorageMissResult.md)\>

Defined in: [packages/statemanager/src/types.ts:93](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/types.ts#L93)

#### Parameters

##### accountHash

`Uint8Array`

##### slotHash

`Uint8Array`

##### policy

[`StateResolutionPolicy`](../type-aliases/StateResolutionPolicy.md)

#### Returns

`Promise`\<[`StorageMissResult`](../type-aliases/StorageMissResult.md)\>
