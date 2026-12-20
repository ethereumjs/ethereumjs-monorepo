import { bytesToBigInt, toBytes } from '@ethereumjs/util'

import type { Common, Hardfork, ParamsDict } from '@ethereumjs/common'
import type {
  Address,
  AddressLike,
  BigIntLike,
  BytesLike,
  EOACode7702AuthorizationList,
  EOACode7702AuthorizationListBytes,
  PrefixedHexString,
} from '@ethereumjs/util'
import type { FeeMarket1559Tx } from './1559/tx.ts'
import type { AccessList2930Tx } from './2930/tx.ts'
import type { Blob4844Tx } from './4844/tx.ts'
import type { EOACode7702Tx } from './7702/tx.ts'
import type { Frame8141Tx } from './8141/tx.ts'
import type { LegacyTx } from './legacy/tx.ts'
/** Union of numeric capability identifiers queryable via {@link TransactionInterface.supports}. */
export type Capability = (typeof Capability)[keyof typeof Capability]

/**
 * Can be used in conjunction with {@link Transaction[TransactionType].supports}
 * to query on tx capabilities
 */
export const Capability = {
  /**
   * Tx supports EIP-155 replay protection
   * See: [155](https://eips.ethereum.org/EIPS/eip-155) Replay Attack Protection EIP
   */
  EIP155ReplayProtection: 155,

  /**
   * Tx supports EIP-1559 gas fee market mechanism
   * See: [1559](https://eips.ethereum.org/EIPS/eip-1559) Fee Market EIP
   */
  EIP1559FeeMarket: 1559,

  /**
   * Tx is a typed transaction as defined in EIP-2718
   * See: [2718](https://eips.ethereum.org/EIPS/eip-2718) Transaction Type EIP
   */
  EIP2718TypedTransaction: 2718,

  /**
   * Tx supports access list generation as defined in EIP-2930
   * See: [2930](https://eips.ethereum.org/EIPS/eip-2930) Access Lists EIP
   */
  EIP2930AccessLists: 2930,

  /**
   * Tx supports setting EOA code
   * See [EIP-7702](https://eips.ethereum.org/EIPS/eip-7702)
   */
  EIP7702EOACode: 7702,

  /**
   * Tx is an EIP-8141 frame transaction (explicit sender, authentication inside frames)
   * See [EIP-8141](https://eips.ethereum.org/EIPS/eip-8141)
   */
  EIP8141FrameTx: 8141,
}

/**
 * The options for initializing a {@link Transaction}.
 */
export interface TxOptions {
  /**
   * A {@link @ethereumjs/common!Common} object defining the chain and hardfork for the transaction.
   *
   * Object will be internally copied so that tx behavior does not incidentally
   * change on future HF changes.
   *
   * Default: {@link @ethereumjs/common!Common} object set to `mainnet` and the default hardfork as defined in the {@link @ethereumjs/common!Common} class.
   *
   * Current default hardfork: `istanbul`
   */
  common?: Common
  /**
   * Tx parameters sorted by EIP can be found in the exported `paramsTx` dictionary,
   * which is internally passed to the associated `@ethereumjs/common` instance which
   * manages parameter selection based on the hardfork and EIP settings.
   *
   * This option allows providing a custom set of parameters. Note that parameters
   * get fully overwritten, so you need to extend the default parameter dict
   * to provide the full parameter set.
   *
   * It is recommended to deep-clone the params object for this to avoid side effects:
   *
   * ```ts
   * const params = JSON.parse(JSON.stringify(paramsTx))
   * params['1']['txGas'] = 30000 // 21000
   * ```
   */
  params?: ParamsDict
  /**
   * A transaction object by default gets frozen along initialization. This gives you
   * strong additional security guarantees on the consistency of the tx parameters.
   * It also enables tx hash caching when the `hash()` method is called multiple times.
   *
   * If you need to deactivate the tx freeze - e.g. because you want to subclass tx and
   * add additional properties - it is strongly encouraged that you do the freeze yourself
   * within your code instead.
   *
   * Default: true
   */
  freeze?: boolean

  /**
   * Allows unlimited contract code-size init while debugging. This (partially) disables EIP-3860.
   * Gas cost for initcode size analysis will still be charged. Use with caution.
   */
  allowUnlimitedInitCodeSize?: boolean
}

