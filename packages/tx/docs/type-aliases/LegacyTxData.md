[**@ethereumjs/tx**](../README.md)

***

[@ethereumjs/tx](../README.md) / LegacyTxData

# Type Alias: LegacyTxData

> **LegacyTxData** = `object`

Defined in: [types.ts:398](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/tx/src/types.ts#L398)

Legacy [Transaction](../interfaces/Transaction.md) Data

## Extended by

- [`AccessList2930TxData`](../interfaces/AccessList2930TxData.md)

## Properties

### data?

> `optional` **data?**: `BytesLike` \| `""`

Defined in: [types.ts:427](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/tx/src/types.ts#L427)

This will contain the data of the message or the init of a contract.

***

### gasLimit?

> `optional` **gasLimit?**: `BigIntLike`

Defined in: [types.ts:412](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/tx/src/types.ts#L412)

The transaction's gas limit.

***

### gasPrice?

> `optional` **gasPrice?**: `BigIntLike` \| `null`

Defined in: [types.ts:407](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/tx/src/types.ts#L407)

The transaction's gas price.

***

### nonce?

> `optional` **nonce?**: `BigIntLike`

Defined in: [types.ts:402](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/tx/src/types.ts#L402)

The transaction's nonce.

***

### r?

> `optional` **r?**: `BigIntLike`

Defined in: [types.ts:437](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/tx/src/types.ts#L437)

EC signature parameter.

***

### s?

> `optional` **s?**: `BigIntLike`

Defined in: [types.ts:442](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/tx/src/types.ts#L442)

EC signature parameter.

***

### to?

> `optional` **to?**: `AddressLike` \| `""`

Defined in: [types.ts:417](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/tx/src/types.ts#L417)

The transaction's the address is sent to.

***

### type?

> `optional` **type?**: `BigIntLike`

Defined in: [types.ts:448](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/tx/src/types.ts#L448)

The transaction type

***

### v?

> `optional` **v?**: `BigIntLike`

Defined in: [types.ts:432](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/tx/src/types.ts#L432)

EC recovery ID.

***

### value?

> `optional` **value?**: `BigIntLike`

Defined in: [types.ts:422](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/tx/src/types.ts#L422)

The amount of Ether sent.
