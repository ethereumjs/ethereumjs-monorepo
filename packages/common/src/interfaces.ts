/**
 * Cross-package contracts for world state and binary-tree execution witnesses.
 */

import type {
  Account,
  Address,
  BALInput,
  BALJSONBlockAccessList,
  BinaryAccount,
  BinaryTreeExecutionWitness,
  PrefixedHexString,
} from '@ethereumjs/util'

/** Options for experimental Amsterdam {@link StateManagerInterface.consumeBAL}. */
export type ConsumeBALOptions = {
  expectedStateRoot?: Uint8Array
  shouldApplyAccount?: (address: Address) => boolean
}

/** Flat map of hashed storage keys to hex values. */
export interface StorageDump {
  [key: string]: string
}

/**
 * Object that can contain a set of storage keys associated with an account.
 */
export interface StorageRange {
  /**
   * A dictionary where the keys are hashed storage keys, and the values are
   * objects containing the preimage of the hashed key (in `key`) and the
   * storage key (in `value`). Currently, there is no way to retrieve preimages,
   * so they are always `null`.
   */
  storage: {
    [key: string]: {
      key: string | null
      value: string
    }
  }
  /**
   * The next (hashed) storage key after the greatest storage key
   * contained in `storage`.
   */
  nextKey: string | null
}

/** Partial account fields for {@link StateManagerInterface.modifyAccountFields}. */
export type AccountFields = Partial<
  Pick<Account, 'nonce' | 'balance' | 'storageRoot' | 'codeHash' | 'codeSize'>
>

/** Merkle proof for one storage slot. */
export type StorageProof = {
  key: PrefixedHexString
  proof: PrefixedHexString[]
  value: PrefixedHexString
}

/** Merkle proof bundle for an account and its storage. */
export type Proof = {
  address: PrefixedHexString
  balance: PrefixedHexString
  codeHash: PrefixedHexString
  nonce: PrefixedHexString
  storageHash: PrefixedHexString
  accountProof: PrefixedHexString[]
  storageProof: StorageProof[]
}

/**
 * Binary tree related
 *
 * Experimental (do not implement)
 */
export type AccessEventFlags = {
  stemRead: boolean
  stemWrite: boolean
  chunkRead: boolean
  chunkWrite: boolean
  chunkFill: boolean
}

/** Kind of binary-tree state accessed during execution. */
export type BinaryTreeAccessedStateType =
  (typeof BinaryTreeAccessedStateType)[keyof typeof BinaryTreeAccessedStateType]

/** Kind of binary-tree state accessed during execution. */
export const BinaryTreeAccessedStateType = {
  BasicData: 'basicData',
  CodeHash: 'codeHash',
  Code: 'code',
  Storage: 'storage',
} as const

/** Low-level binary-tree access record before normalization. */
export type RawBinaryTreeAccessedState = {
  address: Address
  treeIndex: number | bigint
  chunkIndex: number
  chunkKey: PrefixedHexString
}

/** Normalized binary-tree access event emitted by the EVM. */
export type BinaryTreeAccessedState =
  | {
      type: Exclude<
        BinaryTreeAccessedStateType,
        typeof BinaryTreeAccessedStateType.Code | typeof BinaryTreeAccessedStateType.Storage
      >
    }
  | { type: typeof BinaryTreeAccessedStateType.Code; codeOffset: number }
  | { type: typeof BinaryTreeAccessedStateType.Storage; slot: bigint }

/** Binary-tree access event including address and chunk key. */
export type BinaryTreeAccessedStateWithAddress = BinaryTreeAccessedState & {
  address: Address
  chunkKey: PrefixedHexString
}
/** Binary-tree access witness used for Verkle-style gas accounting during execution. */
export interface BinaryTreeAccessWitnessInterface {
  accesses(): Generator<BinaryTreeAccessedStateWithAddress>
  rawAccesses(): Generator<RawBinaryTreeAccessedState>
  debugWitnessCost(): void
  readAccountBasicData(address: Address): bigint
  writeAccountBasicData(address: Address): bigint
  readAccountCodeHash(address: Address): bigint
  writeAccountCodeHash(address: Address): bigint
  readAccountHeader(address: Address): bigint
  writeAccountHeader(address: Address): bigint
  readAccountCodeChunks(contract: Address, startPc: number, endPc: number): bigint
  writeAccountCodeChunks(contract: Address, startPc: number, endPc: number): bigint
  readAccountStorage(contract: Address, storageSlot: bigint): bigint
  writeAccountStorage(contract: Address, storageSlot: bigint): bigint
  merge(accessWitness: BinaryTreeAccessWitnessInterface): void
  commit(): void
  revert(): void
}

