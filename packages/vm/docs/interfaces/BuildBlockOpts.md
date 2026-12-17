[**@ethereumjs/vm**](../README.md)

***

[@ethereumjs/vm](../README.md) / BuildBlockOpts

# Interface: BuildBlockOpts

Defined in: [vm/src/types.ts:240](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/vm/src/types.ts#L240)

Options for building a block.

## Properties

### blockOpts?

> `optional` **blockOpts?**: [`BuilderOpts`](BuilderOpts.md)

Defined in: [vm/src/types.ts:256](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/vm/src/types.ts#L256)

The block and builder options to use.

***

### headerData?

> `optional` **headerData?**: `HeaderData`

Defined in: [vm/src/types.ts:250](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/vm/src/types.ts#L250)

The block header data to use.
Defaults used for any values not provided.

***

### parentBlock

> **parentBlock**: [`Block`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/docs/classes/Block.md)

Defined in: [vm/src/types.ts:244](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/vm/src/types.ts#L244)

The parent block

***

### withdrawals?

> `optional` **withdrawals?**: `WithdrawalData`[]

Defined in: [vm/src/types.ts:252](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/vm/src/types.ts#L252)
