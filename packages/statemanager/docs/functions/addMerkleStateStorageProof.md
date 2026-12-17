[**@ethereumjs/statemanager**](../README.md)

***

[@ethereumjs/statemanager](../README.md) / addMerkleStateStorageProof

# Function: addMerkleStateStorageProof()

> **addMerkleStateStorageProof**(`sm`, `storageProof`, `storageHash`, `address`, `safe?`): `Promise`\<`void`\>

Defined in: [packages/statemanager/src/proof/merkle.ts:91](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/proof/merkle.ts#L91)

Adds a storage proof to the state manager

## Parameters

### sm

[`MerkleStateManager`](../classes/MerkleStateManager.md)

### storageProof

`StorageProof`[]

The storage proof

### storageHash

`` `0x${string}` ``

The root hash of the storage trie

### address

[`Address`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/docs/classes/Address.md)

The address

### safe?

`boolean` = `false`

Whether or not to verify if the reported roots match the current storage root

## Returns

`Promise`\<`void`\>