/**
 * Type guard to check if input is AccessListBytes format
 * @param input - The input to check
 * @returns true if input is AccessListBytes format
 */
export function isAccessListBytes(input: AccessListBytes | AccessList): input is AccessListBytes {
  if (input.length === 0) {
    return true
  }
  const firstItem = input[0]
  // JSON access list items are `{ address, storageKeys }` objects. Anything else (a nested array,
  // or malformed decoded RLP such as a byte string) is treated as bytes, so that
  // `verifyAccessList` rejects it with a descriptive error.
  return (
    typeof firstItem !== 'object' ||
    firstItem === null ||
    Array.isArray(firstItem) ||
    firstItem instanceof Uint8Array
  )
}

/**
 * Type guard to check if input is AccessList format
 * @param input - The input to check
 * @returns true if input is AccessList format
 */
export function isAccessList(input: AccessListBytes | AccessList): input is AccessList {
  return !isAccessListBytes(input) // This is exactly the same method, except the output is negated.
}

/** Per-instance cache populated when {@link TxOptions.freeze} is enabled. */
export interface TransactionCache {
  /** Cached transaction hash (populated when `freeze` is enabled) */
  hash?: Uint8Array
  /** Cached data fee for blob transactions */
  dataFee?: {
    value: bigint
    hardfork: string | Hardfork
  }
  /** Cached sender public key from signature recovery */
  senderPubKey?: Uint8Array
  /** Cached JSON representation of the access list */
  accessListJSON?: AccessList
  /** Cached JSON representation of the EIP-7702 authority list */
  authorityListJSON?: EOACode7702AuthorizationList
}

export type TransactionType = (typeof TransactionType)[keyof typeof TransactionType]

/**
 * Numeric identifiers for typed transactions (EIP-2718).
 *
 * Maps to the concrete tx classes in the {@link Transaction} lookup type.
 */
export const TransactionType = {
  Legacy: 0,
  AccessListEIP2930: 1,
  FeeMarketEIP1559: 2,
  BlobEIP4844: 3,
  EOACodeEIP7702: 4,
  FrameEIP8141: 6,
} as const

/**
 * Maps each {@link TransactionType} numeric ID to its concrete transaction class.
 *
 * Use {@link TypedTransaction} for a value that may be any supported tx type.
 */
export interface Transaction {
  [TransactionType.Legacy]: LegacyTx
  [TransactionType.FeeMarketEIP1559]: FeeMarket1559Tx
  [TransactionType.AccessListEIP2930]: AccessList2930Tx
  [TransactionType.BlobEIP4844]: Blob4844Tx
  [TransactionType.EOACodeEIP7702]: EOACode7702Tx
  [TransactionType.FrameEIP8141]: Frame8141Tx
}

/** Any supported typed transaction instance. */
export type TypedTransaction = Transaction[TransactionType]

/**
 * Type guard to check if transaction is a Legacy transaction
 * @param tx - The transaction to check
 * @returns true if transaction is Legacy type
 */
export function isLegacyTx(tx: TypedTransaction): tx is LegacyTx {
  return tx.type === TransactionType.Legacy
}

/**
 * Type guard to check if transaction is an AccessList EIP-2930 transaction
 * @param tx - The transaction to check
 * @returns true if transaction is AccessList EIP-2930 type
 */
export function isAccessList2930Tx(tx: TypedTransaction): tx is AccessList2930Tx {
  return tx.type === TransactionType.AccessListEIP2930
}

/**
 * Type guard to check if transaction is a Fee Market EIP-1559 transaction
 * @param tx - The transaction to check
 * @returns true if transaction is Fee Market EIP-1559 type
 */
export function isFeeMarket1559Tx(tx: TypedTransaction): tx is FeeMarket1559Tx {
  return tx.type === TransactionType.FeeMarketEIP1559
}

/**
 * Type guard to check if transaction is a Blob EIP-4844 transaction
 * @param tx - The transaction to check
 * @returns true if transaction is Blob EIP-4844 type
 */
export function isBlob4844Tx(tx: TypedTransaction): tx is Blob4844Tx {
  return tx.type === TransactionType.BlobEIP4844
}

