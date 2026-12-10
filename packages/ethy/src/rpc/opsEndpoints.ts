import { type RpcSecurityConfig, corsOriginAllowed, hostAllowed } from './security.ts'

import type { IncomingMessage, ServerResponse } from 'node:http'
import type { DiskPressureState } from '../persist/diskWatchdog.ts'
import type { EthySpine } from '../spine/types.ts'

export type OpsHttpOpts = {
  spine: EthySpine
  mode: string
  startedAtMs: number
  demo: boolean
  metrics: boolean
}

/** Host-gated `GET /health` and opt-in `GET /metrics` (before JSON-RPC POST gate). */
export function tryHandleOpsRequest(
  req: IncomingMessage,
  res: ServerResponse,
  securityCfg: RpcSecurityConfig,
  ops: OpsHttpOpts,
): boolean {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false
  const path = (req.url ?? '/').split('?')[0] ?? '/'
  if (path !== '/health' && path !== '/metrics') return false

  if (!hostAllowed(req.headers.host, securityCfg)) {
    res.writeHead(403, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ error: 'Host header not allowed' }))
    return true
  }
  const origin = req.headers.origin
  if (origin !== undefined && !corsOriginAllowed(origin, securityCfg)) {
    res.writeHead(403, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ error: 'Origin not allowed' }))
    return true
  }

  if (path === '/health') {
    const snap = healthSnapshot(ops.spine, {
      mode: ops.mode,
      startedAtMs: ops.startedAtMs,
      demo: ops.demo,
    })
    res.writeHead(snap.httpStatus, { 'Content-Type': 'application/json' })
    if (req.method === 'HEAD') {
      res.end()
    } else {
      res.end(JSON.stringify(snap.body))
    }
    return true
  }

  if (!ops.metrics) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
    res.end('metrics disabled\n')
    return true
  }
  const body = renderPrometheus(ops.spine, { startedAtMs: ops.startedAtMs, demo: ops.demo })
  res.writeHead(200, {
    'Content-Type': 'text/plain; version=0.0.4; charset=utf-8',
  })
  if (req.method === 'HEAD') {
    res.end()
  } else {
    res.end(body)
  }
  return true
}

export type HealthBody = {
  status: 'ok' | 'degraded' | 'starting'
  network: string
  mode: string
  phase: string
  headBlock: string | null
  verifiedBlock: string | null
  clStatus: string | null
  peers: number
  custodyBucketsReady: number
  custodyBucketsTotal: number
  diskPressure: DiskPressureState | 'off'
  uptimeSec: number
  rssMb: number
}

function countBits(mask: number): number {
  let n = 0
  let m = mask
  while (m > 0) {
    n += m & 1
    m >>= 1
  }
  return n
}

export function healthSnapshot(
  spine: EthySpine,
  opts: { mode: string; startedAtMs: number; demo: boolean },
): { httpStatus: 200 | 503; body: HealthBody } {
  const disk =
    spine.diskPressure === undefined
      ? 'off'
      : spine.diskPressure.minBytes === 0
        ? 'off'
        : spine.diskPressure.state
  const peers = spine.peers.size
  const verified = spine.lastVerifiedBlockNumber
  const mask = spine.closedBucketsMask ?? spine.ethyBucketsBitmask ?? 0
  const ready = countBits(mask)
  const total = spine.custodyDialCount ?? 16

  let status: HealthBody['status'] = 'degraded'
  if (disk === 'paused') {
    status = 'degraded'
  } else if (!opts.demo && peers === 0 && verified === undefined) {
    status = 'starting'
  } else if (opts.demo || spine.phase === 'HEAD_FOLLOWING') {
    status = 'ok'
  }

  const httpStatus: 200 | 503 = status === 'starting' || disk === 'paused' ? 503 : 200

  return {
    httpStatus,
    body: {
      status,
      network: spine.network,
      mode: opts.mode,
      phase: spine.phase,
      headBlock: spine.headBlockNumber?.toString() ?? null,
      verifiedBlock: verified?.toString() ?? null,
      clStatus: spine.clStatus ?? null,
      peers,
      custodyBucketsReady: ready,
      custodyBucketsTotal: total,
      diskPressure: disk,
      uptimeSec: Math.round((Date.now() - opts.startedAtMs) / 1000),
      rssMb: Math.round((process.memoryUsage().rss / (1024 * 1024)) * 10) / 10,
    },
  }
}

export function renderPrometheus(
  spine: EthySpine,
  opts: { startedAtMs: number; demo?: boolean },
): string {
  const snap = healthSnapshot(spine, {
    mode: 'headless',
    startedAtMs: opts.startedAtMs,
    demo: opts.demo === true,
  })
  const up = snap.httpStatus === 200 ? 1 : 0
  const head = spine.headBlockNumber ?? 0n
  const verified = spine.lastVerifiedBlockNumber ?? 0n
  const mask = spine.closedBucketsMask ?? spine.ethyBucketsBitmask ?? 0
  const ready = countBits(mask)
  const total = spine.custodyDialCount ?? 16
  const rpc = spine.rpc
  const free = spine.diskPressure?.freeBytes ?? 0
  const paused = spine.diskPressure?.state === 'paused' ? 1 : 0
  const lag = spine.runtimeHealth?.eventLoopP99Ms ?? 0
  const uptime = Math.round((Date.now() - opts.startedAtMs) / 1000)

  const lines = [
    '# TYPE ethy_up gauge',
    `ethy_up ${up}`,
    '# TYPE ethy_head_block gauge',
    `ethy_head_block ${head}`,
    '# TYPE ethy_verified_block gauge',
    `ethy_verified_block ${verified}`,
    '# TYPE ethy_peers_connected gauge',
    `ethy_peers_connected ${spine.peers.size}`,
    '# TYPE ethy_custody_buckets_ready gauge',
    `ethy_custody_buckets_ready ${ready}`,
    '# TYPE ethy_custody_buckets_total gauge',
    `ethy_custody_buckets_total ${total}`,
    '# TYPE ethy_rpc_requests_total counter',
    `ethy_rpc_requests_total ${rpc?.totalRequests ?? 0}`,
    '# TYPE ethy_rpc_errors_total counter',
    `ethy_rpc_errors_total ${rpc?.totalErrors ?? 0}`,
    '# TYPE ethy_rpc_ws_subscriptions gauge',
    `ethy_rpc_ws_subscriptions ${rpc?.activeSubscriptions ?? 0}`,
    '# TYPE ethy_process_rss_bytes gauge',
    `ethy_process_rss_bytes ${process.memoryUsage().rss}`,
    '# TYPE ethy_disk_free_bytes gauge',
    `ethy_disk_free_bytes ${free}`,
    '# TYPE ethy_disk_paused gauge',
    `ethy_disk_paused ${paused}`,
    '# TYPE ethy_event_loop_lag_p99_ms gauge',
    `ethy_event_loop_lag_p99_ms ${lag}`,
    '# TYPE ethy_uptime_seconds gauge',
    `ethy_uptime_seconds ${uptime}`,
  ]
  return `${lines.join('\n')}\n`
}
