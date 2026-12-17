[**@ethereumjs/evm**](../README.md)

***

[@ethereumjs/evm](../README.md) / encodeEIP8024PairImmediate

# Function: encodeEIP8024PairImmediate()

> **encodeEIP8024PairImmediate**(`n`, `m`): `number`

Defined in: [eip8024.ts:86](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/eip8024.ts#L86)

Encodes an EXCHANGE pair `(n, m)` as its immediate byte.

Spec: `1 <= n < m` and `n + m <= 30`. The pair is the same `(n, m)` that
[decodeEIP8024PairImmediate](decodeEIP8024PairImmediate.md) returns (distances below the top; the
top itself is never a target).

## Parameters

### n

`number`

Smaller distance below the top (`1` is the first slot under the top)

### m

`number`

Larger distance below the top

## Returns

`number`

Immediate byte `0..255`

## Throws

When `(n, m)` is not an integer pair inside the spec range
