import { Common } from '@ethereumjs/common'
import { RLP } from '@ethereumjs/rlp'
import { createTxFromRLP } from '@ethereumjs/tx'

import {
  ETH_NEW_POOLED,
  ETH_TX,
  encodeNewPooledTransactionHashes,
  encodeTransactionsPayload,
  hashFromHex,
} from './gossip.ts'
import { decodeRawTxHex, validateRawTransaction } from './validate.ts'

import type { ChainConfig } from '@ethereumjs/common'
import type { Devp2pWorkerClient } from '@ethereumjs/devp2p'
import type { FlatStateManager } from '@ethereumjs/statemanager'
import type { JsonRpcError } from '../rpc/types.ts'

const POOL_CAP = 256
const TX_PENDING_TTL_MS = 15 * 60_000
const MAINTENANCE_MS_DEFAULT = 30_000

export type PendingTxStatus = 'pending' | 'included' | 'replaced' | 'expired'

export type PendingTxEntry = {
  hash: string
  raw: Uint8Array
  sender: string
  nonce: bigint
  maxFeePerGas: bigint
  maxPriorityFeePerGas: bigint
  submittedAt: number
  lastBroadcastAt: number
  broadcastCount: number
  status: PendingTxStatus
  includedBlockNumber?: bigint
  includedBlockHash?: string
}

export function fullTxRecipientCount(peerCount: number): number {
  if (peerCount <= 0) return 0
  return Math.min(Math.max(1, Math.ceil(Math.sqrt(peerCount))), 4)
}

function selectFullRecipients(peerIds: string[], random: () => number): string[] {
  const n = fullTxRecipientCount(peerIds.length)
  if (n >= peerIds.length) return [...peerIds]
  const copy = [...peerIds]
  for (let i = 0; i < n; i++) {
    const j = i + Math.floor(random() * (copy.length - i))
    const tmp = copy[i]!
    copy[i] = copy[j]!
    copy[j] = tmp
  }
  return copy.slice(0, n)
}

export type EthyTxPool = {
  submitRawTransactionHex: (hex: string) => Promise<{ result: string } | { error: JsonRpcError }>
  takePendingRaw: () => Uint8Array[]
  flushToPeers: (
    peerIds: string[],
    sendEth: (peerId: string, code: number, payload: Uint8Array) => void,
  ) => void
  getPendingTx: (hash: string) => PendingTxEntry | undefined
  pendingTransactionCount: (sender: string, headNonce: bigint) => bigint
  onBlockIncluded: (
    blockNumber: bigint,
    blockHash: string,
    minedTxHashes: readonly string[],
  ) => void
  runMaintenance: (nowMs: number) => void
  stop: () => void
  pendingCount: () => number
}

