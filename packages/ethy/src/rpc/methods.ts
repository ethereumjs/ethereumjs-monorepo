import { Common } from '@ethereumjs/common'
import { RLP } from '@ethereumjs/rlp'
import { type FlatStateManager, StateMissUnavailableError } from '@ethereumjs/statemanager'
import { createTxFromBlockBodyData } from '@ethereumjs/tx'
import {
  KECCAK256_NULL,
  bytesToBigInt,
  bytesToHex,
  createAddressFromString,
  decodeWireReceipt,
  hexToBytes,
} from '@ethereumjs/util'

import { getEthyClientVersion } from '../clientMeta.ts'
import { ethyKeccak256 } from '../crypto/keccak.ts'
import { hardforkForHeaderRlp } from '../net/chainHardfork.ts'
import { isNodeAtChainHead, localVerifiedBlock, resolveChainHeadClock } from '../spine/chainHead.ts'

import { RPC_BLOCK_WINDOW, type StoredRpcBlock } from './blockWindowStore.ts'
import { custodyStatusPayload } from './custodyStatus.ts'
import { headBlockNumber } from './executionContext.ts'
import {
  decodeRpcHeader,
  formatPendingRpcTransaction,
  formatRpcBlock,
  formatRpcTransaction,
} from './formatBlock.ts'
import {
  type RpcLog,
  collectLogsFromBlock,
  formatRpcReceipt,
  logIndexBases,
} from './formatReceipt.ts'
import {
  MAX_PROOF_STORAGE_KEYS,
  accountProofFromWitnessGroup,
  buildClosedWorldProof,
  extractEip1186ProofFromNodes,
} from './proofRpc.ts'
import { data32Hex, dataHex, parseData32Hex, parseQuantityHex, quantityHex } from './quantities.ts'

import type { ChainConfig } from '@ethereumjs/common'
import type { CustodyStateResolver } from '../custody/custodyStateResolver.ts'
import type { SubtreeCustodyRegistry } from '../custody/subtreeCustodyRegistry.ts'
import type { ETHEconomyDataManager } from '../economy/economyDataManager.ts'
import type { EthySandbox } from '../evm/sandbox.ts'
import type { EthySpine } from '../spine/types.ts'
import type { RpcBlockWindowStore } from './blockWindowStore.ts'
import type { RpcFilterHub } from './filters.ts'
import type { JsonRpcError } from './types.ts'

export type RpcHandlerContext = {
  spine: EthySpine
  stateManager: FlatStateManager
  chain: ChainConfig
  hardfork: string | (() => string)
  demo: boolean
  blockWindow: RpcBlockWindowStore
  economy?: ETHEconomyDataManager
  sandbox: EthySandbox
  submitRawTransaction?: (hex: string) => Promise<{ result: string } | { error: JsonRpcError }>
  stateProof?: {
    registry: SubtreeCustodyRegistry
    resolver?: CustodyStateResolver
    fullCustody: boolean
  }
  getPendingTx?: (hash: string) => { raw: Uint8Array } | undefined
  pendingTransactionCount?: (sender: string, headNonce: bigint) => bigint
  filters?: RpcFilterHub
  readHistoricalBalJson?: (blockNumber: bigint) => Promise<unknown> | unknown
}

function liveHardfork(ctx: RpcHandlerContext): string {
  return typeof ctx.hardfork === 'function' ? ctx.hardfork() : ctx.hardfork
}

const ONE_GWEI = 1_000_000_000n

export function initRpcTelemetry(spine: EthySpine, enabled: boolean): void {
  if (spine.rpc !== undefined) return
  spine.rpc = {
    enabled,
    listening: false,
    host: '127.0.0.1',
    port: 0,
    url: '',
    totalRequests: 0,
    totalErrors: 0,
    methodStats: Object.create(null) as Record<
      string,
      { calls: number; errors: number; lastLatencyMs: number }
    >,
    recentCalls: [],
  }
}

function jsonSafeValue(value: unknown): unknown {
  if (typeof value === 'bigint') return value.toString()
  if (value instanceof Uint8Array) return bytesToHex(value)
  if (Array.isArray(value)) return value.map(jsonSafeValue)
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value)) {
      if (v !== undefined) out[k] = jsonSafeValue(v)
    }
    return out
  }
  return value
}

function err(code: number, message: string): JsonRpcError {
  return { code, message }
}

const STATE_MISS_MSG = 'State witness unavailable for open-world key; retry'

function stateMissRpc(e: unknown): { error: JsonRpcError } | undefined {
  if (e instanceof StateMissUnavailableError) {
    return { error: err(-32000, STATE_MISS_MSG) }
  }
  return undefined
}

function flatStateError(requested: bigint, head: bigint): JsonRpcError {
  return err(
    -32000,
    `Flat-state node only serves state at head (#${head.toString()}); historical state at #${requested.toString()} is not retained`,
  )
}

function resolveStateTag(
  tag: unknown,
  ctx: RpcHandlerContext,
): { blockNumber: bigint } | { error: JsonRpcError } {
  const head = headBlockNumber(ctx.spine)
  if (tag !== null && typeof tag === 'object') {
    const obj = tag as Record<string, unknown>
    if (typeof obj.blockNumber === 'string') {
      return resolveStateTag(obj.blockNumber, ctx)
    }
    if (typeof obj.blockHash === 'string') {
      const stored = ctx.blockWindow.getByHash(obj.blockHash)
      if (stored !== undefined) {
        if (stored.blockNumber !== head) return { error: flatStateError(stored.blockNumber, head) }
        return { blockNumber: head }
      }
      return { error: err(-32602, 'Unknown block hash') }
    }
  }
  if (tag === undefined || tag === 'latest' || tag === 'pending') {
    return { blockNumber: head }
  }
  if (tag === 'safe') {
    const cl = ctx.spine.clOptimisticBlockNumber
    return { blockNumber: cl !== undefined && cl === head ? cl : head }
  }
  if (tag === 'finalized') {
    const fin = ctx.spine.clFinalizedBlockNumber
    return { blockNumber: fin !== undefined && fin === head ? fin : head }
  }
  if (typeof tag === 'string' && tag.startsWith('0x')) {
    const n = parseQuantityHex(tag)
    if (n === undefined) return { error: err(-32602, 'Invalid block tag') }
    if (n !== head) return { error: flatStateError(n, head) }
    return { blockNumber: n }
  }
  return { error: err(-32602, 'Invalid block tag') }
}

