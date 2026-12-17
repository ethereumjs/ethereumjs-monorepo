[**@ethereumjs/block**](../README.md)

***

[@ethereumjs/block](../README.md) / Block

# Class: Block

Defined in: [block/block.ts:57](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/block/block.ts#L57)

Class representing a block in the Ethereum network. The [BlockHeader](BlockHeader.md) has its own
class and can be used independently, for a block it is included in the form of the
[Block.header](#header) property.

A block object can be created with one of the following constructor methods
(separate from the Block class to allow for tree shaking):

- [createBlock](../functions/createBlock.md)
- [createBlockFromBytesArray](../functions/createBlockFromBytesArray.md)
- [createBlockFromRLP](../functions/createBlockFromRLP.md)
- [createBlockFromRPC](../functions/createBlockFromRPC.md)
- [createBlockFromJSONRPCProvider](../functions/createBlockFromJSONRPCProvider.md)
- [createBlockFromExecutionPayload](../functions/createBlockFromExecutionPayload.md)
- [createBlockFromBeaconPayloadJSON](../functions/createBlockFromBeaconPayloadJSON.md)

## Constructors

### Constructor

> **new Block**(`header?`, `transactions?`, `uncleHeaders?`, `withdrawals?`, `opts?`): `Block`

Defined in: [block/block.ts:78](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/block/block.ts#L78)

This constructor takes the values, validates them, assigns them and freezes the object.

#### Parameters

##### header?

[`BlockHeader`](BlockHeader.md)

##### transactions?

`TypedTransaction`[] = `[]`

##### uncleHeaders?

[`BlockHeader`](BlockHeader.md)[] = `[]`

##### withdrawals?

`Withdrawal`[]

##### opts?

[`BlockOptions`](../interfaces/BlockOptions.md) = `{}`

#### Returns

`Block`

#### Deprecated

Use the module-level factory functions such as [createBlock](../functions/createBlock.md),
[createBlockFromRLP](../functions/createBlockFromRLP.md), and [createBlockFromBytesArray](../functions/createBlockFromBytesArray.md) to create
a Block object from varying data types and options.

## Properties

### common

> `readonly` **common**: [`Common`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/docs/classes/Common.md)

Defined in: [block/block.ts:62](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/block/block.ts#L62)

***

### header

> `readonly` **header**: [`BlockHeader`](BlockHeader.md)

Defined in: [block/block.ts:58](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/block/block.ts#L58)

***

### transactions

> `readonly` **transactions**: `TypedTransaction`[] = `[]`

Defined in: [block/block.ts:59](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/block/block.ts#L59)

***

### uncleHeaders

> `readonly` **uncleHeaders**: [`BlockHeader`](BlockHeader.md)[] = `[]`

Defined in: [block/block.ts:60](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/block/block.ts#L60)

***

### withdrawals?

> `readonly` `optional` **withdrawals?**: `Withdrawal`[]

Defined in: [block/block.ts:61](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/block/block.ts#L61)

## Methods

### errorStr()

> **errorStr**(): `string`

Defined in: [block/block.ts:510](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/block/block.ts#L510)

Return a compact error string representation of the object

#### Returns

`string`

***

### genTxTrie()

> **genTxTrie**(): `Promise`\<`Uint8Array`\<`ArrayBufferLike`\>\>

Defined in: [block/block.ts:163](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/block/block.ts#L163)

Generates transaction trie for validation.

#### Returns

`Promise`\<`Uint8Array`\<`ArrayBufferLike`\>\>

***

### getTransactionsValidationErrors()

> **getTransactionsValidationErrors**(): `string`[]

Defined in: [block/block.ts:194](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/block/block.ts#L194)

Validates transaction signatures and minimum gas requirements.

#### Returns

`string`[]

Human-readable error strings; empty when all txs are valid

***

### hash()

> **hash**(): `Uint8Array`

Defined in: [block/block.ts:142](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/block/block.ts#L142)

Returns the hash of the block.

#### Returns

`Uint8Array`

***

### isGenesis()

> **isGenesis**(): `boolean`

Defined in: [block/block.ts:149](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/block/block.ts#L149)

Determines if this block is the genesis block.

#### Returns

`boolean`

***

### raw()

> **raw**(): [`BlockBytes`](../type-aliases/BlockBytes.md)

Defined in: [block/block.ts:123](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/block/block.ts#L123)

Returns an array of the raw byte arrays for this block, in order.

#### Returns

[`BlockBytes`](../type-aliases/BlockBytes.md)

***

### serialize()

> **serialize**(): `Uint8Array`

Defined in: [block/block.ts:156](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/block/block.ts#L156)

Returns the rlp encoding of the block.

#### Returns

`Uint8Array`

***

### toExecutionPayload()

> **toExecutionPayload**(): [`ExecutionPayload`](../type-aliases/ExecutionPayload.md)

Defined in: [block/block.ts:472](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/block/block.ts#L472)

Maps the block properties to the execution payload structure from the beacon chain,
see https://github.com/ethereum/consensus-specs/blob/dev/specs/bellatrix/beacon-chain.md#ExecutionPayload

#### Returns

[`ExecutionPayload`](../type-aliases/ExecutionPayload.md)

dict with the execution payload parameters with camel case naming

***

### toJSON()

> **toJSON**(): [`JSONBlock`](../interfaces/JSONBlock.md)

Defined in: [block/block.ts:452](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/block/block.ts#L452)

Returns the block in JSON format.

#### Returns

[`JSONBlock`](../interfaces/JSONBlock.md)

***

### transactionsAreValid()

> **transactionsAreValid**(): `boolean`

Defined in: [block/block.ts:244](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/block/block.ts#L244)

Validates transaction signatures and minimum gas requirements.

#### Returns

`boolean`

True if all transactions are valid, false otherwise

***

### transactionsTrieIsValid()

> **transactionsTrieIsValid**(): `Promise`\<`boolean`\>

Defined in: [block/block.ts:175](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/block/block.ts#L175)

Validates the transaction trie by generating a trie
and do a check on the root hash.

#### Returns

`Promise`\<`boolean`\>

True if the transaction trie is valid, false otherwise

***

### uncleHashIsValid()

> **uncleHashIsValid**(): `boolean`

Defined in: [block/block.ts:377](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/block/block.ts#L377)

Validates the uncle's hash.

#### Returns

`boolean`

true if the uncle's hash is valid, false otherwise.

***

### validateBlobTransactions()

> **validateBlobTransactions**(`parentHeader`): `void`

Defined in: [block/block.ts:329](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/block/block.ts#L329)

Validate EIP-4844 blob transactions against the parent header and this block's blob gas fields.

Requires blob txs to meet the block blob gas price, `excessBlobGas` to match the parent schedule,
and total blob gas to stay under the per-block limit.

#### Parameters

##### parentHeader

[`BlockHeader`](BlockHeader.md)

Parent block header (for `calcNextExcessBlobGas`).

#### Returns

`void`

#### Throws

If any blob fee, excess gas, or per-block limit check fails

***

### validateData()

> **validateData**(`onlyHeader?`, `verifyTxs?`, `validateBlockSize?`): `Promise`\<`void`\>

Defined in: [block/block.ts:263](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/block/block.ts#L263)

Validate self-contained block consistency without a parent header.

Covers transaction validity and trie roots, uncle hash, withdrawals trie (EIP-4895),
and optional EIP-7934 RLP size. EIP-4844 blob fee/header rules need a parent and are
checked separately via [Block.validateBlobTransactions](#validateblobtransactions).

#### Parameters

##### onlyHeader?

`boolean` = `false`

When `true`, skip transaction trie and uncle hash checks (header-only payloads).

##### verifyTxs?

`boolean` = `true`

When `false`, skip per-tx validation and unsigned checks (default: `true`).

##### validateBlockSize?

`boolean` = `false`

When `true`, enforce EIP-7934 max RLP block size when the EIP is active.

#### Returns

`Promise`\<`void`\>

#### Throws

If any checked invariant fails

***

### validateGasLimit()

> **validateGasLimit**(`parentBlock`): `void`

Defined in: [block/block.ts:445](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/block/block.ts#L445)

Validates if the block gasLimit remains in the boundaries set by the protocol.
Throws if invalid

#### Parameters

##### parentBlock

`Block`

the parent of this `Block`

#### Returns

`void`

***

### validateUncles()

> **validateUncles**(): `void`

Defined in: [block/block.ts:420](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/block/block.ts#L420)

Consistency checks for uncles included in the block, if any.

Throws if invalid.

The rules for uncles checked are the following:
Header has at most 2 uncles.
Header does not count an uncle twice.

#### Returns

`void`

***

### withdrawalsTrieIsValid()

> **withdrawalsTrieIsValid**(): `Promise`\<`boolean`\>

Defined in: [block/block.ts:390](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/block/block.ts#L390)

Validates the withdrawal root

#### Returns

`Promise`\<`boolean`\>

true if the withdrawals trie root is valid, false otherwise
