[**@ethereumjs/block**](../README.md)

***

[@ethereumjs/block](../README.md) / peekBlockHeaderRlp

# Function: peekBlockHeaderRlp()

> **peekBlockHeaderRlp**(`headerRlp`): [`PeekedBlockHeaderRlp`](../type-aliases/PeekedBlockHeaderRlp.md) \| `undefined`

Defined in: [header/peek.ts:30](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/header/peek.ts#L30)

Fast, non-throwing peek at selected header fields from RLP bytes.

Does not validate consensus rules or resolve fork-specific header length.
`blockAccessListHash` is returned only when the trailing field is a 32-byte hash
(see `reconcileHeaderDataFromRlpLength` in `constructors.ts`).

## Parameters

### headerRlp

`Uint8Array`

## Returns

[`PeekedBlockHeaderRlp`](../type-aliases/PeekedBlockHeaderRlp.md) \| `undefined`
