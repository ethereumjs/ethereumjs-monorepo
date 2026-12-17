[**@ethereumjs/evm**](../README.md)

***

[@ethereumjs/evm](../README.md) / encodeEIP8024SingleImmediate

# Function: encodeEIP8024SingleImmediate()

> **encodeEIP8024SingleImmediate**(`depth`): `number`

Defined in: [eip8024.ts:33](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/eip8024.ts#L33)

Encodes a DUPN / SWAPN depth as its immediate byte.

Spec: `(n + 111) mod 256`, for `n` in `17..235`.

## Parameters

### depth

`number`

One-based stack depth (`17` is the first depth past `DUP16`)

## Returns

`number`

Immediate byte `0..255`

## Throws

When `depth` is not an integer in `17..235`
