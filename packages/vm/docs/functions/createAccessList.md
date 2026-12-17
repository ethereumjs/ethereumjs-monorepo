[**@ethereumjs/vm**](../README.md)

***

[@ethereumjs/vm](../README.md) / createAccessList

# Function: createAccessList()

> **createAccessList**(`vm`, `opts`): `Promise`\<[`CreateAccessListResult`](../type-aliases/CreateAccessListResult.md)\>

Defined in: [vm/src/createAccessList.ts:31](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/vm/src/createAccessList.ts#L31)

Execute a transaction with warm-access reporting and return its EIP-2930 access list.

Execution is reverted after reporting, so the VM state is unchanged. The list comes from
a single run; unlike Geth, this does not re-run until the list is stable.

## Parameters

### vm

[`VM`](../classes/VM.md)

### opts

[`CreateAccessListOpts`](../type-aliases/CreateAccessListOpts.md)

## Returns

`Promise`\<[`CreateAccessListResult`](../type-aliases/CreateAccessListResult.md)\>