/**
 * Minimal surface of a binary-tree-backed state manager as required for
 * binary execution witness generation (see `generateBinaryExecutionWitness`
 * in the `@ethereumjs/evm` package).
 *
 * `StatefulBinaryTreeStateManager` from `@ethereumjs/statemanager` implements
 * this interface; custom state managers can implement it to support witness
 * generation without depending on the concrete class.
 *
 * The `tree` shape is structural (rather than referencing the `BinaryTree`
 * class) so that this package does not depend on `@ethereumjs/binarytree`;
 * `BinaryTree` satisfies it.
 */
export interface BinaryTreeStateManagerInterface {
  /**
   * Gets the current state root of the underlying tree.
   */
  getStateRoot(): Promise<Uint8Array>
  /**
   * The underlying binary tree holding the state.
   */
  readonly tree: {
    /**
     * Gets (no argument) and/or sets (`Uint8Array` argument) the current root
     * of the tree.
     */
    root(value?: Uint8Array | null): Uint8Array
    /**
     * Retrieves the values at the given `suffixes` of the node at `stem`.
     */
    get(stem: Uint8Array, suffixes: number[]): Promise<(Uint8Array | null)[]>
    /**
     * Runs `operation` while holding the tree's internal lock, releasing the
     * lock when the returned promise settles.
     */
    withLock<T>(operation: () => Promise<T>): Promise<T>
  }
}

/**
 * Core state access surface implemented by EthereumJS state managers.
 *
 * Matches the `@ethereumjs/statemanager` package API.
 */
export interface StateManagerInterface {
  /** Read account header fields, or `undefined` if absent. */
  getAccount(address: Address): Promise<Account | undefined>
  /** Create or replace the account at `address`; omit `account` to clear it. */
  putAccount(address: Address, account?: Account): Promise<void>
  /** Remove the account and its storage from the trie overlay. */
  deleteAccount(address: Address): Promise<void>
  /** Patch selected account fields without a full read-modify-write. */
  modifyAccountFields(address: Address, accountFields: AccountFields): Promise<void>

  /** Store runtime bytecode and update `codeHash` / `codeSize` for `address`. */
  putCode(address: Address, value: Uint8Array): Promise<void>
  /** Return deployed bytecode (empty when none). */
  getCode(address: Address): Promise<Uint8Array>
  /** Byte length of code at `address` (may avoid loading full bytecode). */
  getCodeSize(address: Address): Promise<number>

  /** Read one 32-byte storage slot. */
  getStorage(address: Address, key: Uint8Array): Promise<Uint8Array>
  /** Write one 32-byte storage slot. */
  putStorage(address: Address, key: Uint8Array, value: Uint8Array): Promise<void>
  /** Drop all slots for `address` (e.g. before `SELFDESTRUCT` cleanup). */
  clearStorage(address: Address): Promise<void>

  /** Open a reversible journal checkpoint (nested checkpoints supported). */
  checkpoint(): Promise<void>
  /** Persist the top checkpoint to the parent journal level. */
  commit(): Promise<void>
  /** Discard changes back to the last {@link checkpoint}. */
  revert(): Promise<void>

  /** Current world-state root hash. */
  getStateRoot(): Promise<Uint8Array>
  /** Switch the manager to `stateRoot`, optionally clearing warm caches. */
  setStateRoot(stateRoot: Uint8Array, clearCache?: boolean): Promise<void>
  /** Whether `root` is available locally (client sync helper). */
  hasStateRoot(root: Uint8Array): Promise<boolean> // only used in client

