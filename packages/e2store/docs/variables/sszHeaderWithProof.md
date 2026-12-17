[**@ethereumjs/e2store**](../README.md)

***

[@ethereumjs/e2store](../README.md) / sszHeaderWithProof

# Variable: sszHeaderWithProof

> `const` **sszHeaderWithProof**: `object`

Defined in: ssz.ts:149

E2HS SSZ `HeaderWithProof` container (`{ header: ByteList[2048], proof: ByteList[1024] }`).

## Type Declaration

### decode()

> **decode**(`bytes`): [`HeaderWithProof`](../type-aliases/HeaderWithProof.md)

#### Parameters

##### bytes

`Uint8Array`

#### Returns

[`HeaderWithProof`](../type-aliases/HeaderWithProof.md)

### encode()

> **encode**(`value`): `Uint8Array`

#### Parameters

##### value

[`HeaderWithProof`](../type-aliases/HeaderWithProof.md)

#### Returns

`Uint8Array`