function resolveWindowTag(
  tag: unknown,
  ctx: RpcHandlerContext,
): { blockNumber: bigint } | { hash: string } | { missing: true } | { error: JsonRpcError } {
  if (tag !== null && typeof tag === 'object') {
    const obj = tag as Record<string, unknown>
    if (typeof obj.blockNumber === 'string') {
      return resolveWindowTag(obj.blockNumber, ctx)
    }
    if (typeof obj.blockHash === 'string') {
      return resolveWindowTag(obj.blockHash, ctx)
    }
  }
  if (tag === 'earliest') {
    const e = ctx.blockWindow.earliest()
    return e !== undefined ? { blockNumber: e } : { missing: true }
  }
  if (tag === 'latest' || tag === 'pending') {
    const latest = ctx.blockWindow.latest() ?? headBlockNumber(ctx.spine)
    return { blockNumber: latest }
  }
  if (tag === 'safe') {
    const n = ctx.spine.clOptimisticBlockNumber
    if (n !== undefined && ctx.blockWindow.getByNumber(n) !== undefined) return { blockNumber: n }
    const latest = ctx.blockWindow.latest()
    return latest !== undefined ? { blockNumber: latest } : { missing: true }
  }
  if (tag === 'finalized') {
    const n = ctx.spine.clFinalizedBlockNumber
    if (n !== undefined && ctx.blockWindow.getByNumber(n) !== undefined) return { blockNumber: n }
    const latest = ctx.blockWindow.latest()
    return latest !== undefined ? { blockNumber: latest } : { missing: true }
  }
  if (typeof tag === 'string' && tag.startsWith('0x')) {
    if (tag.length === 66) {
      return ctx.blockWindow.getByHash(tag.slice(2)) !== undefined
        ? { hash: tag.slice(2).toLowerCase() }
        : { missing: true }
    }
    const n = parseQuantityHex(tag)
    if (n === undefined) return { error: err(-32602, 'Invalid block quantity') }
    return ctx.blockWindow.getByNumber(n) !== undefined ? { blockNumber: n } : { missing: true }
  }
  return { error: err(-32602, 'Invalid block tag') }
}

function parseExplicitBlockQuantity(tag: unknown): bigint | undefined {
  if (typeof tag !== 'string' || !tag.startsWith('0x')) return undefined
  if (tag.length === 66) return undefined
  return parseQuantityHex(tag)
}

function proofUnavailableMessage(ctx: RpcHandlerContext): string {
  const anchor =
    ctx.spine.latestProofAnchorBlock ?? ctx.stateProof?.registry.latestVerifiedAnchor()?.anchorBlock
  if (anchor !== undefined) {
    return `No trie proof at requested height; latestProofAnchorBlock=${anchor}`
  }
  return 'Trie proofs are still warming up'
}

function storedFromTag(
  resolved: ReturnType<typeof resolveWindowTag>,
  ctx: RpcHandlerContext,
): ReturnType<RpcBlockWindowStore['getByNumber']> {
  if ('blockNumber' in resolved) return ctx.blockWindow.getByNumber(resolved.blockNumber)
  if ('hash' in resolved) return ctx.blockWindow.getByHash(resolved.hash)
  return undefined
}

function medianTipWei(ctx: RpcHandlerContext): bigint {
  const latestN = ctx.blockWindow.latest()
  if (latestN === undefined) return ONE_GWEI
  const stored = ctx.blockWindow.getByNumber(latestN)
  if (stored?.bodyRlp === undefined) return ONE_GWEI
  const blockHf = hardforkForHeaderRlp(stored.headerRlp, ctx.chain, liveHardfork(ctx))
  const common = new Common({ chain: ctx.chain, hardfork: blockHf })
  const tips: bigint[] = []
  try {
    const body = RLP.decode(stored.bodyRlp) as unknown
    if (Array.isArray(body) && Array.isArray(body[0])) {
      for (const raw of body[0]) {
        const tx = createTxFromBlockBodyData(raw as Uint8Array | Uint8Array[], { common })
        if ('maxPriorityFeePerGas' in tx && tx.maxPriorityFeePerGas !== undefined) {
          tips.push(tx.maxPriorityFeePerGas)
        } else if ('gasPrice' in tx && tx.gasPrice !== undefined && stored.headerRlp) {
          const header = decodeRpcHeader(stored.headerRlp, ctx.chain, blockHf, stored.blockNumber)
          const base = header.baseFeePerGas ?? 0n
          if (tx.gasPrice > base) tips.push(tx.gasPrice - base)
        }
      }
    }
  } catch {
    return ONE_GWEI
  }
  if (tips.length === 0) return ONE_GWEI
  tips.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  return tips[Math.floor(tips.length / 2)]!
}

function parseRewardPercentiles(raw: unknown): number[] | { error: JsonRpcError } {
  if (raw === undefined || (Array.isArray(raw) && raw.length === 0)) return []
  if (!Array.isArray(raw)) return { error: err(-32602, 'Invalid reward percentiles') }
  if (raw.length > 100) return { error: err(-32602, 'Invalid reward percentiles') }
  const out: number[] = []
  for (const p of raw) {
    if (typeof p !== 'number' || !Number.isFinite(p) || p < 0 || p > 100) {
      return { error: err(-32602, 'Invalid reward percentiles') }
    }
    if (out.length > 0 && p < out[out.length - 1]!) {
      return { error: err(-32602, 'Invalid reward percentiles') }
    }
    out.push(p)
  }
  return out
}

function effectiveTipWei(
  tx: ReturnType<typeof createTxFromBlockBodyData>,
  baseFee: bigint,
): bigint {
  if ('maxFeePerGas' in tx && tx.maxFeePerGas !== undefined) {
    const maxPrio = 'maxPriorityFeePerGas' in tx ? (tx.maxPriorityFeePerGas ?? 0n) : 0n
    const cap = tx.maxFeePerGas - baseFee
    return maxPrio < cap ? maxPrio : cap > 0n ? cap : 0n
  }
  if ('gasPrice' in tx && tx.gasPrice !== undefined) {
    return tx.gasPrice > baseFee ? tx.gasPrice - baseFee : 0n
  }
  return 0n
}

