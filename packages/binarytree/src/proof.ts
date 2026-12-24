import { EthereumJSErrorWithoutCode, equalsBytes } from '@ethereumjs/util'

import { createBinaryTree } from './constructors.ts'
import { decodeBinaryNode, isStemBinaryNode } from './node/index.ts'

import type { BinaryTree } from './binaryTree.ts'
import type { BinaryNode } from './node/index.ts'

/**
 * Load proof nodes into a new binary tree and set its root.
 *
 * @remarks Experimental (EIP-7864): public API and behaviour may change on patch releases.
 */
export async function binaryTreeFromProof(proof: Uint8Array[]): Promise<BinaryTree> {
  const proofTrie = await createBinaryTree()
  const putStack: [Uint8Array, BinaryNode][] = proof.map((bytes) => {
    const node = decodeBinaryNode(bytes)
    return [proofTrie['merkelize'](node), node]
  })
  await proofTrie.saveStack(putStack)
  const root = putStack[0][0]
  proofTrie.root(root)
  return proofTrie
}

/**
 * Verify a binary tree proof for `key` against `rootHash`.
 *
 * @remarks Experimental (EIP-7864): public API and behaviour may change on patch releases.
 *
 * @throws If the proof is invalid
 * @returns Proven value, or `null` for a valid non-existence proof
 */
export async function verifyBinaryProof(
  rootHash: Uint8Array,
  key: Uint8Array,
  proof: Uint8Array[],
): Promise<Uint8Array | null> {
  const proofTrie = await binaryTreeFromProof(proof)
  if (!equalsBytes(proofTrie.root(), rootHash)) {
    throw EthereumJSErrorWithoutCode('rootHash does not match proof root')
  }
  const [value] = await proofTrie.get(key.slice(0, 31), [key[31]])
  // The last node of a non-existence proof can also be an internal node without the child
  const lastNode = decodeBinaryNode(proof[proof.length - 1])
  const expectedValue = isStemBinaryNode(lastNode) ? lastNode.getValue(key[31]) : null
  if (!expectedValue) {
    if (value) {
      throw EthereumJSErrorWithoutCode('Proof is invalid')
    }
  } else if (value && !equalsBytes(value, expectedValue)) {
    throw EthereumJSErrorWithoutCode('Proof is invalid')
  }
  return value
}
