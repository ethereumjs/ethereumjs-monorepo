[**@ethereumjs/statemanager**](../README.md)

***

[@ethereumjs/statemanager](../README.md) / RPCStateManager

# Class: RPCStateManager

Defined in: [packages/statemanager/src/rpcStateManager.ts:40](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/rpcStateManager.ts#L40)

State manager backed by an Ethereum JSON-RPC provider.

Reads account and storage data via `eth_getProof` / related RPC methods at a
fixed block tag. Suitable for simulations against live or archive nodes.

## Implements

- [`StateManagerInterface`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/docs/interfaces/StateManagerInterface.md)

## Constructors

### Constructor

> **new RPCStateManager**(`opts`): `RPCStateManager`

Defined in: [packages/statemanager/src/rpcStateManager.ts:50](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/rpcStateManager.ts#L50)

#### Parameters

##### opts

[`RPCStateManagerOpts`](../interfaces/RPCStateManagerOpts.md)

#### Returns

`RPCStateManager`

## Properties

### common

> `readonly` **common**: [`Common`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/docs/classes/Common.md)

Defined in: [packages/statemanager/src/rpcStateManager.ts:48](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/rpcStateManager.ts#L48)

***

### originalStorageCache

> **originalStorageCache**: [`OriginalStorageCache`](OriginalStorageCache.md)

Defined in: [packages/statemanager/src/rpcStateManager.ts:44](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/rpcStateManager.ts#L44)

EIP-2929/EIP-2200 original storage values for the active transaction.

#### Implementation of

`StateManagerInterface.originalStorageCache`

## Methods

### checkpoint()

> **checkpoint**(): `Promise`\<`void`\>

Defined in: [packages/statemanager/src/rpcStateManager.ts:318](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/rpcStateManager.ts#L318)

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

Defined in: [packages/statemanager/src/rpcStateManager.ts:100](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/rpcStateManager.ts#L100)

Clears the internal cache so all accounts, contract code, and storage slots will
initially be retrieved from the provider

#### Returns

`void`

#### Implementation of

`StateManagerInterface.clearCaches`

***

### clearStorage()

> **clearStorage**(`address`): `Promise`\<`void`\>

Defined in: [packages/statemanager/src/rpcStateManager.ts:184](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/rpcStateManager.ts#L184)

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

Defined in: [packages/statemanager/src/rpcStateManager.ts:328](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/rpcStateManager.ts#L328)

Commits the current change-set to the instance since the
last call to checkpoint.

Partial implementation, called from the subclass.

#### Returns

`Promise`\<`void`\>

#### Implementation of

`StateManagerInterface.commit`

***

### consumeBAL()

> **consumeBAL**(`bal`, `optsOrExpectedStateRoot?`): `Promise`\<`void`\>

Defined in: [packages/statemanager/src/rpcStateManager.ts:359](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/rpcStateManager.ts#L359)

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

Defined in: [packages/statemanager/src/rpcStateManager.ts:369](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/rpcStateManager.ts#L369)

Merge and apply multiple BAL payloads. See [consumeBALBatch](#consumebalbatch).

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

Defined in: [packages/statemanager/src/rpcStateManager.ts:296](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/rpcStateManager.ts#L296)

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

Defined in: [packages/statemanager/src/rpcStateManager.ts:193](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/rpcStateManager.ts#L193)

Dumps the RLP-encoded storage values for an `account` specified by `address`.

#### Parameters

##### address

[`Address`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/docs/classes/Address.md)

Account whose storage should be dumped

#### Returns

`Promise`\<`StorageDump`\>

Hex-keyed map of storage slots (values as `0x`-prefixed strings)

#### Implementation of

`StateManagerInterface.dumpStorage`

***

### flush()

> **flush**(): `Promise`\<`void`\>

Defined in: [packages/statemanager/src/rpcStateManager.ts:345](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/rpcStateManager.ts#L345)

Drop flushed account cache entries only; RPC-backed state is not written locally.

#### Returns

`Promise`\<`void`\>

***

### getAccount()

> **getAccount**(`address`): `Promise`\<`Account` \| `undefined`\>

Defined in: [packages/statemanager/src/rpcStateManager.ts:208](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/rpcStateManager.ts#L208)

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

Defined in: [packages/statemanager/src/rpcStateManager.ts:309](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/rpcStateManager.ts#L309)

Returns the applied key for a given address
Used for saving preimages

#### Parameters

##### address

`Uint8Array`

Address bytes (typically 20-byte account address)

#### Returns

`Uint8Array`

Key after trie key hashing (e.g. keccak of the address)

#### Implementation of

`StateManagerInterface.getAppliedKey`

***

### getCode()

> **getCode**(`address`): `Promise`\<`Uint8Array`\<`ArrayBufferLike`\>\>

Defined in: [packages/statemanager/src/rpcStateManager.ts:110](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/rpcStateManager.ts#L110)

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

Defined in: [packages/statemanager/src/rpcStateManager.ts:122](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/rpcStateManager.ts#L122)

Byte length of code at `address` (may avoid loading full bytecode).

#### Parameters

##### address

[`Address`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/docs/classes/Address.md)

#### Returns

`Promise`\<`number`\>

#### Implementation of

`StateManagerInterface.getCodeSize`

***

### ~~getStateRoot()~~

> **getStateRoot**(): `Promise`\<`Uint8Array`\<`ArrayBuffer`\>\>

Defined in: [packages/statemanager/src/rpcStateManager.ts:352](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/rpcStateManager.ts#L352)

#### Returns

`Promise`\<`Uint8Array`\<`ArrayBuffer`\>\>

#### Deprecated

This method is not used by the RPC State Manager and is a stub required by the State Manager interface

#### Implementation of

`StateManagerInterface.getStateRoot`

***

### getStorage()

> **getStorage**(`address`, `key`): `Promise`\<`Uint8Array`\<`ArrayBufferLike`\>\>

Defined in: [packages/statemanager/src/rpcStateManager.ts:145](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/rpcStateManager.ts#L145)

Gets the storage value associated with the provided `address` and `key`. This method returns
the shortest representation of the stored value.

#### Parameters

##### address

[`Address`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/docs/classes/Address.md)

Address of the account to get the storage for

##### key

`Uint8Array`

Storage slot (32 bytes)

#### Returns

`Promise`\<`Uint8Array`\<`ArrayBufferLike`\>\>

RLP-decoded storage value, or empty bytes when unset

#### Implementation of

`StateManagerInterface.getStorage`

***

### ~~hasStateRoot()~~

> **hasStateRoot**(): `never`

Defined in: [packages/statemanager/src/rpcStateManager.ts:384](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/rpcStateManager.ts#L384)

#### Returns

`never`

#### Deprecated

This method is not used by the RPC State Manager and is a stub required by the State Manager interface

#### Implementation of

`StateManagerInterface.hasStateRoot`

***

### modifyAccountFields()

> **modifyAccountFields**(`address`, `accountFields`): `Promise`\<`void`\>

Defined in: [packages/statemanager/src/rpcStateManager.ts:275](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/rpcStateManager.ts#L275)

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

Defined in: [packages/statemanager/src/rpcStateManager.ts:251](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/rpcStateManager.ts#L251)

Saves an account into state under the provided `address`.

#### Parameters

##### address

[`Address`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/docs/classes/Address.md)

Address under which to store `account`

##### account

`Account` \| `undefined`

The account to store

#### Returns

`Promise`\<`void`\>

#### Implementation of

`StateManagerInterface.putAccount`

***

### putCode()

> **putCode**(`address`, `value`): `Promise`\<`void`\>

Defined in: [packages/statemanager/src/rpcStateManager.ts:133](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/rpcStateManager.ts#L133)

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

Defined in: [packages/statemanager/src/rpcStateManager.ts:176](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/rpcStateManager.ts#L176)

Adds value to the cache for the `account`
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
If it is empty or filled with zeros, deletes the value.

#### Returns

`Promise`\<`void`\>

#### Implementation of

`StateManagerInterface.putStorage`

***

### revert()

> **revert**(): `Promise`\<`void`\>

Defined in: [packages/statemanager/src/rpcStateManager.ts:338](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/rpcStateManager.ts#L338)

Reverts the current change-set to the instance since the
last call to checkpoint.

Partial implementation , called from the subclass.

#### Returns

`Promise`\<`void`\>

#### Implementation of

`StateManagerInterface.revert`

***

### setBlockTag()

> **setBlockTag**(`blockTag`): `void`

Defined in: [packages/statemanager/src/rpcStateManager.ts:90](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/rpcStateManager.ts#L90)

Sets the new block tag used when querying the provider and clears the
internal cache.

#### Parameters

##### blockTag

`bigint` \| `"earliest"`

the new block tag to use when querying the provider

#### Returns

`void`

***

### ~~setStateRoot()~~

> **setStateRoot**(`_root`): `Promise`\<`void`\>

Defined in: [packages/statemanager/src/rpcStateManager.ts:379](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/rpcStateManager.ts#L379)

#### Parameters

##### \_root

`Uint8Array`

#### Returns

`Promise`\<`void`\>

#### Deprecated

This method is not used by the RPC State Manager and is a stub required by the State Manager interface

#### Implementation of

`StateManagerInterface.setStateRoot`

***

### shallowCopy()

> **shallowCopy**(): `RPCStateManager`

Defined in: [packages/statemanager/src/rpcStateManager.ts:75](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/rpcStateManager.ts#L75)

Note that the returned statemanager will share the same JSONRPCProvider as the original

#### Returns

`RPCStateManager`

RPCStateManager

#### Implementation of

`StateManagerInterface.shallowCopy`