function feeHistoryBlockRewards(
  stored: StoredRpcBlock,
  ctx: RpcHandlerContext,
  percentiles: number[],
  baseFee: bigint,
): string[] {
  const zeros = percentiles.map(() => '0x0')
  if (stored.receiptsEth69Rlp === undefined || stored.rawTxs.length === 0) return zeros
  const blockHf = hardforkForHeaderRlp(stored.headerRlp, ctx.chain, liveHardfork(ctx))
  const common = new Common({ chain: ctx.chain, hardfork: blockHf })
  const decodedReceipts = RLP.decode(stored.receiptsEth69Rlp) as unknown
  if (!Array.isArray(decodedReceipts)) return zeros
  const rows: { tip: bigint; gas: bigint }[] = []
  let totalGas = 0n
  for (let i = 0; i < stored.rawTxs.length; i++) {
    const rawTx = stored.rawTxs[i]
    if (rawTx === undefined) continue
    const rec = decodedReceipts[i]
    const wire = decodeWireReceipt(rec)
    if (wire === undefined) continue
    const cumulative = bytesToBigInt(wire.cumulativeGasUsed)
    let prev = 0n
    if (i > 0) {
      const prevWire = decodeWireReceipt(decodedReceipts[i - 1])
      if (prevWire !== undefined) prev = bytesToBigInt(prevWire.cumulativeGasUsed)
    }
    const gas = cumulative > prev ? cumulative - prev : cumulative
    if (gas === 0n) continue
    const tx = createTxFromBlockBodyData(rawTx, { common })
    const tip = effectiveTipWei(tx, baseFee)
    rows.push({ tip, gas })
    totalGas += gas
  }
  if (totalGas === 0n) return zeros
  rows.sort((a, b) => (a.tip < b.tip ? -1 : a.tip > b.tip ? 1 : 0))
  const out: string[] = []
  let cumulative = 0n
  let rowIdx = 0
  for (const p of percentiles) {
    const target = (totalGas * BigInt(Math.round(p * 1_000_000))) / 100_000_000n
    while (rowIdx < rows.length && cumulative + rows[rowIdx]!.gas < target) {
      cumulative += rows[rowIdx]!.gas
      rowIdx += 1
    }
    const pick = rows[Math.min(rowIdx, rows.length - 1)]!
    out.push(quantityHex(pick.tip))
  }
  return out
}

function topicRuleMatches(rule: unknown, logTopic: string | undefined): boolean {
  if (rule === null) return true
  const norm = (s: string) => s.toLowerCase()
  if (typeof rule === 'string') {
    return logTopic !== undefined && norm(logTopic) === norm(rule)
  }
  if (Array.isArray(rule)) {
    return rule.some(
      (t) => typeof t === 'string' && logTopic !== undefined && norm(t) === norm(logTopic),
    )
  }
  return false
}

function latestBaseFee(ctx: RpcHandlerContext): bigint {
  const latestN = ctx.blockWindow.latest()
  if (latestN === undefined) return 0n
  const stored = ctx.blockWindow.getByNumber(latestN)
  if (stored === undefined) return 0n
  try {
    const header = decodeRpcHeader(
      stored.headerRlp,
      ctx.chain,
      liveHardfork(ctx),
      stored.blockNumber,
    )
    return header.baseFeePerGas ?? 0n
  } catch {
    return 0n
  }
}

