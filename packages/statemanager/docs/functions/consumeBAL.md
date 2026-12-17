[**@ethereumjs/statemanager**](../README.md)

***

[@ethereumjs/statemanager](../README.md) / consumeBAL

# Function: consumeBAL()

> **consumeBAL**(`stateManager`, `bal`, `optsOrExpectedStateRoot?`): `Promise`\<`void`\>

Defined in: [packages/statemanager/src/consumeBAL.ts:162](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/consumeBAL.ts#L162)

Apply an EIP-7928 block-level access list onto `stateManager` without
executing transactions. Last post-balance / nonce / code / storage win;
EIP-161 empty accounts are deleted. Optionally checks `expectedStateRoot`.

Shared by every state manager in this package (`sm.consumeBAL(...)`).
Custom `StateManagerInterface` implementations can call this helper or
leave `consumeBAL` unimplemented (it is optional on the interface).

## Parameters

### stateManager

[`StateManagerInterface`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/docs/interfaces/StateManagerInterface.md)

### bal

`BALInput`

### optsOrExpectedStateRoot?

`Uint8Array`\<`ArrayBufferLike`\> \| [`ConsumeBALOptions`](../type-aliases/ConsumeBALOptions.md)

## Returns

`Promise`\<`void`\>

## Throws

If the BAL JSON is invalid, an account change is malformed, or `expectedStateRoot` mismatches

## Throws

If the state manager cannot apply account/storage/code deltas