/**
 * Type guard to check if transaction is an EOA Code EIP-7702 transaction
 * @param tx - The transaction to check
 * @returns true if transaction is EOA Code EIP-7702 type
 */
export function isEOACode7702Tx(tx: TypedTransaction): tx is EOACode7702Tx {
  return tx.type === TransactionType.EOACodeEIP7702
}

/**
 * Type guard to check if transaction is an EIP-8141 frame transaction
 * @param tx - The transaction to check
 * @returns true if transaction is EIP-8141 frame type
 */
export function isFrame8141Tx(tx: TypedTransaction): tx is Frame8141Tx {
  return tx.type === TransactionType.FrameEIP8141
}

/** Common method surface shared by all transaction classes. */
export interface TransactionInterface<T extends TransactionType = TransactionType> {
  readonly common: Common
  readonly nonce: bigint
  readonly gasLimit: bigint
  readonly to?: Address
  readonly value: bigint
  readonly data: Uint8Array
  readonly v?: bigint
  readonly r?: bigint
  readonly s?: bigint
  readonly cache: TransactionCache
  supports(capability: Capability): boolean
  type: TransactionType
  txOptions: TxOptions
  getIntrinsicGas(): bigint
  /**
   * `max(intrinsic, calldata floor)` when EIP-7623 is active, otherwise intrinsic.
   * Does not include EIP-8037 first-touch state gas.
   */
  getMinimumGasLimit(): bigint
  getDataGas(): bigint
  getUpfrontCost(): bigint
  toCreationAddress(): boolean
  raw(): TxValuesArray[T]
  /** Canonical on-chain or mempool encoding (EIP-2718 type byte + RLP for typed txs; RLP list for legacy). */
  serialize(): Uint8Array
  /**
   * Unsigned signing payload: legacy txs return an RLP field array; typed txs return
   * serialized EIP-2718 bytes (`type || RLP(unsignedFields)`, omitting signature fields `yParity`/`r`/`s`).
   */
  getMessageToSign(): Uint8Array | Uint8Array[]
  /** Keccak-256 hash of {@link TransactionInterface.getMessageToSign}. */
  getHashedMessageToSign(): Uint8Array
  hash(): Uint8Array
  getMessageToVerifySignature(): Uint8Array
  getValidationErrors(): string[]
  isSigned(): boolean
  isValid(): boolean
  verifySignature(): boolean
  getSenderAddress(): Address
  getSenderPublicKey(): Uint8Array
  sign(privateKey: Uint8Array, extraEntropy?: Uint8Array | boolean): Transaction[T]
  toJSON(): JSONTx
  errorStr(): string

  addSignature(
    v: bigint,
    r: Uint8Array | bigint,
    s: Uint8Array | bigint,
    convertV?: boolean,
  ): Transaction[T]
}

/** Legacy (type-0) transaction interface. */
export interface LegacyTxInterface<T extends TransactionType = TransactionType>
  extends TransactionInterface<T> {}

/** EIP-2718 typed transaction with an explicit `chainId`. */
export interface EIP2718CompatibleTx<T extends TransactionType = TransactionType>
  extends TransactionInterface<T> {
  readonly chainId: bigint
  getMessageToSign(): Uint8Array
}

/** EIP-2930 transaction with an access list. */
export interface EIP2930CompatibleTx<T extends TransactionType = TransactionType>
  extends EIP2718CompatibleTx<T> {
  readonly accessList: AccessListBytes
}

/** EIP-1559 fee-market transaction. */
export interface EIP1559CompatibleTx<T extends TransactionType = TransactionType>
  extends EIP2930CompatibleTx<T> {
  readonly maxPriorityFeePerGas: bigint
  readonly maxFeePerGas: bigint
}

/** EIP-4844 blob-carrying transaction. */
export interface EIP4844CompatibleTx<T extends TransactionType = TransactionType>
  extends EIP1559CompatibleTx<T> {
  readonly maxFeePerBlobGas: bigint
  blobVersionedHashes: Uint8Array[]
  blobs?: Uint8Array[]
  kzgCommitments?: Uint8Array[]
  kzgProofs?: Uint8Array[]
  /**
   * DevP2P / JSON-RPC gossip wrapper with blobs and KZG commitments/proofs.
   * Block bodies use {@link EIP4844CompatibleTx.serialize} (versioned hashes only).
   */
  serializeNetworkWrapper(): Uint8Array
  numBlobs(): number
}

