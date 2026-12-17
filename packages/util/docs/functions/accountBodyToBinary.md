[**@ethereumjs/util**](../README.md)

***

[@ethereumjs/util](../README.md) / accountBodyToBinary

# Function: accountBodyToBinary()

> **accountBodyToBinary**(`body`, `couldBeSlim?`, `target?`, `offset?`): [`BinaryAccount`](../type-aliases/BinaryAccount.md)

Defined in: [packages/util/src/binaryAccount.ts:121](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/binaryAccount.ts#L121)

Encode an RLP account body (slim or full) into a binary record.

## Parameters

### body

[`AccountBodyBytes`](../type-aliases/AccountBodyBytes.md)

### couldBeSlim?

`boolean` = `true`

### target?

`Uint8Array`\<`ArrayBufferLike`\>

### offset?

`number` = `0`

## Returns

[`BinaryAccount`](../type-aliases/BinaryAccount.md)
