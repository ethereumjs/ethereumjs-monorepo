import { type ChainConfig, Common } from '@ethereumjs/common'
import { type FlatStateManager, StateMissUnavailableError } from '@ethereumjs/statemanager'
import { TransactionType, createTxFromRLP, isBlob4844Tx } from '@ethereumjs/tx'
import { bytesToHex, hexToBytes } from '@ethereumjs/util'

import type { JsonRpcError } from '../rpc/types.ts'

function err(code: number, message: string): { error: JsonRpcError } {
  return { error: { code, message } }
}

const RAW_TX_MAX_BYTES = 128 * 1024

function signedTxChainId(tx: ReturnType<typeof createTxFromRLP>): bigint | undefined {
  if (tx.type !== TransactionType.Legacy) {
    return (tx as { chainId: bigint }).chainId
  }
  const v = tx.v
  if (v === undefined) return undefined
  if (v >= 35n) return (v - 35n) / 2n
  return undefined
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
  if (!tx.isSigned() || !tx.verifySignature()) {
    return err(-32000, 'Invalid transaction signature')
  }
  const txChainIdOnWire = signedTxChainId(tx)
  if (txChainIdOnWire !== undefined && txChainIdOnWire !== chainId) {
    return err(-32000, 'Transaction chain id mismatch')
  }
  if (tx.type !== TransactionType.Legacy && (tx as { chainId: bigint }).chainId !== chainId) {
    return err(-32000, 'Transaction chain id mismatch')
  }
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
  if (tx.nonce < nonce) {
    return err(-32000, 'Transaction nonce too low')
  }
  if (tx.nonce > nonce + 15n) {
    return err(-32000, 'Transaction nonce too high')
  }
  const gasLimit = tx.gasLimit
  if (gasLimit > blockGasLimit) {
    return err(-32000, 'Transaction gas limit exceeds block gas limit')
  }
  const intrinsicGas = tx.getIntrinsicGas()
  if (gasLimit < intrinsicGas) {
    return err(
      -32000,
      `Intrinsic gas too low: gasLimit ${gasLimit.toString()} < required ${intrinsicGas.toString()}`,
    )
  }
  let feePerGas =
    'gasPrice' in tx && tx.gasPrice !== undefined
      ? tx.gasPrice
      : 'maxFeePerGas' in tx
        ? tx.maxFeePerGas
        : 0n
  let maxCost = tx.value + gasLimit * feePerGas
  if (isBlob4844Tx(tx)) {
    maxCost +=
      BigInt(tx.numBlobs()) * (common.param('blobGasPerBlob') as bigint) * tx.maxFeePerBlobGas
  }
  if (balance < maxCost) {
    return err(-32000, 'Insufficient funds for transaction')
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
