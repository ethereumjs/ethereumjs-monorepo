import {
  type BinaryPathBatchEntry,
  BinaryPathMPT,
  type BinaryPathNodeStore,
  type ExternalLeafStore,
  InMemoryBinaryPathStore,
} from '@ethereumjs/mpt'
import { bytesToUnprefixedHex, equalsBytes } from '@ethereumjs/util'

import { ethyKeccak256 } from '../crypto/keccak.ts'

import { BucketSegmentEngine } from './bucketSegmentEngine.ts'
import { SlabOverlayLeafStore } from './slabLeafStore.ts'

export type BucketSubtreeTrieOpts = {
  bucket: number
  dataDir?: string
  store?: BinaryPathNodeStore
  leaves?: ExternalLeafStore
  maxAnchorSnapshots?: number
}

const MAX_HOT_STORAGE_TRIES = 64

function resolveEngine(dataDir: string, bucket: number): BucketSegmentEngine {
  return BucketSegmentEngine.openSync(dataDir, bucket)
}

function resolveAccountStore(opts: BucketSubtreeTrieOpts): BinaryPathNodeStore {
  if (opts.store !== undefined) return opts.store
  if (opts.dataDir !== undefined) {
    return resolveEngine(opts.dataDir, opts.bucket).accountStore()
  }
  return new InMemoryBinaryPathStore()
}

/** Live `1/16th` account + per-contract storage tries for custody bucket `b` (WP-16f). */
export class BucketSubtreeTrie {
  readonly bucket: number
  private readonly _account: BinaryPathMPT
  private readonly _storage = new Map<string, BinaryPathMPT>()
  private readonly _storageBaseDir: string | undefined
  private readonly _maxAnchorSnapshots: number
  private readonly _activeAnchors: Array<string | bigint> = []

  private constructor(
    bucket: number,
    account: BinaryPathMPT,
    maxAnchorSnapshots: number,
    dataDir?: string,
  ) {
    this.bucket = bucket
    this._account = account
    this._maxAnchorSnapshots = maxAnchorSnapshots
    this._storageBaseDir = dataDir
  }

  static create(opts: BucketSubtreeTrieOpts): BucketSubtreeTrie {
    const maxAnchors = opts.maxAnchorSnapshots ?? 4
    const store = resolveAccountStore(opts)
    const omitLeafNodes = opts.leaves?.findByPrefix !== undefined
    const account = new BinaryPathMPT({
      prefixNibbles: [opts.bucket],
      keccak256: ethyKeccak256,
      store,
      leaves: opts.leaves,
      omitLeafNodes,
      maxAnchorSnapshots: maxAnchors,
    })
    return new BucketSubtreeTrie(opts.bucket, account, maxAnchors, opts.dataDir)
  }

  static async fromSortedLeaves(
    opts: BucketSubtreeTrieOpts & {
      rows:
        | AsyncIterable<{ key: Uint8Array; value: Uint8Array }>
        | { key: Uint8Array; value: Uint8Array }[]
    },
  ): Promise<BucketSubtreeTrie> {
    const maxAnchors = opts.maxAnchorSnapshots ?? 4
    const store = resolveAccountStore(opts)
    const omitLeafNodes = opts.leaves?.findByPrefix !== undefined
    const account = await BinaryPathMPT.buildFromSortedStream(opts.rows, {
      prefixNibbles: [opts.bucket],
      keccak256: ethyKeccak256,
      store,
      leaves: opts.leaves,
      omitLeafNodes,
      maxAnchorSnapshots: maxAnchors,
    })
    return new BucketSubtreeTrie(opts.bucket, account, maxAnchors, opts.dataDir)
  }

  static async reopen(opts: BucketSubtreeTrieOpts): Promise<BucketSubtreeTrie> {
    const maxAnchors = opts.maxAnchorSnapshots ?? 4
    const store = resolveAccountStore(opts)
    const omitLeafNodes = opts.leaves?.findByPrefix !== undefined
    const account = await BinaryPathMPT.open({
      store,
      prefixNibbles: [opts.bucket],
      keccak256: ethyKeccak256,
      leaves: opts.leaves,
      omitLeafNodes,
      maxAnchorSnapshots: maxAnchors,
    })
    return new BucketSubtreeTrie(opts.bucket, account, maxAnchors, opts.dataDir)
  }

  static forTestBucket(bucket: number, leaves?: SlabOverlayLeafStore): BucketSubtreeTrie {
    return BucketSubtreeTrie.create({ bucket, leaves: leaves ?? new SlabOverlayLeafStore() })
  }

  accountTrie(): BinaryPathMPT {
    return this._account
  }

  branchSlotReference(): Uint8Array {
    return this._account.branchSlotReference()
  }

  captureAnchor(anchorId: string | bigint): Uint8Array {
    const root = this._account.captureAnchor(anchorId)
    for (const st of this._storage.values()) {
      st.captureAnchor(anchorId)
    }
    const existingIdx = this._activeAnchors.findIndex((id) => id === anchorId)
    if (existingIdx >= 0) {
      this._activeAnchors.splice(existingIdx, 1)
    }
    this._activeAnchors.push(anchorId)
    while (this._activeAnchors.length > this._maxAnchorSnapshots) {
      this._activeAnchors.shift()
    }
    return root
  }

  releaseAnchor(anchorId: string | bigint): void {
    this._account.releaseAnchor(anchorId)
    for (const st of this._storage.values()) {
      st.releaseAnchor(anchorId)
    }
    const idx = this._activeAnchors.findIndex((id) => id === anchorId)
    if (idx >= 0) this._activeAnchors.splice(idx, 1)
  }

