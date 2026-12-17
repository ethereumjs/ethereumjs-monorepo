[**@ethereumjs/util**](../README.md)

***

[@ethereumjs/util](../README.md) / eoaCode7702SignAuthorization

# Function: eoaCode7702SignAuthorization()

> **eoaCode7702SignAuthorization**(`input`, `privateKey`, `ecSign?`): [`EOACode7702AuthorizationListBytesItem`](../type-aliases/EOACode7702AuthorizationListBytesItem.md)

Defined in: [packages/util/src/authorization.ts:116](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/authorization.ts#L116)

Sign an unsigned EIP-7702 authorization and return the six-field bytes tuple.

Optional `ecSign` overrides the default `@noble/secp256k1` path (tests or custom crypto).

## Parameters

### input

[`EOACode7702AuthorizationListItemUnsigned`](../type-aliases/EOACode7702AuthorizationListItemUnsigned.md) \| [`EOACode7702AuthorizationListBytesItemUnsigned`](../type-aliases/EOACode7702AuthorizationListBytesItemUnsigned.md)

### privateKey

`Uint8Array`

### ecSign?

(`msg`, `pk`, `ecSignOpts?`) => `Pick`\<`ReturnType`\<*typeof* `secp256k1.Signature.fromBytes`\>, `"recovery"` \| `"r"` \| `"s"`\>

## Returns

[`EOACode7702AuthorizationListBytesItem`](../type-aliases/EOACode7702AuthorizationListBytesItem.md)
