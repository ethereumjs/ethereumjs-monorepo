[**@ethereumjs/statemanager**](../README.md)

***

[@ethereumjs/statemanager](../README.md) / verifyMerkleStateProof

# Function: verifyMerkleStateProof()

> **verifyMerkleStateProof**(`sm`, `proof`): `Promise`\<`boolean`\>

Defined in: [packages/statemanager/src/proof/merkle.ts:196](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/proof/merkle.ts#L196)

Verify an EIP-1186 proof. Throws if proof is invalid, otherwise returns true.

The account proof is checked against the state root of `sm`, and each storage proof
against the `storageHash` of the proven account.

## Parameters

### sm

[`MerkleStateManager`](../classes/MerkleStateManager.md)

State manager whose state root the account proof is checked against

### proof

`Proof`

the proof to prove

## Returns

`Promise`\<`boolean`\>