export async function dispatchRpcMethod(
  ctx: RpcHandlerContext,
  method: string,
  params: unknown[],
): Promise<{ result?: unknown; error?: JsonRpcError }> {
  switch (method) {
    case 'web3_clientVersion': {
      const ver = getEthyClientVersion()
      const platform = `${process.platform}-${process.arch}`
      return { result: `ethy/v${ver}/${platform}/node-${process.version}` }
    }
    case 'web3_sha3': {
      const data = params[0]
      if (typeof data !== 'string' || !data.startsWith('0x')) {
        return { error: err(-32602, 'Expected 0x-prefixed data hex string') }
      }
      try {
        const bytes = hexToBytes(data as `0x${string}`)
        return { result: dataHex(ethyKeccak256(bytes)) }
      } catch {
        return { error: err(-32602, 'Invalid hex data') }
      }
    }
    case 'net_version':
      return { result: ctx.spine.chainId.toString(10) }
    case 'net_listening':
      return { result: ctx.demo || ctx.spine.peers.size > 0 }
    case 'net_peerCount':
      return { result: quantityHex(BigInt(ctx.spine.peers.size)) }
    case 'eth_chainId':
      return { result: quantityHex(ctx.spine.chainId) }
    case 'eth_syncing': {
      if (ctx.demo || isNodeAtChainHead(ctx.spine)) return { result: false }
      const clock = resolveChainHeadClock(ctx.spine)
      const current = localVerifiedBlock(ctx.spine) ?? 0n
      const highest = clock?.chainHeadBlock ?? ctx.spine.bestPeerHead ?? current
      const starting = ctx.spine.pivotBlockNumber ?? 0n
      return {
        result: {
          startingBlock: quantityHex(starting),
          currentBlock: quantityHex(current),
          highestBlock: quantityHex(highest),
        },
      }
    }
    case 'eth_blockNumber':
      return { result: quantityHex(headBlockNumber(ctx.spine)) }
    case 'eth_getBalance': {
      const addrRaw = params[0]
      if (typeof addrRaw !== 'string') return { error: err(-32602, 'Invalid address') }
      const resolved = resolveStateTag(params[1], ctx)
      if ('error' in resolved) return { error: resolved.error }
      try {
        const addr = createAddressFromString(addrRaw)
        const acc = await ctx.stateManager.getAccount(addr)
        return { result: quantityHex(acc?.balance ?? 0n) }
      } catch (e) {
        const miss = stateMissRpc(e)
        if (miss !== undefined) return miss
        return { error: err(-32602, 'Invalid address') }
      }
    }
    case 'eth_getTransactionCount': {
      const addrRaw = params[0]
      if (typeof addrRaw !== 'string') return { error: err(-32602, 'Invalid address') }
      const blockTag = params[1]
      if (blockTag === 'pending' && ctx.pendingTransactionCount !== undefined) {
        try {
          const addr = createAddressFromString(addrRaw)
          const acc = await ctx.stateManager.getAccount(addr)
          const headNonce = acc?.nonce ?? 0n
          return {
            result: quantityHex(ctx.pendingTransactionCount(addr.toString(), headNonce)),
          }
        } catch (e) {
          const miss = stateMissRpc(e)
          if (miss !== undefined) return miss
          return { error: err(-32602, 'Invalid address') }
        }
      }
      const resolved = resolveStateTag(blockTag, ctx)
      if ('error' in resolved) return { error: resolved.error }
      try {
        const addr = createAddressFromString(addrRaw)
        const acc = await ctx.stateManager.getAccount(addr)
        return { result: quantityHex(acc?.nonce ?? 0n) }
      } catch (e) {
        const miss = stateMissRpc(e)
        if (miss !== undefined) return miss
        return { error: err(-32602, 'Invalid address') }
      }
    }
    case 'eth_getCode': {
      const addrRaw = params[0]
      if (typeof addrRaw !== 'string') return { error: err(-32602, 'Invalid address') }
      const resolved = resolveStateTag(params[1], ctx)
      if ('error' in resolved) return { error: resolved.error }
      try {
        const addr = createAddressFromString(addrRaw)
        const acc = await ctx.stateManager.getAccount(addr)
        if (acc === undefined || acc.codeHash.every((b, i) => b === KECCAK256_NULL[i])) {
          return { result: '0x' }
        }
        const code = await ctx.stateManager.getCode(addr)
        return { result: dataHex(code) }
      } catch (e) {
        const miss = stateMissRpc(e)
        if (miss !== undefined) return miss
        return { error: err(-32602, 'Invalid address') }
      }
    }
    case 'eth_getStorageAt': {
      const addrRaw = params[0]
      const slotRaw = params[1]
      if (typeof addrRaw !== 'string' || typeof slotRaw !== 'string') {
        return { error: err(-32602, 'Invalid params') }
      }
      const resolved = resolveStateTag(params[2], ctx)
      if ('error' in resolved) return { error: resolved.error }
      const slot = parseData32Hex(slotRaw)
      if (slot === undefined) return { error: err(-32602, 'Invalid slot') }
      try {
        const addr = createAddressFromString(addrRaw)
        const value = await ctx.stateManager.getStorage(addr, slot)
        return { result: data32Hex(value) }
      } catch (e) {
        const miss = stateMissRpc(e)
        if (miss !== undefined) return miss
        return { error: err(-32602, 'Invalid address or slot') }
      }
    }
    case 'eth_getBlockByNumber': {
      const tag = params[0]
      const full = params[1] === true
      const resolved = resolveWindowTag(tag, ctx)
      if ('error' in resolved) return { error: resolved.error }
      if ('missing' in resolved) return { result: null }
      const stored = storedFromTag(resolved, ctx)
      if (stored === undefined) return { result: null }
      return { result: formatRpcBlock(stored, ctx.chain, liveHardfork(ctx), full) }
    }
    case 'eth_getBlockByHash': {
      const hash = params[0]
      const full = params[1] === true
      if (typeof hash !== 'string') return { error: err(-32602, 'Invalid hash') }
      const stored = ctx.blockWindow.getByHash(hash.replace(/^0x/i, '').toLowerCase())
      if (stored === undefined) return { result: null }
      return { result: formatRpcBlock(stored, ctx.chain, liveHardfork(ctx), full) }
    }
    case 'eth_getBlockTransactionCountByNumber': {
      const resolved = resolveWindowTag(params[0], ctx)
      if ('error' in resolved) return { error: resolved.error }
      if ('missing' in resolved) return { result: null }
      const stored = storedFromTag(resolved, ctx)
      return { result: stored === undefined ? null : quantityHex(BigInt(stored.txHashes.length)) }
    }
    case 'eth_getBlockTransactionCountByHash': {
      if (typeof params[0] !== 'string') return { error: err(-32602, 'Invalid hash') }
      const stored = ctx.blockWindow.getByHash(params[0].replace(/^0x/i, '').toLowerCase())
      return { result: stored === undefined ? null : quantityHex(BigInt(stored.txHashes.length)) }
    }
    case 'eth_getTransactionByHash': {
      if (typeof params[0] !== 'string') return { error: err(-32602, 'Invalid hash') }
      const row = ctx.blockWindow.getTx(params[0])
      if (row !== undefined) {
        const blockHf = hardforkForHeaderRlp(row.block.headerRlp, ctx.chain, liveHardfork(ctx))
        const common = new Common({ chain: ctx.chain, hardfork: blockHf })
        const header = decodeRpcHeader(
          row.block.headerRlp,
          ctx.chain,
          blockHf,
          row.block.blockNumber,
        )
        const tx = createTxFromBlockBodyData(row.rawTx, { common })
        return {
          result: formatRpcTransaction(
            tx,
            dataHex(row.block.blockHash),
            row.block.blockNumber,
            row.txIndex,
            header.baseFeePerGas,
          ),
        }
      }
      const pending = ctx.getPendingTx?.(params[0].toLowerCase())
      if (pending !== undefined) {
        const common = new Common({ chain: ctx.chain, hardfork: liveHardfork(ctx) })
        const tx = createTxFromBlockBodyData(pending.raw, { common })
        const latestN = ctx.blockWindow.latest()
        let baseFee: bigint | undefined
        if (latestN !== undefined) {
          const stored = ctx.blockWindow.getByNumber(latestN)
          if (stored !== undefined) {
            const hf = hardforkForHeaderRlp(stored.headerRlp, ctx.chain, liveHardfork(ctx))
            baseFee = decodeRpcHeader(
              stored.headerRlp,
              ctx.chain,
              hf,
              stored.blockNumber,
            ).baseFeePerGas
          }
        }
        return { result: formatPendingRpcTransaction(tx, baseFee) }
      }
      return { result: null }
    }
    case 'eth_getTransactionByBlockNumberAndIndex':
    case 'eth_getTransactionByBlockHashAndIndex': {
      const index = parseQuantityHex(String(params[1] ?? '0x'))
      if (index === undefined) return { error: err(-32602, 'Invalid index') }
      let stored: ReturnType<RpcBlockWindowStore['getByNumber']>
      if (method === 'eth_getTransactionByBlockHashAndIndex') {
        if (typeof params[0] !== 'string') return { error: err(-32602, 'Invalid hash') }
        stored = ctx.blockWindow.getByHash(params[0])
      } else {
        const resolved = resolveWindowTag(params[0], ctx)
        if ('error' in resolved) return { error: resolved.error }
        if ('missing' in resolved) return { result: null }
        stored = storedFromTag(resolved, ctx)
      }
      if (stored === undefined || index >= BigInt(stored.rawTxs.length)) return { result: null }
      const rawTx = stored.rawTxs[Number(index)]
      if (rawTx === undefined) return { result: null }
      const blockHf = hardforkForHeaderRlp(stored.headerRlp, ctx.chain, liveHardfork(ctx))
      const common = new Common({ chain: ctx.chain, hardfork: blockHf })
      const header = decodeRpcHeader(stored.headerRlp, ctx.chain, blockHf, stored.blockNumber)
      const tx = createTxFromBlockBodyData(rawTx, { common })
      return {
        result: formatRpcTransaction(
          tx,
          dataHex(stored.blockHash),
          stored.blockNumber,
          Number(index),
          header.baseFeePerGas,
        ),
      }
    }
    case 'eth_getTransactionReceipt': {
      if (typeof params[0] !== 'string') return { error: err(-32602, 'Invalid hash') }
      const row = ctx.blockWindow.getTx(params[0])
      if (row === undefined) return { result: null }
      const decodedReceipts =
        row.block.receiptsEth69Rlp !== undefined
          ? (RLP.decode(row.block.receiptsEth69Rlp) as unknown)
          : undefined
      const bases = Array.isArray(decodedReceipts) ? logIndexBases(decodedReceipts) : []
      return {
        result: formatRpcReceipt(
          row.block,
          row.txIndex,
          row.rawTx,
          ctx.chain,
          liveHardfork(ctx),
          decodedReceipts,
          bases[row.txIndex] ?? 0,
        ),
      }
    }
    case 'eth_getBlockReceipts': {
      const resolved = resolveWindowTag(params[0], ctx)
      if ('error' in resolved) return { error: resolved.error }
      if ('missing' in resolved) return { result: null }
      const stored = storedFromTag(resolved, ctx)
      if (stored === undefined || stored.receiptsEth69Rlp === undefined) return { result: null }
      const decodedReceipts = RLP.decode(stored.receiptsEth69Rlp) as unknown
      const bases = Array.isArray(decodedReceipts) ? logIndexBases(decodedReceipts) : []
      const out = []
      for (let i = 0; i < stored.rawTxs.length; i++) {
        const raw = stored.rawTxs[i]
        if (raw === undefined) continue
        const rc = formatRpcReceipt(
          stored,
          i,
          raw,
          ctx.chain,
          liveHardfork(ctx),
          decodedReceipts,
          bases[i] ?? 0,
        )
        if (rc !== null) out.push(rc)
      }
      return { result: out }
    }
    case 'eth_gasPrice':
      return { result: quantityHex(latestBaseFee(ctx) + medianTipWei(ctx)) }
    case 'eth_maxPriorityFeePerGas':
      return { result: quantityHex(medianTipWei(ctx)) }
    case 'eth_blobBaseFee': {
      const latestN = ctx.blockWindow.latest()
      if (latestN === undefined) return { result: '0x0' }
      const stored = ctx.blockWindow.getByNumber(latestN)
      if (stored === undefined) return { result: '0x0' }
      try {
        const header = decodeRpcHeader(
          stored.headerRlp,
          ctx.chain,
          liveHardfork(ctx),
          stored.blockNumber,
        )
        if (header.excessBlobGas !== undefined) {
          try {
            return { result: quantityHex(header.getBlobGasPrice()) }
          } catch {
            return { result: quantityHex(header.excessBlobGas) }
          }
        }
        return { result: '0x0' }
      } catch {
        return { result: '0x0' }
      }
    }
    case 'eth_feeHistory': {
      const count = parseQuantityHex(String(params[0] ?? '0x'))
      if (count === undefined || count <= 0n || count > 1024n) {
        return { error: err(-32602, 'Invalid blockCount') }
      }
      const percentilesParsed = parseRewardPercentiles(params[2])
      if ('error' in percentilesParsed) return { error: percentilesParsed.error }
      const percentiles = percentilesParsed
      const resolved = resolveWindowTag(params[1] ?? 'latest', ctx)
      if ('error' in resolved) return { error: resolved.error }
      let newest: bigint
      if ('blockNumber' in resolved) newest = resolved.blockNumber
      else if ('hash' in resolved) {
        const b = ctx.blockWindow.getByHash(resolved.hash)
        if (b === undefined)
          return { result: { oldestBlock: '0x0', baseFeePerGas: [], gasUsedRatio: [] } }
        newest = b.blockNumber
      } else {
        return { result: { oldestBlock: '0x0', baseFeePerGas: [], gasUsedRatio: [] } }
      }
      const baseFeePerGas: string[] = []
      const gasUsedRatio: number[] = []
      const reward: string[][] | undefined = percentiles.length > 0 ? [] : undefined
      let blobRatio: number[] | undefined
      let blobBaseFees: string[] | undefined
      const oldest = newest >= count - 1n ? newest - (count - 1n) : 0n
      let firstIncludedBlock: bigint | undefined
      let includedNewest: StoredRpcBlock | undefined
      for (let n = oldest; n <= newest; n++) {
        const stored = ctx.blockWindow.getByNumber(n)
        if (stored === undefined) continue
        try {
          const header = decodeRpcHeader(
            stored.headerRlp,
            ctx.chain,
            liveHardfork(ctx),
            stored.blockNumber,
          )
          if (firstIncludedBlock === undefined) firstIncludedBlock = n
          const base = header.baseFeePerGas ?? 0n
          baseFeePerGas.push(quantityHex(base))
          const ratio = header.gasLimit > 0n ? Number(header.gasUsed) / Number(header.gasLimit) : 0
          gasUsedRatio.push(Number.isFinite(ratio) ? ratio : 0)
          if (reward !== undefined) {
            reward.push(feeHistoryBlockRewards(stored, ctx, percentiles, base))
          }
          if (header.excessBlobGas !== undefined) {
            blobRatio ??= []
            blobBaseFees ??= []
            const blobUsed = header.blobGasUsed !== undefined ? Number(header.blobGasUsed) : 0
            let maxBlobGas = 0n
            try {
              maxBlobGas = header.common.param('maxBlobGasPerBlock')
            } catch {
              maxBlobGas = 0n
            }
            const blobDenom = maxBlobGas > 0n ? Number(maxBlobGas) : 786_432
            blobRatio.push(blobUsed / blobDenom)
            try {
              blobBaseFees.push(quantityHex(header.getBlobGasPrice()))
            } catch {
              blobBaseFees.push('0x0')
            }
          }
          if (n === newest) includedNewest = stored
        } catch {
          // skip block
        }
      }
      if (includedNewest !== undefined) {
        try {
          const header = decodeRpcHeader(
            includedNewest.headerRlp,
            ctx.chain,
            liveHardfork(ctx),
            includedNewest.blockNumber,
          )
          try {
            baseFeePerGas.push(quantityHex(header.calcNextBaseFee()))
          } catch {
            baseFeePerGas.push('0x0')
          }
          if (blobBaseFees !== undefined && header.excessBlobGas !== undefined) {
            try {
              const childCommon = new Common({ chain: ctx.chain, hardfork: liveHardfork(ctx) })
              childCommon.setHardforkBy({
                blockNumber: header.number + 1n,
                timestamp: header.timestamp + 12n,
              })
              blobBaseFees.push(quantityHex(header.calcNextBlobGasPrice(childCommon)))
            } catch {
              blobBaseFees.push(blobBaseFees[blobBaseFees.length - 1] ?? '0x0')
            }
          }
        } catch {
          if (baseFeePerGas.length > gasUsedRatio.length) {
            // already appended
          } else if (gasUsedRatio.length > 0) {
            baseFeePerGas.push(baseFeePerGas[baseFeePerGas.length - 1] ?? '0x0')
          }
        }
      }
      return {
        result: {
          oldestBlock: quantityHex(firstIncludedBlock ?? oldest),
          baseFeePerGas,
          gasUsedRatio,
          ...(reward !== undefined ? { reward } : {}),
          ...(blobRatio !== undefined ? { blobGasUsedRatio: blobRatio } : {}),
          ...(blobBaseFees !== undefined ? { baseFeePerBlobGas: blobBaseFees } : {}),
        },
      }
    }
    case 'eth_getLogs': {
      const filter = params[0]
      if (filter === null || typeof filter !== 'object') {
        return { error: err(-32602, 'Invalid filter object') }
      }
      const f = filter as Record<string, unknown>
      const MAX_LOG_ADDRESSES = 64
      const MAX_TOPIC_RULES = 128
      const MAX_LOGS = 10_000
      if (Array.isArray(f.address) && f.address.length > MAX_LOG_ADDRESSES) {
        return {
          error: err(-32602, `Too many addresses (max ${MAX_LOG_ADDRESSES})`),
        }
      }
      if (Array.isArray(f.topics)) {
        if (f.topics.length > 4) {
          return {
            error: err(-32602, 'Too many topic positions (max 4)'),
          }
        }
        for (const rule of f.topics) {
          if (Array.isArray(rule) && rule.length > MAX_TOPIC_RULES) {
            return {
              error: err(-32602, `Too many topic rules (max ${MAX_TOPIC_RULES})`),
            }
          }
        }
      }
      let fromN: bigint
      let toN: bigint
      if (typeof f.blockHash === 'string') {
        const stored = ctx.blockWindow.getByHash(f.blockHash.replace(/^0x/i, '').toLowerCase())
        if (stored === undefined) return { result: [] }
        fromN = stored.blockNumber
        toN = stored.blockNumber
      } else {
        const earliest = ctx.blockWindow.earliest()
        const latest = ctx.blockWindow.latest()
        const fromExplicit = parseExplicitBlockQuantity(f.fromBlock ?? 'latest')
        const toExplicit = parseExplicitBlockQuantity(f.toBlock ?? 'latest')
        if (fromExplicit !== undefined && earliest !== undefined && fromExplicit < earliest) {
          const hi = latest ?? earliest
          return {
            error: err(
              -32005,
              `Log query range begins before the ${RPC_BLOCK_WINDOW}-block rolling window (#${earliest.toString()}..#${hi.toString()})`,
            ),
          }
        }
        if (fromExplicit !== undefined && latest !== undefined && fromExplicit > latest) {
          return { result: [] }
        }
        let toTag = f.toBlock ?? 'latest'
        if (
          toExplicit !== undefined &&
          latest !== undefined &&
          toExplicit > latest &&
          (fromExplicit === undefined || fromExplicit <= latest)
        ) {
          toTag = quantityHex(latest)
        }
        const fromResolved = resolveWindowTag(f.fromBlock ?? 'latest', ctx)
        const toResolved = resolveWindowTag(toTag, ctx)
        if ('error' in fromResolved) return { error: fromResolved.error }
        if ('error' in toResolved) return { error: toResolved.error }
        if ('missing' in fromResolved || 'missing' in toResolved) return { result: [] }
        fromN =
          'blockNumber' in fromResolved
            ? fromResolved.blockNumber
            : (ctx.blockWindow.getByHash(fromResolved.hash)?.blockNumber ?? 0n)
        toN =
          'blockNumber' in toResolved
            ? toResolved.blockNumber
            : (ctx.blockWindow.getByHash(toResolved.hash)?.blockNumber ?? fromN)
      }
      if (fromN > toN) return { result: [] }
      const wantAddr =
        typeof f.address === 'string'
          ? f.address.toLowerCase()
          : Array.isArray(f.address)
            ? f.address.map((a) => String(a).toLowerCase())
            : undefined
      const topics = Array.isArray(f.topics) ? f.topics : undefined
      const out: RpcLog[] = []
      for (let n = fromN; n <= toN; n++) {
        const stored = ctx.blockWindow.getByNumber(n)
        if (stored === undefined) continue
        for (const log of collectLogsFromBlock(stored, ctx.chain, liveHardfork(ctx))) {
          if (wantAddr !== undefined) {
            if (Array.isArray(wantAddr)) {
              if (!wantAddr.includes(log.address.toLowerCase())) continue
            } else if (log.address.toLowerCase() !== wantAddr) continue
          }
          if (topics !== undefined && topics.length > 0) {
            let ok = true
            for (let i = 0; i < topics.length; i++) {
              if (!topicRuleMatches(topics[i], log.topics[i])) {
                ok = false
                break
              }
            }
            if (!ok) continue
          }
          out.push(log)
          if (out.length > MAX_LOGS) {
            return {
              error: err(-32005, `Log result exceeds maximum of ${MAX_LOGS} entries`),
            }
          }
        }
      }
      return { result: out }
    }
    case 'eth_getBlockAccessListByNumber': {
      const resolved = resolveWindowTag(params[0], ctx)
      if ('error' in resolved) return { error: resolved.error }
      if ('missing' in resolved) return { result: null }
      const stored = storedFromTag(resolved, ctx)
      if (stored?.balJson !== undefined) return { result: stored.balJson }
      const blockNum =
        stored?.blockNumber ?? ('blockNumber' in resolved ? resolved.blockNumber : undefined)
      if (blockNum !== undefined && ctx.readHistoricalBalJson !== undefined) {
        const hist = await ctx.readHistoricalBalJson(blockNum)
        if (hist !== undefined && hist !== null) return { result: hist }
      }
      if ('blockNumber' in resolved) {
        const entry = ctx.spine.balWindow.find((b) => b.blockNumber === resolved.blockNumber)
        return { result: entry?.balJson ?? null }
      }
      return { result: null }
    }
    case 'eth_getBlockAccessListByHash': {
      if (typeof params[0] !== 'string') return { error: err(-32602, 'Invalid hash') }
      const stored = ctx.blockWindow.getByHash(params[0].replace(/^0x/i, '').toLowerCase())
      if (stored?.balJson !== undefined) return { result: stored.balJson }
      if (stored !== undefined && ctx.readHistoricalBalJson !== undefined) {
        const hist = await ctx.readHistoricalBalJson(stored.blockNumber)
        if (hist !== undefined && hist !== null) return { result: hist }
      }
      return { result: null }
    }
    case 'eth_subscribe':
    case 'eth_unsubscribe':
      return {
        error: err(-32601, 'Subscription method is only available over WebSocket'),
      }
    case 'eth_newBlockFilter': {
      if (ctx.filters === undefined) {
        return { error: err(-32000, 'Filters unavailable') }
      }
      const out = ctx.filters.newBlockFilter()
      if ('error' in out) return { error: out.error }
      return { result: out.id }
    }
    case 'eth_newPendingTransactionFilter': {
      if (ctx.filters === undefined) {
        return { error: err(-32000, 'Filters unavailable') }
      }
      const out = ctx.filters.newPendingTransactionFilter()
      if ('error' in out) return { error: out.error }
      return { result: out.id }
    }
    case 'eth_newFilter': {
      if (ctx.filters === undefined) {
        return { error: err(-32000, 'Filters unavailable') }
      }
      const out = ctx.filters.newLogFilter(params[0] ?? {})
      if ('error' in out) return { error: out.error }
      return { result: out.id }
    }
    case 'eth_getFilterChanges': {
      if (ctx.filters === undefined) {
        return { error: err(-32000, 'Filters unavailable') }
      }
      const id = params[0]
      if (typeof id !== 'string') return { error: err(-32602, 'Invalid filter id') }
      const out = ctx.filters.getChanges(id, Date.now())
      if ('error' in out) return { error: out.error }
      return { result: out.result }
    }
    case 'eth_getFilterLogs': {
      if (ctx.filters === undefined) {
        return { error: err(-32000, 'Filters unavailable') }
      }
      const id = params[0]
      if (typeof id !== 'string') return { error: err(-32602, 'Invalid filter id') }
      const out = ctx.filters.getLogs(id)
      if ('error' in out) return { error: out.error }
      return { result: out.result }
    }
    case 'eth_uninstallFilter': {
      if (ctx.filters === undefined) {
        return { error: err(-32000, 'Filters unavailable') }
      }
      const id = params[0]
      if (typeof id !== 'string') return { error: err(-32602, 'Invalid filter id') }
      return { result: ctx.filters.uninstall(id) }
    }
    case 'ethy_status': {
      const head = localVerifiedBlock(ctx.spine)
      const clock = resolveChainHeadClock(ctx.spine)
      return {
        result: {
          network: ctx.spine.network,
          chainId: ctx.spine.chainId.toString(),
          phase: ctx.spine.phase,
          syncTransport: ctx.spine.syncTransport,
          headBlock: head?.toString(),
          chainHeadBlock: clock?.chainHeadBlock.toString(),
          clStatus: ctx.spine.clStatus,
          clPrivacy: ctx.spine.clPrivacy,
          clParticipationPct: ctx.spine.clParticipationPct,
          totalAccountsSynced: ctx.spine.totalAccountsSynced,
          codesSynced: ctx.spine.codesSynced,
          storageSlotsSynced: ctx.spine.storageSlotsSynced,
          peersCount: ctx.spine.peers.size,
          localEnode: ctx.spine.discovery?.localEnode,
          rpcUrl: ctx.spine.rpc?.url,
          swarm: ctx.spine.swarm
            ? {
                generationAgeBlocks: ctx.spine.swarm.generationAgeBlocks?.toString(),
                balTailEarliest: ctx.spine.swarm.balTailEarliest?.toString(),
                balTailLatest: ctx.spine.swarm.balTailLatest?.toString(),
                balTailContiguous: ctx.spine.swarm.balTailContiguous,
                shadowRefresh: ctx.spine.swarm.shadowRefresh,
              }
            : undefined,
          machine: ctx.spine.machine
            ? {
                mode: ctx.spine.machine.mode,
                planes: ctx.spine.machine.planes,
                serving: { ethy: ctx.spine.machine.servingEthy },
                nextEventSummary: ctx.spine.machine.nextEventSummary,
              }
            : undefined,
          custody: custodyStatusPayload(ctx.spine),
        },
      }
    }
    case 'ethy_custodyStatus':
      return { result: custodyStatusPayload(ctx.spine) }
    case 'ethy_economy':
      return { result: jsonSafeValue(ctx.spine.economy ?? {}) }
    case 'eth_call': {
      const tx = params[0]
      const tag = params[1]
      const stateOverride = params[2]
      const resolved = resolveStateTag(tag, ctx)
      if ('error' in resolved) return { error: resolved.error }
      void resolved
      return ctx.sandbox.runEthCall(tx, stateOverride)
    }
    case 'eth_estimateGas': {
      const tx = params[0]
      const tag = params[1]
      const stateOverride = params[2]
      const resolved = resolveStateTag(tag, ctx)
      if ('error' in resolved) return { error: resolved.error }
      void resolved
      return ctx.sandbox.runEstimateGas(tx, stateOverride)
    }
    case 'eth_createAccessList': {
      const tx = params[0]
      const tag = params[1]
      const stateOverride = params[2]
      const resolved = resolveStateTag(tag, ctx)
      if ('error' in resolved) return { error: resolved.error }
      void resolved
      return ctx.sandbox.runCreateAccessList(tx, stateOverride)
    }
    case 'eth_sendRawTransaction': {
      const raw = params[0]
      if (typeof raw !== 'string') {
        return { error: err(-32602, 'Expected signed transaction hex string') }
      }
      if (ctx.submitRawTransaction === undefined) {
        return { error: err(-32000, 'Transaction pool unavailable') }
      }
      const out = await ctx.submitRawTransaction(raw)
      if ('error' in out) return out
      return { result: out.result }
    }
    case 'eth_getProof': {
      if (ctx.stateProof === undefined) {
        return { error: err(-32000, proofUnavailableMessage(ctx)) }
      }
      const addrRaw = params[0]
      const keysRaw = params[1]
      const blockTag = params[2] ?? 'latest'
      if (typeof addrRaw !== 'string') return { error: err(-32602, 'Invalid address') }
      if (!Array.isArray(keysRaw)) return { error: err(-32602, 'Invalid storage keys') }
      if (keysRaw.length > MAX_PROOF_STORAGE_KEYS) {
        return { error: err(-32602, 'Too many storage keys') }
      }
      const storageKeys: Array<{ rawKey: Uint8Array; slotHash: Uint8Array }> = []
      const slotHashes: Uint8Array[] = []
      for (const k of keysRaw) {
        if (typeof k !== 'string') return { error: err(-32602, 'Invalid storage key') }
        const parsed = parseData32Hex(k)
        if (parsed === undefined) return { error: err(-32602, 'Invalid storage key') }
        const slotHash = ethyKeccak256(parsed)
        storageKeys.push({ rawKey: parsed, slotHash })
        slotHashes.push(slotHash)
      }
      let addr: ReturnType<typeof createAddressFromString>
      try {
        addr = createAddressFromString(addrRaw)
      } catch {
        return { error: err(-32602, 'Invalid address') }
      }
      const resolved = resolveWindowTag(blockTag, ctx)
      if ('error' in resolved) return { error: resolved.error }
      let targetBlock: bigint | undefined
      if ('blockNumber' in resolved) targetBlock = resolved.blockNumber
      else if ('hash' in resolved) {
        targetBlock = ctx.blockWindow.getByHash(resolved.hash)?.blockNumber
      }
      if (targetBlock === undefined && !('missing' in resolved)) {
        return { error: err(-32000, proofUnavailableMessage(ctx)) }
      }
      if (targetBlock === undefined) {
        const head = headBlockNumber(ctx.spine)
        if (
          typeof blockTag === 'string' &&
          (blockTag === 'latest' ||
            blockTag === 'pending' ||
            blockTag === 'safe' ||
            blockTag === 'finalized')
        ) {
          targetBlock = head
        } else {
          return { error: err(-32000, proofUnavailableMessage(ctx)) }
        }
      }
      const stored = ctx.blockWindow.getByNumber(targetBlock)
      let stateRoot: Uint8Array | undefined
      if (stored !== undefined) {
        const hf = hardforkForHeaderRlp(stored.headerRlp, ctx.chain, liveHardfork(ctx))
        stateRoot = decodeRpcHeader(stored.headerRlp, ctx.chain, hf, stored.blockNumber).stateRoot
      } else if (targetBlock === headBlockNumber(ctx.spine)) {
        const sr = ctx.spine.headStateRoot
        if (sr instanceof Uint8Array) stateRoot = sr
      }
      if (stateRoot === undefined) {
        return { error: err(-32000, proofUnavailableMessage(ctx)) }
      }
      const proofRoot = ctx.stateProof.registry.proofRootAt(targetBlock, stateRoot)
      if (proofRoot === undefined) {
        return { error: err(-32000, proofUnavailableMessage(ctx)) }
      }
      const anchor = ctx.stateProof.registry.verifiedAnchor(targetBlock)
      const accountHash = ethyKeccak256(addr.bytes)
      const addressHex = addr.toString()
      if (
        anchor !== undefined &&
        (ctx.stateProof.registry.trieBucketsBitmask() & (1 << (accountHash[0]! >> 4))) !== 0
      ) {
        const built = await buildClosedWorldProof({
          registry: ctx.stateProof.registry,
          anchor,
          anchorId: proofRoot.anchorId,
          accountHash,
          storageKeys,
          addressHex,
        })
        if ('error' in built) return { error: err(-32000, built.error) }
        return { result: built }
      }
      const resolver = ctx.stateProof.resolver
      if (resolver === undefined) {
        return { error: err(-32000, proofUnavailableMessage(ctx)) }
      }
      const witness = await resolver.fetchWitnessAtAnchor(targetBlock, stateRoot, [
        { accountHash, slotHashes },
      ])
      if (witness === undefined) {
        return { error: err(-32000, proofUnavailableMessage(ctx)) }
      }
      const extracted = await extractEip1186ProofFromNodes(
        stateRoot,
        accountHash,
        slotHashes,
        witness.proofNodes,
        ethyKeccak256,
      )
      const json = accountProofFromWitnessGroup(
        witness,
        stateRoot,
        accountHash,
        storageKeys,
        addressHex,
        extracted,
      )
      if ('error' in json) return { error: err(-32000, json.error) }
      return { result: json }
    }
    default:
      return { error: err(-32601, `Method not found: ${method}`) }
  }
}
