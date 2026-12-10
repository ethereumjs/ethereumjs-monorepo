import { type ChainConfig, Common } from '@ethereumjs/common'
import { type FlatStateManager, StateMissUnavailableError } from '@ethereumjs/statemanager'
import { createTxFromRLP, validateTxAdmission } from '@ethereumjs/tx'
import { bytesToHex, hexToBytes } from '@ethereumjs/util'

import type { JsonRpcError } from '../rpc/types.ts'

function err(code: number, message: string): { error: JsonRpcError } {
  return { error: { code, message } }
}

const RAW_TX_MAX_BYTES = 128 * 1024

function admissionError(
  reason: string,
  tx?: ReturnType<typeof createTxFromRLP>,
): { error: JsonRpcError } {
  const messages: Record<string, string> = {
    'transaction exceeds 131072 byte cap': `Transaction exceeds ${RAW_TX_MAX_BYTES} byte cap`,
    'invalid transaction signature': 'Invalid transaction signature',
    'transaction chain id mismatch': 'Transaction chain id mismatch',
    'transaction nonce too low': 'Transaction nonce too low',
    'transaction nonce too high': 'Transaction nonce too high',
    'transaction gas limit exceeds block gas limit':
      'Transaction gas limit exceeds block gas limit',
    'insufficient funds for transaction': 'Insufficient funds for transaction',
  }
  if (reason === 'intrinsic gas too low' && tx !== undefined) {
    return err(
      -32000,
      `Intrinsic gas too low: gasLimit ${tx.gasLimit.toString()} < required ${tx
        .getMinimumGasLimit()
        .toString()}`,
    )
  }
  return err(-32000, messages[reason] ?? reason)
}

export async function validateRawTransaction(
  raw: Uint8Array,
  stateManager: FlatStateManager,
  chain: ChainConfig,
  hardfork: string,
  chainId: bigint,
): Promise<{ hash: string; raw: Uint8Array } | { error: JsonRpcError }> {
  if (raw.length === 0) return err(-32602, 'Empty transaction')
  if (raw.length > RAW_TX_MAX_BYTES) {
    return err(-32602, `Transaction exceeds ${RAW_TX_MAX_BYTES} byte cap`)
  }
  let tx
  const common = new Common({ chain, hardfork })
  let blockGasLimit = 30_000_000n
  try {
    blockGasLimit = common.param('gasLimit') as bigint
  } catch {
    // Chain configs without a static gasLimit param (e.g. test common) use mainnet-scale cap.
  }
  try {
    tx = createTxFromRLP(raw, { common })
  } catch {
    return err(-32602, 'Invalid RLP transaction')
  }
  const structural = validateTxAdmission(tx, {
    chainId,
    blockGasLimit,
    nonce: tx.nonce,
    balance: 1n << 512n,
    rawByteLength: raw.length,
    rawMaxBytes: RAW_TX_MAX_BYTES,
  })
  if (!structural.ok) return admissionError(structural.reason, tx)
  const sender = tx.getSenderAddress()
  let account
  try {
    account = await stateManager.getAccount(sender)
  } catch (e) {
    if (e instanceof StateMissUnavailableError) {
      return err(-32000, 'State witness unavailable for open-world key; retry')
    }
    throw e
  }
  const nonce = account?.nonce ?? 0n
  const balance = account?.balance ?? 0n
  const admission = validateTxAdmission(tx, {
    chainId,
    blockGasLimit,
    nonce,
    balance,
    rawByteLength: raw.length,
    rawMaxBytes: RAW_TX_MAX_BYTES,
  })
  if (!admission.ok) {
    return admissionError(admission.reason, tx)
  }
  const hash = bytesToHex(tx.hash())
  return { hash, raw }
}

export function decodeRawTxHex(hex: string): { raw: Uint8Array } | { error: JsonRpcError } {
  if (typeof hex !== 'string' || !hex.startsWith('0x')) {
    return err(-32602, 'Expected 0x-prefixed signed transaction hex')
  }
  try {
    return { raw: hexToBytes(hex as `0x${string}`) }
  } catch {
    return err(-32602, 'Invalid transaction hex')
  }
}
