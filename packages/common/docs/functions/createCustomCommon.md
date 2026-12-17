[**@ethereumjs/common**](../README.md)

***

[@ethereumjs/common](../README.md) / createCustomCommon

# Function: createCustomCommon()

> **createCustomCommon**(`partialConfig`, `baseChain`, `opts?`): [`Common`](../classes/Common.md)

Defined in: [constructors.ts:17](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/constructors.ts#L17)

Build a [Common](../classes/Common.md) for a custom chain by overriding fields on a preset [ChainConfig](../interfaces/ChainConfig.md).

```javascript
import { createCustomCommon, Mainnet } from '@ethereumjs/common'

createCustomCommon({ chainId: 123 }, Mainnet)
```

Hardfork, EIPs, params, and [BaseOpts.customCrypto](../interfaces/BaseOpts.md#customcrypto) come from `opts` when provided.

## Parameters

### partialConfig

`Partial`\<[`ChainConfig`](../interfaces/ChainConfig.md)\>

### baseChain

[`ChainConfig`](../interfaces/ChainConfig.md)

### opts?

[`BaseOpts`](../interfaces/BaseOpts.md) = `{}`

## Returns

[`Common`](../classes/Common.md)
