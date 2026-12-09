import {
  createBlockHeaderFromBytesArray,
  genTransactionsTrieRoot,
  genWithdrawalsTrieRoot,
} from '@ethereumjs/block'
import type { ChainConfig } from '@ethereumjs/common'
import { Common } from '@ethereumjs/common'
import { MerklePatriciaTrie } from '@ethereumjs/mpt'
import { RLP } from '@ethereumjs/rlp'
import { createTxFromRLP } from '@ethereumjs/tx'
import {
  KECCAK256_RLP,
  bytesToBigInt,
  createWithdrawalFromBytesArray,
  equalsBytes,
} from '@ethereumjs/util'

export type VerifyBundleRootsOpts = {
  headerRlp: Uint8Array
  bodyRlp: Uint8Array
  receiptsEth69Rlp: Uint8Array
  chain: ChainConfig
  hardfork: string
}

export async function verifyBundleRoots(
  opts: VerifyBundleRootsOpts,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  let headerRaw: unknown
  let bodyRaw: unknown
  let receiptsRaw: unknown
  try {
    headerRaw = RLP.decode(opts.headerRlp)
    bodyRaw = RLP.decode(opts.bodyRlp)
    receiptsRaw = RLP.decode(opts.receiptsEth69Rlp)
  } catch {
    return { ok: false, reason: 'bundle RLP decode failed' }
  }
  if (!Array.isArray(headerRaw) || !Array.isArray(bodyRaw) || !Array.isArray(receiptsRaw)) {
    return { ok: false, reason: 'bundle RLP shape invalid' }
  }
  const txsRaw = bodyRaw[0]
  if (!Array.isArray(txsRaw)) {
    return { ok: false, reason: 'transactions list missing' }
  }

  const common = new Common({ chain: opts.chain })
  if (Array.isArray(headerRaw) && headerRaw.length >= 9) {
    const numField = headerRaw[8]
    const tsField = headerRaw[11]
    if (numField instanceof Uint8Array) {
      const blockNumber = bytesToBigInt(numField)
      const timestamp = tsField instanceof Uint8Array ? bytesToBigInt(tsField) : undefined
      common.setHardforkBy({
        blockNumber,
        ...(timestamp !== undefined ? { timestamp } : {}),
      })
    }
  } else {
    common.setHardfork(opts.hardfork)
  }
  try {
    const header = createBlockHeaderFromBytesArray(headerRaw as never, {
      common,
      skipConsensusFormatValidation: true,
    })

    const txs = []
    for (const raw of txsRaw) {
      if (!(raw instanceof Uint8Array)) {
        return { ok: false, reason: 'transaction not bytes' }
      }
      txs.push(createTxFromRLP(raw, { common }))
    }
    const txTrie = new MerklePatriciaTrie({ common })
    const transactionsRoot = await genTransactionsTrieRoot(txs, txTrie)
    if (!equalsBytes(transactionsRoot, header.transactionsTrie)) {
      return { ok: false, reason: 'transactions root mismatch' }
    }

    const withdrawalsRaw = bodyRaw[2]
    if (withdrawalsRaw !== undefined) {
      if (!Array.isArray(withdrawalsRaw)) {
        return { ok: false, reason: 'withdrawals list invalid' }
      }
      if (header.withdrawalsRoot === undefined) {
        return { ok: false, reason: 'withdrawals in body but header has no withdrawals root' }
      }
      if (withdrawalsRaw.length === 0) {
        if (!equalsBytes(header.withdrawalsRoot, KECCAK256_RLP)) {
          return { ok: false, reason: 'withdrawals root mismatch (empty)' }
        }
      } else {
        const withdrawals = []
        for (const wt of withdrawalsRaw) {
          if (!Array.isArray(wt)) {
            return { ok: false, reason: 'withdrawal entry invalid' }
          }
          withdrawals.push(createWithdrawalFromBytesArray(wt as never))
        }
        const wtTrie = new MerklePatriciaTrie({ common })
        const withdrawalsRoot = await genWithdrawalsTrieRoot(withdrawals, wtTrie)
        if (!equalsBytes(withdrawalsRoot, header.withdrawalsRoot)) {
          return { ok: false, reason: 'withdrawals root mismatch' }
        }
      }
    }

    if (txs.length !== receiptsRaw.length) {
      return { ok: false, reason: 'receipt count mismatch' }
    }
    const receiptTrie = new MerklePatriciaTrie({ common })
    if (receiptsRaw.length === 0) {
      if (!equalsBytes(header.receiptTrie, KECCAK256_RLP)) {
        return { ok: false, reason: 'receipts root mismatch (empty)' }
      }
      return { ok: true }
    }
    for (let i = 0; i < receiptsRaw.length; i++) {
      const encoded = receiptsRaw[i]
      if (!(encoded instanceof Uint8Array)) {
        return { ok: false, reason: 'receipt not bytes' }
      }
      await receiptTrie.put(RLP.encode(i), encoded)
    }
    if (!equalsBytes(receiptTrie.root(), header.receiptTrie)) {
      return { ok: false, reason: 'receipts root mismatch' }
    }
    return { ok: true }
  } catch (err: unknown) {
    const detail = err instanceof Error ? err.message : String(err)
    return { ok: false, reason: `bundle root verification failed: ${detail}` }
  }
}