export function createEthyTxPool(opts: {
  stateManager: FlatStateManager
  chain: ChainConfig
  hardfork: string | (() => string)
  chainId: bigint
  worker?: Devp2pWorkerClient
  getEthPeerIds: () => string[]
  sendEth: (peerId: string, code: number, payload: Uint8Array) => void
  onPending?: (hash: string) => void
  now?: () => number
  random?: () => number
  maintenanceMs?: number
  pendingTtlMs?: number
}): EthyTxPool {
  const byHash = new Map<string, PendingTxEntry>()
  const order: string[] = []
  const nowFn = opts.now ?? (() => Date.now())
  const random = opts.random ?? Math.random
  const pendingTtlMs = opts.pendingTtlMs ?? TX_PENDING_TTL_MS
  const currentHardfork =
    typeof opts.hardfork === 'function' ? opts.hardfork : () => opts.hardfork as string

  let maintenanceTimer: ReturnType<typeof setInterval> | undefined
  const maintenanceMs = opts.maintenanceMs ?? MAINTENANCE_MS_DEFAULT
  if (maintenanceMs > 0) {
    maintenanceTimer = setInterval(() => {
      runMaintenance(nowFn())
    }, maintenanceMs)
    maintenanceTimer.unref?.()
  }

  const feeFields = (
    tx: ReturnType<typeof createTxFromRLP>,
  ): { maxFeePerGas: bigint; maxPriorityFeePerGas: bigint } => {
    if ('maxFeePerGas' in tx && tx.maxFeePerGas !== undefined) {
      return {
        maxFeePerGas: tx.maxFeePerGas,
        maxPriorityFeePerGas: 'maxPriorityFeePerGas' in tx ? (tx.maxPriorityFeePerGas ?? 0n) : 0n,
      }
    }
    const gp = 'gasPrice' in tx && tx.gasPrice !== undefined ? tx.gasPrice : 0n
    return { maxFeePerGas: gp, maxPriorityFeePerGas: gp }
  }

  const removeEntry = (hash: string) => {
    byHash.delete(hash)
    const idx = order.indexOf(hash)
    if (idx >= 0) order.splice(idx, 1)
    opts.worker?.dropPooledTx(hash)
  }

  const broadcastOne = (entry: PendingTxEntry, peerIds: string[]) => {
    const fullSet = new Set(selectFullRecipients(peerIds, random))
    const hashBytes = hashFromHex(entry.hash)
    const txPayload = encodeTransactionsPayload(entry.raw)
    const announcePayload = encodeNewPooledTransactionHashes(entry.raw, hashBytes)
    for (const peerId of peerIds) {
      if (fullSet.has(peerId)) {
        opts.sendEth(peerId, ETH_TX, txPayload)
      } else {
        opts.sendEth(peerId, ETH_NEW_POOLED, announcePayload)
      }
    }
    entry.lastBroadcastAt = nowFn()
    entry.broadcastCount += 1
  }

  const broadcastAll = (peerIds?: string[]) => {
    const ids = peerIds ?? opts.getEthPeerIds()
    if (ids.length === 0) return
    for (const hash of order) {
      const entry = byHash.get(hash)
      if (entry !== undefined && entry.status === 'pending') {
        broadcastOne(entry, ids)
      }
    }
  }

  const noteNew = (entry: PendingTxEntry) => {
    if (byHash.size >= POOL_CAP) {
      for (const h of order) {
        const row = byHash.get(h)
        if (row?.status === 'pending') {
          removeEntry(h)
          break
        }
      }
    }
    byHash.set(entry.hash, entry)
    order.push(entry.hash)
    opts.worker?.notePooledTx(entry.hash, entry.raw)
  }

  const runMaintenance = (nowMs: number) => {
    for (const hash of [...order]) {
      const entry = byHash.get(hash)
      if (entry === undefined || entry.status !== 'pending') continue
      if (nowMs - entry.submittedAt >= pendingTtlMs) {
        entry.status = 'expired'
        removeEntry(hash)
        continue
      }
    }
    broadcastAll()
  }

  return {
    pendingCount() {
      let n = 0
      for (const h of order) {
        if (byHash.get(h)?.status === 'pending') n += 1
      }
      return n
    },
    stop() {
      if (maintenanceTimer !== undefined) clearInterval(maintenanceTimer)
    },
    runMaintenance,
    getPendingTx(hash: string) {
      return byHash.get(hash.replace(/^0x/i, '').toLowerCase())
    },
    pendingTransactionCount(sender: string, headNonce: bigint) {
      const senderLower = sender.toLowerCase()
      let cursor = headNonce
      while (true) {
        let found = false
        for (const h of order) {
          const e = byHash.get(h)
          if (
            e !== undefined &&
            e.status === 'pending' &&
            e.sender.toLowerCase() === senderLower &&
            e.nonce === cursor
          ) {
            found = true
            cursor += 1n
            break
          }
        }
        if (!found) break
      }
      return cursor
    },
    onBlockIncluded(blockNumber, blockHash, minedTxHashes) {
      const minedBySender = new Map<string, bigint>()
      for (const hash of minedTxHashes) {
        const key = hash.replace(/^0x/i, '').toLowerCase()
        const entry = byHash.get(key)
        if (entry !== undefined && entry.status === 'pending') {
          const s = entry.sender.toLowerCase()
          const prev = minedBySender.get(s)
          if (prev === undefined || entry.nonce > prev) {
            minedBySender.set(s, entry.nonce)
          }
          removeEntry(key)
        }
      }
      for (const [sender, minedNonce] of minedBySender) {
        for (const h of [...order]) {
          const e = byHash.get(h)
          if (
            e !== undefined &&
            e.status === 'pending' &&
            e.sender.toLowerCase() === sender &&
            e.nonce < minedNonce
          ) {
            e.status = 'replaced'
            removeEntry(h)
          }
        }
      }
      void blockNumber
      void blockHash
    },
    takePendingRaw() {
      if (order.length === 0) return []
      const raw: Uint8Array[] = []
      for (const hash of [...order]) {
        const entry = byHash.get(hash)
        if (entry !== undefined && entry.status === 'pending') {
          raw.push(entry.raw)
          removeEntry(hash)
        }
      }
      return raw
    },
    async submitRawTransactionHex(hex) {
      const decoded = decodeRawTxHex(hex)
      if ('error' in decoded) return decoded
      const valid = await validateRawTransaction(
        decoded.raw,
        opts.stateManager,
        opts.chain,
        currentHardfork(),
        opts.chainId,
      )
      if ('error' in valid) return valid
      const hashKey = valid.hash.replace(/^0x/i, '').toLowerCase()
      const common = new Common({ chain: opts.chain, hardfork: currentHardfork() })
      const tx = createTxFromRLP(valid.raw, { common })
      const fees = feeFields(tx)
      const sender = tx.getSenderAddress().toString()
      const existing = byHash.get(hashKey)
      if (existing !== undefined) {
        return {
          result: valid.hash.startsWith('0x') ? valid.hash : `0x${valid.hash}`,
        }
      }
      for (const h of order) {
        const row = byHash.get(h)
        if (
          row === undefined ||
          row.status !== 'pending' ||
          row.sender.toLowerCase() !== sender.toLowerCase() ||
          row.nonce !== tx.nonce
        ) {
          continue
        }
        const okFee =
          fees.maxFeePerGas * 100n >= row.maxFeePerGas * 110n &&
          fees.maxPriorityFeePerGas * 100n >= row.maxPriorityFeePerGas * 110n
        if (!okFee) {
          return { error: { code: -32000, message: 'Replacement transaction underpriced' } }
        }
        row.status = 'replaced'
        removeEntry(h)
        break
      }
      const entry: PendingTxEntry = {
        hash: hashKey,
        raw: valid.raw,
        sender,
        nonce: tx.nonce,
        maxFeePerGas: fees.maxFeePerGas,
        maxPriorityFeePerGas: fees.maxPriorityFeePerGas,
        submittedAt: nowFn(),
        lastBroadcastAt: 0,
        broadcastCount: 0,
        status: 'pending',
      }
      noteNew(entry)
      const ids = opts.getEthPeerIds()
      if (ids.length > 0) broadcastOne(entry, ids)
      opts.onPending?.(valid.hash.startsWith('0x') ? valid.hash : `0x${valid.hash}`)
      return { result: valid.hash.startsWith('0x') ? valid.hash : `0x${valid.hash}` }
    },
    flushToPeers(peerIds, sendEth) {
      const fullSet = new Set(selectFullRecipients(peerIds, random))
      for (const hash of order) {
        const entry = byHash.get(hash)
        if (entry === undefined || entry.status !== 'pending') continue
        const hashBytes = hashFromHex(entry.hash)
        const txPayload = encodeTransactionsPayload(entry.raw)
        const announcePayload = encodeNewPooledTransactionHashes(entry.raw, hashBytes)
        for (const peerId of peerIds) {
          if (fullSet.has(peerId)) {
            sendEth(peerId, ETH_TX, txPayload)
          } else {
            sendEth(peerId, ETH_NEW_POOLED, announcePayload)
          }
        }
      }
    },
  }
}

/** Decode eth/68 announce for tests. */
export function decodeNewPooledPayload(payload: Uint8Array): unknown {
  return RLP.decode(payload)
}
