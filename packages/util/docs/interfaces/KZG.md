[**@ethereumjs/util**](../README.md)

***

[@ethereumjs/util](../README.md) / KZG

# Interface: KZG

Defined in: [packages/util/src/kzg.ts:6](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/kzg.ts#L6)

Caller-injected KZG backend for EIP-4844 blobs and EIP-7594 peerdas cells.

EthereumJS does not ship a trusted setup; wire an implementation through tx `customCrypto.kzg`.

## Methods

### blobToKzgCommitment()

> **blobToKzgCommitment**(`blob`): `string`

Defined in: [packages/util/src/kzg.ts:8](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/kzg.ts#L8)

#### Parameters

##### blob

`string`

#### Returns

`string`

***

### computeBlobProof()

> **computeBlobProof**(`blob`, `commitment`): `string`

Defined in: [packages/util/src/kzg.ts:9](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/kzg.ts#L9)

#### Parameters

##### blob

`string`

##### commitment

`string`

#### Returns

`string`

***

### computeCells()

> **computeCells**(`blob`): `string`[]

Defined in: [packages/util/src/kzg.ts:17](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/kzg.ts#L17)

#### Parameters

##### blob

`string`

#### Returns

`string`[]

***

### computeCellsAndProofs()

> **computeCellsAndProofs**(`blob`): \[`string`[], `string`[]\]

Defined in: [packages/util/src/kzg.ts:18](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/kzg.ts#L18)

#### Parameters

##### blob

`string`

#### Returns

\[`string`[], `string`[]\]

***

### recoverCellsAndProofs()

> **recoverCellsAndProofs**(`indices`, `cells`): \[`string`[], `string`[]\]

Defined in: [packages/util/src/kzg.ts:19](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/kzg.ts#L19)

#### Parameters

##### indices

`number`[]

##### cells

`string`[]

#### Returns

\[`string`[], `string`[]\]

***

### verifyBlobProofBatch()

> **verifyBlobProofBatch**(`blobs`, `expectedKZGCommitments`, `KZGProofs`): `boolean`

Defined in: [packages/util/src/kzg.ts:11](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/kzg.ts#L11)

#### Parameters

##### blobs

`string`[]

##### expectedKZGCommitments

`string`[]

##### KZGProofs

`string`[]

#### Returns

`boolean`

***

### verifyCellKzgProofBatch()

> **verifyCellKzgProofBatch**(`commitments`, `indices`, `cells`, `proofs`): `boolean`

Defined in: [packages/util/src/kzg.ts:20](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/kzg.ts#L20)

#### Parameters

##### commitments

`string`[]

##### indices

`number`[]

##### cells

`string`[]

##### proofs

`string`[]

#### Returns

`boolean`

***

### verifyProof()

> **verifyProof**(`polynomialKZG`, `z`, `y`, `KZGProof`): `boolean`

Defined in: [packages/util/src/kzg.ts:10](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/kzg.ts#L10)

#### Parameters

##### polynomialKZG

`string`

##### z

`string`

##### y

`string`

##### KZGProof

`string`

#### Returns

`boolean`