/** EIP-7702 transaction with an authorization list. */
export interface EIP7702CompatibleTx<T extends TransactionType = TransactionType>
  extends EIP1559CompatibleTx<T> {
  // ChainID, Address, [nonce], y_parity, r, s
  readonly authorizationList: EOACode7702AuthorizationListBytes
}

/** Maps each {@link TransactionType} to its plain-object data shape. */
export interface TxData {
  [TransactionType.Legacy]: LegacyTxData
  [TransactionType.AccessListEIP2930]: AccessList2930TxData
  [TransactionType.FeeMarketEIP1559]: FeeMarketEIP1559TxData
  [TransactionType.BlobEIP4844]: BlobEIP4844TxData
  [TransactionType.EOACodeEIP7702]: EOACode7702TxData
  [TransactionType.FrameEIP8141]: Frame8141TxData
}

/** Plain-object input for any supported transaction type. */
export type TypedTxData = TxData[TransactionType]

/**
 * Type guard to check if transaction data is Legacy transaction data
 * @param txData - The transaction data to check
 * @returns true if transaction data is Legacy type
 */
export function isLegacyTxData(txData: TypedTxData): txData is LegacyTxData {
  const txType = Number(bytesToBigInt(toBytes(txData.type)))
  return txType === TransactionType.Legacy
}

/**
 * Type guard to check if transaction data is AccessList EIP-2930 transaction data
 * @param txData - The transaction data to check
 * @returns true if transaction data is AccessList EIP-2930 type
 */
export function isAccessList2930TxData(txData: TypedTxData): txData is AccessList2930TxData {
  const txType = Number(bytesToBigInt(toBytes(txData.type)))
  return txType === TransactionType.AccessListEIP2930
}

/**
 * Type guard to check if transaction data is Fee Market EIP-1559 transaction data
 * @param txData - The transaction data to check
 * @returns true if transaction data is Fee Market EIP-1559 type
 */
export function isFeeMarket1559TxData(txData: TypedTxData): txData is FeeMarketEIP1559TxData {
  const txType = Number(bytesToBigInt(toBytes(txData.type)))
  return txType === TransactionType.FeeMarketEIP1559
}

/**
 * Type guard to check if transaction data is Blob EIP-4844 transaction data
 * @param txData - The transaction data to check
 * @returns true if transaction data is Blob EIP-4844 type
 */
export function isBlob4844TxData(txData: TypedTxData): txData is BlobEIP4844TxData {
  const txType = Number(bytesToBigInt(toBytes(txData.type)))
  return txType === TransactionType.BlobEIP4844
}

/**
 * Type guard to check if transaction data is EOA Code EIP-7702 transaction data
 * @param txData - The transaction data to check
 * @returns true if transaction data is EOA Code EIP-7702 type
 */
export function isEOACode7702TxData(txData: TypedTxData): txData is EOACode7702TxData {
  const txType = Number(bytesToBigInt(toBytes(txData.type)))
  return txType === TransactionType.EOACodeEIP7702
}

/**
 * Type guard to check if transaction data is EIP-8141 frame transaction data
 * @param txData - The transaction data to check
 * @returns true if transaction data is EIP-8141 frame type
 */
export function isFrame8141TxData(txData: TypedTxData): txData is Frame8141TxData {
  const txType = Number(bytesToBigInt(toBytes(txData.type)))
  return txType === TransactionType.FrameEIP8141
}

/**
 * Legacy {@link Transaction} Data
 */
export type LegacyTxData = {
  /**
   * The transaction's nonce.
   */
  nonce?: BigIntLike

  /**
   * The transaction's gas price.
   */
  gasPrice?: BigIntLike | null

  /**
   * The transaction's gas limit.
   */
  gasLimit?: BigIntLike

  /**
   * The transaction's the address is sent to.
   */
  to?: AddressLike | ''

  /**
   * The amount of Ether sent.
   */
  value?: BigIntLike

  /**
   * This will contain the data of the message or the init of a contract.
   */
  data?: BytesLike | ''

  /**
   * EC recovery ID.
   */
  v?: BigIntLike

  /**
   * EC signature parameter.
   */
  r?: BigIntLike

  /**
   * EC signature parameter.
   */
  s?: BigIntLike

  /**
   * The transaction type
   */

  type?: BigIntLike
}

