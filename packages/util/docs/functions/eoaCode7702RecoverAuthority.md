[**@ethereumjs/util**](../README.md)

***

[@ethereumjs/util](../README.md) / eoaCode7702RecoverAuthority

# Function: eoaCode7702RecoverAuthority()

> **eoaCode7702RecoverAuthority**(`input`): [`Address`](../classes/Address.md)

Defined in: [packages/util/src/authorization.ts:156](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/authorization.ts#L156)

Recover the authority address from a signed EIP-7702 authorization tuple.

## Parameters

### input

[`EOACode7702AuthorizationListItem`](../type-aliases/EOACode7702AuthorizationListItem.md) \| [`EOACode7702AuthorizationListBytesItem`](../type-aliases/EOACode7702AuthorizationListBytesItem.md)

## Returns

[`Address`](../classes/Address.md)

## Throws

If `yParity` is not 0 or 1, or `s` is above `secp256k1n / 2` (EIP-7702, Behavior step 3)
