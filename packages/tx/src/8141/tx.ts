import { RLP } from '@ethereumjs/rlp'
import {
  Address,
  BIGINT_0,
  EthereumJSErrorWithoutCode,
  MAX_UINT64,
  bigIntToHex,
  bigIntToUnpaddedBytes,
  bytesToBigInt,
  bytesToHex,
  concatBytes,
  toBytes,
} from '@ethereumjs/util'
import { keccak_256 } from '@noble/hashes/sha3.js'

import { paramsTx } from '../params.ts'
import { TransactionType } from '../types.ts'
import { getCommon, txTypeBytes, valueOverflowCheck } from '../util/internal.ts'

import type { Common } from '@ethereumjs/common'
import type { AddressLike } from '@ethereumjs/util'
import type {
  TxData as AllTypesTxData,
  TxValuesArray as AllTypesTxValuesArray,
  Capability,
  FrameBytes,
  FrameData,
  JSONFrame,
  JSONTx,
  TransactionCache,
  TransactionInterface,
  TxOptions,
} from '../types.ts'

/** Plain-object input for {@link Frame8141Tx}. */
export type TxData = AllTypesTxData[typeof TransactionType.FrameEIP8141]
/** Devp2p byte-array encoding for {@link Frame8141Tx}. */
export type TxValuesArray = AllTypesTxValuesArray[typeof TransactionType.FrameEIP8141]

/** EIP-8141 frame modes. */
export const FrameMode = {
  Default: 0n,
  Verify: 1n,
  Sender: 2n,
  Proof: 3n,
} as const

/** EIP-8141 frame flags: approval scope (bits 0-1) and atomic batch (bit 2). */
export const FrameFlags = {
  ApprovePayment: 0x1n,
  ApproveExecution: 0x2n,
  ApproveScopeMask: 0x3n,
  AtomicBatch: 0x4n,
  /** Flags must be strictly below this value (higher bits are reserved). */
  Limit: 0x8n,
} as const

/**
 * EIP-8141 expiry verifier contract (VERIFY frames targeting it carry an 8-byte expiry).
 * Provisional address from the hegota-devnet-0 spec pin.
 */
export const FRAME_TX_EXPIRY_VERIFIER = '0x81413f0cf12e9b6a49b1d0439e081c577d57ffff'
const EXPIRY_VERIFIER_DATA_LENGTH = 8

/** One decoded EIP-8141 frame. */
export interface Frame {
  readonly mode: bigint
  readonly flags: bigint
  /** `undefined` resolves to the transaction sender */
  readonly target?: Address
  readonly executionGas: bigint
  readonly stateGas: bigint
  readonly value: bigint
  readonly data: Uint8Array
}

function toAddress(value: AddressLike): Address {
  return value instanceof Address ? value : new Address(toBytes(value))
}

function toBigInt(value: unknown): bigint {
  if (value === undefined || value === null || value === '') return BIGINT_0
  return bytesToBigInt(toBytes(value as Uint8Array))
}

function frameFromData(frame: FrameData | FrameBytes): Frame {
  if (Array.isArray(frame)) {
    const [mode, flags, target, limits, value, data] = frame
    if (frame.length !== 6 || !Array.isArray(limits) || limits.length !== 2) {
      throw EthereumJSErrorWithoutCode(
        'Invalid EIP-8141 frame: expected [mode, flags, target, [execution, state], value, data]',
      )
    }
    for (const field of [mode, flags, target, limits[0], limits[1], value, data]) {
      if (!(field instanceof Uint8Array)) {
        throw EthereumJSErrorWithoutCode('Invalid EIP-8141 frame: fields must be byte strings')
      }
    }
    return {
      mode: bytesToBigInt(mode),
      flags: bytesToBigInt(flags),
      target: target.length === 0 ? undefined : new Address(target),
      executionGas: bytesToBigInt(limits[0]),
      stateGas: bytesToBigInt(limits[1]),
      value: bytesToBigInt(value),
      data,
    }
  }
  const { target } = frame
  return {
    mode: toBigInt(frame.mode),
    flags: toBigInt(frame.flags),
    target:
      target === undefined || target === null || (target as unknown) === ''
        ? undefined
        : toAddress(target),
    executionGas: toBigInt(frame.executionGas),
    stateGas: toBigInt(frame.stateGas),
    value: toBigInt(frame.value),
    data: frame.data === undefined || frame.data === '' ? new Uint8Array(0) : toBytes(frame.data),
  }
}