/**
 * {@link AccessList2930Tx} data.
 */
export interface AccessList2930TxData extends LegacyTxData {
  /**
   * The transaction's chain ID
   */
  chainId?: BigIntLike

  /**
   * The access list which contains the addresses/storage slots which the transaction wishes to access
   */
  accessList?: AccessListBytes | AccessList | null
}

/**
 * {@link FeeMarket1559Tx} data.
 */
export interface FeeMarketEIP1559TxData extends AccessList2930TxData {
  /**
   * The transaction's gas price, inherited from {@link Transaction}.  This property is not used for EIP1559
   * transactions and should always be undefined for this specific transaction type.
   */
  gasPrice?: never | null
  /**
   * The maximum inclusion fee per gas (this fee is given to the miner)
   */
  maxPriorityFeePerGas?: BigIntLike
  /**
   * The maximum total fee
   */
  maxFeePerGas?: BigIntLike
}

/**
 * {@link Blob4844Tx} data.
 */
export interface BlobEIP4844TxData extends FeeMarketEIP1559TxData {
  /**
   * Is this an EIP-4844 or EIP-7594 network wrapper transaction
   */
  networkWrapperVersion?: BigIntLike
  /**
   * The versioned hashes used to validate the blobs attached to a transaction
   */
  blobVersionedHashes?: BytesLike[]
  /**
   * The maximum fee per blob gas paid for the transaction
   */
  maxFeePerBlobGas?: BigIntLike
  /**
   * The blobs associated with a transaction
   */
  blobs?: BytesLike[]
  /**
   * The KZG commitments corresponding to the versioned hashes for each blob
   */
  kzgCommitments?: BytesLike[]
  /**
   * The KZG proofs associated with the transaction (EIP-4844: per-Blob proofs, EIP-7594: per-Cell proofs)
   */
  kzgProofs?: BytesLike[]
  /**
   * An array of arbitrary strings that blobs are to be constructed from
   */
  blobsData?: string[]
}

/**
 * {@link EOACode7702Tx} data.
 */
export interface EOACode7702TxData extends FeeMarketEIP1559TxData {
  /**
   * EIP-7702 authority list; each entry authorizes temporary EOA code delegation.
   */
  authorizationList?: EOACode7702AuthorizationListBytes | EOACode7702AuthorizationList | never
}

/**
 * One EIP-8141 frame as plain data.
 *
 * `target` omitted (or `null`) resolves to the transaction sender.
 */
export type FrameData = {
  /** Frame mode: 0 DEFAULT, 1 VERIFY, 2 SENDER, 3 PROOF (see {@link FrameMode}) */
  mode?: BigIntLike
  /** Approval scope (bits 0-1) and atomic batch flag (bit 2) */
  flags?: BigIntLike
  target?: AddressLike | null
  /** Execution gas limit (`limits[0]`) */
  executionGas?: BigIntLike
  /** State gas limit (`limits[1]`, EIP-8037) */
  stateGas?: BigIntLike
  value?: BigIntLike
  data?: BytesLike | ''
}

/** One EIP-8141 frame as RLP bytes: `[mode, flags, target, [execution, state], value, data]`. */
export type FrameBytes = [
  Uint8Array,
  Uint8Array,
  Uint8Array,
  [Uint8Array, Uint8Array],
  Uint8Array,
  Uint8Array,
]

/**
 * {@link Frame8141Tx} data.
 *
 * Frame transactions carry no `to`, `value`, `data`, `gasLimit` or signature fields:
 * the sender is explicit and authentication happens inside VERIFY / PROOF frames.
 */
export type Frame8141TxData = {
  type?: BigIntLike
  chainId?: BigIntLike
  /** Reserved for EIP-8250, must be empty */
  nonceKeys?: BigIntLike[]
  nonce?: BigIntLike
  sender?: AddressLike
  frames?: (FrameData | FrameBytes)[]
  /** Total wei budget for execution, state and blob gas (not a per-gas price) */
  maxFee?: BigIntLike
  maxPriorityFeePerGas?: BigIntLike
  blobVersionedHashes?: BytesLike[]
  /** Not used by frame transactions (derived from the frames, see {@link Frame8141Tx.gasLimit}) */
  gasLimit?: never
  /** Not used by frame transactions */
  to?: never
  /** Not used by frame transactions (value moves in SENDER frames) */
  value?: never
  /** Not used by frame transactions (calldata lives in frames) */
  data?: never
  /** Not used by frame transactions (no transaction-level signature) */
  v?: never
  r?: never
  s?: never
}

