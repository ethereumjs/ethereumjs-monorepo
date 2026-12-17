[**@ethereumjs/evm**](../README.md)

***

[@ethereumjs/evm](../README.md) / decodeEIP8024PairImmediate

# Function: decodeEIP8024PairImmediate()

> **decodeEIP8024PairImmediate**(`immediate`): \[`number`, `number`\]

Defined in: [eip8024.ts:108](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/eip8024.ts#L108)

Decodes an EXCHANGE immediate byte into stack distances `(n, m)`.

Spec: `k = x XOR 143`, `q = floor(k / 16)`, `r = k mod 16`, then `(q + 1, r + 1)`
when `q < r`, otherwise `(r + 1, 29 - q)`. Both values are distances
below the top (`1` is the first slot under the top).

## Parameters

### immediate

`number`

Raw immediate byte

## Returns

\[`number`, `number`\]

`[n, m]` with `1 <= n < m` and `n + m <= 30`

## Throws

When `immediate` is not an integer byte, or sits in the disallowed range