function frameToBytes(frame: Frame): FrameBytes {
  return [
    bigIntToUnpaddedBytes(frame.mode),
    bigIntToUnpaddedBytes(frame.flags),
    frame.target !== undefined ? frame.target.bytes : new Uint8Array(0),
    [bigIntToUnpaddedBytes(frame.executionGas), bigIntToUnpaddedBytes(frame.stateGas)],
    bigIntToUnpaddedBytes(frame.value),
    frame.data,
  ]
}

function countZeroBytes(bytes: Uint8Array): number {
  let zeros = 0
  for (const b of bytes) if (b === 0) zeros++
  return zeros
}

/**
 * EIP-8141 frame transaction (type `0x06`).
 *
 * Format: `0x06 || rlp([chain_id, nonce_keys, nonce, sender, frames, [max_fee,
 * max_priority_fee_per_gas], blob_versioned_hashes])` with
 * `frames = [[mode, flags, target, [execution, state], value, data], ...]`.
 *
 * Implements the spec revision pinned by hegota-devnet-0 (EIPs commit `2a8d5a46`).
 *
 * The sender is explicit and there is no transaction-level signature: authentication
 * happens while executing VERIFY / PROOF frames. This class covers decoding, encoding,
 * hashing, static validation and derived gas/fee values. Frame execution is not
 * implemented in `@ethereumjs/vm` yet.
 *
 * Fields without a frame-tx equivalent are derived to keep the shared
 * {@link TransactionInterface} usable: `gasLimit` is the block gas reservation
 * (`max_gas`), `maxFeePerGas` spreads `max_fee` over it, `to` is undefined and
 * `value` / `data` are empty.
 */
export class Frame8141Tx implements TransactionInterface<typeof TransactionType.FrameEIP8141> {
  public type = TransactionType.FrameEIP8141

  public readonly chainId: bigint
  public readonly nonce: bigint
  public readonly sender: Address
  public readonly frames: readonly Frame[]
  /** Total wei budget for execution, state and blob gas */
  public readonly maxFee: bigint
  public readonly maxPriorityFeePerGas: bigint
  public readonly blobVersionedHashes: readonly Uint8Array[]

  // Derived values for the shared transaction interface
  public readonly gasLimit: bigint
  public readonly maxFeePerGas: bigint
  public readonly to?: Address = undefined
  public readonly value: bigint = BIGINT_0
  public readonly data: Uint8Array = new Uint8Array(0)
  public readonly accessList: [] = []
  public readonly v?: bigint = undefined
  public readonly r?: bigint = undefined
  public readonly s?: bigint = undefined

  public readonly common: Common
  readonly txOptions: TxOptions
  readonly cache: TransactionCache = {}

  protected activeCapabilities: number[] = [1559, 2718, 8141]

