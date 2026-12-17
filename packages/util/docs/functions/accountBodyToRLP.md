[**@ethereumjs/util**](../README.md)

***

[@ethereumjs/util](../README.md) / accountBodyToRLP

# Function: accountBodyToRLP()

> **accountBodyToRLP**(`body`, `couldBeSlim?`): `Uint8Array`\<`ArrayBufferLike`\>

Defined in: [packages/util/src/account.ts:643](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/account.ts#L643)

RLP-encode a four-field account body, optionally expanding snap slim sentinels first.

## Parameters

### body

[`AccountBodyBytes`](../type-aliases/AccountBodyBytes.md)

### couldBeSlim?

`boolean` = `true`

When true, treat empty `storageRoot` / `codeHash` as default trie sentinels

## Returns

`Uint8Array`\<`ArrayBufferLike`\>
