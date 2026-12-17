[**@ethereumjs/util**](../README.md)

***

[@ethereumjs/util](../README.md) / Address

# Class: Address

Defined in: [packages/util/src/address.ts:22](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/address.ts#L22)

Immutable 20-byte execution-layer address.

## Constructors

### Constructor

> **new Address**(`bytes`): `Address`

Defined in: [packages/util/src/address.ts:25](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/address.ts#L25)

#### Parameters

##### bytes

`Uint8Array`

#### Returns

`Address`

## Properties

### bytes

> `readonly` **bytes**: `Uint8Array`

Defined in: [packages/util/src/address.ts:23](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/address.ts#L23)

## Methods

### equals()

> **equals**(`address`): `boolean`

Defined in: [packages/util/src/address.ts:35](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/address.ts#L35)

Is address equal to another.

#### Parameters

##### address

`Address`

#### Returns

`boolean`

***

### isPrecompileOrSystemAddress()

> **isPrecompileOrSystemAddress**(): `boolean`

Defined in: [packages/util/src/address.ts:50](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/address.ts#L50)

True if address is in the address range defined
by EIP-1352

#### Returns

`boolean`

***

### isZero()

> **isZero**(): `boolean`

Defined in: [packages/util/src/address.ts:42](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/address.ts#L42)

Is address zero.

#### Returns

`boolean`

***

### toBytes()

> **toBytes**(): `Uint8Array`

Defined in: [packages/util/src/address.ts:67](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/address.ts#L67)

Returns a new Uint8Array representation of address.

#### Returns

`Uint8Array`

***

### toString()

> **toString**(): `` `0x${string}` ``

Defined in: [packages/util/src/address.ts:60](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/address.ts#L60)

Returns hex encoding of address.

#### Returns

`` `0x${string}` ``
