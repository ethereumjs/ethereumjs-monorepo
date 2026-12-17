[**@ethereumjs/util**](../README.md)

***

[@ethereumjs/util](../README.md) / AccountData

# Interface: AccountData

Defined in: [packages/util/src/account.ts:26](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/account.ts#L26)

Plain-object fields for constructing an [Account](../classes/Account.md).

## Properties

### balance?

> `optional` **balance?**: [`BigIntLike`](../type-aliases/BigIntLike.md)

Defined in: [packages/util/src/account.ts:30](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/account.ts#L30)

Account balance in wei

***

### codeHash?

> `optional` **codeHash?**: [`BytesLike`](../type-aliases/BytesLike.md)

Defined in: [packages/util/src/account.ts:34](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/account.ts#L34)

Keccak-256 hash of the contract bytecode (or empty-account sentinel)

***

### nonce?

> `optional` **nonce?**: [`BigIntLike`](../type-aliases/BigIntLike.md)

Defined in: [packages/util/src/account.ts:28](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/account.ts#L28)

Account nonce

***

### storageRoot?

> `optional` **storageRoot?**: [`BytesLike`](../type-aliases/BytesLike.md)

Defined in: [packages/util/src/account.ts:32](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/account.ts#L32)

Storage trie root hash
