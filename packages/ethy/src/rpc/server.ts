import * as http from 'node:http'

import { createEthySandbox } from '../evm/sandbox.ts'
import { localVerifiedBlock } from '../spine/chainHead.ts'

import { RpcBlockWindowStore } from './blockWindowStore.ts'
import { createRpcFilterHub } from './filters.ts'
import { collectLogsFromBlock } from './formatReceipt.ts'
import { type LogFilterSpec, logMatchesFilter } from './logFilter.ts'
import { type RpcHandlerContext, dispatchRpcMethod, initRpcTelemetry } from './methods.ts'
import { type OpsHttpOpts, tryHandleOpsRequest } from './opsEndpoints.ts'
import { dataHex } from './quantities.ts'
import {
  type RpcSecurityConfig,
  applyRpcRequestPreflight,
  describeRpcSecurityPosture,
  rpcCorsResponseHeaders,
} from './security.ts'
import { createRpcSubscriptionHub } from './subscriptions.ts'
import { attachWebSocketRpc } from './wsServer.ts'

import type { ChainConfig } from '@ethereumjs/common'
import type { FlatStateManager } from '@ethereumjs/statemanager'
import type { ETHEconomyDataManager } from '../economy/economyDataManager.ts'
import type { EthySpine } from '../spine/types.ts'
import type { EthyTxPool } from '../txpool/pool.ts'
import type { JsonRpcResponse, RpcBundleNote } from './types.ts'

const BODY_MAX_BYTES = 1_048_576
const BATCH_MAX = 64
export const RPC_PORT_DEFAULT = 8545
export const RPC_PORT_MAX = 8555

export type JsonRpcHandle = {
  stop: () => Promise<void>
  noteBundle: (input: RpcBundleNote) => void
  noteReorg: (keepThrough: bigint) => void
  blockWindow: RpcBlockWindowStore
  setStateProof: (proof: RpcHandlerContext['stateProof']) => void
  wireTxPool: (pool: EthyTxPool | undefined) => void
}

export type StartJsonRpcOpts = {
  spine: EthySpine
  stateManager: FlatStateManager
  chain: ChainConfig
  hardfork: string | (() => string)
  demo: boolean
  host?: string
  port?: number
  portExplicit?: boolean
  rpcSecurity?: RpcSecurityConfig
  economy?: ETHEconomyDataManager
  blockWindow?: RpcBlockWindowStore
  submitRawTransaction?: RpcHandlerContext['submitRawTransaction']
  wsEnabled?: boolean
  stateProof?: RpcHandlerContext['stateProof']
  getPendingTx?: RpcHandlerContext['getPendingTx']
  pendingTransactionCount?: RpcHandlerContext['pendingTransactionCount']
  onBlockIncluded?: (
    blockNumber: bigint,
    blockHash: string,
    minedTxHashes: readonly string[],
  ) => void
  onPendingTxAccepted?: (hash: string) => void
  pendingTxCount?: () => number
  readHistoricalBalJson?: RpcHandlerContext['readHistoricalBalJson']
  metrics?: boolean
  opsHttp?: OpsHttpOpts
}

function telemetryMethodKey(method: string, unknownMethod: boolean): string {
  if (
    unknownMethod ||
    method === '__proto__' ||
    method === 'constructor' ||
    method === 'prototype'
  ) {
    return '<unknown>'
  }
  return method
}

function recordCall(
  spine: EthySpine,
  method: string,
  status: 'ok' | 'err',
  durationMs: number,
  unknownMethod = false,
): void {
  const rpc = spine.rpc
  if (rpc === undefined) return
  rpc.totalRequests += 1
  if (status === 'err') rpc.totalErrors += 1
  rpc.lastMethod = method
  rpc.lastRequestAt = Date.now()
  const statKey = telemetryMethodKey(method, unknownMethod)
  const row = rpc.methodStats[statKey] ?? { calls: 0, errors: 0, lastLatencyMs: 0 }
  row.calls += 1
  if (status === 'err') row.errors += 1
  row.lastLatencyMs = durationMs
  rpc.methodStats[statKey] = row
  rpc.recentCalls.unshift({ timestamp: Date.now(), method, status, durationMs })
  if (rpc.recentCalls.length > 32) rpc.recentCalls.length = 32
}

function liveHardfork(hf: string | (() => string)): string {
  return typeof hf === 'function' ? hf() : hf
}

