[**@ethereumjs/block**](../README.md)

***

[@ethereumjs/block](../README.md) / BlockHeader

# Class: BlockHeader

Defined in: [header/header.ts:50](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/header/header.ts#L50)

An object that represents the block header.

## Constructors

### Constructor

> **new BlockHeader**(`headerData`, `opts?`): `BlockHeader`

Defined in: [header/header.ts:111](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/header/header.ts#L111)

This constructor takes the values, validates them, assigns them and freezes the object.

#### Parameters

##### headerData

[`HeaderData`](../interfaces/HeaderData.md)

##### opts?

[`BlockOptions`](../interfaces/BlockOptions.md) = `{}`

#### Returns

`BlockHeader`

#### Deprecated

Use the module-level factory functions such as [createBlockHeader](../functions/createBlockHeader.md),
[createBlockHeaderFromRLP](../functions/createBlockHeaderFromRLP.md), and [createBlockHeaderFromBytesArray](../functions/createBlockHeaderFromBytesArray.md) to create
a BlockHeader from varying data types.

## Properties

### baseFeePerGas?

> `readonly` `optional` **baseFeePerGas?**: `bigint`

Defined in: [header/header.ts:66](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/header/header.ts#L66)

***

### blobGasUsed?

> `readonly` `optional` **blobGasUsed?**: `bigint`

Defined in: [header/header.ts:70](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/header/header.ts#L70)

Total blob gas consumed in this block (EIP-4844).

***

### blockAccessListHash?

> `readonly` `optional` **blockAccessListHash?**: `Uint8Array`\<`ArrayBufferLike`\>

Defined in: [header/header.ts:78](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/header/header.ts#L78)

EIP-7928 block access list hash (Amsterdam).

***

### coinbase

> `readonly` **coinbase**: [`Address`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/docs/classes/Address.md)

Defined in: [header/header.ts:53](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/header/header.ts#L53)

***

### common

> `readonly` **common**: [`Common`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/docs/classes/Common.md)

Defined in: [header/header.ts:82](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/header/header.ts#L82)

***

### difficulty

> `readonly` **difficulty**: `bigint`

Defined in: [header/header.ts:58](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/header/header.ts#L58)

***

### excessBlobGas?

> `readonly` `optional` **excessBlobGas?**: `bigint`

Defined in: [header/header.ts:72](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/header/header.ts#L72)

Running excess blob gas after this block (EIP-4844).

***

### extraData

> `readonly` **extraData**: `Uint8Array`

Defined in: [header/header.ts:63](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/header/header.ts#L63)

***

### gasLimit

> `readonly` **gasLimit**: `bigint`

Defined in: [header/header.ts:60](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/header/header.ts#L60)

***

### gasUsed

> `readonly` **gasUsed**: `bigint`

Defined in: [header/header.ts:61](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/header/header.ts#L61)

***

### logsBloom

> `readonly` **logsBloom**: `Uint8Array`

Defined in: [header/header.ts:57](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/header/header.ts#L57)

***

### mixHash

> `readonly` **mixHash**: `Uint8Array`

Defined in: [header/header.ts:64](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/header/header.ts#L64)

***

### nonce

> `readonly` **nonce**: `Uint8Array`

Defined in: [header/header.ts:65](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/header/header.ts#L65)

***

### number

> `readonly` **number**: `bigint`

Defined in: [header/header.ts:59](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/header/header.ts#L59)

***

### parentBeaconBlockRoot?

> `readonly` `optional` **parentBeaconBlockRoot?**: `Uint8Array`\<`ArrayBufferLike`\>

Defined in: [header/header.ts:74](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/header/header.ts#L74)

Parent beacon block root (EIP-4788).

***

### parentHash

> `readonly` **parentHash**: `Uint8Array`

Defined in: [header/header.ts:51](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/header/header.ts#L51)

***

### receiptTrie

> `readonly` **receiptTrie**: `Uint8Array`

Defined in: [header/header.ts:56](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/header/header.ts#L56)

***

### requestsHash?

> `readonly` `optional` **requestsHash?**: `Uint8Array`\<`ArrayBufferLike`\>

Defined in: [header/header.ts:76](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/header/header.ts#L76)

Requests trie root (EIP-7685).

***

### slotNumber?

> `readonly` `optional` **slotNumber?**: `bigint`

Defined in: [header/header.ts:80](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/header/header.ts#L80)

EIP-7843 slot number (Amsterdam).

***

### stateRoot

> `readonly` **stateRoot**: `Uint8Array`

Defined in: [header/header.ts:54](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/header/header.ts#L54)

***

### timestamp

> `readonly` **timestamp**: `bigint`

Defined in: [header/header.ts:62](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/header/header.ts#L62)

***

### transactionsTrie

> `readonly` **transactionsTrie**: `Uint8Array`

Defined in: [header/header.ts:55](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/header/header.ts#L55)

***

### uncleHash

> `readonly` **uncleHash**: `Uint8Array`

Defined in: [header/header.ts:52](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/header/header.ts#L52)

***

### withdrawalsRoot?

> `readonly` `optional` **withdrawalsRoot?**: `Uint8Array`\<`ArrayBufferLike`\>

Defined in: [header/header.ts:68](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/header/header.ts#L68)

Withdrawals trie root (EIP-4895).

## Accessors

### prevRandao

#### Get Signature

> **get** **prevRandao**(): `Uint8Array`\<`ArrayBufferLike`\>

Defined in: [header/header.ts:93](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/header/header.ts#L93)

EIP-4399: After merge to PoS, `mixHash` supplanted as `prevRandao`

##### Returns

`Uint8Array`\<`ArrayBufferLike`\>

## Methods

### calcDataFee()

> **calcDataFee**(`numBlobs`): `bigint`

Defined in: [header/header.ts:546](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/header/header.ts#L546)

Returns the total fee for blob gas spent for including blobs in block.

#### Parameters

##### numBlobs

`number`

number of blobs in the transaction/block

#### Returns

`bigint`

the total blob gas fee for numBlobs blobs

***

### calcNextBaseFee()

> **calcNextBaseFee**(): `bigint`

Defined in: [header/header.ts:495](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/header/header.ts#L495)

Calculates the base fee for a potential next block

#### Returns

`bigint`

***

### calcNextBlobGasPrice()

> **calcNextBlobGasPrice**(`childCommon`): `bigint`

Defined in: [header/header.ts:590](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/header/header.ts#L590)

Calculate the blob gas price of the block built on top of this one

#### Parameters

##### childCommon

[`Common`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/docs/classes/Common.md)

#### Returns

`bigint`

The blob gas price

***

### calcNextExcessBlobGas()

> **calcNextExcessBlobGas**(`childCommon`): `bigint`

Defined in: [header/header.ts:557](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/header/header.ts#L557)

Calculates the excess blob gas for next (hopefully) post EIP 4844 block.

#### Parameters

##### childCommon

[`Common`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/docs/classes/Common.md)

#### Returns

`bigint`

***

### errorStr()

> **errorStr**(): `string`

Defined in: [header/header.ts:793](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/header/header.ts#L793)

Return a compact error string representation of the object

#### Returns

`string`

***

### ethashCanonicalDifficulty()

> **ethashCanonicalDifficulty**(`parentBlockHeader`): `bigint`

Defined in: [header/header.ts:643](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/header/header.ts#L643)

Returns the canonical difficulty for this block.

#### Parameters

##### parentBlockHeader

`BlockHeader`

the header from the parent `Block` of this header

#### Returns

`bigint`

***

### getBlobGasPrice()

> **getBlobGasPrice**(): `bigint`

Defined in: [header/header.ts:533](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/header/header.ts#L533)

Returns the price per unit of blob gas for a blob transaction in the current/pending block

#### Returns

`bigint`

the price in gwei per unit of blob gas spent

***

### hash()

> **hash**(): `Uint8Array`

Defined in: [header/header.ts:623](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/header/header.ts#L623)

Returns the hash of the block header.

#### Returns

`Uint8Array`

***

### isGenesis()

> **isGenesis**(): `boolean`

Defined in: [header/header.ts:634](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/header/header.ts#L634)

Checks if the block header is a genesis header.

#### Returns

`boolean`

***

### raw()

> **raw**(): [`BlockHeaderBytes`](../type-aliases/BlockHeaderBytes.md)

Defined in: [header/header.ts:597](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/header/header.ts#L597)

Returns a Uint8Array Array of the raw Bytes in this header, in order.

#### Returns

[`BlockHeaderBytes`](../type-aliases/BlockHeaderBytes.md)

***

### serialize()

> **serialize**(): `Uint8Array`

Defined in: [header/header.ts:714](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/header/header.ts#L714)

Returns the rlp encoding of the block header.

#### Returns

`Uint8Array`

***

### toJSON()

> **toJSON**(): [`JSONHeader`](../interfaces/JSONHeader.md)

Defined in: [header/header.ts:721](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/header/header.ts#L721)

Returns the block header in JSON format.

#### Returns

[`JSONHeader`](../interfaces/JSONHeader.md)

***

### validateGasLimit()

> **validateGasLimit**(`parentBlockHeader`): `void`

Defined in: [header/header.ts:449](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/header/header.ts#L449)

Validates if the block gasLimit remains in the boundaries set by the protocol.
Throws if out of bounds.

#### Parameters

##### parentBlockHeader

`BlockHeader`

the header from the parent `Block` of this header

#### Returns

`void`
