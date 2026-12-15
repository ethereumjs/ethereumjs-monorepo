import { Common } from '@ethereumjs/common'
import { RLP } from '@ethereumjs/rlp'
import { createTxFromBlockBodyData } from '@ethereumjs/tx'
import {
  bytesToBigInt,
  bytesToUnprefixedHex,
  createAddressFromString,
  createContractAddress,
  decodeWireReceipt,
} from '@ethereumjs/util'
import { Bloom } from '@ethereumjs/vm'

import { ethyKeccak256 } from '../crypto/keccak.ts'
import { hardforkForHeaderRlp } from '../net/chainHardfork.ts'

import { decodeRpcHeader } from './formatBlock.ts'
import { dataHex, quantityHex } from './quantities.ts'

import type { ChainConfig } from '@ethereumjs/common'
import type { StoredRpcBlock } from './blockWindowStore.ts'

export type RpcLog = {
  address: string
  topics: string[]
  data: string
  blockNumber: string
  blockHash: string
  transactionHash: string
  transactionIndex: string
  logIndex: string
  removed: boolean
}

export type RpcReceipt = {
  transactionHash: string
  transactionIndex: string
  blockHash: string
  blockNumber: string
  from: string
  to: string | null
  cumulativeGasUsed: string
  gasUsed: string
  contractAddress: string | null
  logs: RpcLog[]
  logsBloom: string
  status: string
  effectiveGasPrice: string
  type: string
}

function receiptFields(
  receipt: unknown,
): { status: bigint; cumulativeGas: bigint; logsRaw: unknown } | undefined {
  const decoded = decodeWireReceipt(receipt)
  if (decoded === undefined) return undefined
  return {
    status: bytesToBigInt(decoded.postStateOrStatus),
    cumulativeGas: bytesToBigInt(decoded.cumulativeGasUsed),
    logsRaw: decoded.logs,
  }
}

export function receiptLogCount(receipt: unknown): number {
  const parsed = receiptFields(receipt)
  if (parsed === undefined || !Array.isArray(parsed.logsRaw)) return 0
  let n = 0
  for (const logRow of parsed.logsRaw) {
    if (!Array.isArray(logRow) || logRow.length < 3) continue
    if (!(logRow[0] instanceof Uint8Array)) continue
    n += 1
  }
  return n
}

export function logIndexBases(decodedReceipts: unknown[]): number[] {
  const bases: number[] = []
  let cumulative = 0
  for (let i = 0; i < decodedReceipts.length; i++) {
    bases.push(cumulative)
    cumulative += receiptLogCount(decodedReceipts[i])
  }
  return bases
}

function effectiveGasPriceWei(
  headerBaseFee: bigint | undefined,
  tx: ReturnType<typeof createTxFromBlockBodyData>,
): bigint {
  if ('maxFeePerGas' in tx && tx.maxFeePerGas !== undefined) {
    const base = headerBaseFee ?? 0n
    const maxPrio = 'maxPriorityFeePerGas' in tx ? (tx.maxPriorityFeePerGas ?? 0n) : 0n
    const cap = base + maxPrio
    return tx.maxFeePerGas < cap ? tx.maxFeePerGas : cap
  }
  return 'gasPrice' in tx && tx.gasPrice !== undefined ? tx.gasPrice : 0n
}

function receiptLogsBloom(logsRaw: unknown, common: Common): string {
  const bloom = new Bloom(undefined, common)
  if (!Array.isArray(logsRaw)) return dataHex(new Uint8Array(256))
  for (const logRow of logsRaw) {
    if (!Array.isArray(logRow) || logRow.length < 3) continue
    const addr = logRow[0]
    const topicsRaw = logRow[1]
    if (addr instanceof Uint8Array) bloom.add(addr)
    if (Array.isArray(topicsRaw)) {
      for (const t of topicsRaw) {
        if (t instanceof Uint8Array) bloom.add(t)
      }
    }
  }
  return dataHex(bloom.bitvector)
}