async function handleOne(ctx: RpcHandlerContext, rawBody: unknown): Promise<JsonRpcResponse> {
  if (rawBody === null || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
    return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } }
  }
  const body = rawBody as { jsonrpc?: string; method?: string; params?: unknown; id?: unknown }
  const id = body.id === undefined ? null : (body.id as string | number | null)
  if (body.jsonrpc !== '2.0' || typeof body.method !== 'string') {
    return { jsonrpc: '2.0', id, error: { code: -32600, message: 'Invalid Request' } }
  }
  const params = Array.isArray(body.params) ? body.params : []
  const started = performance.now()
  const out = await dispatchRpcMethod(ctx, body.method, params)
  const durationMs = Math.round(performance.now() - started)
  const unknownMethod = out.error?.code === -32601
  recordCall(
    ctx.spine,
    body.method,
    out.error !== undefined ? 'err' : 'ok',
    durationMs,
    unknownMethod,
  )
  if (out.error !== undefined) {
    return { jsonrpc: '2.0', id, error: out.error }
  }
  return { jsonrpc: '2.0', id, result: out.result }
}

function listenOnPort(server: http.Server, host: string, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, host, () => {
      server.removeAllListeners('error')
      const addr = server.address()
      if (addr !== null && typeof addr === 'object') {
        resolve(addr.port)
      } else {
        resolve(port)
      }
    })
  })
}

