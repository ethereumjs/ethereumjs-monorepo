[**@ethereumjs/e2store**](../README.md)

***

[@ethereumjs/e2store](../README.md) / EpochAccumulator

# Variable: EpochAccumulator

> `const` **EpochAccumulator**: `object`

Defined in: ssz.ts:85

Era1 SSZ `EpochAccumulator` (`List[HeaderRecord, 8192]`).

## Type Declaration

### decode()

> **decode**(`bytes`): [`HeaderRecordType`](../type-aliases/HeaderRecordType.md)[]

#### Parameters

##### bytes

`Uint8Array`

#### Returns

[`HeaderRecordType`](../type-aliases/HeaderRecordType.md)[]

### encode()

> **encode**(`records`): `Uint8Array`

#### Parameters

##### records

[`HeaderRecordType`](../type-aliases/HeaderRecordType.md)[]

#### Returns

`Uint8Array`

### merkleRoot()

> **merkleRoot**(`records`): `Uint8Array`

#### Parameters

##### records

[`HeaderRecordType`](../type-aliases/HeaderRecordType.md)[]

#### Returns

`Uint8Array`