export function formatRpcReceipt(
  stored: StoredRpcBlock,
  txIndex: number,
  rawTx: Uint8Array,
  chain: ChainConfig,
  hardfork: string,
  decodedReceipts?: unknown,
  logIndexBase = 0,
): RpcReceipt | null {
  if (stored.receiptsEth69Rlp === undefined) return null
  const blockHardfork = hardforkForHeaderRlp(stored.headerRlp, chain, hardfork)
  const common = new Common({
    chain,
    hardfork: blockHardfork,
    customCrypto: { keccak256: ethyKeccak256 },
  })
  try {
    const header = decodeRpcHeader(stored.headerRlp, chain, blockHardfork, stored.blockNumber)
    const tx = createTxFromBlockBodyData(rawTx, { common })
    const decoded = decodedReceipts ?? (RLP.decode(stored.receiptsEth69Rlp) as unknown)
    if (!Array.isArray(decoded) || txIndex >= decoded.length) return null
    const parsed = receiptFields(decoded[txIndex])
    if (parsed === undefined) return null
    const { status, cumulativeGas: cumulative, logsRaw } = parsed
    let prevCum = 0n
    if (txIndex > 0) {
      const prev = receiptFields(decoded[txIndex - 1])
      if (prev !== undefined) {
        prevCum = prev.cumulativeGas
      }
    }
    const gasUsed = cumulative > prevCum ? cumulative - prevCum : cumulative
    const from = tx.getSenderAddress().toString()
    const to = 'to' in tx && tx.to !== undefined ? tx.to.toString() : null
    let contractAddress: string | null = null
    if (to === null && status === 1n) {
      contractAddress = createContractAddress(createAddressFromString(from), tx.nonce).toString()
    }
    const logs: RpcLog[] = []
    if (Array.isArray(logsRaw)) {
      let logIndex = logIndexBase
      for (const logRow of logsRaw) {
        if (!Array.isArray(logRow) || logRow.length < 3) continue
        const addr = logRow[0]
        const topicsRaw = logRow[1]
        const data = logRow[2]
        if (!(addr instanceof Uint8Array)) continue
        const topics: string[] = []
        if (Array.isArray(topicsRaw)) {
          for (const t of topicsRaw) {
            if (t instanceof Uint8Array) topics.push(dataHex(t))
          }
        }
        logs.push({
          address: createAddressFromString(`0x${bytesToUnprefixedHex(addr).slice(-40)}`).toString(),
          topics,
          data: data instanceof Uint8Array ? dataHex(data) : '0x',
          blockNumber: quantityHex(header.number),
          blockHash: dataHex(stored.blockHash),
          transactionHash: dataHex(tx.hash()),
          transactionIndex: quantityHex(BigInt(txIndex)),
          logIndex: quantityHex(BigInt(logIndex)),
          removed: false,
        })
        logIndex += 1
      }
    }
    const eff = effectiveGasPriceWei(header.baseFeePerGas, tx)
    return {
      transactionHash: dataHex(tx.hash()),
      transactionIndex: quantityHex(BigInt(txIndex)),
      blockHash: dataHex(stored.blockHash),
      blockNumber: quantityHex(header.number),
      from,
      to,
      cumulativeGasUsed: quantityHex(cumulative),
      gasUsed: quantityHex(gasUsed),
      contractAddress,
      logs,
      logsBloom: receiptLogsBloom(logsRaw, common),
      status: quantityHex(status),
      effectiveGasPrice: quantityHex(eff),
      type: quantityHex(BigInt(tx.type)),
    }
  } catch {
    return null
  }
}

export function collectLogsFromBlock(
  stored: StoredRpcBlock,
  chain: ChainConfig,
  hardfork: string,
): RpcLog[] {
  const logs: RpcLog[] = []
  if (stored.receiptsEth69Rlp === undefined || stored.rawTxs.length === 0) return logs
  const decoded = RLP.decode(stored.receiptsEth69Rlp) as unknown
  const bases = Array.isArray(decoded) ? logIndexBases(decoded) : []
  for (let idx = 0; idx < stored.rawTxs.length; idx++) {
    const rawTx = stored.rawTxs[idx]
    if (rawTx === undefined) continue
    const receipt = formatRpcReceipt(stored, idx, rawTx, chain, hardfork, decoded, bases[idx] ?? 0)
    if (receipt !== null) logs.push(...receipt.logs)
  }
  return logs
}