export async function startJsonRpcServer(
  opts: StartJsonRpcOpts,
): Promise<JsonRpcHandle | undefined> {
  initRpcTelemetry(opts.spine, opts.spine.rpc?.enabled ?? true)
  const rpc = opts.spine.rpc!
  rpc.enabled = true
  const host = opts.host ?? '127.0.0.1'
  const requestedPort = opts.port ?? RPC_PORT_DEFAULT
  const portExplicit = opts.portExplicit === true
  const blockWindow = opts.blockWindow ?? new RpcBlockWindowStore(opts.chain, opts.hardfork)
  const wsEnabled = opts.wsEnabled !== false
  const sandbox = createEthySandbox({
    spine: opts.spine,
    stateManager: opts.stateManager,
    chain: opts.chain,
    hardfork: opts.hardfork,
    blockWindow,
  })

  const collectWindowLogs = (spec: LogFilterSpec) => {
    const hf = liveHardfork(opts.hardfork)
    const earliest = blockWindow.earliest()
    const latest = blockWindow.latest()
    if (earliest === undefined || latest === undefined) return []
    const out = []
    for (let n = earliest; n <= latest; n++) {
      const stored = blockWindow.getByNumber(n)
      if (stored === undefined) continue
      for (const log of collectLogsFromBlock(stored, opts.chain, hf)) {
        if (logMatchesFilter(log, spec)) out.push(log)
      }
    }
    return out
  }

  const filterHub = createRpcFilterHub({
    chain: opts.chain,
    hardfork: opts.hardfork,
    collectWindowLogs,
  })

  const wsSendRef: { send?: (clientId: string, obj: unknown) => void } = {}
  const subscriptionHub = createRpcSubscriptionHub({
    chain: opts.chain,
    hardfork: opts.hardfork,
    notify: (clientId, subscriptionId, result) => {
      wsSendRef.send?.(clientId, {
        jsonrpc: '2.0',
        method: 'eth_subscription',
        params: { subscription: subscriptionId, result },
      })
    },
    localVerifiedBlockFn: () => localVerifiedBlock(opts.spine),
    bestPeerHeadFn: () => opts.spine.bestPeerHead,
    pivotBlockFn: () => opts.spine.pivotBlockNumber,
  })

  let stateProof = opts.stateProof
  let onBlockIncludedCb = opts.onBlockIncluded
  let pendingTxCountFn = opts.pendingTxCount

  const ctx: RpcHandlerContext = {
    spine: opts.spine,
    stateManager: opts.stateManager,
    chain: opts.chain,
    hardfork: opts.hardfork,
    demo: opts.demo,
    blockWindow,
    economy: opts.economy,
    sandbox,
    submitRawTransaction: async (hex) => {
      if (opts.submitRawTransaction === undefined) {
        return { error: { code: -32000, message: 'Transaction pool unavailable' } }
      }
      const out = await opts.submitRawTransaction(hex)
      if ('result' in out) {
        opts.onPendingTxAccepted?.(out.result)
        subscriptionHub.onPendingTx(out.result)
        filterHub.onPendingTx(out.result)
        if (pendingTxCountFn !== undefined) {
          rpc.pendingTxCount = pendingTxCountFn()
        }
      }
      return out
    },
    stateProof,
    filters: filterHub,
    readHistoricalBalJson: opts.readHistoricalBalJson,
  }

  const applyTxPool = (pool: EthyTxPool | undefined) => {
    if (pool === undefined) {
      ctx.getPendingTx = opts.getPendingTx
      ctx.pendingTransactionCount = opts.pendingTransactionCount
      onBlockIncludedCb = opts.onBlockIncluded
      pendingTxCountFn = opts.pendingTxCount
      return
    }
    ctx.getPendingTx = (hash) => {
      const e = pool.getPendingTx(hash)
      return e !== undefined ? { raw: e.raw } : undefined
    }
    ctx.pendingTransactionCount = (sender, headNonce) =>
      pool.pendingTransactionCount(sender, headNonce)
    onBlockIncludedCb = (blockNumber, blockHash, minedTxHashes) => {
      pool.onBlockIncluded(blockNumber, blockHash, minedTxHashes)
      opts.onBlockIncluded?.(blockNumber, blockHash, minedTxHashes)
      rpc.pendingTxCount = pool.pendingCount()
    }
    pendingTxCountFn = () => pool.pendingCount()
    rpc.pendingTxCount = pool.pendingCount()
  }
  applyTxPool(undefined)

  const securityCfg: RpcSecurityConfig = opts.rpcSecurity ?? {
    boundHost: host,
    allowedHosts: ['localhost', '127.0.0.1', '[::1]', '::1'],
    hostCheckDisabled: false,
    corsDomains: [],
    corsWildcard: false,
  }
  rpc.security = describeRpcSecurityPosture(securityCfg)

  const refreshSubsFilterTelemetry = () => {
    rpc.activeSubscriptions = subscriptionHub.activeCount()
    rpc.activeFilters = filterHub.activeCount()
  }
  refreshSubsFilterTelemetry()

  const opsHttp: OpsHttpOpts =
    opts.opsHttp ??
    ({
      spine: opts.spine,
      mode: opts.demo ? 'demo' : 'headless',
      startedAtMs: Date.now(),
      demo: opts.demo,
      metrics: opts.metrics === true,
    } satisfies OpsHttpOpts)

  const server = http.createServer(async (req, res) => {
    try {
      if (tryHandleOpsRequest(req, res, securityCfg, opsHttp)) return
      const preflight = applyRpcRequestPreflight(req, res, securityCfg)
      if (preflight === 'handled') return
      const corsHeaders = rpcCorsResponseHeaders(req, securityCfg)
      const chunks: Buffer[] = []
      let size = 0
      for await (const chunk of req) {
        const buf = chunk as Buffer
        size += buf.length
        if (size > BODY_MAX_BYTES) {
          res.writeHead(413, { 'Content-Type': 'application/json', ...corsHeaders })
          res.end(
            JSON.stringify({
              jsonrpc: '2.0',
              id: null,
              error: { code: -32600, message: 'Request body too large' },
            }),
          )
          return
        }
        chunks.push(buf)
      }
      const raw = Buffer.concat(chunks).toString('utf8')
      let parsed: unknown
      try {
        parsed = JSON.parse(raw)
      } catch {
        res.writeHead(200, { 'Content-Type': 'application/json', ...corsHeaders })
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: null,
            error: { code: -32700, message: 'Parse error' },
          }),
        )
        return
      }
      if (Array.isArray(parsed)) {
        if (parsed.length === 0) {
          res.writeHead(200, { 'Content-Type': 'application/json', ...corsHeaders })
          res.end(
            JSON.stringify({
              jsonrpc: '2.0',
              id: null,
              error: { code: -32600, message: 'Invalid Request' },
            }),
          )
          return
        }
        if (parsed.length > BATCH_MAX) {
          res.writeHead(200, { 'Content-Type': 'application/json', ...corsHeaders })
          res.end(
            JSON.stringify({
              jsonrpc: '2.0',
              id: null,
              error: { code: -32600, message: 'Batch size exceeds limit' },
            }),
          )
          return
        }
        const batch: JsonRpcResponse[] = new Array(parsed.length)
        const BATCH_READ_CONCURRENCY = 4
        let nextIdx = 0
        const runRow = async () => {
          for (;;) {
            const i = nextIdx++
            if (i >= parsed.length) return
            batch[i] = await handleOne(ctx, parsed[i]!)
          }
        }
        await Promise.all(
          Array.from({ length: Math.min(BATCH_READ_CONCURRENCY, parsed.length) }, () => runRow()),
        )
        refreshSubsFilterTelemetry()
        const body = JSON.stringify(batch)
        res.writeHead(200, { 'Content-Type': 'application/json', ...corsHeaders })
        res.end(body)
        return
      }
      const single = await handleOne(ctx, parsed)
      refreshSubsFilterTelemetry()
      const body = JSON.stringify(single)
      res.writeHead(200, { 'Content-Type': 'application/json', ...corsHeaders })
      res.end(body)
    } catch {
      if (!res.headersSent) {
        res.writeHead(200, { 'Content-Type': 'application/json' })
      }
      if (!res.writableEnded) {
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: null,
            error: { code: -32000, message: 'Server error' },
          }),
        )
      }
    }
  })
  server.headersTimeout = 10_000
  server.requestTimeout = 30_000
  server.keepAliveTimeout = 5_000

  let boundPort: number | undefined
  const tryPorts: number[] =
    requestedPort === 0
      ? [0]
      : portExplicit
        ? [requestedPort]
        : Array.from(
            { length: RPC_PORT_MAX - RPC_PORT_DEFAULT + 1 },
            (_, i) => RPC_PORT_DEFAULT + i,
          )

  const makeHandle = (): JsonRpcHandle => ({
    stop: async () => {
      opts.spine.onPhaseChange = undefined
      wsLayer.stop()
      filterHub.stop()
      rpc.listening = false
      await new Promise<void>((resolve) => server.close(() => resolve()))
    },
    noteBundle: (input) => {
      blockWindow.noteBundle(input)
      const stored = blockWindow.getByNumber(input.blockNumber)
      if (stored !== undefined) {
        subscriptionHub.onNewHead(stored)
        filterHub.onNewHead(stored)
      }
      const hashHex = stored !== undefined ? dataHex(stored.blockHash) : undefined
      const txs = stored?.txHashes
      if (hashHex !== undefined && txs !== undefined && txs.length > 0) {
        onBlockIncludedCb?.(input.blockNumber, hashHex, txs)
        if (pendingTxCountFn !== undefined) rpc.pendingTxCount = pendingTxCountFn()
      }
    },
    noteReorg: (keepThrough) => {
      const removed = blockWindow.truncateAbove(keepThrough)
      subscriptionHub.onReorg(removed)
      filterHub.onReorg(removed)
    },
    blockWindow,
    setStateProof: (proof) => {
      stateProof = proof
      ctx.stateProof = proof
    },
    wireTxPool: (pool) => applyTxPool(pool),
  })

  const wsLayer = attachWebSocketRpc(server, {
    enabled: wsEnabled,
    security: securityCfg,
    subscriptions: subscriptionHub,
    dispatch: async (body) => {
      const out = await handleOne(ctx, body)
      refreshSubsFilterTelemetry()
      return out
    },
    onClientCount: (n) => {
      rpc.wsClients = n
    },
    onSubscriptionsChange: refreshSubsFilterTelemetry,
  })
  wsSendRef.send = wsLayer.sendToClient

  opts.spine.onPhaseChange = (phase) => {
    subscriptionHub.onPhase(phase)
  }
  subscriptionHub.onPhase(opts.spine.phase)

  for (const port of tryPorts) {
    try {
      boundPort = await listenOnPort(server, host, port)
      break
    } catch (e: unknown) {
      const code = (e as NodeJS.ErrnoException).code
      if (!portExplicit && code === 'EADDRINUSE') continue
      rpc.listening = false
      rpc.host = host
      rpc.port = requestedPort
      rpc.url = ''
      return makeHandle()
    }
  }

  if (boundPort === undefined) {
    rpc.listening = false
    return undefined
  }

  rpc.listening = true
  rpc.host = host
  rpc.port = boundPort
  rpc.url = `http://${host}:${boundPort}`
  if (wsEnabled) {
    rpc.wsUrl = `ws://${host}:${boundPort}/`
  }
  if (pendingTxCountFn !== undefined) {
    rpc.pendingTxCount = pendingTxCountFn()
  }
  refreshSubsFilterTelemetry()

  return makeHandle()
}
