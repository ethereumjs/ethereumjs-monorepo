[**@ethereumjs/statemanager**](../README.md)

***

[@ethereumjs/statemanager](../README.md) / NegativeLookupBloom

# Class: NegativeLookupBloom

Defined in: [packages/statemanager/src/scale/negativeLookupBloom.ts:5](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/scale/negativeLookupBloom.ts#L5)

Fixed-size Bloom filter for negative-only membership hints.
`mightContain === false` is definitive; `true` requires a backing lookup to confirm.

## Constructors

### Constructor

> **new NegativeLookupBloom**(`bitCount?`): `NegativeLookupBloom`

Defined in: [packages/statemanager/src/scale/negativeLookupBloom.ts:9](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/scale/negativeLookupBloom.ts#L9)

#### Parameters

##### bitCount?

`number` = `33_554_432`

#### Returns

`NegativeLookupBloom`

## Methods

### add()

> **add**(`key`): `void`

Defined in: [packages/statemanager/src/scale/negativeLookupBloom.ts:41](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/scale/negativeLookupBloom.ts#L41)

#### Parameters

##### key

`string`

#### Returns

`void`

***

### clear()

> **clear**(): `void`

Defined in: [packages/statemanager/src/scale/negativeLookupBloom.ts:64](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/scale/negativeLookupBloom.ts#L64)

#### Returns

`void`

***

### estimatedFillRatio()

> **estimatedFillRatio**(): `number`

Defined in: [packages/statemanager/src/scale/negativeLookupBloom.ts:69](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/scale/negativeLookupBloom.ts#L69)

Approximate number of set bits (diagnostics only).

#### Returns

`number`

***

### mightContain()

> **mightContain**(`key`): `boolean`

Defined in: [packages/statemanager/src/scale/negativeLookupBloom.ts:18](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/scale/negativeLookupBloom.ts#L18)

#### Parameters

##### key

`string`

#### Returns

`boolean`
