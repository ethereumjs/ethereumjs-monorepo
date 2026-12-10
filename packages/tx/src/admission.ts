import { getEffectiveChainId } from './chainId.ts'
import { type TypedTransaction, isBlob4844Tx } from './types.ts'

const DEFAULT_RAW_MAX_BYTES = 128 * 1024
const DEFAULT_NONCE_WINDOW = 15n

export type TxAdmissionCtx = {
  chainId: bigint
  blockGasLimit: bigint
  nonce: bigint
  balance: bigint
  /** Optional block base fee; when provided, rejects transactions whose fee cap is below `baseFee`. */
  baseFee?: bigint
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
  if (!Number.isFinite(rawMax) || rawMax < 0) {
    return { ok: false, reason: 'invalid transaction byte cap' }
  }
  if (
    ctx.chainId < 0n ||
    ctx.blockGasLimit < 0n ||
    ctx.nonce < 0n ||
    ctx.balance < 0n ||
    (ctx.baseFee !== undefined && ctx.baseFee < 0n) ||
    (ctx.nonceWindow !== undefined && ctx.nonceWindow < 0n)
  ) {
    return { ok: false, reason: 'invalid admission context' }
  }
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
  const minGas = tx.getMinimumGasLimit()
  if (tx.gasLimit < minGas) {
    return { ok: false, reason: 'intrinsic gas too low' }
  }
  const feeCap =
    'gasPrice' in tx && tx.gasPrice !== undefined
      ? tx.gasPrice
      : 'maxFeePerGas' in tx
        ? tx.maxFeePerGas
        : 0n
  if (ctx.baseFee !== undefined && feeCap < ctx.baseFee) {
    return { ok: false, reason: 'transaction fee cap below block base fee' }
  }
  let maxCost = tx.value + tx.gasLimit * feeCap
  if (isBlob4844Tx(tx)) {
    maxCost += tx.getBlobFeeCost()
  }
  if (ctx.balance < maxCost) {
    return { ok: false, reason: 'insufficient funds for transaction' }
  }
  return { ok: true }
}
