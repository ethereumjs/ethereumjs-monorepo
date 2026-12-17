[**@ethereumjs/util**](../README.md)

***

[@ethereumjs/util](../README.md) / Withdrawal

# Class: Withdrawal

Defined in: [packages/util/src/withdrawal.ts:54](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/withdrawal.ts#L54)

Immutable EIP-4895 withdrawal; [Withdrawal.amount](#amount) is in gwei to match consensus layer encoding.

## Constructors

### Constructor

> **new Withdrawal**(`index`, `validatorIndex`, `address`, `amount`): `Withdrawal`

Defined in: [packages/util/src/withdrawal.ts:66](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/withdrawal.ts#L66)

This constructor assigns and validates the values.
Use the module-level factory functions such as [createWithdrawal](../functions/createWithdrawal.md)
and [createWithdrawalFromBytesArray](../functions/createWithdrawalFromBytesArray.md).
Its amount is in Gwei to match CL representation and for eventual ssz withdrawalsRoot

#### Parameters

##### index

`bigint`

##### validatorIndex

`bigint`

##### address

[`Address`](Address.md)

##### amount

`bigint`

#### Returns

`Withdrawal`

## Properties

### address

> `readonly` **address**: [`Address`](Address.md)

Defined in: [packages/util/src/withdrawal.ts:57](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/withdrawal.ts#L57)

***

### amount

> `readonly` **amount**: `bigint`

Defined in: [packages/util/src/withdrawal.ts:58](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/withdrawal.ts#L58)

***

### index

> `readonly` **index**: `bigint`

Defined in: [packages/util/src/withdrawal.ts:55](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/withdrawal.ts#L55)

***

### validatorIndex

> `readonly` **validatorIndex**: `bigint`

Defined in: [packages/util/src/withdrawal.ts:56](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/withdrawal.ts#L56)

## Methods

### raw()

> **raw**(): [`WithdrawalBytes`](../type-aliases/WithdrawalBytes.md)

Defined in: [packages/util/src/withdrawal.ts:73](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/withdrawal.ts#L73)

#### Returns

[`WithdrawalBytes`](../type-aliases/WithdrawalBytes.md)

***

### toJSON()

> **toJSON**(): `object`

Defined in: [packages/util/src/withdrawal.ts:86](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/withdrawal.ts#L86)

#### Returns

`object`

##### address

> **address**: `` `0x${string}` ``

##### amount

> **amount**: `` `0x${string}` ``

##### index

> **index**: `` `0x${string}` ``

##### validatorIndex

> **validatorIndex**: `` `0x${string}` ``

***

### toValue()

> **toValue**(): `object`

Defined in: [packages/util/src/withdrawal.ts:77](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/withdrawal.ts#L77)

#### Returns

`object`

##### address

> **address**: `Uint8Array`\<`ArrayBufferLike`\>

##### amount

> **amount**: `bigint`

##### index

> **index**: `bigint`

##### validatorIndex

> **validatorIndex**: `bigint`
