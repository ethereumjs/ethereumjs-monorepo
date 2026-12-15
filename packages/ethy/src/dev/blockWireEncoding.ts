import { type Block, createBlock, createBlockHeaderFromBytesArray } from '@ethereumjs/block'
import { type Input, RLP } from '@ethereumjs/rlp'
import { bigIntToUnpaddedBytes, intToUnpaddedBytes } from '@ethereumjs/util'

import type { Common } from '@ethereumjs/common'
import type { TypedTransaction } from '@ethereumjs/tx'
import type { PostByzantiumTxReceipt, PreByzantiumTxReceipt, TxReceipt } from '@ethereumjs/vm'

/**
 * Encode canonical `eth/69–71` block body RLP `[transactions, uncles, withdrawals?]`.
 *
 * Uses `block.raw()` so legacy transactions stay RLP lists while typed EIP-2718
 * transactions stay opaque byte strings (matching `verifyBlockBundleRoots`).
 */
export function ethBodyRlpFromBlock(block: Block): Uint8Array {
  const raw = block.raw()
  const body: Input[] = [raw[1] as Input, raw[2] as Input]
  if (raw[3] !== undefined) {
    body.push(raw[3] as Input)
  }
  return RLP.encode(body)
}

/**
 * Encode canonical `eth/69–71` receipt list RLP (bloom-free tuples):
 * `[[txType, postStateOrStatus, cumulativeGasUsed, logs], ...]`.
 */
export function receiptsEth69RlpFromReceipts(
  transactions: readonly TypedTransaction[],
  receipts: readonly TxReceipt[],
): Uint8Array {
  const encoded: Input[] = []
  for (let i = 0; i < receipts.length; i++) {
    const tx = transactions[i]
    const receipt = receipts[i]
    if (tx === undefined || receipt === undefined) continue
    const txTypeBytes = tx.type === 0 ? new Uint8Array(0) : intToUnpaddedBytes(tx.type)
    const statusOrRoot =
      'status' in receipt
        ? (receipt as PostByzantiumTxReceipt).status === 0
          ? new Uint8Array(0)
          : Uint8Array.from([1])
        : (receipt as PreByzantiumTxReceipt).stateRoot
    const cumGas = bigIntToUnpaddedBytes(receipt.cumulativeBlockGasUsed)
    encoded.push([txTypeBytes, statusOrRoot, cumGas, receipt.logs as unknown as Input])
  }
  return RLP.encode(encoded)
}

export function blockFromHeaderRlp(headerRlp: Uint8Array, common: Common): Block {
  const header = createBlockHeaderFromBytesArray(RLP.decode(headerRlp) as never, {
    common,
    skipConsensusFormatValidation: true,
  })
  return createBlock({ header }, { common, skipConsensusFormatValidation: true })
}