/** Maps each {@link TransactionType} to its devp2p byte-array encoding. */
export interface TxValuesArray {
  [TransactionType.Legacy]: LegacyTxValuesArray
  [TransactionType.AccessListEIP2930]: AccessList2930TxValuesArray
  [TransactionType.FeeMarketEIP1559]: FeeMarketEIP1559TxValuesArray
  [TransactionType.BlobEIP4844]: BlobEIP4844TxValuesArray
  [TransactionType.EOACodeEIP7702]: EOACode7702TxValuesArray
  [TransactionType.FrameEIP8141]: Frame8141TxValuesArray
}

/**
 * Bytes values array for a legacy {@link Transaction}
 */
type LegacyTxValuesArray = Uint8Array[]

/**
 * Bytes values array for an {@link AccessList2930Tx}
 */
type AccessList2930TxValuesArray = [
  Uint8Array,
  Uint8Array,
  Uint8Array,
  Uint8Array,
  Uint8Array,
  Uint8Array,
  Uint8Array,
  AccessListBytes,
  Uint8Array?,
  Uint8Array?,
  Uint8Array?,
]

/**
 * Bytes values array for a {@link FeeMarket1559Tx}
 */
type FeeMarketEIP1559TxValuesArray = [
  Uint8Array,
  Uint8Array,
  Uint8Array,
  Uint8Array,
  Uint8Array,
  Uint8Array,
  Uint8Array,
  Uint8Array,
  AccessListBytes,
  Uint8Array?,
  Uint8Array?,
  Uint8Array?,
]

/**
 * Bytes values array for a {@link EOACode7702Tx}
 */
type EOACode7702TxValuesArray = [
  Uint8Array,
  Uint8Array,
  Uint8Array,
  Uint8Array,
  Uint8Array,
  Uint8Array,
  Uint8Array,
  Uint8Array,
  AccessListBytes,
  EOACode7702AuthorizationListBytes,
  Uint8Array?,
  Uint8Array?,
  Uint8Array?,
]

/**
 * Bytes values array for a {@link Frame8141Tx}:
 * `[chainId, nonceKeys, nonce, sender, frames, [maxFee, maxPriorityFeePerGas], blobVersionedHashes]`
 */
type Frame8141TxValuesArray = [
  Uint8Array,
  Uint8Array[],
  Uint8Array,
  Uint8Array,
  FrameBytes[],
  [Uint8Array, Uint8Array],
  Uint8Array[],
]

/**
 * Bytes values array for a {@link Blob4844Tx}
 */
type BlobEIP4844TxValuesArray = [
  Uint8Array,
  Uint8Array,
  Uint8Array,
  Uint8Array,
  Uint8Array,
  Uint8Array,
  Uint8Array,
  Uint8Array,
  AccessListBytes,
  Uint8Array,
  Uint8Array[],
  Uint8Array?,
  Uint8Array?,
  Uint8Array?,
]

/** EIP-4844 network-wrapper RLP tuple (tx values + blobs + commitments + proofs). */
export type BlobEIP4844NetworkValuesArray = [
  BlobEIP4844TxValuesArray,
  Uint8Array[],
  Uint8Array[],
  Uint8Array[],
]

/** EIP-7594 network-wrapper RLP tuple (includes wrapper version byte). */
export type BlobEIP7594NetworkValuesArray = [
  BlobEIP4844TxValuesArray,
  Uint8Array,
  Uint8Array[],
  Uint8Array[],
  Uint8Array[],
]

type JSONAccessListItem = { address: string; storageKeys: string[] }

/**
 * Generic interface for all tx types with a
 * JSON representation of a transaction.
 *
 * Note that all values are marked as optional
 * and not all the values are present on all tx types
 * (an EIP1559 tx e.g. lacks a `gasPrice`).
 */
