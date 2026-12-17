[**@ethereumjs/e2store**](../README.md)

***

[@ethereumjs/e2store](../README.md) / HeaderRecord

# Variable: HeaderRecord

> `const` **HeaderRecord**: `object`

Defined in: ssz.ts:59

Era1 SSZ `HeaderRecord` container (`{ blockHash: Bytes32, totalDifficulty: uint256 }`).

## Type Declaration

### decode()

> **decode**(`bytes`): [`HeaderRecordType`](../type-aliases/HeaderRecordType.md)

#### Parameters

##### bytes

`Uint8Array`

#### Returns

[`HeaderRecordType`](../type-aliases/HeaderRecordType.md)

### encode()

> **encode**(`record`): `Uint8Array`

#### Parameters

##### record

[`HeaderRecordType`](../type-aliases/HeaderRecordType.md)

#### Returns

`Uint8Array`

### merkleRoot()

> **merkleRoot**(`record`): `Uint8Array`

#### Parameters

##### record

[`HeaderRecordType`](../type-aliases/HeaderRecordType.md)

#### Returns

`Uint8Array`
