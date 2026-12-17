[**@ethereumjs/vm**](../README.md)

***

[@ethereumjs/vm](../README.md) / CreateAccessListOpts

# Type Alias: CreateAccessListOpts

> **CreateAccessListOpts** = `Omit`\<[`RunTxOpts`](../interfaces/RunTxOpts.md), `"reportAccessList"`\> & `object`

Defined in: [vm/src/createAccessList.ts:20](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/vm/src/createAccessList.ts#L20)

Options for [createAccessList](../functions/createAccessList.md).

## Type Declaration

### sender?

> `optional` **sender?**: [`Address`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/docs/classes/Address.md)

Sender to simulate from. Required for unsigned transactions.