  /**
   * @deprecated Use the module-level factory functions such as {@link createFrame8141Tx},
   * {@link createFrame8141TxFromRLP} and {@link createFrame8141TxFromBytesArray} instead.
   */
  public constructor(txData: TxData, opts: TxOptions = {}) {
    this.txOptions = opts
    this.common = getCommon(opts.common)
    this.common.updateParams(opts.params ?? paramsTx)
    if (!this.common.isActivatedEIP(8141)) {
      throw EthereumJSErrorWithoutCode('EIP-8141 not enabled on Common')
    }

    const { chainId, nonceKeys, nonce, sender, frames, maxFee, maxPriorityFeePerGas } = txData

    if (chainId !== undefined && toBigInt(chainId) !== this.common.chainId()) {
      throw EthereumJSErrorWithoutCode(
        `Common chain ID ${this.common.chainId()} not matching the derived chain ID ${chainId}`,
      )
    }
    this.chainId = this.common.chainId()

    if (nonceKeys !== undefined && nonceKeys.length !== 0) {
      throw EthereumJSErrorWithoutCode('EIP-8141 nonce keys must be empty')
    }
    if (sender === undefined) {
      throw EthereumJSErrorWithoutCode('EIP-8141 frame transaction requires a sender')
    }
    this.sender = toAddress(sender)
    this.nonce = toBigInt(nonce)
    this.maxFee = toBigInt(maxFee)
    this.maxPriorityFeePerGas = toBigInt(maxPriorityFeePerGas)
    this.frames = (frames ?? []).map(frameFromData)
    this.blobVersionedHashes = (txData.blobVersionedHashes ?? []).map((h) => toBytes(h))
    for (const hash of this.blobVersionedHashes) {
      if (hash.length !== 32) {
        throw EthereumJSErrorWithoutCode('EIP-8141 blob versioned hashes must be 32 bytes')
      }
    }

    valueOverflowCheck({ nonce: this.nonce }, 64)
    valueOverflowCheck({
      chainId: this.chainId,
      maxFee: this.maxFee,
      maxPriorityFeePerGas: this.maxPriorityFeePerGas,
    })
    let totalFrameGas = BIGINT_0
    for (const frame of this.frames) {
      valueOverflowCheck(
        {
          mode: frame.mode,
          flags: frame.flags,
          executionGas: frame.executionGas,
          stateGas: frame.stateGas,
        },
        64,
      )
      valueOverflowCheck({ value: frame.value })
      totalFrameGas += frame.executionGas + frame.stateGas
    }
    if (totalFrameGas > MAX_UINT64) {
      throw EthereumJSErrorWithoutCode('EIP-8141 total frame gas exceeds 2^64-1')
    }

    this.gasLimit = this.getMaxGas()
    this.maxFeePerGas = this.gasLimit > BIGINT_0 ? this.maxFee / this.gasLimit : this.maxFee

    const freeze = opts?.freeze ?? true
    if (freeze) {
      Object.freeze(this)
    }
  }

  /** Checks if a tx type defining capability is active on this tx. */
  supports(capability: Capability) {
    return this.activeCapabilities.includes(capability)
  }

  /** Target of `frame`, resolving an omitted target to the sender. */
  resolvedTarget(frame: Frame): Address {
    return frame.target ?? this.sender
  }

  /** Frame data cost: zero bytes 4 gas, non-zero 16; PROOF frame proofs count as non-zero. */
  getDataGas(): bigint {
    const zeroGas = BigInt(this.common.param('frameTxDataZeroGas'))
    const nonZeroGas = BigInt(this.common.param('frameTxDataNonZeroGas'))
    const claimLength = Number(this.common.param('frameTxClaimLength'))
    let length = 0
    let zeros = 0
    for (const frame of this.frames) {
      length += frame.data.length
      const counted =
        frame.mode === FrameMode.Proof ? frame.data.subarray(0, claimLength) : frame.data
      zeros += countZeroBytes(counted)
    }
    return BigInt(zeros) * zeroGas + BigInt(length - zeros) * nonZeroGas
  }

  /** Intrinsic execution gas: base + per frame + value transfers + frame data. */
  getIntrinsicGas(): bigint {
    let gas =
      BigInt(this.common.param('frameTxIntrinsicGas')) +
      BigInt(this.frames.length) * BigInt(this.common.param('frameTxPerFrameGas'))
    const valueCost = BigInt(this.common.param('txValueCost'))
    for (const frame of this.frames) {
      if (
        frame.value !== BIGINT_0 &&
        frame.target !== undefined &&
        !frame.target.equals(this.sender)
      ) {
        gas += valueCost
      }
    }
    return gas + this.getDataGas()
  }

  /** Calldata floor: base + `FLOOR_GAS_PER_BYTE` per RLP-encoded frame byte. */
  getFloorGas(): bigint {
    let bytes = 0
    for (const frame of this.frames) {
      bytes += RLP.encode(frameToBytes(frame)).length
    }
    return (
      BigInt(this.common.param('frameTxIntrinsicGas')) +
      BigInt(bytes) * BigInt(this.common.param('frameTxFloorGasPerByte'))
    )
  }

  /** Summed `[execution, state]` budgets declared by the frames. */
  getFrameGasTotals(): { execution: bigint; state: bigint } {
    let execution = BIGINT_0
    let state = BIGINT_0
    for (const frame of this.frames) {
      execution += frame.executionGas
      state += frame.stateGas
    }
    return { execution, state }
  }

