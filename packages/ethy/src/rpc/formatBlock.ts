import { type BlockHeader, createBlockHeaderFromBytesArray } from '@ethereumjs/block'
import { Common } from '@ethereumjs/common'
import { RLP } from '@ethereumjs/rlp'
import { createTxFromBlockBodyData } from '@ethereumjs/tx'
import { bytesToBigInt, bytesToUnprefixedHex, createAddressFromString } from '@ethereumjs/util'

import { hardforkForHeaderRlp } from '../net/chainHardfork.ts'

import { dataHex, quantityHex } from './quantities.ts'

import type { ChainConfig } from '@ethereumjs/common'
import type { StoredRpcBlock } from './blockWindowStore.ts'

export function decodeRpcHeader(
  headerRlp: Uint8Array,
  chain: ChainConfig,
  hardfork: string,
  fallbackNumber?: bigint,
): BlockHeader {
  const raw = RLP.decode(headerRlp)
  const fields = Array.isArray(raw) ? raw : undefined
  const timestamp =
    fields !== undefined && fields.length >= 12 && fields[11] instanceof Uint8Array
      ? bytesToBigInt(fields[11])
      : 0n
  if (timestamp > 0n) {
    try {
      const blockNumber =
        fields !== undefined && fields.length >= 9 && fields[8] instanceof Uint8Array
          ? bytesToBigInt(fields[8])
          : (fallbackNumber ?? 0n)
      const dynamicCommon = new Common({ chain, hardfork })
      dynamicCommon.setHardforkBy({ blockNumber, timestamp })
      return createBlockHeaderFromBytesArray(raw as never, {
        common: dynamicCommon,
        skipConsensusFormatValidation: true,
      })
    } catch {
      // fall through to explicit hardfork
    }
  }
  const common = new Common({ chain, hardfork })
  return createBlockHeaderFromBytesArray(raw as never, {
    common,
    skipConsensusFormatValidation: true,
  })
}

function effectiveMinedGasPrice(
  tx: ReturnType<typeof createTxFromBlockBodyData>,
  baseFee?: bigint,
): string | undefined {
  if (baseFee === undefined) return undefined
  if ('maxFeePerGas' in tx && tx.maxFeePerGas !== undefined) {
    const maxPrio = 'maxPriorityFeePerGas' in tx ? (tx.maxPriorityFeePerGas ?? 0n) : 0n
    const cap = baseFee + maxPrio
    const eff = tx.maxFeePerGas < cap ? tx.maxFeePerGas : cap
    return quantityHex(eff)
  }
  return undefined
}

function formatRpcTransactionCore(
  tx: ReturnType<typeof createTxFromBlockBodyData>,
  blockHashHex: string | null,
  blockNumber: bigint | null,
  txIndex: number | null,
  baseFee?: bigint,
): Record<string, unknown> {
  const json = tx.toJSON() as Record<string, unknown>
  const out: Record<string, unknown> = {
    ...json,
    type: quantityHex(BigInt(tx.type)),
    blockHash: blockHashHex,
    blockNumber: blockNumber !== null ? quantityHex(blockNumber) : null,
    transactionIndex: txIndex !== null ? quantityHex(BigInt(txIndex)) : null,
    hash: dataHex(tx.hash()),
    from: tx.getSenderAddress().toString(),
    to: tx.to !== undefined ? tx.to.toString() : null,
    gas: quantityHex(tx.gasLimit),
    input: dataHex(tx.data),
  }
  if ('chainId' in tx && tx.chainId !== undefined) {
    out.chainId = quantityHex(tx.chainId)
  }
  const eff = effectiveMinedGasPrice(tx, baseFee)
  if (eff !== undefined) {
    out.gasPrice = eff
  }
  return out
}

export function formatRpcTransaction(
  tx: ReturnType<typeof createTxFromBlockBodyData>,
  blockHashHex: string,
  blockNumber: bigint,
  txIndex: number,
  baseFee?: bigint,
): Record<string, unknown> {
  return formatRpcTransactionCore(tx, blockHashHex, blockNumber, txIndex, baseFee)
}

export function formatPendingRpcTransaction(
  tx: ReturnType<typeof createTxFromBlockBodyData>,
  baseFee?: bigint,
): Record<string, unknown> {
  return formatRpcTransactionCore(tx, null, null, null, baseFee)
}

