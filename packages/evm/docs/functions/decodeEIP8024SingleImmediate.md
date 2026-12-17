[**@ethereumjs/evm**](../README.md)

***

[@ethereumjs/evm](../README.md) / decodeEIP8024SingleImmediate

# Function: decodeEIP8024SingleImmediate()

> **decodeEIP8024SingleImmediate**(`immediate`): `number`

Defined in: [eip8024.ts:51](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/eip8024.ts#L51)

Decodes a DUPN / SWAPN immediate byte into its stack depth.

Spec: `n = (x + 145) mod 256`, which lands in `17..235` for every valid byte.

## Parameters

### immediate

`number`

Raw immediate byte

## Returns

`number`

One-based stack depth

## Throws

When `immediate` is not an integer byte, or sits in the disallowed range
