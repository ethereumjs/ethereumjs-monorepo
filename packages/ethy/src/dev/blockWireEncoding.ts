import { type Block, createBlock, createBlockHeaderFromBytesArray } from '@ethereumjs/block'
import type { Common } from '@ethereumjs/common'
import { RLP } from '@ethereumjs/rlp'
import type { TypedTransaction } from '@ethereumjs/tx'
import { type TxReceipt, encodeReceipt } from '@ethereumjs/vm'

export function ethBodyRlpFromBlock(block: Block): Uint8Array {
  const txs = block.transactions.map((tx) => tx.serialize())
  return RLP.encode([txs, [], []] as never)
}

export function receiptsEth69RlpFromReceipts(
  transactions: readonly TypedTransaction[],
  receipts: readonly TxReceipt[],
): Uint8Array {
  const encoded: Uint8Array[] = []
  for (let i = 0; i < receipts.length; i++) {
    const tx = transactions[i]
    const receipt = receipts[i]
    if (tx === undefined || receipt === undefined) continue
    encoded.push(encodeReceipt(receipt, tx.type))
  }
  return RLP.encode(encoded as never)
}

export function blockFromHeaderRlp(headerRlp: Uint8Array, common: Common): Block {
  const header = createBlockHeaderFromBytesArray(RLP.decode(headerRlp) as never, {
    common,
    skipConsensusFormatValidation: true,
  })
  return createBlock({ header }, { common, skipConsensusFormatValidation: true })
}
