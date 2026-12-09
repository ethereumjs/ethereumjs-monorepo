import type { BinaryPathBatchOp, BinaryPathNodeStore } from '@ethereumjs/mpt'

import type { BucketSegmentEngine, TrieNamespace } from './bucketSegmentEngine.ts'

/**
 * Disk-backed `BinaryPathNodeStore` multiplexed in {@link BucketSegmentEngine} (WP-18).
 * Construct via `BucketSegmentEngine.accountStore()` / `namespaceStore()`.
 */
export class DiskPathNodeStore implements BinaryPathNodeStore {
  private readonly _inner: BinaryPathNodeStore

  constructor(engine: BucketSegmentEngine, ns: TrieNamespace) {
    this._inner = engine.namespaceStore(ns)
  }

  async getNode(pathKey: Uint8Array): Promise<Uint8Array | null> {
    return this._inner.getNode(pathKey)
  }

  async putNode(pathKey: Uint8Array, bytes: Uint8Array): Promise<void> {
    return this._inner.putNode(pathKey, bytes)
  }

  async deleteNode(pathKey: Uint8Array): Promise<void> {
    return this._inner.deleteNode(pathKey)
  }

  async applyBatch(ops: BinaryPathBatchOp[]): Promise<void> {
    return this._inner.applyBatch(ops)
  }
}
