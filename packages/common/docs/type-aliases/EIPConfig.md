[**@ethereumjs/common**](../README.md)

***

[@ethereumjs/common](../README.md) / EIPConfig

# Type Alias: EIPConfig

> **EIPConfig** = `object`

Defined in: [types.ts:224](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/types.ts#L224)

Minimum hardfork and prerequisite EIPs for activating one EIP.

## Properties

### conflictsWith?

> `optional` **conflictsWith?**: `number`[]

Defined in: [types.ts:242](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/types.ts#L242)

EIPs that cannot be activated together with this one. Checked in
[Common.setEIPs](../classes/Common.md#seteips) and [resolveEIPs](../functions/resolveEIPs.md).

***

### minimumHardfork

> **minimumHardfork**: [`Hardfork`](Hardfork.md)

Defined in: [types.ts:231](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/types.ts#L231)

Earliest hardfork where this EIP can be activated in isolation, i.e. the
fork that already provides its prerequisites. This is **not** the hardfork
that schedules the EIP (that list lives on `HardforkConfig.eips`). It is
therefore at least one hardfork before the scheduling fork.

***

### requiredEIPs?

> `optional` **requiredEIPs?**: `number`[]

Defined in: [types.ts:232](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/types.ts#L232)

***

### supersedes?

> `optional` **supersedes?**: `number`[]

Defined in: [types.ts:237](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/types.ts#L237)

EIPs whose behaviour this EIP replaces when both would be active. Used by
[resolveEIPs](../functions/resolveEIPs.md) for documentation and optional validation only.
