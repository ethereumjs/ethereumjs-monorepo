[**@ethereumjs/statemanager**](../README.md)

***

[@ethereumjs/statemanager](../README.md) / MerkleStateManager

# Class: MerkleStateManager

Defined in: [packages/statemanager/src/merkleStateManager.ts:70](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/merkleStateManager.ts#L70)

Default [@ethereumjs/common!StateManagerInterface](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/docs/interfaces/StateManagerInterface.md) implementation for the VM.

The state manager abstracts from the underlying data store
by providing higher level access to accounts, contract code
and storage slots.

The default state manager implementation uses a
`@ethereumjs/mpt` trie as a data backend.

For dependency-free in-memory state use [SimpleStateManager](SimpleStateManager.md); for snap-scale binary
ingestion use experimental [FlatStateManager](FlatStateManager.md); for JSON-RPC pinned reads use
[RPCStateManager](RPCStateManager.md); for EIP-7864 binary trees use experimental
[StatefulBinaryTreeStateManager](StatefulBinaryTreeStateManager.md).

## Implements

- [`StateManagerInterface`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/docs/interfaces/StateManagerInterface.md)

## Constructors

### Constructor

> **new MerkleStateManager**(`opts?`): `MerkleStateManager`

Defined in: [packages/statemanager/src/merkleStateManager.ts:101](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/merkleStateManager.ts#L101)

Instantiate a Merkle-backed state manager.

#### Parameters

##### opts?

[`MerkleStateManagerOpts`](../interfaces/MerkleStateManagerOpts.md) = `{}`

#### Returns

`MerkleStateManager`

## Properties

### common

> `readonly` **common**: [`Common`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/docs/classes/Common.md)

Defined in: [packages/statemanager/src/merkleStateManager.ts:82](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/merkleStateManager.ts#L82)

***

### originalStorageCache

> **originalStorageCache**: [`OriginalStorageCache`](OriginalStorageCache.md)

Defined in: [packages/statemanager/src/merkleStateManager.ts:74](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/merkleStateManager.ts#L74)

EIP-2929/EIP-2200 original storage values for the active transaction.

#### Implementation of

`StateManagerInterface.originalStorageCache`

## Methods

### checkpoint()

> **checkpoint**(): `Promise`\<`void`\>

Defined in: [packages/statemanager/src/merkleStateManager.ts:450](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/merkleStateManager.ts#L450)

Checkpoints the current state of this [@ethereumjs/common!StateManagerInterface](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/docs/interfaces/StateManagerInterface.md) instance.
State changes that follow can then be committed by calling
`commit` or `reverted` by calling rollback.

#### Returns

`Promise`\<`void`\>

#### Implementation of

`StateManagerInterface.checkpoint`

***

### clearCaches()

> **clearCaches**(): `void`

Defined in: [packages/statemanager/src/merkleStateManager.ts:776](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/merkleStateManager.ts#L776)

Clears all underlying caches

#### Returns

`void`

#### Implementation of

`StateManagerInterface.clearCaches`

***

### clearStorage()

> **clearStorage**(`address`): `Promise`\<`void`\>

Defined in: [packages/statemanager/src/merkleStateManager.ts:433](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/merkleStateManager.ts#L433)

Clears all storage entries for the account corresponding to `address`.

#### Parameters

##### address

[`Address`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/docs/classes/Address.md)

Address to clear the storage of

#### Returns

`Promise`\<`void`\>

#### Implementation of

`StateManagerInterface.clearStorage`

***

### commit()

> **commit**(): `Promise`\<`void`\>

Defined in: [packages/statemanager/src/merkleStateManager.ts:460](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/merkleStateManager.ts#L460)

Commits the current change-set to the instance since the
last call to checkpoint.

#### Returns

`Promise`\<`void`\>

#### Implementation of

`StateManagerInterface.commit`

***

### consumeBAL()

> **consumeBAL**(`bal`, `optsOrExpectedStateRoot?`): `Promise`\<`void`\>

Defined in: [packages/statemanager/src/merkleStateManager.ts:793](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/merkleStateManager.ts#L793)

Apply an EIP-7928 BAL onto this state. See [consumeBAL](#consumebal).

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

Defined in: [packages/statemanager/src/merkleStateManager.ts:800](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/merkleStateManager.ts#L800)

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

Defined in: [packages/statemanager/src/merkleStateManager.ts:189](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/merkleStateManager.ts#L189)

Deletes an account from state under the provided `address`.

#### Parameters

##### address

[`Address`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/docs/classes/Address.md)

Address of the account which should be deleted

#### Returns

`Promise`\<`void`\>

#### Implementation of

`StateManagerInterface.deleteAccount`

***

### dumpStorage()

> **dumpStorage**(`address`): `Promise`\<`StorageDump`\>

Defined in: [packages/statemanager/src/merkleStateManager.ts:591](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/merkleStateManager.ts#L591)

Dumps the RLP-encoded storage values for an `account` specified by `address`.

#### Parameters

##### address

[`Address`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/docs/classes/Address.md)

Account whose storage should be dumped

#### Returns

`Promise`\<`StorageDump`\>

Hex-keyed map of storage slots (values as unprefixed hex strings)

#### Implementation of

`StateManagerInterface.dumpStorage`

***

### dumpStorageRange()

> **dumpStorageRange**(`address`, `startKey`, `limit`): `Promise`\<[`StorageRange`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/docs/interfaces/StorageRange.md)\>

Defined in: [packages/statemanager/src/merkleStateManager.ts:612](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/merkleStateManager.ts#L612)

Dumps a limited number of RLP-encoded storage values for an account specified by `address`,
starting from `startKey` or greater.

#### Parameters

##### address

[`Address`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/docs/classes/Address.md)

The address of the `account` to return storage for.

##### startKey

`bigint`

The bigint representation of the smallest storage key that will be returned.
*

##### limit

`number`

Maximum number of storage entries to return
*

#### Returns

`Promise`\<[`StorageRange`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/docs/interfaces/StorageRange.md)\>

[@ethereumjs/common!StorageRange](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/docs/interfaces/StorageRange.md) with at most `limit` entries and optional `nextKey`

#### Implementation of

`StateManagerInterface.dumpStorageRange`

***

### flush()

> **flush**(): `Promise`\<`void`\>

Defined in: [packages/statemanager/src/merkleStateManager.ts:501](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/merkleStateManager.ts#L501)

Persist warmed account/code cache entries into the MPT and storage tries.

Called automatically when the outermost [MerkleStateManager.commit](#commit) or
[MerkleStateManager.revert](#revert) drops the checkpoint count to zero.

#### Returns

`Promise`\<`void`\>

***

### generateCanonicalGenesis()

> **generateCanonicalGenesis**(`initState`): `Promise`\<`void`\>

Defined in: [packages/statemanager/src/merkleStateManager.ts:648](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/merkleStateManager.ts#L648)

Initializes the provided genesis state into the state trie.
Will error if there are uncommitted checkpoints on the instance.

#### Parameters

##### initState

`any`

address -> balance | [balance, code, storage]

#### Returns

`Promise`\<`void`\>

#### Implementation of

`StateManagerInterface.generateCanonicalGenesis`

***

### getAccount()

> **getAccount**(`address`): `Promise`\<`Account` \| `undefined`\>

Defined in: [packages/statemanager/src/merkleStateManager.ts:128](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/merkleStateManager.ts#L128)

Gets the account associated with `address` or `undefined` if account does not exist

#### Parameters

##### address

[`Address`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/docs/classes/Address.md)

Address of the `account` to get

#### Returns

`Promise`\<`Account` \| `undefined`\>

#### Implementation of

`StateManagerInterface.getAccount`

***

### getAppliedKey()

> **getAppliedKey**(`address`): `Uint8Array`

Defined in: [packages/statemanager/src/merkleStateManager.ts:786](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/merkleStateManager.ts#L786)

Returns the applied key for a given address
Used for saving preimages

#### Parameters

##### address

`Uint8Array`

Address bytes used for preimage recording

#### Returns

`Uint8Array`

Key after trie key hashing (e.g. keccak of the address)

#### Implementation of

`StateManagerInterface.getAppliedKey`

***

### getBinaryAccountSync()

> **getBinaryAccountSync**(`addressBytes`, `target?`, `offset?`): `BinaryAccount` \| `null` \| `undefined`

Defined in: [packages/statemanager/src/merkleStateManager.ts:728](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/merkleStateManager.ts#L728)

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

Defined in: [packages/statemanager/src/merkleStateManager.ts:232](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/merkleStateManager.ts#L232)

Gets the code corresponding to the provided `address`.

#### Parameters

##### address

[`Address`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/docs/classes/Address.md)

Address to get the code for

#### Returns

`Promise`\<`Uint8Array`\<`ArrayBufferLike`\>\>

Contract bytecode, or an empty array when no code is stored

#### Implementation of

`StateManagerInterface.getCode`

***

### getCodeSize()

> **getCodeSize**(`address`): `Promise`\<`number`\>

Defined in: [packages/statemanager/src/merkleStateManager.ts:253](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/merkleStateManager.ts#L253)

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

Defined in: [packages/statemanager/src/merkleStateManager.ts:757](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/merkleStateManager.ts#L757)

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

Defined in: [packages/statemanager/src/merkleStateManager.ts:766](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/merkleStateManager.ts#L766)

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

Defined in: [packages/statemanager/src/merkleStateManager.ts:557](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/merkleStateManager.ts#L557)

Gets the state-root of the Merkle-Patricia trie representation
of the state of this manager. Will error if there are uncommitted
checkpoints on the instance.

#### Returns

`Promise`\<`Uint8Array`\<`ArrayBufferLike`\>\>

Account trie root hash

#### Implementation of

`StateManagerInterface.getStateRoot`

***

### getStorage()

> **getStorage**(`address`, `key`): `Promise`\<`Uint8Array`\<`ArrayBufferLike`\>\>

Defined in: [packages/statemanager/src/merkleStateManager.ts:326](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/merkleStateManager.ts#L326)

Gets the storage value associated with the provided `address` and `key`. This method returns
the shortest representation of the stored value.

#### Parameters

##### address

[`Address`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/docs/classes/Address.md)

Address of the account to get the storage for

##### key

`Uint8Array`

Key in the account's storage to get the value for. Must be 32 bytes long.

#### Returns

`Promise`\<`Uint8Array`\<`ArrayBufferLike`\>\>

- The storage value for the account
corresponding to the provided address at the provided key.
If this does not exist an empty `Uint8Array` is returned.

#### Implementation of

`StateManagerInterface.getStorage`

***

### getStorageSync()

> **getStorageSync**(`addressBytes`, `slotBytes32`): `Uint8Array`\<`ArrayBufferLike`\> \| `undefined`

Defined in: [packages/statemanager/src/merkleStateManager.ts:743](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/merkleStateManager.ts#L743)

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

### hasStateRoot()

> **hasStateRoot**(`root`): `Promise`\<`boolean`\>

Defined in: [packages/statemanager/src/merkleStateManager.ts:684](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/merkleStateManager.ts#L684)

Checks whether there is a state corresponding to a stateRoot

#### Parameters

##### root

`Uint8Array`

#### Returns

`Promise`\<`boolean`\>

#### Implementation of

`StateManagerInterface.hasStateRoot`

***

### modifyAccountFields()

> **modifyAccountFields**(`address`, `accountFields`): `Promise`\<`void`\>

Defined in: [packages/statemanager/src/merkleStateManager.ts:181](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/merkleStateManager.ts#L181)

Gets the account associated with `address`, modifies the given account
fields, then saves the account into state. Account fields can include
`nonce`, `balance`, `storageRoot`, and `codeHash`.

#### Parameters

##### address

[`Address`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/docs/classes/Address.md)

Address of the account to modify

##### accountFields

`AccountFields`

Object containing account fields and values to modify

#### Returns

`Promise`\<`void`\>

#### Implementation of

`StateManagerInterface.modifyAccountFields`

***

### putAccount()

> **putAccount**(`address`, `account`): `Promise`\<`void`\>

Defined in: [packages/statemanager/src/merkleStateManager.ts:148](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/merkleStateManager.ts#L148)

Saves an account into state under the provided `address`.

#### Parameters

##### address

[`Address`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/docs/classes/Address.md)

Address under which to store `account`

##### account

`Account` \| `undefined`

The account to store or undefined if to be deleted

#### Returns

`Promise`\<`void`\>

#### Implementation of

`StateManagerInterface.putAccount`

***

### putCode()

> **putCode**(`address`, `value`): `Promise`\<`void`\>

Defined in: [packages/statemanager/src/merkleStateManager.ts:207](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/merkleStateManager.ts#L207)

Adds `value` to the state trie as code, and sets `codeHash` on the account
corresponding to `address` to reference this.

#### Parameters

##### address

[`Address`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/docs/classes/Address.md)

Address of the `account` to add the `code` for

##### value

`Uint8Array`

The value of the `code`

#### Returns

`Promise`\<`void`\>

#### Implementation of

`StateManagerInterface.putCode`

***

### putStorage()

> **putStorage**(`address`, `key`, `value`): `Promise`\<`void`\>

Defined in: [packages/statemanager/src/merkleStateManager.ts:410](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/merkleStateManager.ts#L410)

Adds value to the state trie for the `account`
corresponding to `address` at the provided `key`.

#### Parameters

##### address

[`Address`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/docs/classes/Address.md)

Address to set a storage value for

##### key

`Uint8Array`

Key to set the value at. Must be 32 bytes long.

##### value

`Uint8Array`

Value to set at `key` for account corresponding to `address`.
Cannot be more than 32 bytes. Leading zeros are stripped.
If it is a empty or filled with zeros, deletes the value.

#### Returns

`Promise`\<`void`\>

#### Implementation of

`StateManagerInterface.putStorage`

***

### revert()

> **revert**(): `Promise`\<`void`\>

Defined in: [packages/statemanager/src/merkleStateManager.ts:480](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/merkleStateManager.ts#L480)

Reverts the current change-set to the instance since the
last call to checkpoint.

#### Returns

`Promise`\<`void`\>

#### Implementation of

`StateManagerInterface.revert`

***

### setStateRoot()

> **setStateRoot**(`stateRoot`, `clearCache?`): `Promise`\<`void`\>

Defined in: [packages/statemanager/src/merkleStateManager.ts:569](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/merkleStateManager.ts#L569)

Sets the state of the instance to that represented
by the provided `stateRoot`. Will error if there are uncommitted
checkpoints on the instance or if the state root does not exist in
the state trie.

#### Parameters

##### stateRoot

`Uint8Array`

The state-root to reset the instance to

##### clearCache?

`boolean` = `true`

#### Returns

`Promise`\<`void`\>

#### Implementation of

`StateManagerInterface.setStateRoot`

***

### shallowCopy()

> **shallowCopy**(`downlevelCaches?`): `MerkleStateManager`

Defined in: [packages/statemanager/src/merkleStateManager.ts:710](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/merkleStateManager.ts#L710)

Copies the current MerkleStateManager at the last fully committed point.
at the last fully committed point, i.e. as if all current
checkpoints were reverted.

Caches are downleveled (so: adopted for short-term usage)
by default.

This means in particular:
1. For caches instantiated as an LRU cache type
the copy() method will instantiate with an ORDERED_MAP cache
instead, since copied instances are mostly used in
short-term usage contexts and LRU cache instantiation would create
a large overhead here.
2. The underlying trie object is initialized with 0 cache size

Both adoptions can be deactivated by setting `downlevelCaches` to
`false`.

Cache values are generally not copied along regardless of the
`downlevelCaches` setting.

#### Parameters

##### downlevelCaches?

`boolean` = `true`

#### Returns

`MerkleStateManager`

#### Implementation of

`StateManagerInterface.shallowCopy`
