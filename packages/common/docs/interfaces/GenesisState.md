[**@ethereumjs/common**](../README.md)

***

[@ethereumjs/common](../README.md) / GenesisState

# Interface: GenesisState

Defined in: [gethGenesis.ts:133](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/src/gethGenesis.ts#L133)

Initial world state for custom chains: hex balance per address, or an [AccountState](../type-aliases/AccountState.md) tuple
with nonce, bytecode, and storage pairs for contracts.

```javascript
{
  '0x0…01': '0x100',
  '0x0…02': ['0x1', '0xRUNTIME_BYTECODE', [['0xkey', '0xval']]],
}
```

## Indexable

> \[`key`: `` `0x${string}` ``\]: `` `0x${string}` `` \| [`AccountState`](../type-aliases/AccountState.md)
