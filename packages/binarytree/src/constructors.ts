import {
  KeyEncoding,
  MapDB,
  ValueEncoding,
  bytesToUnprefixedHex,
  unprefixedHexToBytes,
} from '@ethereumjs/util'
import { blake3 } from '@noble/hashes/blake3.js'

import { BinaryTree } from './binaryTree.ts'
import { ROOT_DB_KEY } from './types.ts'

import type { BinaryTreeOpts } from './types.ts'

/**
 * Create an EIP-7864 binary tree with defaults and an empty root when none is persisted.
 *
 * @remarks Experimental (EIP-7864): public API and behaviour may change on patch releases.
 */
export async function createBinaryTree(opts?: Partial<BinaryTreeOpts>) {
  // Same encoding as in CheckpointDB, which persists the root on writes
  const key = bytesToUnprefixedHex(ROOT_DB_KEY)
  const encodingOpts = { keyEncoding: KeyEncoding.String, valueEncoding: ValueEncoding.String }

  // Provide sensible default options
  const parsedOptions = {
    ...opts,
    db: opts?.db ?? new MapDB<string, Uint8Array>(),
    useRootPersistence: opts?.useRootPersistence ?? false,
    cacheSize: opts?.cacheSize ?? 0,
    hashFunction: opts?.hashFunction ?? blake3,
  }

  if (parsedOptions.useRootPersistence === true) {
    if (parsedOptions.root === undefined) {
      const root = await parsedOptions.db.get(key, encodingOpts)
      if (typeof root === 'string') {
        parsedOptions.root = unprefixedHexToBytes(root)
      } else {
        parsedOptions.root = root
      }
    } else {
      await parsedOptions.db.put(key, bytesToUnprefixedHex(parsedOptions.root), encodingOpts)
    }
  }

  const tree = new BinaryTree(parsedOptions)
  // If the root node does not exist, initialize the empty root node
  if (parsedOptions.root === undefined) await tree.createRootNode()
  return tree
}
