[**@ethereumjs/tx**](../README.md)

***

[@ethereumjs/tx](../README.md) / JSONTx

# Interface: JSONTx

Defined in: [types.ts:644](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/tx/src/types.ts#L644)

Generic interface for all tx types with a
JSON representation of a transaction.

Note that all values are marked as optional
and not all the values are present on all tx types
(an EIP1559 tx e.g. lacks a `gasPrice`).

## Properties

### accessList?

> `optional` **accessList?**: `JSONAccessListItem`[]

Defined in: [types.ts:655](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/tx/src/types.ts#L655)

***

### authorizationList?

> `optional` **authorizationList?**: `EOACode7702AuthorizationList`

Defined in: [types.ts:656](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/tx/src/types.ts#L656)

***

### blobVersionedHashes?

> `optional` **blobVersionedHashes?**: `` `0x${string}` ``[]

Defined in: [types.ts:661](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/tx/src/types.ts#L661)

***

### chainId?

> `optional` **chainId?**: `` `0x${string}` ``

Defined in: [types.ts:654](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/tx/src/types.ts#L654)

***

### data?

> `optional` **data?**: `` `0x${string}` ``

Defined in: [types.ts:649](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/tx/src/types.ts#L649)

***

### gasLimit?

> `optional` **gasLimit?**: `` `0x${string}` ``

Defined in: [types.ts:647](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/tx/src/types.ts#L647)

***

### gasPrice?

> `optional` **gasPrice?**: `` `0x${string}` ``

Defined in: [types.ts:646](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/tx/src/types.ts#L646)

***

### maxFeePerBlobGas?

> `optional` **maxFeePerBlobGas?**: `` `0x${string}` ``

Defined in: [types.ts:660](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/tx/src/types.ts#L660)

***

### maxFeePerGas?

> `optional` **maxFeePerGas?**: `` `0x${string}` ``

Defined in: [types.ts:659](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/tx/src/types.ts#L659)

***

### maxPriorityFeePerGas?

> `optional` **maxPriorityFeePerGas?**: `` `0x${string}` ``

Defined in: [types.ts:658](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/tx/src/types.ts#L658)

***

### nonce?

> `optional` **nonce?**: `` `0x${string}` ``

Defined in: [types.ts:645](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/tx/src/types.ts#L645)

***

### r?

> `optional` **r?**: `` `0x${string}` ``

Defined in: [types.ts:651](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/tx/src/types.ts#L651)

***

### s?

> `optional` **s?**: `` `0x${string}` ``

Defined in: [types.ts:652](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/tx/src/types.ts#L652)

***

### to?

> `optional` **to?**: `` `0x${string}` ``

Defined in: [types.ts:648](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/tx/src/types.ts#L648)

***

### type?

> `optional` **type?**: `` `0x${string}` ``

Defined in: [types.ts:657](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/tx/src/types.ts#L657)

***

### v?

> `optional` **v?**: `` `0x${string}` ``

Defined in: [types.ts:650](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/tx/src/types.ts#L650)

***

### value?

> `optional` **value?**: `` `0x${string}` ``

Defined in: [types.ts:653](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/tx/src/types.ts#L653)

***

### yParity?

> `optional` **yParity?**: `` `0x${string}` ``

Defined in: [types.ts:662](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/tx/src/types.ts#L662)
