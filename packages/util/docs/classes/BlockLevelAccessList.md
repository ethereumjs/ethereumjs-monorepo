[**@ethereumjs/util**](../README.md)

***

[@ethereumjs/util](../README.md) / BlockLevelAccessList

# Class: BlockLevelAccessList

Defined in: [packages/util/src/bal/index.ts:116](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/bal/index.ts#L116)

In-memory [EIP-7928](https://eips.ethereum.org/EIPS/eip-7928) block access list with
canonical RLP/JSON encoding, checkpointing, and mutation helpers used by the VM during execution.

## Constructors

### Constructor

> **new BlockLevelAccessList**(`accesses?`): `BlockLevelAccessList`

Defined in: [packages/util/src/bal/index.ts:130](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/bal/index.ts#L130)

#### Parameters

##### accesses?

[`Accesses`](../type-aliases/Accesses.md) = `{}`

#### Returns

`BlockLevelAccessList`

## Properties

### accesses

> **accesses**: [`Accesses`](../type-aliases/Accesses.md)

Defined in: [packages/util/src/bal/index.ts:118](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/bal/index.ts#L118)

Account-level access entries keyed by address.

***

### blockAccessIndex

> **blockAccessIndex**: `number`

Defined in: [packages/util/src/bal/index.ts:120](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/bal/index.ts#L120)

Current block access index (transaction or system phase) for new change records.

## Methods

### addAddress()

> **addAddress**(`address`): `void`

Defined in: [packages/util/src/bal/index.ts:308](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/bal/index.ts#L308)

#### Parameters

##### address

`` `0x${string}` ``

#### Returns

`void`

***

### addBalanceChange()

> **addBalanceChange**(`address`, `balance`, `blockAccessIndex`, `originalBalance?`): `void`

Defined in: [packages/util/src/bal/index.ts:402](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/bal/index.ts#L402)

#### Parameters

##### address

`` `0x${string}` ``

##### balance

`bigint`

##### blockAccessIndex

`number`

##### originalBalance?

`bigint`

#### Returns

`void`

***

### addCodeChange()

> **addCodeChange**(`address`, `code`, `blockAccessIndex`, `originalCode?`): `void`

Defined in: [packages/util/src/bal/index.ts:476](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/bal/index.ts#L476)

#### Parameters

##### address

`` `0x${string}` ``

##### code

`BALByteCodeBytes`

##### blockAccessIndex

`number`

##### originalCode?

`BALByteCodeBytes`

#### Returns

`void`

***

### addNonceChange()

> **addNonceChange**(`address`, `nonce`, `blockAccessIndex`): `void`

Defined in: [packages/util/src/bal/index.ts:464](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/bal/index.ts#L464)

#### Parameters

##### address

`` `0x${string}` ``

##### nonce

`bigint`

##### blockAccessIndex

`number`

#### Returns

`void`

***

### addStorageRead()

> **addStorageRead**(`address`, `storageKey`): `void`

Defined in: [packages/util/src/bal/index.ts:389](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/bal/index.ts#L389)

#### Parameters

##### address

`` `0x${string}` ``

##### storageKey

`BALStorageKeyBytes`

#### Returns

`void`

***

### addStorageWrite()

> **addStorageWrite**(`address`, `storageKey`, `value`, `blockAccessIndex`, `originalValue?`): `void`

Defined in: [packages/util/src/bal/index.ts:322](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/bal/index.ts#L322)

#### Parameters

##### address

`` `0x${string}` ``

##### storageKey

`BALStorageKeyBytes`

##### value

`BALStorageValueBytes`

##### blockAccessIndex

`number`

##### originalValue?

`BALStorageValueBytes`

#### Returns

`void`

***

### checkpoint()

> **checkpoint**(): `void`

Defined in: [packages/util/src/bal/index.ts:159](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/bal/index.ts#L159)

#### Returns

`void`

***

### cleanupNetZeroBalanceChanges()

> **cleanupNetZeroBalanceChanges**(): `void`

Defined in: [packages/util/src/bal/index.ts:430](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/bal/index.ts#L430)

EIP-7928: Remove balance changes for addresses where final balance equals first balance.
Call this at the end of each transaction to clean up net-zero balance changes.

#### Returns

`void`

***

### cleanupSelfdestructed()

> **cleanupSelfdestructed**(`addresses`, `finalBalances?`): `void`

Defined in: [packages/util/src/bal/index.ts:589](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/bal/index.ts#L589)

For selfdestructed accounts, drop state changes while preserving read footprints.
Any `storageChanges` are converted to `storageReads`. Per EIP-7928, a positive
pre-transaction balance reduced to zero via `SELFDESTRUCT` keeps the balance change.

#### Parameters

##### addresses

`` `0x${string}` ``[]

##### finalBalances?

`Map`\<`` `0x${string}` ``, `bigint`\>

#### Returns

`void`

***

### commit()

> **commit**(): `void`

Defined in: [packages/util/src/bal/index.ts:166](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/bal/index.ts#L166)

#### Returns

`void`

***

### get()

> **get**(`address`): [`BALAccountAccess`](../type-aliases/BALAccountAccess.md) \| `undefined`

Defined in: [packages/util/src/bal/index.ts:301](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/bal/index.ts#L301)

Lookup the per-account access entry without walking [toJSON](#tojson).
Address keys are lower-case `0x`-prefixed hex (same as `Address.toString()`).

#### Parameters

##### address

`string` \| [`Address`](Address.md)

#### Returns

[`BALAccountAccess`](../type-aliases/BALAccountAccess.md) \| `undefined`

***

### hash()

> **hash**(`keccak256Fn?`): `Uint8Array`

Defined in: [packages/util/src/bal/index.ts:148](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/bal/index.ts#L148)

Header commitment `keccak256(serialize())` used as `blockAccessListHash`.

#### Parameters

##### keccak256Fn?

(`data`) => `Uint8Array`

#### Returns

`Uint8Array`

***

### raw()

> **raw**(): `BALRawBlockAccessList`

Defined in: [packages/util/src/bal/index.ts:244](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/bal/index.ts#L244)

Canonical sorted tuple view used for RLP and validation.

#### Returns

`BALRawBlockAccessList`

***

### revert()

> **revert**(): `void`

Defined in: [packages/util/src/bal/index.ts:172](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/bal/index.ts#L172)

#### Returns

`void`

***

### serialize()

> **serialize**(): `Uint8Array`

Defined in: [packages/util/src/bal/index.ts:138](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/bal/index.ts#L138)

Canonical RLP encoding of the access list (`RLP.encode(raw())`).

#### Returns

`Uint8Array`

***

### toJSON()

> **toJSON**(): [`BALJSONBlockAccessList`](../type-aliases/BALJSONBlockAccessList.md)

Defined in: [packages/util/src/bal/index.ts:525](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/bal/index.ts#L525)

Converts the internal representation to JSON fixture / Engine API form.
Inverse of [createBlockLevelAccessListFromJSON](../functions/createBlockLevelAccessListFromJSON.md).

#### Returns

[`BALJSONBlockAccessList`](../type-aliases/BALJSONBlockAccessList.md)