export function formatRpcBlock(
  stored: StoredRpcBlock,
  chain: ChainConfig,
  hardfork: string,
  fullTx: boolean,
): Record<string, unknown> | null {
  const blockHardfork = hardforkForHeaderRlp(stored.headerRlp, chain, hardfork)
  const common = new Common({ chain, hardfork: blockHardfork })
  try {
    const header = decodeRpcHeader(stored.headerRlp, chain, blockHardfork, stored.blockNumber)
    const blockHash = dataHex(stored.blockHash)
    const baseFee = header.baseFeePerGas
    let transactions: (string | Record<string, unknown>)[] = stored.txHashes
    let body: unknown = [[], []]
    if (stored.bodyRlp !== undefined) {
      body = RLP.decode(stored.bodyRlp) as unknown
    }
    if (fullTx && Array.isArray(body) && Array.isArray(body[0])) {
      transactions = []
      let idx = 0
      for (const raw of body[0]) {
        const tx = createTxFromBlockBodyData(raw as Uint8Array | Uint8Array[], { common })
        transactions.push(formatRpcTransaction(tx, blockHash, header.number, idx, baseFee))
        idx += 1
      }
    }
    const txs = Array.isArray(body) && Array.isArray(body[0]) ? body[0] : []
    const uncles = Array.isArray(body) && Array.isArray(body[1]) ? body[1] : []
    let withdrawalsBody: unknown[] = []
    if (
      Array.isArray(body) &&
      body.length >= 3 &&
      Array.isArray(body[2]) &&
      header.withdrawalsRoot !== undefined
    ) {
      withdrawalsBody = body[2]
    }
    const bodyList =
      header.withdrawalsRoot !== undefined
        ? [txs, uncles, withdrawalsBody]
        : stored.bodyRlp !== undefined
          ? (body as unknown[])
          : [txs, uncles]
    const encodedBody =
      stored.bodyRlp !== undefined ? stored.bodyRlp : RLP.encode(bodyList as never)
    const blockRlpLen = RLP.encode([stored.headerRlp, encodedBody] as never).length
    let withdrawalsOut: unknown[] = []
    if (header.withdrawalsRoot !== undefined) {
      if (withdrawalsBody.length > 0) {
        for (const w of withdrawalsBody) {
          if (!Array.isArray(w) || w.length < 4) continue
          const index = w[0] instanceof Uint8Array ? bytesToBigInt(w[0]) : 0n
          const validatorIndex = w[1] instanceof Uint8Array ? bytesToBigInt(w[1]) : 0n
          const address =
            w[2] instanceof Uint8Array
              ? createAddressFromString(`0x${bytesToUnprefixedHex(w[2]).slice(-40)}`).toString()
              : createAddressFromString('0x0000000000000000000000000000000000000000').toString()
          const amount = w[3] instanceof Uint8Array ? bytesToBigInt(w[3]) : 0n
          withdrawalsOut.push({
            index: quantityHex(index),
            validatorIndex: quantityHex(validatorIndex),
            address,
            amount: quantityHex(amount),
          })
        }
      } else {
        withdrawalsOut = []
      }
    }
    return {
      number: quantityHex(header.number),
      hash: blockHash,
      parentHash: dataHex(header.parentHash),
      nonce: dataHex(header.nonce),
      sha3Uncles: dataHex(header.uncleHash),
      mixHash: dataHex(header.mixHash),
      logsBloom: dataHex(header.logsBloom),
      transactionsRoot: dataHex(header.transactionsTrie),
      stateRoot: dataHex(header.stateRoot),
      receiptsRoot: dataHex(header.receiptTrie),
      miner: header.coinbase.toString(),
      difficulty: quantityHex(header.difficulty),
      totalDifficulty: '0x0',
      size: quantityHex(BigInt(blockRlpLen)),
      extraData: dataHex(header.extraData),
      gasLimit: quantityHex(header.gasLimit),
      gasUsed: quantityHex(header.gasUsed),
      timestamp: quantityHex(header.timestamp),
      transactions,
      uncles: [],
      ...(header.withdrawalsRoot !== undefined ? { withdrawals: withdrawalsOut } : {}),
      ...(header.slotNumber !== undefined ? { slotNumber: quantityHex(header.slotNumber) } : {}),
      baseFeePerGas:
        header.baseFeePerGas !== undefined ? quantityHex(header.baseFeePerGas) : undefined,
      withdrawalsRoot:
        header.withdrawalsRoot !== undefined ? dataHex(header.withdrawalsRoot) : undefined,
      blobGasUsed: header.blobGasUsed !== undefined ? quantityHex(header.blobGasUsed) : undefined,
      excessBlobGas:
        header.excessBlobGas !== undefined ? quantityHex(header.excessBlobGas) : undefined,
      parentBeaconBlockRoot:
        header.parentBeaconBlockRoot !== undefined
          ? dataHex(header.parentBeaconBlockRoot)
          : undefined,
      requestsHash: header.requestsHash !== undefined ? dataHex(header.requestsHash) : undefined,
      blockAccessListHash:
        header.blockAccessListHash !== undefined ? dataHex(header.blockAccessListHash) : undefined,
    }
  } catch {
    return null
  }
}