  async applyAccountBatch(entries: ReadonlyArray<BinaryPathBatchEntry>): Promise<Uint8Array> {
    const filtered: BinaryPathBatchEntry[] = []
    for (const e of entries) {
      if (e.key.length < 1 || e.key[0]! >> 4 !== this.bucket) continue
      filtered.push(e)
    }
    if (filtered.length === 0) return this.branchSlotReference()
    return this._account.applyBatch(filtered)
  }

  private _touchStorageCache(hex: string, openedTrie: BinaryPathMPT): void {
    this._storage.delete(hex)
    this._storage.set(hex, openedTrie)
    // Only evict when disk-backed; in-memory tries cannot be reopened from disk.
    if (this._storageBaseDir === undefined) return
    let guard = 0
    while (this._storage.size > MAX_HOT_STORAGE_TRIES && guard < this._storage.size + 4) {
      guard++
      const oldest = this._storage.keys().next().value
      if (oldest === undefined) break
      const evictCandidate = this._storage.get(oldest)
      if (evictCandidate === undefined) {
        this._storage.delete(oldest)
        continue
      }
      if (typeof evictCandidate.hasActiveAnchorDiffs !== 'function') {
        this._storage.delete(oldest)
        continue
      }
      if (evictCandidate.hasActiveAnchorDiffs()) {
        this._storage.delete(oldest)
        this._storage.set(oldest, evictCandidate)
        continue
      }
      this._storage.delete(oldest)
    }
  }

  private _mirrorActiveAnchors(trie: BinaryPathMPT): void {
    for (const anchorId of this._activeAnchors) {
      trie.captureAnchor(anchorId)
    }
  }

  private _contractAccountHash(hex: string): Uint8Array {
    const out = new Uint8Array(32)
    const raw = hex.length % 2 === 0 ? hex : `0${hex}`
    for (let i = 0; i < 32; i++) {
      const off = i * 2
      if (off + 2 <= raw.length) out[i] = Number.parseInt(raw.slice(off, off + 2), 16)
    }
    return out
  }

  private async _diskStorageExists(hex: string): Promise<boolean> {
    if (this._storageBaseDir === undefined) return false
    const accountHash = this._contractAccountHash(hex)
    const store = resolveEngine(this._storageBaseDir, this.bucket).namespaceStore({
      nsKind: 1,
      accountHash,
    })
    const trie = await BinaryPathMPT.open({
      store,
      keccak256: ethyKeccak256,
      maxAnchorSnapshots: this._maxAnchorSnapshots,
    })
    return !equalsBytes(trie.root(), trie.EMPTY_TRIE_ROOT)
  }

  private async _openStorageTrie(accountHash: Uint8Array): Promise<BinaryPathMPT> {
    const hex = bytesToUnprefixedHex(accountHash)
    const cached = this._storage.get(hex)
    if (cached !== undefined) {
      this._touchStorageCache(hex, cached)
      return cached
    }
    const trie =
      this._storageBaseDir !== undefined
        ? await BinaryPathMPT.open({
            store: resolveEngine(this._storageBaseDir, this.bucket).namespaceStore({
              nsKind: 1,
              accountHash: this._contractAccountHash(hex),
            }),
            keccak256: ethyKeccak256,
            maxAnchorSnapshots: this._maxAnchorSnapshots,
          })
        : new BinaryPathMPT({
            keccak256: ethyKeccak256,
            store: new InMemoryBinaryPathStore(),
            maxAnchorSnapshots: this._maxAnchorSnapshots,
          })
    this._mirrorActiveAnchors(trie)
    this._touchStorageCache(hex, trie)
    return trie
  }

  /**
   * Return an existing per-contract storage trie (checking disk when evicted from RAM cache),
   * or `undefined` if this contract has no tracked storage trie.
   */
  async openExistingStorageTrie(accountHash: Uint8Array): Promise<BinaryPathMPT | undefined> {
    const hex = bytesToUnprefixedHex(accountHash)
    const cached = this._storage.get(hex)
    if (cached !== undefined) {
      this._touchStorageCache(hex, cached)
      return cached
    }
    if (!(await this._diskStorageExists(hex))) return undefined
    return this._openStorageTrie(accountHash)
  }

  async storageRootFor(accountHash: Uint8Array): Promise<Uint8Array> {
    const trie = await this.openExistingStorageTrie(accountHash)
    if (trie === undefined) return this._account.EMPTY_TRIE_ROOT
    const root = trie.root()
    return equalsBytes(root, trie.EMPTY_TRIE_ROOT) ? this._account.EMPTY_TRIE_ROOT : root
  }

  async applyStorageBatch(
    accountHash: Uint8Array,
    mutations: ReadonlyArray<BinaryPathBatchEntry>,
  ): Promise<Uint8Array> {
    if (mutations.length === 0) return this.storageRootFor(accountHash)
    const trie = await this._openStorageTrie(accountHash)
    const root = await trie.applyBatch(mutations)
    if (equalsBytes(root, trie.EMPTY_TRIE_ROOT) && this._activeAnchors.length === 0) {
      this._storage.delete(bytesToUnprefixedHex(accountHash))
    }
    return root
  }

  getStorageTrie(accountHash: Uint8Array): BinaryPathMPT | undefined {
    return this._storage.get(bytesToUnprefixedHex(accountHash))
  }
}
