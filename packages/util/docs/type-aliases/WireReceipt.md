[**@ethereumjs/util**](../README.md)

***

[@ethereumjs/util](../README.md) / WireReceipt

# Type Alias: WireReceipt

> **WireReceipt** = `object`

Defined in: [packages/util/src/receipt.ts:8](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/receipt.ts#L8)

Parsed fields from an `eth/68` or `eth/69` wire receipt entry.

## Properties

### cumulativeGasUsed

> **cumulativeGasUsed**: `Uint8Array`

Defined in: [packages/util/src/receipt.ts:11](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/receipt.ts#L11)

***

### logs

> **logs**: `unknown`[]

Defined in: [packages/util/src/receipt.ts:14](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/receipt.ts#L14)

***

### logsBloom?

> `optional` **logsBloom?**: `Uint8Array`

Defined in: [packages/util/src/receipt.ts:13](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/receipt.ts#L13)

Present on `eth/68` wire tuples that include a 256-byte bloom.

***

### postStateOrStatus

> **postStateOrStatus**: `Uint8Array`

Defined in: [packages/util/src/receipt.ts:10](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/receipt.ts#L10)

***

### txType

> **txType**: `number`

Defined in: [packages/util/src/receipt.ts:9](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/receipt.ts#L9)
