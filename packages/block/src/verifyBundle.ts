import { MerklePatriciaTrie } from '@ethereumjs/mpt'
import { type Input, RLP } from '@ethereumjs/rlp'
import {
  KECCAK256_RLP,
  bytesToBigInt,
  createWithdrawalFromBytesArray,
  encodeCanonicalReceiptLeaf,
  equalsBytes,
} from '@ethereumjs/util'
import { keccak_256 } from '@noble/hashes/sha3.js'

import { createBlockHeaderFromBytesArray } from './header/constructors.ts'
import { genWithdrawalsTrieRoot } from './helpers.ts'

import type { Common } from '@ethereumjs/common'
import type { BlockHeader } from './header/header.ts'

export type VerifyBlockBundleRootsOpts = {
  common: Common
  bodyRlp: Uint8Array
  receiptsRlp: Uint8Array
  header?: BlockHeader
  headerRlp?: Uint8Array
}

export type VerifyBlockBundleRootsResult = { ok: true } | { ok: false; reason: string }

function resolveKeccak(common: Common): (msg: Uint8Array) => Uint8Array {
  return common.customCrypto.keccak256 ?? keccak_256
}

/**
 * Verify uncle, transaction, withdrawal, and receipt roots for a wire block bundle.
 */
export async function verifyBlockBundleRoots(
  opts: VerifyBlockBundleRootsOpts,
): Promise<VerifyBlockBundleRootsResult> {
  const keccak = resolveKeccak(opts.common)

  let bodyRaw: unknown
  let receiptsRaw: unknown
  try {
    bodyRaw = RLP.decode(opts.bodyRlp)
    receiptsRaw = RLP.decode(opts.receiptsRlp)
  } catch {
    return { ok: false, reason: 'bundle RLP decode failed' }
  }
  if (!Array.isArray(bodyRaw) || !Array.isArray(receiptsRaw)) {
    return { ok: false, reason: 'bundle RLP shape invalid' }
  }
  const txsRaw = bodyRaw[0]
  const ommersRaw = bodyRaw[1]
  if (!Array.isArray(txsRaw) || !Array.isArray(ommersRaw)) {
    return { ok: false, reason: 'transactions or ommers list missing' }
  }

  const common = opts.common.copy()
  let header: BlockHeader

  try {
    if (opts.header !== undefined) {
      header = opts.header
      common.setHardfork(header.common.hardfork())
    } else if (opts.headerRlp !== undefined) {
      let headerRaw: unknown
      try {
        headerRaw = RLP.decode(opts.headerRlp)
      } catch {
        return { ok: false, reason: 'header RLP decode failed' }
      }
      if (!Array.isArray(headerRaw)) {
        return { ok: false, reason: 'header RLP shape invalid' }
      }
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
      }
      header = createBlockHeaderFromBytesArray(headerRaw as never, {
        common,
        skipConsensusFormatValidation: true,
      })
    } else {
      return { ok: false, reason: 'header or headerRlp required' }
    }
  } catch (err: unknown) {
    const detail = err instanceof Error ? err.message : String(err)
    return { ok: false, reason: `header parse failed: ${detail}` }
  }

  try {
    const computedUncleHash = keccak(RLP.encode(ommersRaw as Input))
    if (!equalsBytes(computedUncleHash, header.uncleHash)) {
      return { ok: false, reason: 'ommers hash mismatch' }
    }

    // Hash the body's transaction encodings directly: typed txs are already
    // `type || rlp(...)` bytes, legacy txs are RLP lists. No decoding is needed for the
    // root, so unknown-to-us tx types and blob txs (which need KZG to decode) still verify.
    const txTrie = new MerklePatriciaTrie({ common })
    for (const [i, raw] of txsRaw.entries()) {
      if (!(raw instanceof Uint8Array) && !Array.isArray(raw)) {
        return { ok: false, reason: 'transaction entry invalid' }
      }
      await txTrie.put(RLP.encode(i), raw instanceof Uint8Array ? raw : RLP.encode(raw as Input))
    }
    const transactionsRoot = txTrie.root()
    if (!equalsBytes(transactionsRoot, header.transactionsTrie)) {
      return { ok: false, reason: 'transactions root mismatch' }
    }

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

    if (txsRaw.length !== receiptsRaw.length) {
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
      const leaf = encodeCanonicalReceiptLeaf(receiptsRaw[i], keccak)
      if (leaf === undefined) {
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
