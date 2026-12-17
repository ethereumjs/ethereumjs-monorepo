[**@ethereumjs/statemanager**](../README.md)

***

[@ethereumjs/statemanager](../README.md) / CompactHash128Set

# Class: CompactHash128Set

Defined in: [packages/statemanager/src/scale/compactHash128Set.ts:51](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/scale/compactHash128Set.ts#L51)

Zero-GC open-addressed 128-bit hash set backed by a single flat `Uint32Array`.

Stores the first 16 bytes (128 bits) of 32-byte keccak256 hashes (code hashes / account
hashes) with zero JS heap objects and zero per-lookup allocations. At 2.6M Sepolia entries
the table occupies a flat 64 MiB `ArrayBuffer` (4,194,304 slots x 16 bytes, ~62% load),
eliminating V8 Map GC churn and shard-index disk thrashing on resume scans.

Slots are chosen from the first two key words mixed with a random per-instance seed, so
keys ground to share low hash bits cannot be aimed at one probe chain.

## Constructors

### Constructor

> **new CompactHash128Set**(`initialCapacity?`): `CompactHash128Set`

Defined in: [packages/statemanager/src/scale/compactHash128Set.ts:60](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/scale/compactHash128Set.ts#L60)

#### Parameters

##### initialCapacity?

`number` = `INITIAL_CAPACITY`

#### Returns

`CompactHash128Set`

## Accessors

### size

#### Get Signature

> **get** **size**(): `number`

Defined in: [packages/statemanager/src/scale/compactHash128Set.ts:81](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/scale/compactHash128Set.ts#L81)

##### Returns

`number`

## Methods

### addBytes()

> **addBytes**(`bytes`, `offset?`): `boolean`

Defined in: [packages/statemanager/src/scale/compactHash128Set.ts:101](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/scale/compactHash128Set.ts#L101)

#### Parameters

##### bytes

`Uint8Array`

##### offset?

`number` = `0`

#### Returns

`boolean`

***

### addHex()

> **addHex**(`hex`): `boolean`

Defined in: [packages/statemanager/src/scale/compactHash128Set.ts:159](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/scale/compactHash128Set.ts#L159)

#### Parameters

##### hex

`string`

#### Returns

`boolean`

***

### byteLength()

> **byteLength**(): `number`

Defined in: [packages/statemanager/src/scale/compactHash128Set.ts:85](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/scale/compactHash128Set.ts#L85)

#### Returns

`number`

***

### clear()

> **clear**(): `void`

Defined in: [packages/statemanager/src/scale/compactHash128Set.ts:89](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/scale/compactHash128Set.ts#L89)

#### Returns

`void`

***

### hasBytes()

> **hasBytes**(`bytes`, `offset?`): `boolean`

Defined in: [packages/statemanager/src/scale/compactHash128Set.ts:130](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/scale/compactHash128Set.ts#L130)

#### Parameters

##### bytes

`Uint8Array`

##### offset?

`number` = `0`

#### Returns

`boolean`

***

### hasHex()

> **hasHex**(`hex`): `boolean`

Defined in: [packages/statemanager/src/scale/compactHash128Set.ts:170](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/scale/compactHash128Set.ts#L170)

#### Parameters

##### hex

`string`

#### Returns

`boolean`