  /**
   * Block gas reservation per EIP-8037 dimension:
   * execution `max(intrinsic + Σexecution, floor)`, state `Σstate`.
   */
  getGasReservation(): { execution: bigint; state: bigint } {
    const totals = this.getFrameGasTotals()
    const intrinsicPlusExecution = this.getIntrinsicGas() + totals.execution
    const floor = this.getFloorGas()
    return {
      execution: intrinsicPlusExecution > floor ? intrinsicPlusExecution : floor,
      state: totals.state,
    }
  }

  /** `max_gas`: the summed block gas reservation that the fee budget must cover. */
  getMaxGas(): bigint {
    const { execution, state } = this.getGasReservation()
    return execution + state
  }

  /** `max(intrinsic, floor)`. Frame budgets are not included. */
  getMinimumGasLimit(): bigint {
    const intrinsic = this.getIntrinsicGas()
    const floor = this.getFloorGas()
    return intrinsic > floor ? intrinsic : floor
  }

  /**
   * Priority fee per gas for a given base fee, `min(maxPriorityFeePerGas, maxFeePerGas - baseFee)`.
   */
  getEffectivePriorityFee(baseFee: bigint): bigint {
    if (baseFee > this.maxFeePerGas) {
      throw EthereumJSErrorWithoutCode('Tx cannot pay baseFee')
    }
    const remaining = this.maxFeePerGas - baseFee
    return this.maxPriorityFeePerGas < remaining ? this.maxPriorityFeePerGas : remaining
  }

  /** Upper bound of what the payer can be charged: the full `max_fee` budget. */
  getUpfrontCost(): bigint {
    return this.maxFee
  }

  /** Number of blobs referenced by the transaction. */
  numBlobs(): number {
    return this.blobVersionedHashes.length
  }

  /** Frame transactions cannot create contracts at the transaction level. */
  toCreationAddress(): boolean {
    return false
  }

  /**
   * Values array: `[chainId, nonceKeys, nonce, sender, frames, [maxFee,
   * maxPriorityFeePerGas], blobVersionedHashes]`.
   */
  raw(): TxValuesArray {
    return [
      bigIntToUnpaddedBytes(this.chainId),
      [],
      bigIntToUnpaddedBytes(this.nonce),
      this.sender.bytes,
      this.frames.map(frameToBytes),
      [bigIntToUnpaddedBytes(this.maxFee), bigIntToUnpaddedBytes(this.maxPriorityFeePerGas)],
      [...this.blobVersionedHashes],
    ]
  }

  /** `0x06 || rlp(raw())` */
  serialize(): Uint8Array {
    return concatBytes(txTypeBytes(this.type), RLP.encode(this.raw()))
  }

  /**
   * Signature-hash preimage: the serialized tx with every PROOF frame's data replaced by
   * `[claim, len(proof)]`, where the claim is the leading `key || msg` (64 bytes).
   */
  getMessageToSign(): Uint8Array {
    const claimLength = Number(this.common.param('frameTxClaimLength'))
    const raw = this.raw()
    const frames = raw[4].map((frameBytes, i) => {
      const frame = this.frames[i]
      if (frame.mode !== FrameMode.Proof) return frameBytes
      const { claim, proof } = this.splitProofData(frame.data, claimLength)
      return [...frameBytes.slice(0, 5), [claim, bigIntToUnpaddedBytes(BigInt(proof.length))]]
    })
    return concatBytes(
      txTypeBytes(this.type),
      RLP.encode([raw[0], raw[1], raw[2], raw[3], frames, raw[5], raw[6]]),
    )
  }

  /** Canonical signature hash (`TXPARAM` index `0x08`). */
  getHashedMessageToSign(): Uint8Array {
    return this.keccak(this.getMessageToSign())
  }

  /** Same as {@link Frame8141Tx.getHashedMessageToSign}. */
  getMessageToVerifySignature(): Uint8Array {
    return this.getHashedMessageToSign()
  }

  /**
   * Transaction hash: `keccak256(0x06 || rlp([sig_hash, witness_hash]))` where
   * `witness_hash = keccak256(keccak256(proof_0) || keccak256(proof_1) || ...)` over PROOF frames.
   */
  hash(): Uint8Array {
    if (Object.isFrozen(this)) {
      this.cache.hash ??= this.computeHash()
      return this.cache.hash
    }
    return this.computeHash()
  }

