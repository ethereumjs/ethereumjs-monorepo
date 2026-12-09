import {
  createBlockHeaderFromBytesArray,
  genTransactionsTrieRoot,
  genWithdrawalsTrieRoot,
} from '@ethereumjs/block'
import type { ChainConfig } from '@ethereumjs/common'
import { Common } from '@ethereumjs/common'
import { MerklePatriciaTrie } from '@ethereumjs/mpt'
import { type Input, RLP } from '@ethereumjs/rlp'
import { createTxFromBlockBodyData } from '@ethereumjs/tx'
import {
  KECCAK256_RLP,
  bytesToBigInt,
  bytesToInt,
  concatBytes,
  createWithdrawalFromBytesArray,
  equalsBytes,
} from '@ethereumjs/util'

import { ethyKeccak256 } from '../crypto/keccak.ts'

export type VerifyBundleRootsOpts = {
  headerRlp: Uint8Array
  bodyRlp: Uint8Array
  receiptsEth69Rlp: Uint8Array
  chain: ChainConfig
  hardfork: string
}

function addBloomElement(bitvector: Uint8Array, elem: Uint8Array): void {
  const hash = ethyKeccak256(elem)
  for (let i = 0; i < 3; i++) {
    const pair = (hash[i * 2]! << 8) | hash[i * 2 + 1]!
    const loc = pair & 2047
    const byteLoc = loc >> 3
    const bitLoc = 1 << (loc & 7)
    bitvector[255 - byteLoc]! |= bitLoc
  }
}

function computeLogsBloom(logsRaw: unknown[]): Uint8Array | null {
  const bloom = new Uint8Array(256)
  for (const entry of logsRaw) {
    if (!Array.isArray(entry) || entry.length < 3) return null
    const addr = entry[0]
    const topics = entry[1]
    const data = entry[2]
    if (!(addr instanceof Uint8Array) || addr.length !== 20) return null
    if (!Array.isArray(topics) || !(data instanceof Uint8Array)) return null
    addBloomElement(bloom, addr)
    for (const topic of topics) {
      if (!(topic instanceof Uint8Array) || topic.length !== 32) return null
      addBloomElement(bloom, topic)
    }
  }
  return bloom
}

/**
 * Convert one decoded receipt entry from either `eth/69` (EIP-7642, no bloom)
 * or `eth/68` (with 256-byte bloom) into its canonical receipt-trie leaf bytes.
 */
function canonicalReceiptLeaf(item: unknown): Uint8Array | null {
  // eth/68 typed receipt (or raw canonical leaf bytes)
  if (item instanceof Uint8Array) {
    return item.length > 0 ? item : null
  }
  if (!Array.isArray(item) || item.length !== 4) return null

  // eth/68 legacy receipt: [postStateOrStatus, cumulativeGasUsed, logsBloom(256B), logs]
  if (item[2] instanceof Uint8Array && item[2].length === 256) {
    if (!(item[0] instanceof Uint8Array) || !(item[1] instanceof Uint8Array)) return null
    if (!Array.isArray(item[3])) return null
    return RLP.encode(item as Input)
  }

  // eth/69 (EIP-7642) receipt: [txType, postStateOrStatus, cumulativeGasUsed, logs]
  const [txTypeRaw, statusRaw, cumGasRaw, logsRaw] = item
  if (
    !(txTypeRaw instanceof Uint8Array) ||
    txTypeRaw.length > 1 ||
    !(statusRaw instanceof Uint8Array) ||
    !(cumGasRaw instanceof Uint8Array) ||
    !Array.isArray(logsRaw)
  ) {
    return null
  }
  const txType = txTypeRaw.length === 0 ? 0 : bytesToInt(txTypeRaw)
  if (txType > 0x7f) return null
  const bloom = computeLogsBloom(logsRaw)
  if (bloom === null) return null
  const inner = RLP.encode([statusRaw, cumGasRaw, bloom, logsRaw as Input])
  return txType === 0 ? inner : concatBytes(Uint8Array.from([txType]), inner)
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
  const ommersRaw = bodyRaw[1]
  if (!Array.isArray(txsRaw) || !Array.isArray(ommersRaw)) {
    return { ok: false, reason: 'transactions or ommers list missing' }
  }

  const common = new Common({ chain: opts.chain })
  if (headerRaw.length >= 9) {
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

    // Verify ommers / uncleHash
    const computedUncleHash = ethyKeccak256(RLP.encode(ommersRaw as Input))
    if (!equalsBytes(computedUncleHash, header.uncleHash)) {
      return { ok: false, reason: 'ommers hash mismatch' }
    }

    // Verify transactionsRoot (supports both legacy RLP-list txs and typed EIP-2718 byte txs)
    const txs = []
    for (const raw of txsRaw) {
      if (!(raw instanceof Uint8Array) && !Array.isArray(raw)) {
        return { ok: false, reason: 'transaction entry invalid' }
      }
      txs.push(createTxFromBlockBodyData(raw as never, { common }))
    }
    const txTrie = new MerklePatriciaTrie({ common })
    const transactionsRoot = await genTransactionsTrieRoot(txs, txTrie)
    if (!equalsBytes(transactionsRoot, header.transactionsTrie)) {
      return { ok: false, reason: 'transactions root mismatch' }
    }

    // Verify withdrawalsRoot (omitted body[2] only valid when header commits to empty KECCAK256_RLP)
    const withdrawalsRaw = bodyRaw[2]
    if (header.withdrawalsRoot !== undefined) {
      if (withdrawalsRaw === undefined) {
        if (!equalsBytes(header.withdrawalsRoot, KECCAK256_RLP)) {
          return {
            ok: false,
            reason: 'withdrawals missing from body for non-empty withdrawals root',
          }
        }
      } else if (!Array.isArray(withdrawalsRaw)) {
        return { ok: false, reason: 'withdrawals list invalid' }
      } else if (withdrawalsRaw.length === 0) {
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
    } else if (withdrawalsRaw !== undefined) {
      return { ok: false, reason: 'withdrawals in body but header has no withdrawals root' }
    }

    // Verify receiptsRoot (supports eth/69 EIP-7642 receipts without bloom and eth/68 receipts)
    if (txs.length !== receiptsRaw.length) {
      return { ok: false, reason: 'receipt count mismatch' }
    }
    if (receiptsRaw.length === 0) {
      if (!equalsBytes(header.receiptTrie, KECCAK256_RLP)) {
        return { ok: false, reason: 'receipts root mismatch (empty)' }
      }
      return { ok: true }
    }
    const receiptTrie = new MerklePatriciaTrie({ common })
    for (let i = 0; i < receiptsRaw.length; i++) {
      const leaf = canonicalReceiptLeaf(receiptsRaw[i])
      if (leaf === null) {
        return { ok: false, reason: `receipt[${i}] encoding invalid` }
      }
      await receiptTrie.put(RLP.encode(i), leaf)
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
