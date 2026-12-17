import type { BinaryTree } from '@ethereumjs/binarytree'
import type { Common } from '@ethereumjs/common'
import type { MerklePatriciaTrie } from '@ethereumjs/mpt'
import type { PrefixedHexString } from '@ethereumjs/util'
import type { Caches } from './index.ts'

/**
 * Basic state manager options (not to be used directly)
 */
interface BaseStateManagerOpts {
  /**
   * The common to use
   */
  common?: Common
}

/**
 * Options for constructing a {@link SimpleStateManager}.
 */
export interface SimpleStateManagerOpts extends BaseStateManagerOpts {
  // Keep this as an alias so that it might be able to extend in the future
}

/**
 * Options for constructing a {@link FlatStateManager}.
 *
 * @remarks Experimental: API and functionality are not yet stable and may change across releases.
 * Production usage should be evaluated with care depending on the use case.
 */
export interface FlatStateManagerOpts extends BaseStateManagerOpts {
  /**
   * Cap hot resident snap accounts (evicts unpinned keys FIFO).
   * Unset keeps every ingested account in memory (default for unit tests).
   */
  maxResidentAccounts?: number
  /** Cap in-memory storage slot entries when resident caps are enabled (default `200_000`). */
  maxResidentStorageSlots?: number
  /** Cap total resident bytecode bytes when resident caps are enabled (default `64 MiB`). */
  maxResidentCodeBytes?: number
  /** Cap `hash → address` reverse index when resident caps are enabled (default `200_000`). */
  maxHashToAddressEntries?: number
  /** Cap cached account tombstones when resident caps are enabled. */
  maxAccountTombstones?: number
  /** Cap cached storage tombstones when resident caps are enabled. */
  maxStorageTombstones?: number
  /**
   * Invoked synchronously before evicting a post-pivot dirty account from the arena.
   * Throwing aborts eviction (fail closed).
   */
  onEvictDirtyAccount?: (ev: {
    accountHashHex: string
    binary: Uint8Array | undefined
    epoch: number
  }) => void
  onEvictDirtyStorage?: (ev: {
    storageKey: string
    value: Uint8Array | undefined
    epoch: number
  }) => void
  onEvictDirtyCode?: (ev: { codeHashHex: string; bytecode: Uint8Array; epoch: number }) => void
  /**
   * Synchronous fallback when a hash is not in the hot resident set (Ethy disk journals).
   * Must return a 104-byte binary account or `undefined`.
   */
  coldAccountLookup?: (accountHash: Uint8Array) => Uint8Array | undefined
  /**
   * Resolve many cold accounts in parallel (e.g. Ethy async journal reads) before BAL apply.
   */
  coldAccountBatchLookup?: (
    accountHashes: Uint8Array[],
  ) => Promise<Map<string, Uint8Array | undefined>>
  /**
   * Synchronous fallback when bytecode is not in the in-memory code map (Ethy disk code shards).
   * Must return contract bytecode or `undefined`.
   */
  coldCodeLookup?: (codeHash: Uint8Array) => Uint8Array | undefined
  /**
   * Synchronous fallback when a storage slot is not in the in-memory map (Ethy disk storage shards).
   * `slotHash` is keccak256 of the 32-byte slot key. Must return slot value bytes (≤32) or `undefined`.
   */
  coldStorageLookup?: (accountHash: Uint8Array, slotHash: Uint8Array) => Uint8Array | undefined
  /**
   * Bit `b` set = nibble bucket `b` is closed-world (no miss resolvers; absent key = empty).
   * Default `0xffff` keeps legacy full-state behavior.
   */
  closedBucketsMask?: number
  /** Overlay / sandbox resolution policy (default `'full'`). */
  resolutionPolicy?: import('./stateMiss.ts').StateResolutionPolicy
  resolveAccountMiss?: (
    accountHash: Uint8Array,
    policy: import('./stateMiss.ts').StateResolutionPolicy,
  ) => Promise<import('./stateMiss.ts').AccountMissResult>
  resolveStorageMiss?: (
    accountHash: Uint8Array,
    slotHash: Uint8Array,
    policy: import('./stateMiss.ts').StateResolutionPolicy,
  ) => Promise<import('./stateMiss.ts').StorageMissResult>
  resolveCodeMiss?: (
    codeHash: Uint8Array,
    policy: import('./stateMiss.ts').StateResolutionPolicy,
  ) => Promise<import('./stateMiss.ts').CodeMissResult>
}

