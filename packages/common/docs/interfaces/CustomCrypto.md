[**@ethereumjs/common**](../README.md)

***

[@ethereumjs/common](../README.md) / CustomCrypto

# Interface: CustomCrypto

Defined in: [types.ts:127](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/types.ts#L127)

Optional replacements for default Noble crypto used across EthereumJS when injected via [BaseOpts.customCrypto](BaseOpts.md#customcrypto).

## Properties

### ecdsaRecover?

> `optional` **ecdsaRecover?**: (`sig`, `recId`, `hash`) => `Uint8Array`

Defined in: [types.ts:143](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/types.ts#L143)

Compact-signature ECDSA public-key recovery helper.

#### Parameters

##### sig

`Uint8Array`

##### recId

`number`

##### hash

`Uint8Array`

#### Returns

`Uint8Array`

***

### ecrecover?

> `optional` **ecrecover?**: (`msgHash`, `v`, `r`, `s`, `chainId?`) => `Uint8Array`

Defined in: [types.ts:131](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/types.ts#L131)

Recover signer public key bytes from an ECDSA signature and message hash.

#### Parameters

##### msgHash

`Uint8Array`

##### v

`bigint`

##### r

`Uint8Array`

##### s

`Uint8Array`

##### chainId?

`bigint`

#### Returns

`Uint8Array`

***

### ecsign?

> `optional` **ecsign?**: (`message`, `secretKey`, `opts?`) => `Uint8Array`\<`ArrayBuffer`\>

Defined in: [types.ts:141](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/types.ts#L141)

secp256k1 sign hook compatible with `@noble/curves` (transaction signing).

#### Parameters

##### message

`Uint8Array`

##### secretKey

`Uint8Array`

##### opts?

`ECDSASignOpts`

#### Returns

`Uint8Array`\<`ArrayBuffer`\>

***

### keccak256?

> `optional` **keccak256?**: (`msg`) => `Uint8Array`

Defined in: [types.ts:129](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/types.ts#L129)

Keccak-256 digest; used for addresses, trie nodes, and many hashes.

#### Parameters

##### msg

`Uint8Array`

#### Returns

`Uint8Array`

***

### kzg?

> `optional` **kzg?**: `KZG`

Defined in: [types.ts:145](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/types.ts#L145)

KZG backend for blob transactions and 4844 precompile paths when wired by the caller.

***

### sha256?

> `optional` **sha256?**: (`msg`) => `Uint8Array`

Defined in: [types.ts:139](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/types.ts#L139)

SHA-256 digest where the stack requires it (not the primary Ethereum hash).

#### Parameters

##### msg

`Uint8Array`

#### Returns

`Uint8Array`
