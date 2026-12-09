import { getEffectiveChainId } from './chainId.ts'
import { TransactionType, type TypedTransaction, isBlob4844Tx } from './types.ts'

const DEFAULT_RAW_MAX_BYTES = 128 * 1024
const DEFAULT_NONCE_WINDOW = 15n

export type TxAdmissionCtx = {
  chainId: bigint
  blockGasLimit: bigint
  nonce: bigint
  balance: bigint
  rawByteLength?: number
  rawMaxBytes?: number
  nonceWindow?: bigint
}

export type TxAdmissionResult = { ok: true } | { ok: false; reason: string }

/**
 * Pure pool admission checks (signature, chain id, nonce window, gas, balance).
 *
 * Caller supplies account nonce and balance; this helper does not read state.
 */
export function validateTxAdmission(tx: TypedTransaction, ctx: TxAdmissionCtx): TxAdmissionResult {
  const rawMax = ctx.rawMaxBytes ?? DEFAULT_RAW_MAX_BYTES
  if (ctx.rawByteLength !== undefined && ctx.rawByteLength > rawMax) {
    return { ok: false, reason: `transaction exceeds ${rawMax} byte cap` }
  }
  if (!tx.isSigned() || !tx.verifySignature()) {
    return { ok: false, reason: 'invalid transaction signature' }
  }
  const effective = getEffectiveChainId(tx)
  if (effective !== undefined && effective !== ctx.chainId) {
    return { ok: false, reason: 'transaction chain id mismatch' }
  }
  if (tx.type !== TransactionType.Legacy && tx.chainId !== ctx.chainId) {
    return { ok: false, reason: 'transaction chain id mismatch' }
  }
  const window = ctx.nonceWindow ?? DEFAULT_NONCE_WINDOW
  if (tx.nonce < ctx.nonce) {
    return { ok: false, reason: 'transaction nonce too low' }
  }
  if (tx.nonce > ctx.nonce + window) {
    return { ok: false, reason: 'transaction nonce too high' }
  }
  if (tx.gasLimit > ctx.blockGasLimit) {
    return { ok: false, reason: 'transaction gas limit exceeds block gas limit' }
  }
  const intrinsic = tx.getIntrinsicGas()
  if (tx.gasLimit < intrinsic) {
    return { ok: false, reason: 'intrinsic gas too low' }
  }
  const feeCap =
    'gasPrice' in tx && tx.gasPrice !== undefined
      ? tx.gasPrice
      : 'maxFeePerGas' in tx
        ? tx.maxFeePerGas
        : 0n
  let maxCost = tx.value + tx.gasLimit * feeCap
  if (isBlob4844Tx(tx)) {
    maxCost += tx.getBlobFeeCost()
  }
  if (ctx.balance < maxCost) {
    return { ok: false, reason: 'insufficient funds for transaction' }
  }
  return { ok: true }
}