/** Options for constructing a {@link RPCStateManager}. */
export interface RPCStateManagerOpts extends BaseStateManagerOpts {
  /** HTTP(S) JSON-RPC endpoint URL */
  provider: string
  /**
   * Block number or `'earliest'` pinned on every `eth_getProof` / storage read.
   *
   * Required at construction; change later via {@link RPCStateManager.setBlockTag} (clears caches).
   */
  blockTag: bigint | 'earliest'
}

/**
 * Options for constructing a {@link MerkleStateManager}.
 */
export interface MerkleStateManagerOpts extends BaseStateManagerOpts {
  /**
   * Account trie instance; default creates {@link MerklePatriciaTrie} with `useKeyHashing: true`
   * (Ethereum state trie style). Generic {@link createMPT} defaults `useKeyHashing` to `false`.
   */
  trie?: MerklePatriciaTrie
  /**
   * Option to prefix codehashes in the database. This defaults to `true`.
   * If this is disabled, note that it is possible to corrupt the trie, by deploying code
   * which code is equal to the preimage of a trie-node.
   * E.g. by putting the code `0x80` into the empty trie, will lead to a corrupted trie.
   */
  prefixCodeHashes?: boolean

  /**
   * Option to prefix the keys for the storage tries with the first 7 bytes from the
   * associated account address. Activating this option gives a noticeable performance
   * boost for storage DB reads when operating on larger tries.
   *
   * Note: Activating/deactivating this option causes continued state reads to be
   * incompatible with existing databases.
   *
   * Default: false (for backwards compatibility reasons)
   */
  prefixStorageTrieKeys?: boolean

  /**
   * Options to enable and configure the use of a cache account, code and storage
   * This can be useful for speeding up reads, especially when the trie is large.
   * The cache is only used for reading from the trie and is not used for writing to the trie.
   *
   * Default: false
   */
  caches?: Caches
}

/** Options for a stateless Verkle-backed state manager (requires `common` with verkle crypto). */
export interface StatelessVerkleStateManagerOpts extends BaseStateManagerOpts {
  common: Common // Common required since it provides verkleCrypto through customCrypto
  caches?: Caches
}

/** Options for constructing a {@link StatefulBinaryTreeStateManager}. */
export interface StatefulBinaryTreeStateManagerOpts extends BaseStateManagerOpts {
  /** Node hash function (defaults to the tree's hash function). */
  hashFunction?: (data: Uint8Array) => Uint8Array
  /** Pre-existing {@link BinaryTree} instance. */
  tree?: BinaryTree
  /** Read-through caches for account, code, and storage. */
  caches?: Caches
}

/** Binary tree state keyed by hex address with hex slot values. */
export interface BinaryTreeState {
  [key: PrefixedHexString]: PrefixedHexString | null
}

/** Same as {@link BinaryTreeState} with encoded hex values. */
export interface EncodedBinaryTreeState {
  [key: PrefixedHexString]: PrefixedHexString | null
}

/** Single storage slot entry within an EIP-1186 proof. */
export type StorageProof = {
  key: PrefixedHexString
  proof: PrefixedHexString[]
  value: PrefixedHexString
}

/** EIP-1186 account proof returned by `eth_getProof` and related helpers. */
export type Proof = {
  address: PrefixedHexString
  balance: PrefixedHexString
  codeHash: PrefixedHexString
  nonce: PrefixedHexString
  storageHash: PrefixedHexString
  accountProof: PrefixedHexString[]
  storageProof: StorageProof[]
}
