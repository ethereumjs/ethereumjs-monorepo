[**@ethereumjs/common**](../README.md)

***

[@ethereumjs/common](../README.md) / resolveEIPs

# Function: resolveEIPs()

> **resolveEIPs**(`eips`, `common?`): `number`[]

Defined in: [resolveEips.ts:15](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/resolveEips.ts#L15)

Expand an EIP list with transitive [EIPConfig.requiredEIPs](../type-aliases/EIPConfig.md#requiredeips) in
dependency order, then validate [EIPConfig.conflictsWith](../type-aliases/EIPConfig.md#conflictswith) pairs.

Does not mutate [Common](../classes/Common.md). Pass the result to [CommonOpts.eips](../interfaces/CommonOpts.md#eips) or
[Common.setEIPs](../classes/Common.md#seteips) (both apply the list in place).

## Parameters

### eips

`number`[]

### common?

[`Common`](../classes/Common.md)

## Returns

`number`[]
