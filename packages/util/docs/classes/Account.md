[**@ethereumjs/util**](../README.md)

***

[@ethereumjs/util](../README.md) / Account

# Class: Account

Defined in: [packages/util/src/account.ts:83](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/account.ts#L83)

Ethereum account state with optional partial loading for witness-based execution.

`undefined` constructor arguments pick defaults; `null` retains an explicitly unloaded field.

## Throws

When reading a getter for a field that was left `null`

## Constructors

### Constructor

> **new Account**(`nonce?`, `balance?`, `storageRoot?`, `codeHash?`, `codeSize?`, `version?`): `Account`

Defined in: [packages/util/src/account.ts:165](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/account.ts#L165)

This constructor assigns and validates the values.
It is not recommended to use this constructor directly. Instead use the static
factory methods to assist in creating an Account from varying data types.
undefined get assigned with the defaults, but null args are retained as is

#### Parameters

##### nonce?

`bigint` \| `null`

##### balance?

`bigint` \| `null`

##### storageRoot?

`Uint8Array`\<`ArrayBufferLike`\> \| `null`

##### codeHash?

`Uint8Array`\<`ArrayBufferLike`\> \| `null`

##### codeSize?

`number` \| `null`

##### version?

`number` \| `null`

#### Returns

`Account`

#### Deprecated

## Properties

### \_balance

> **\_balance**: `bigint` \| `null` = `null`

Defined in: [packages/util/src/account.ts:85](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/account.ts#L85)

***

### \_codeHash

> **\_codeHash**: `Uint8Array`\<`ArrayBufferLike`\> \| `null` = `null`

Defined in: [packages/util/src/account.ts:87](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/account.ts#L87)

***

### \_codeSize

> **\_codeSize**: `number` \| `null` = `null`

Defined in: [packages/util/src/account.ts:89](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/account.ts#L89)

***

### \_nonce

> **\_nonce**: `bigint` \| `null` = `null`

Defined in: [packages/util/src/account.ts:84](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/account.ts#L84)

***

### \_storageRoot

> **\_storageRoot**: `Uint8Array`\<`ArrayBufferLike`\> \| `null` = `null`

Defined in: [packages/util/src/account.ts:86](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/account.ts#L86)

***

### \_version

> **\_version**: `number` \| `null` = `null`

Defined in: [packages/util/src/account.ts:90](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/account.ts#L90)

## Accessors

### balance

#### Get Signature

> **get** **balance**(): `bigint`

Defined in: [packages/util/src/account.ts:114](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/account.ts#L114)

##### Returns

`bigint`

#### Set Signature

> **set** **balance**(`_balance`): `void`

Defined in: [packages/util/src/account.ts:121](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/account.ts#L121)

##### Parameters

###### \_balance

`bigint`

##### Returns

`void`

***

### codeHash

#### Get Signature

> **get** **codeHash**(): `Uint8Array`\<`ArrayBufferLike`\>

Defined in: [packages/util/src/account.ts:136](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/account.ts#L136)

##### Returns

`Uint8Array`\<`ArrayBufferLike`\>

#### Set Signature

> **set** **codeHash**(`_codeHash`): `void`

Defined in: [packages/util/src/account.ts:143](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/account.ts#L143)

##### Parameters

###### \_codeHash

`Uint8Array`

##### Returns

`void`

***

### codeSize

#### Get Signature

> **get** **codeSize**(): `number`

Defined in: [packages/util/src/account.ts:147](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/account.ts#L147)

##### Returns

`number`

#### Set Signature

> **set** **codeSize**(`_codeSize`): `void`

Defined in: [packages/util/src/account.ts:154](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/account.ts#L154)

##### Parameters

###### \_codeSize

`number`

##### Returns

`void`

***

### nonce

#### Get Signature

> **get** **nonce**(): `bigint`

Defined in: [packages/util/src/account.ts:103](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/account.ts#L103)

##### Returns

`bigint`

#### Set Signature

> **set** **nonce**(`_nonce`): `void`

Defined in: [packages/util/src/account.ts:110](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/account.ts#L110)

##### Parameters

###### \_nonce

`bigint`

##### Returns

`void`

***

### storageRoot

#### Get Signature

> **get** **storageRoot**(): `Uint8Array`\<`ArrayBufferLike`\>

Defined in: [packages/util/src/account.ts:125](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/account.ts#L125)

##### Returns

`Uint8Array`\<`ArrayBufferLike`\>

#### Set Signature

> **set** **storageRoot**(`_storageRoot`): `void`

Defined in: [packages/util/src/account.ts:132](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/account.ts#L132)

##### Parameters

###### \_storageRoot

`Uint8Array`

##### Returns

`void`

***

### version

#### Get Signature

> **get** **version**(): `number`

Defined in: [packages/util/src/account.ts:92](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/account.ts#L92)

##### Returns

`number`

#### Set Signature

> **set** **version**(`_version`): `void`

Defined in: [packages/util/src/account.ts:99](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/account.ts#L99)

##### Parameters

###### \_version

`number`

##### Returns

`void`

## Methods

### isContract()

> **isContract**(): `boolean`

Defined in: [packages/util/src/account.ts:272](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/account.ts#L272)

Returns a `Boolean` determining if the account is a contract.

#### Returns

`boolean`

***

### isEmpty()

> **isEmpty**(): `boolean`

Defined in: [packages/util/src/account.ts:287](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/account.ts#L287)

Returns a `Boolean` determining if the account is empty complying to the definition of
account emptiness in [EIP-161](https://eips.ethereum.org/EIPS/eip-161):
"An account is considered empty when it has no code and zero nonce and zero balance."

#### Returns

`boolean`

***

### raw()

> **raw**(): `Uint8Array`\<`ArrayBufferLike`\>[]

Defined in: [packages/util/src/account.ts:208](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/account.ts#L208)

Returns an array of Uint8Arrays of the raw bytes for the account, in order.

#### Returns

`Uint8Array`\<`ArrayBufferLike`\>[]

***

### serialize()

> **serialize**(): `Uint8Array`

Defined in: [packages/util/src/account.ts:220](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/account.ts#L220)

Returns the RLP serialization of the account as a `Uint8Array`.

#### Returns

`Uint8Array`

***

### serializeWithPartialInfo()

> **serializeWithPartialInfo**(): `Uint8Array`

Defined in: [packages/util/src/account.ts:225](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/account.ts#L225)

RLP-encode loaded fields only, using `[1, value]` / `[0]` tuples per EIP partial accounts.

#### Returns

`Uint8Array`
