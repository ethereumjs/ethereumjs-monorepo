[**@ethereumjs/util**](../README.md)

***

[@ethereumjs/util](../README.md) / toType

# Function: toType()

Coerce an input value to a selected output representation.

## Call Signature

> **toType**\<`T`\>(`input`, `outputType`): `null`

Defined in: [packages/util/src/types.ts:74](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/types.ts#L74)

Coerce `null` through toType (returns `null` for any output type).

### Type Parameters

#### T

`T` *extends* [`TypeOutput`](../type-aliases/TypeOutput.md)

### Parameters

#### input

`null`

#### outputType

`T`

### Returns

`null`

## Call Signature

> **toType**\<`T`\>(`input`, `outputType`): `undefined`

Defined in: [packages/util/src/types.ts:76](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/types.ts#L76)

Coerce an input value to a selected output representation.

### Type Parameters

#### T

`T` *extends* [`TypeOutput`](../type-aliases/TypeOutput.md)

### Parameters

#### input

`undefined`

#### outputType

`T`

### Returns

`undefined`

## Call Signature

> **toType**\<`T`\>(`input`, `outputType`): [`TypeOutputReturnType`](../type-aliases/TypeOutputReturnType.md)\[`T`\]

Defined in: [packages/util/src/types.ts:78](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/types.ts#L78)

Coerce an input value to a selected output representation.

### Type Parameters

#### T

`T` *extends* [`TypeOutput`](../type-aliases/TypeOutput.md)

### Parameters

#### input

[`ToBytesInputTypes`](../type-aliases/ToBytesInputTypes.md)

#### outputType

`T`

### Returns

[`TypeOutputReturnType`](../type-aliases/TypeOutputReturnType.md)\[`T`\]
