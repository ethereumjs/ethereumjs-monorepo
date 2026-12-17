**@ethereumjs/statemanager**

***

# @ethereumjs/statemanager

## Classes

- [AccountCache](classes/AccountCache.md)
- [BalUndoRing](classes/BalUndoRing.md)
- [Caches](classes/Caches.md)
- [CodeCache](classes/CodeCache.md)
- [CompactHash128Set](classes/CompactHash128Set.md)
- [FlatStateManager](classes/FlatStateManager.md)
- [MerkleStateManager](classes/MerkleStateManager.md)
- [NegativeLookupBloom](classes/NegativeLookupBloom.md)
- [OriginalStorageCache](classes/OriginalStorageCache.md)
- [RPCBlockChain](classes/RPCBlockChain.md)
- [RPCStateManager](classes/RPCStateManager.md)
- [SimpleStateManager](classes/SimpleStateManager.md)
- [StatefulBinaryTreeStateManager](classes/StatefulBinaryTreeStateManager.md)
- [StateMissUnavailableError](classes/StateMissUnavailableError.md)
- [StorageCache](classes/StorageCache.md)

## Interfaces

- [BinaryTreeState](interfaces/BinaryTreeState.md)
- [CacheOpts](interfaces/CacheOpts.md)
- [CachesStateManagerOpts](interfaces/CachesStateManagerOpts.md)
- [EncodedBinaryTreeState](interfaces/EncodedBinaryTreeState.md)
- [FlatStateManagerOpts](interfaces/FlatStateManagerOpts.md)
- [MerkleStateManagerOpts](interfaces/MerkleStateManagerOpts.md)
- [RPCStateManagerOpts](interfaces/RPCStateManagerOpts.md)
- [SimpleStateManagerOpts](interfaces/SimpleStateManagerOpts.md)
- [StatefulBinaryTreeStateManagerOpts](interfaces/StatefulBinaryTreeStateManagerOpts.md)
- [StatelessVerkleStateManagerOpts](interfaces/StatelessVerkleStateManagerOpts.md)

## Type Aliases

- [AccountMissResult](type-aliases/AccountMissResult.md)
- [BalAccountUndo](type-aliases/BalAccountUndo.md)
- [BalStorageUndo](type-aliases/BalStorageUndo.md)
- [BalUndoFrame](type-aliases/BalUndoFrame.md)
- [BalUndoStateManager](type-aliases/BalUndoStateManager.md)
- [BalUnresolvedUndo](type-aliases/BalUnresolvedUndo.md)
- [CacheType](type-aliases/CacheType.md)
- [CodeMissResult](type-aliases/CodeMissResult.md)
- [ConsumeBALOptions](type-aliases/ConsumeBALOptions.md)
- [FlatAccountSample](type-aliases/FlatAccountSample.md)
- [Proof](type-aliases/Proof.md)
- [StateMissKind](type-aliases/StateMissKind.md)
- [StateResolutionPolicy](type-aliases/StateResolutionPolicy.md)
- [StorageMissResult](type-aliases/StorageMissResult.md)
- [StorageProof](type-aliases/StorageProof.md)

## Variables

- [CacheType](variables/CacheType.md)
- [CODEHASH\_PREFIX](variables/CODEHASH_PREFIX.md)
- [SNAP\_BINARY\_ACCOUNT\_SLAB\_RECORD\_SIZE](variables/SNAP_BINARY_ACCOUNT_SLAB_RECORD_SIZE.md)

## Functions

- [addMerkleStateProofData](functions/addMerkleStateProofData.md)
- [addMerkleStateStorageProof](functions/addMerkleStateStorageProof.md)
- [captureBalUndo](functions/captureBalUndo.md)
- [consumeBAL](functions/consumeBAL.md)
- [consumeBALBatch](functions/consumeBALBatch.md)
- [createFlatStateManager](functions/createFlatStateManager.md)
- [fromMerkleStateProof](functions/fromMerkleStateProof.md)
- [getMerkleStateProof](functions/getMerkleStateProof.md)
- [getRPCStateProof](functions/getRPCStateProof.md)
- [mergeBALs](functions/mergeBALs.md)
- [revertBalUndo](functions/revertBalUndo.md)
- [verifyMerkleStateProof](functions/verifyMerkleStateProof.md)
