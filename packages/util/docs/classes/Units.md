[**@ethereumjs/util**](../README.md)

***

[@ethereumjs/util](../README.md) / Units

# Class: Units

Defined in: [packages/util/src/units.ts:45](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/units.ts#L45)

Parse human-readable ether denominations into wei `bigint` amounts.

Execution-layer state uses wei everywhere; [Units.ether](#ether) and [Units.gwei](#gwei) are the
usual entry points when converting user-facing amounts before building transactions or accounts.

## Constructors

### Constructor

> **new Units**(): `Units`

#### Returns

`Units`

## Methods

### ether()

> `static` **ether**(`amount`): `bigint`

Defined in: [packages/util/src/units.ts:60](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/units.ts#L60)

Convert ether units to wei.

#### Parameters

##### amount

`number` \| `bigint`

#### Returns

`bigint`

#### Throws

If `amount` is negative or a non-integer number

***

### gwei()

> `static` **gwei**(`amount`): `bigint`

Defined in: [packages/util/src/units.ts:70](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/units.ts#L70)

Convert gwei units to wei.

#### Parameters

##### amount

`number` \| `bigint`

#### Returns

`bigint`

#### Throws

If `amount` is negative or a non-integer number

***

### validateInput()

> `static` **validateInput**(`amount`): `void`

Defined in: [packages/util/src/units.ts:46](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/units.ts#L46)

#### Parameters

##### amount

`number` \| `bigint`

#### Returns

`void`
