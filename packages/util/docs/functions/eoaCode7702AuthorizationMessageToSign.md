[**@ethereumjs/util**](../README.md)

***

[@ethereumjs/util](../README.md) / eoaCode7702AuthorizationMessageToSign

# Function: eoaCode7702AuthorizationMessageToSign()

> **eoaCode7702AuthorizationMessageToSign**(`input`): `Uint8Array`\<`ArrayBuffer`\>

Defined in: [packages/util/src/authorization.ts:85](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/authorization.ts#L85)

Build the `0x05 ‖ RLP([chainId, address, nonce])` payload that EIP-7702 authorities sign.

## Parameters

### input

[`EOACode7702AuthorizationListItemUnsigned`](../type-aliases/EOACode7702AuthorizationListItemUnsigned.md) \| [`EOACode7702AuthorizationListBytesItemUnsigned`](../type-aliases/EOACode7702AuthorizationListBytesItemUnsigned.md)

## Returns

`Uint8Array`\<`ArrayBuffer`\>