  /*
   * Extra Functionality
   *
   * Optional non-essential methods, these methods should always be guarded
   * on usage (check for existence)
   */
  // Client RPC
  dumpStorage?(address: Address): Promise<StorageDump>
  dumpStorageRange?(address: Address, startKey: bigint, limit: number): Promise<StorageRange>
  /**
   * Apply an EIP-7928 block-level access list onto this state (no EVM execution).
   * Implementations in `@ethereumjs/statemanager` forward to the shared `consumeBAL()` helper.
   *
   * @remarks Experimental (Amsterdam): may change on patch releases.
   */
  consumeBAL?(
    bal: BALInput,
    optsOrExpectedStateRoot?: Uint8Array | ConsumeBALOptions,
  ): Promise<void>

  /**
   * Apply multiple consecutive block access lists in one pass (compacted when possible).
   *
   * @remarks Experimental (Amsterdam): may change on patch releases.
   */
  consumeBALBatch?(
    accessLists: BALInput[],
    optsOrExpectedStateRoot?: Uint8Array | ConsumeBALOptions,
  ): Promise<void>

  /*
   * EVM/VM Specific Functionality
   */
  /** EIP-2929/EIP-2200 original storage values for the active transaction. */
  originalStorageCache: {
    get(address: Address, key: Uint8Array): Promise<Uint8Array>
    clear(): void
  }

  /**
   * Resident 104-byte account, written at `target[offset]` when `target` is passed.
   *
   * `BinaryAccount` view on a hit (aliases `target` when passed).
   * `null` when the account is known absent (tombstone, proven empty, closed bucket, or missing in a closed world).
   * `undefined` when the caller must await `getAccount` (cold lookup or open-world resolver).
   */
  getBinaryAccountSync?(
    addressBytes: Uint8Array,
    target?: Uint8Array,
    offset?: number,
  ): BinaryAccount | null | undefined

  /**
   * Resident storage value. Empty `Uint8Array` means a known zero.
   * `undefined` means await `getStorage`. The returned buffer aliases manager memory; callers must not write to it.
   */
  getStorageSync?(addressBytes: Uint8Array, slotBytes32: Uint8Array): Uint8Array | undefined

  /**
   * In-memory storage write. `true` when the write completed. `false` means await `putStorage`
   * (missing method, cold account, or an account that is known absent — the async path still throws).
   * Throws the same key/value length errors as `putStorage`.
   */
  putStorageSync?(addressBytes: Uint8Array, slotBytes32: Uint8Array, value: Uint8Array): boolean

  /**
   * Cached pre-transaction storage value. `undefined` on a cache miss (do not read the trie or the network).
   */
  getOriginalStorageSync?(addressBytes: Uint8Array, slotBytes32: Uint8Array): Uint8Array | undefined

  /**
   * Resident bytecode. Empty `Uint8Array` means known empty code.
   * `undefined` means await `getCode`. The returned buffer aliases manager memory; callers must not write to it.
   */
  getCodeSync?(addressBytes: Uint8Array): Uint8Array | undefined

  /**
   * Write a 104-byte account, or delete when `binary` is omitted.
   * Materialize an `Account` only inside this method. Not used by the binary `SLOAD` / `SSTORE` loop.
   */
  putBinaryAccount?(addressBytes: Uint8Array, binary?: BinaryAccount): Promise<void>

  generateCanonicalGenesis?(initState: any): Promise<void> // TODO make input more typesafe
  initBinaryTreeExecutionWitness?(
    blockNum: bigint,
    executionWitness?: BinaryTreeExecutionWitness | null,
  ): void
  verifyBinaryTreePostState?(accessWitness: BinaryTreeAccessWitnessInterface): Promise<boolean>
  checkChunkWitnessPresent?(contract: Address, programCounter: number): Promise<boolean>
  getAppliedKey?(address: Uint8Array): Uint8Array // only for preimages

  /** Drop in-memory caches without changing committed trie state. */
  clearCaches(): void
  /** Lightweight duplicate sharing underlying storage; optional colder caches when `downlevelCaches` is true. */
  shallowCopy(downlevelCaches?: boolean): StateManagerInterface
}
