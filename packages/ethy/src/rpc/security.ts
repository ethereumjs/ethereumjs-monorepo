import type { IncomingMessage, ServerResponse } from 'node:http'

export type RpcSecurityConfig = {
  boundHost: string
  allowedHosts: string[]
  hostCheckDisabled: boolean
  corsDomains: string[]
  corsWildcard: boolean
}

export type RpcSecurityPosture = {
  bind: string
  hosts: string
  cors: string
}

const LOOPBACK_BIND = new Set(['127.0.0.1', 'localhost', '::1', '[::1]'])

export function isLoopbackBindHost(host: string): boolean {
  return LOOPBACK_BIND.has(host.trim().toLowerCase())
}

export function parseRpcHostsCsv(raw: string | undefined, _boundHost: string): string[] {
  if (raw === undefined || raw.trim().length === 0) {
    return ['localhost', '127.0.0.1', '[::1]', '::1']
  }
  if (raw.trim() === '*') return []
  const hosts = raw
    .split(',')
    .map((h) => h.trim().toLowerCase())
    .filter((h) => h.length > 0)
  if (hosts.length === 0) return ['localhost', '127.0.0.1', '[::1]', '::1']
  return hosts
}

export function parseRpcCorsCsv(raw: string | undefined): { domains: string[]; wildcard: boolean } {
  if (raw === undefined || raw.trim().length === 0) {
    return { domains: [], wildcard: false }
  }
  if (raw.trim() === '*') return { domains: [], wildcard: true }
  return {
    domains: raw
      .split(',')
      .map((d) => d.trim())
      .filter((d) => d.length > 0),
    wildcard: false,
  }
}

function normalizeHostHeader(hostHeader: string): string {
  const trimmed = hostHeader.trim().toLowerCase()
  const bracket = trimmed.startsWith('[') ? trimmed.indexOf(']') : -1
  if (bracket > 0) return trimmed.slice(0, bracket + 1)
  const colon = trimmed.lastIndexOf(':')
  if (colon > 0 && trimmed.indexOf(':') === colon) {
    return trimmed.slice(0, colon)
  }
  return trimmed
}

export function hostAllowed(hostHeader: string | undefined, cfg: RpcSecurityConfig): boolean {
  if (cfg.hostCheckDisabled) return true
  if (hostHeader === undefined || hostHeader.length === 0) return false
  const host = normalizeHostHeader(hostHeader)
  const rawLower = hostHeader.trim().toLowerCase()
  return cfg.allowedHosts.some((allowed) => {
    const a = allowed.toLowerCase()
    return a === host || rawLower === a
  })
}

const CHROME_EXT_ORIGIN_RE = /^chrome-extension:\/\/[a-z0-9]+$/iu
const MOZ_EXT_ORIGIN_RE = /^moz-extension:\/\/[a-z0-9-]+$/iu

export function corsOriginAllowed(origin: string, cfg: RpcSecurityConfig): boolean {
  if (cfg.corsWildcard) return true
  if (cfg.corsDomains.length === 0) return false
  for (const rule of cfg.corsDomains) {
    if (rule === origin) return true
    if (rule === 'chrome-extension://*' && CHROME_EXT_ORIGIN_RE.test(origin)) return true
    if (rule === 'moz-extension://*' && MOZ_EXT_ORIGIN_RE.test(origin)) return true
    if (rule === 'http://localhost:*' && /^http:\/\/localhost(?::\d+)?$/u.test(origin)) return true
    if (rule === 'https://localhost:*' && /^https:\/\/localhost(?::\d+)?$/u.test(origin))
      return true
    if (rule === 'localhost:*' && /^https?:\/\/localhost(?::\d+)?$/u.test(origin)) return true
    if (rule === 'http://127.0.0.1:*' && /^http:\/\/127\.0\.0\.1(?::\d+)?$/u.test(origin))
      return true
    if (rule === 'https://127.0.0.1:*' && /^https:\/\/127\.0\.0\.1(?::\d+)?$/u.test(origin))
      return true
    if (rule === '127.0.0.1:*' && /^https?:\/\/127\.0\.0\.1(?::\d+)?$/u.test(origin)) return true
  }
  return false
}

function jsonRpcError(
  res: ServerResponse,
  status: number,
  code: number,
  message: string,
  extraHeaders?: Record<string, string>,
): void {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...extraHeaders,
  }
  res.writeHead(status, headers)
  res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code, message } }))
}

export type RpcPreflightResult = 'ok' | 'handled'

/** Host, CORS, and Content-Type gates before reading the JSON-RPC body. */
export function applyRpcRequestPreflight(
  req: IncomingMessage,
  res: ServerResponse,
  cfg: RpcSecurityConfig,
): RpcPreflightResult {
  const origin = req.headers.origin

  if (!hostAllowed(req.headers.host, cfg)) {
    jsonRpcError(res, 403, -32000, 'Host header not allowed')
    return 'handled'
  }

  if (req.method === 'OPTIONS') {
    if (origin !== undefined && !corsOriginAllowed(origin, cfg)) {
      jsonRpcError(res, 403, -32000, 'Origin not allowed')
      return 'handled'
    }
    const headers: Record<string, string> = {
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'content-type',
    }
    if (origin !== undefined && corsOriginAllowed(origin, cfg)) {
      headers['Access-Control-Allow-Origin'] = cfg.corsWildcard ? '*' : origin
      headers['Vary'] = 'Origin'
    }
    res.writeHead(204, headers)
    res.end()
    return 'handled'
  }

  if (req.method !== 'POST') {
    jsonRpcError(res, 405, -32600, 'POST required')
    return 'handled'
  }

  if (origin !== undefined && !corsOriginAllowed(origin, cfg)) {
    jsonRpcError(res, 403, -32000, 'Origin not allowed')
    return 'handled'
  }

  const contentType = req.headers['content-type'] ?? ''
  const mediaType = contentType.split(';')[0]?.trim().toLowerCase()
  if (mediaType !== 'application/json') {
    jsonRpcError(res, 415, -32600, 'Content-Type must be application/json')
    return 'handled'
  }

  return 'ok'
}

export function rpcCorsResponseHeaders(
  req: IncomingMessage,
  cfg: RpcSecurityConfig,
): Record<string, string> {
  const origin = req.headers.origin
  if (origin === undefined) return {}
  if (!corsOriginAllowed(origin, cfg)) return {}
  if (cfg.corsWildcard) {
    return { 'Access-Control-Allow-Origin': '*', Vary: 'Origin' }
  }
  return { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' }
}

export function describeRpcSecurityPosture(cfg: RpcSecurityConfig): RpcSecurityPosture {
  const hosts = cfg.hostCheckDisabled ? '*' : cfg.allowedHosts.join(',')
  const cors = cfg.corsWildcard
    ? '*'
    : cfg.corsDomains.length > 0
      ? cfg.corsDomains.join(',')
      : 'off'
  const bind = isLoopbackBindHost(cfg.boundHost) ? 'loopback' : 'remote'
  return { bind, hosts, cors }
}
