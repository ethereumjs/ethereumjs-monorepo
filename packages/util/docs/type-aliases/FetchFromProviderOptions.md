[**@ethereumjs/util**](../README.md)

***

[@ethereumjs/util](../README.md) / FetchFromProviderOptions

# Type Alias: FetchFromProviderOptions

> **FetchFromProviderOptions** = `object`

Defined in: [packages/util/src/provider.ts:12](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/provider.ts#L12)

Options for [fetchFromProvider](../functions/fetchFromProvider.md).

## Properties

### checkRpcError?

> `optional` **checkRpcError?**: `boolean`

Defined in: [packages/util/src/provider.ts:18](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/provider.ts#L18)

When true, throw if the JSON-RPC envelope contains an `error` field (default: false).

***

### maxResponseBytes?

> `optional` **maxResponseBytes?**: `number`

Defined in: [packages/util/src/provider.ts:16](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/provider.ts#L16)

When set, abort after this many response body bytes.

***

### timeout?

> `optional` **timeout?**: `number`

Defined in: [packages/util/src/provider.ts:14](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/src/provider.ts#L14)

Request timeout in milliseconds (default: 60000)
