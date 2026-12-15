import * as http from 'node:http'

import { type OpsHttpOpts, tryHandleOpsRequest } from './opsEndpoints.ts'
import { type RpcSecurityConfig, parseRpcCorsCsv, parseRpcHostsCsv } from './security.ts'

import type { Server } from 'node:http'

export type OpsServerHandle = {
  port: number
  stop: () => Promise<void>
}

export type CreateOpsServerOpts = {
  host: string
  port: number
  portExplicit?: boolean
  rpcHosts?: string
  rpcCorsDomain?: string
  opsHttp: OpsHttpOpts
}

function resolveSecurity(opts: CreateOpsServerOpts): RpcSecurityConfig {
  const corsParsed = parseRpcCorsCsv(opts.rpcCorsDomain)
  const allowedHosts = parseRpcHostsCsv(opts.rpcHosts, opts.host)
  return {
    boundHost: opts.host,
    allowedHosts,
    hostCheckDisabled: opts.rpcHosts?.trim() === '*',
    corsDomains: corsParsed.domains,
    corsWildcard: corsParsed.wildcard,
  }
}

export async function createOpsServer(opts: CreateOpsServerOpts): Promise<OpsServerHandle> {
  const securityCfg = resolveSecurity(opts)
  const server: Server = http.createServer((req, res) => {
    try {
      if (tryHandleOpsRequest(req, res, securityCfg, opts.opsHttp)) return
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('not found\n')
    } catch {
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' })
      }
      res.end()
    }
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(opts.port, opts.host, () => resolve())
  })

  const addr = server.address()
  const port = typeof addr === 'object' && addr !== null ? addr.port : opts.port

  return {
    port,
    stop: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err !== undefined ? reject(err) : resolve()))
      }),
  }
}