  private computeHash(): Uint8Array {
    const claimLength = Number(this.common.param('frameTxClaimLength'))
    const digests: Uint8Array[] = []
    for (const frame of this.frames) {
      if (frame.mode !== FrameMode.Proof) continue
      digests.push(this.keccak(this.splitProofData(frame.data, claimLength).proof))
    }
    const witnessHash = this.keccak(concatBytes(...digests))
    return this.keccak(
      concatBytes(txTypeBytes(this.type), RLP.encode([this.getHashedMessageToSign(), witnessHash])),
    )
  }

  private splitProofData(
    data: Uint8Array,
    claimLength: number,
  ): { claim: Uint8Array; proof: Uint8Array } {
    if (data.length < claimLength) return { claim: data, proof: new Uint8Array(0) }
    return { claim: data.subarray(0, claimLength), proof: data.subarray(claimLength) }
  }

  private keccak(data: Uint8Array): Uint8Array {
    return (this.common.customCrypto.keccak256 ?? keccak_256)(data)
  }

  /**
   * EIP-8141 static checks (geth `FrameTx.ValidateStatic`, hegota-devnet-0).
   * State-dependent rules (nonce, fee budget against base fee) are not covered.
   */
  getValidationErrors(): string[] {
    const errors: string[] = []
    const claimLength = Number(this.common.param('frameTxClaimLength'))
    const maxFrames = Number(this.common.param('frameTxMaxFrames'))

    this.blobVersionedHashes.forEach((hash, i) => {
      if (hash[0] !== 0x01) errors.push(`blob ${i} has invalid hash version`)
    })
    if (this.frames.length === 0 || this.frames.length > maxFrames) {
      errors.push(`frame count must be greater than 0 and at most ${maxFrames}`)
    }

    let expiryVerifierFrames = 0
    this.frames.forEach((frame, i) => {
      const prev = i > 0 ? this.frames[i - 1] : undefined
      const next = i + 1 < this.frames.length ? this.frames[i + 1] : undefined
      if (frame.mode > FrameMode.Proof) errors.push(`frame ${i}: unknown frame mode`)
      if (frame.flags >= FrameFlags.Limit) errors.push(`frame ${i}: reserved frame flags set`)
      if (frame.mode !== FrameMode.Sender && frame.value !== BIGINT_0) {
        errors.push(`frame ${i}: non-zero value outside SENDER mode`)
      }
      if (frame.mode === FrameMode.Proof) {
        if (prev !== undefined && prev.mode !== FrameMode.Proof) {
          errors.push(`frame ${i}: proof frames must lead the frame list`)
        }
        if (frame.flags !== BIGINT_0) errors.push(`frame ${i}: proof frame flags must be zero`)
        if (frame.stateGas !== BIGINT_0) errors.push(`frame ${i}: proof frame with state gas`)
        if (frame.data.length < claimLength) {
          errors.push(`frame ${i}: proof frame data must hold a claim`)
        } else if (frame.data.subarray(0, 32).every((b) => b === 0)) {
          errors.push(`frame ${i}: proof frame key cannot be zero`)
        }
      }
      if (
        (frame.flags & FrameFlags.ApproveExecution) !== BIGINT_0 &&
        !this.resolvedTarget(frame).equals(this.sender)
      ) {
        errors.push(`frame ${i}: execution approval flag outside sender target`)
      }
      if ((frame.flags & FrameFlags.AtomicBatch) !== BIGINT_0) {
        if (frame.mode === FrameMode.Verify || next?.mode === FrameMode.Verify) {
          errors.push(`frame ${i}: atomic batches cannot contain verify frames`)
        }
        if (next === undefined) errors.push(`frame ${i}: atomic batch flag set on last frame`)
      }
      const inBatch =
        (frame.flags & FrameFlags.AtomicBatch) !== BIGINT_0 ||
        (prev !== undefined && (prev.flags & FrameFlags.AtomicBatch) !== BIGINT_0)
      if (inBatch && (frame.flags & FrameFlags.ApproveScopeMask) !== BIGINT_0) {
        errors.push(`frame ${i}: atomic batch frames cannot carry approval scope`)
      }
      if (
        frame.mode === FrameMode.Verify &&
        frame.target !== undefined &&
        frame.target.toString() === FRAME_TX_EXPIRY_VERIFIER
      ) {
        expiryVerifierFrames++
        if (frame.flags !== BIGINT_0) {
          errors.push(`frame ${i}: expiry verifier frame flags must be zero`)
        }
        if (frame.stateGas !== BIGINT_0) {
          errors.push(`frame ${i}: expiry verifier frame with state gas`)
        }
        if (frame.data.length !== EXPIRY_VERIFIER_DATA_LENGTH) {
          errors.push(`frame ${i}: expiry verifier frame data must be 8 bytes`)
        }
      }
    })
    if (expiryVerifierFrames > 1) errors.push('multiple expiry verifier frames')
    if (this.nonce === MAX_UINT64) errors.push('nonce has max value')

    if (this.common.isActivatedEIP(7825)) {
      const cap = BigInt(this.common.param('maxTransactionGasLimit'))
      const { execution } = this.getGasReservation()
      if (execution > cap) {
        errors.push(
          `transaction gas limit too high (cap: ${cap}, derived execution gas: ${execution})`,
        )
      }
    }
    return errors
  }

