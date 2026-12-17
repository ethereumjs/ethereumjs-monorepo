[**@ethereumjs/vm**](../README.md)

***

[@ethereumjs/vm](../README.md) / applyStateOverride

# Function: applyStateOverride()

> **applyStateOverride**(`stateManager`, `overrides`, `limits?`): `Promise`\<\{ `ok`: `true`; \} \| \{ `ok`: `false`; `reason`: `string`; \}\>

Defined in: [vm/src/stateOverride.ts:53](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/vm/src/stateOverride.ts#L53)

Apply Geth-compatible account and storage overrides to a state manager.

Input is fully validated before any state is changed. `state` replaces storage,
while `stateDiff` updates selected slots; supplying both for one account is invalid.

## Parameters

### stateManager

[`StateManagerInterface`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/docs/interfaces/StateManagerInterface.md)

### overrides

`unknown`

### limits?

[`StateOverrideLimits`](../type-aliases/StateOverrideLimits.md) = `{}`

## Returns

`Promise`\<\{ `ok`: `true`; \} \| \{ `ok`: `false`; `reason`: `string`; \}\>