export interface JSONTx {
  nonce?: PrefixedHexString
  gasPrice?: PrefixedHexString
  gasLimit?: PrefixedHexString
  to?: PrefixedHexString
  data?: PrefixedHexString
  v?: PrefixedHexString
  r?: PrefixedHexString
  s?: PrefixedHexString
  value?: PrefixedHexString
  chainId?: PrefixedHexString
  accessList?: JSONAccessListItem[] // TODO should this not be AccessList?
  authorizationList?: EOACode7702AuthorizationList
  type?: PrefixedHexString
  maxPriorityFeePerGas?: PrefixedHexString
  maxFeePerGas?: PrefixedHexString
  maxFeePerBlobGas?: PrefixedHexString
  blobVersionedHashes?: PrefixedHexString[]
  yParity?: PrefixedHexString
  /** EIP-8141: explicit transaction sender */
  sender?: PrefixedHexString
  /** EIP-8141: reserved nonce keys (always empty) */
  nonceKeys?: PrefixedHexString[]
  /** EIP-8141: frames */
  frames?: JSONFrame[]
  /** EIP-8141: total fee budget in wei */
  maxFee?: PrefixedHexString
}

/** JSON representation of one EIP-8141 frame (geth RPC field names). */
export interface JSONFrame {
  mode: PrefixedHexString
  flags: PrefixedHexString
  target: PrefixedHexString | null
  executionGas: PrefixedHexString
  stateGas: PrefixedHexString
  value: PrefixedHexString
  data: PrefixedHexString
}

export type JSONBlobTxNetworkWrapper = JSONTx & {
  networkWrapperVersion: PrefixedHexString
  blobs: PrefixedHexString[]
  kzgCommitments: PrefixedHexString[]
  kzgProofs: PrefixedHexString[]
}

/**
 * JSON-RPC transaction object shape (`eth_getTransactionByHash`).
 *
 * Based on https://ethereum.org/en/developers/docs/apis/json-rpc/
 */
export interface JSONRPCTx {
  blockHash: string | null // DATA, 32 Bytes - hash of the block where this transaction was in. null when it's pending.
  blockNumber: string | null // QUANTITY - block number where this transaction was in. null when it's pending.
  from: string // DATA, 20 Bytes - address of the sender.
  gas: string // QUANTITY - gas provided by the sender.
  gasPrice: string // QUANTITY - gas price provided by the sender in wei. If EIP-1559 tx, defaults to maxFeePerGas.
  maxFeePerGas?: string // QUANTITY - max total fee per gas provided by the sender in wei.
  maxPriorityFeePerGas?: string // QUANTITY - max priority fee per gas provided by the sender in wei.
  type: string // QUANTITY - EIP-2718 Typed Transaction type
  accessList?: JSONTx['accessList'] // EIP-2930 access list
  chainId?: string // Chain ID that this transaction is valid on.
  hash: string // DATA, 32 Bytes - hash of the transaction.
  input: string // DATA - the data send along with the transaction.
  nonce: string // QUANTITY - the number of transactions made by the sender prior to this one.
  to: string | null /// DATA, 20 Bytes - address of the receiver. null when it's a contract creation transaction.
  transactionIndex: string | null // QUANTITY - integer of the transactions index position in the block. null when it's pending.
  value: string // QUANTITY - value transferred in Wei.
  v: string // QUANTITY - ECDSA recovery id
  r: string // DATA, 32 Bytes - ECDSA signature r
  s: string // DATA, 32 Bytes - ECDSA signature s
  maxFeePerBlobGas?: string // QUANTITY - max data fee for blob transactions
  blobVersionedHashes?: string[] // DATA - array of 32 byte versioned hashes for blob transactions
  yParity?: string // DATA - parity of the y-coordinate of the public key
}

/*
 * Access List types
 */

/** Single access-list entry with hex address and storage keys. */
export type AccessListItem = {
  address: PrefixedHexString
  storageKeys: PrefixedHexString[]
}

/*
 * An Access List as a tuple of [address: Uint8Array, storageKeys: Uint8Array[]]
 */
/** Access-list tuple of `[address, storageKeys]` in bytes. */
export type AccessListBytesItem = [Uint8Array, Uint8Array[]]
/** Access list as an array of byte tuples. */
export type AccessListBytes = AccessListBytesItem[]
/** Access list as JSON hex strings. */
export type AccessList = AccessListItem[]