  /** @returns true if {@link Frame8141Tx.getValidationErrors} is empty */
  isValid(): boolean {
    return this.getValidationErrors().length === 0
  }

  /**
   * Frame transactions carry no transaction-level signature; they count as signed.
   * Authentication (VERIFY / PROOF frames) is checked during execution.
   */
  isSigned(): boolean {
    return true
  }

  /**
   * There is no transaction-level signature to verify. Returns `true`; authentication
   * happens while executing VERIFY / PROOF frames, which this library does not do yet.
   */
  verifySignature(): boolean {
    return true
  }

  /** The explicit `sender` field. */
  getSenderAddress(): Address {
    return this.sender
  }

  /** @throws Frame transactions have no ECDSA sender public key */
  getSenderPublicKey(): Uint8Array {
    throw EthereumJSErrorWithoutCode('EIP-8141 frame transactions have no sender public key')
  }

  /** @throws Frame transactions are authenticated inside frames, not by a tx signature */
  sign(): Frame8141Tx {
    throw EthereumJSErrorWithoutCode(
      'EIP-8141 frame transactions cannot be signed; put proofs in PROOF frames',
    )
  }

  /** @throws Frame transactions have no signature fields */
  addSignature(): Frame8141Tx {
    throw EthereumJSErrorWithoutCode('EIP-8141 frame transactions have no signature fields')
  }

  /** JSON representation (geth RPC field names for frames). */
  toJSON(): JSONTx {
    const frames: JSONFrame[] = this.frames.map((frame) => ({
      mode: bigIntToHex(frame.mode),
      flags: bigIntToHex(frame.flags),
      target: frame.target !== undefined ? frame.target.toString() : null,
      executionGas: bigIntToHex(frame.executionGas),
      stateGas: bigIntToHex(frame.stateGas),
      value: bigIntToHex(frame.value),
      data: bytesToHex(frame.data),
    }))
    return {
      type: bigIntToHex(BigInt(this.type)),
      chainId: bigIntToHex(this.chainId),
      nonce: bigIntToHex(this.nonce),
      sender: this.sender.toString(),
      nonceKeys: [],
      frames,
      maxFee: bigIntToHex(this.maxFee),
      maxPriorityFeePerGas: bigIntToHex(this.maxPriorityFeePerGas),
      maxFeePerGas: bigIntToHex(this.maxFeePerGas),
      gasLimit: bigIntToHex(this.gasLimit),
      blobVersionedHashes: this.blobVersionedHashes.map((h) => bytesToHex(h)),
    }
  }

  /** Compact error string representation. */
  public errorStr() {
    let hash = ''
    try {
      hash = bytesToHex(this.hash())
    } catch {
      hash = 'error'
    }
    return `tx type=${this.type} hash=${hash} nonce=${this.nonce} sender=${this.sender} frames=${this.frames.length} maxFee=${this.maxFee}`
  }
}
