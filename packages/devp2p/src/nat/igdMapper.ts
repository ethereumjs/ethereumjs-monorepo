import * as dgram from 'node:dgram'
import * as http from 'node:http'
import { EthereumJSErrorWithoutCode } from '@ethereumjs/util'

import { isPublicRoutableIp } from '../rlpx/subnet.ts'

import type { NatMapper, NatMappingResult } from './types.ts'

const LEASE_SEC = 3600
const REFRESH_MS = 1800 * 1000
const BODY_LIMIT = 64 * 1024

const IGD_SEARCH_TARGETS = [
  'urn:schemas-upnp-org:device:InternetGatewayDevice:1',
  'urn:schemas-upnp-org:device:InternetGatewayDevice:2',
] as const

const WAN_SERVICE_TYPES = [
  'urn:schemas-upnp-org:service:WANIPConnection:1',
  'urn:schemas-upnp-org:service:WANIPConnection:2',
  'urn:schemas-upnp-org:service:WANPPPConnection:1',
] as const

export type IgdHttpFetch = (url: string, hostAllow: string) => Promise<string>

export type IgdMapperOpts = {
  internalTcpPort: number
  internalUdpPort: number
  localHost: string
  discoverHost?: string
  discoverPort?: number
  createSocket?: typeof dgram.createSocket
  httpFetch?: IgdHttpFetch
}

function parseLocationHeader(raw: string): string | undefined {
  const lines = raw.split(/\r?\n/)
  for (const line of lines) {
    const m = /^LOCATION:\s*(.+)$/iu.exec(line.trim())
    if (m !== null) return m[1]!.trim()
  }
  return undefined
}

function isLiteralIpv4(host: string): boolean {
  const parts = host.split('.')
  if (parts.length !== 4) return false
  for (const p of parts) {
    if (!/^\d{1,3}$/u.test(p)) return false
    const n = Number.parseInt(p, 10)
    if (n < 0 || n > 255) return false
  }
  return true
}

function isLiteralIpv6(host: string): boolean {
  const raw = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host
  if (!raw.includes(':')) return false
  return /^[0-9a-f:.]+$/iu.test(raw)
}

function normalizeUrlHost(hostname: string): string {
  return hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname
}

/**
 * SSRF guard: allow only `http:` URLs pointing to literal non-public IPs
 * (private LAN, link-local, or loopback). Reject DNS hostnames and `https:`.
 */
function hostAllowedForSsrf(url: string): string | undefined {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return undefined
  }
  if (parsed.protocol !== 'http:') return undefined
  const host = normalizeUrlHost(parsed.hostname)
  if (!isLiteralIpv4(host) && !isLiteralIpv6(host)) return undefined
  if (isPublicRoutableIp(host)) return undefined
  return host
}

function extractTag(xml: string, tag: string): string | undefined {
  const re = new RegExp(`<${tag}[^>]*>([^<]*)</${tag}>`, 'iu')
  const m = re.exec(xml)
  return m?.[1]?.trim()
}

function findWanService(xml: string): { serviceType: string; controlUrl: string } | undefined {
  const serviceRe = /<service\b[^>]*>([\s\S]*?)<\/service>/giu
  let match: RegExpExecArray | null
  let sawServiceBlock = false
  while ((match = serviceRe.exec(xml)) !== null) {
    sawServiceBlock = true
    const block = match[1]!
    const st = extractTag(block, 'serviceType')
    if (st === undefined) continue
    const matchedType = WAN_SERVICE_TYPES.find((t) => t.toLowerCase() === st.toLowerCase())
    if (matchedType === undefined) continue
    const ctrl =
      extractTag(block, 'controlURL') ??
      extractTag(block, 'ControlURL') ??
      extractTag(block, 'controlUrl')
    if (ctrl !== undefined && ctrl.length > 0) {
      return { serviceType: matchedType, controlUrl: ctrl }
    }
  }
  if (!sawServiceBlock) {
    const ctrl =
      extractTag(xml, 'controlURL') ??
      extractTag(xml, 'ControlURL') ??
      extractTag(xml, 'controlUrl')
    if (ctrl !== undefined && ctrl.length > 0) {
      return { serviceType: WAN_SERVICE_TYPES[0], controlUrl: ctrl }
    }
  }
  return undefined
}

function joinControlUrl(base: string, controlPath: string): string | undefined {
  try {
    return new URL(controlPath, base).toString()
  } catch {
    return undefined
  }
}

function readHttpBodyLimited(res: http.IncomingMessage, maxBytes: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Uint8Array[] = []
    let total = 0
    let settled = false
    const fail = (err: Error) => {
      if (settled) return
      settled = true
      reject(err)
    }
    res.on('data', (chunk: Buffer) => {
      total += chunk.length
      if (total > maxBytes) {
        res.destroy()
        fail(new Error('IGD body too large'))
        return
      }
      chunks.push(new Uint8Array(chunk))
    })
    res.on('end', () => {
      if (settled) return
      settled = true
      const len = chunks.reduce((n, c) => n + c.length, 0)
      const out = new Uint8Array(len)
      let off = 0
      for (const c of chunks) {
        out.set(c, off)
        off += c.length
      }
      resolve(new TextDecoder().decode(out))
    })
    res.on('error', fail)
  })
}

async function defaultHttpFetch(url: string, hostAllow: string): Promise<string> {
  const allowed = hostAllowedForSsrf(url)
  if (allowed === undefined || allowed !== hostAllow) {
    throw EthereumJSErrorWithoutCode('IGD LOCATION rejected by SSRF guard')
  }
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      const code = res.statusCode ?? 0
      if (code < 200 || code >= 300) {
        res.resume()
        reject(new Error(`IGD HTTP status ${code}`))
        return
      }
      void readHttpBodyLimited(res, BODY_LIMIT).then(resolve).catch(reject)
    })
    req.on('error', reject)
    req.setTimeout(1500, () => {
      req.destroy()
      reject(new Error('IGD HTTP timeout'))
    })
  })
}

/** Minimal UPnP IGD port mapper with strict SSRF and response-size guards. */
export class IgdMapper implements NatMapper {
  private readonly _tcpPort: number
  private readonly _udpPort: number
  private readonly _localHost: string
  private readonly _discoverHost: string
  private readonly _discoverPort: number
  private readonly _createSocket: typeof dgram.createSocket
  private readonly _httpFetch: IgdHttpFetch
  private _controlUrl?: string
  private _serviceType: string = WAN_SERVICE_TYPES[0]
  private _externalIp?: string
  private _mappedTcp = false
  private _mappedUdp = false
  private _refreshTimer: NodeJS.Timeout | null = null
  private _stopped = false

  constructor(opts: IgdMapperOpts) {
    this._tcpPort = opts.internalTcpPort
    this._udpPort = opts.internalUdpPort
    this._localHost = opts.localHost
    this._discoverHost = opts.discoverHost ?? '239.255.255.250'
    this._discoverPort = opts.discoverPort ?? 1900
    this._createSocket = opts.createSocket ?? dgram.createSocket
    this._httpFetch = opts.httpFetch ?? defaultHttpFetch
  }

  async start(signal: AbortSignal): Promise<NatMappingResult | undefined> {
    if (this._stopped || signal.aborted) return undefined
    const location = await this._discoverLocation(1500, signal)
    if (location === undefined || signal.aborted) return undefined
    const host = hostAllowedForSsrf(location)
    if (host === undefined) return undefined
    let xml: string
    try {
      xml = await this._httpFetch(location, host)
    } catch {
      return undefined
    }
    if (signal.aborted) return undefined
    if (/<!DOCTYPE/iu.test(xml) || /<!ENTITY/iu.test(xml)) return undefined
    const urlBase = extractTag(xml, 'URLBase') ?? location
    const service = findWanService(xml)
    if (service === undefined) return undefined
    const controlUrl = joinControlUrl(urlBase, service.controlUrl)
    if (controlUrl === undefined) return undefined
    const controlHost = hostAllowedForSsrf(controlUrl)
    if (controlHost === undefined || controlHost !== host) return undefined
    this._controlUrl = controlUrl
    this._serviceType = service.serviceType
    const extIp = await this._soapGetExternal(controlUrl)
    if (extIp === undefined || !isPublicRoutableIp(extIp) || signal.aborted) return undefined
    this._externalIp = extIp
    const tcpOk = await this._addPortMapping(controlUrl, 'TCP', this._tcpPort)
    const udpOk = await this._addPortMapping(controlUrl, 'UDP', this._udpPort)
    if (!tcpOk && !udpOk) return undefined
    this._mappedTcp = tcpOk
    this._mappedUdp = udpOk
    this._scheduleRefresh(signal)
    return {
      reachability: 'port_mapped',
      externalIp: this._externalIp,
      ...(tcpOk ? { mappedTcpPort: this._tcpPort } : {}),
      ...(udpOk ? { mappedUdpPort: this._udpPort } : {}),
      source: 'igd',
    }
  }

  async stop(): Promise<void> {
    this._stopped = true
    if (this._refreshTimer !== null) {
      clearTimeout(this._refreshTimer)
      this._refreshTimer = null
    }
    if (this._controlUrl === undefined) return
    const deletes: Promise<void>[] = []
    if (this._mappedTcp)
      deletes.push(this._deletePortMapping(this._controlUrl, 'TCP', this._tcpPort))
    if (this._mappedUdp)
      deletes.push(this._deletePortMapping(this._controlUrl, 'UDP', this._udpPort))
    if (deletes.length > 0) {
      await Promise.allSettled(deletes)
    }
  }

  private _scheduleRefresh(signal: AbortSignal): void {
    if (this._refreshTimer !== null) {
      clearTimeout(this._refreshTimer)
      this._refreshTimer = null
    }
    if (this._stopped || signal.aborted) return
    const timer = setTimeout(() => {
      this._refreshTimer = null
      void this._refresh(signal)
    }, REFRESH_MS)
    timer.unref?.()
    this._refreshTimer = timer
  }

  private async _refresh(signal: AbortSignal): Promise<void> {
    if (this._stopped || signal.aborted || this._controlUrl === undefined) return
    try {
      await this._addPortMapping(this._controlUrl, 'TCP', this._tcpPort)
      await this._addPortMapping(this._controlUrl, 'UDP', this._udpPort)
    } catch {
      // Keep existing mapping until stop; retry next interval.
    }
    this._scheduleRefresh(signal)
  }

  private async _discoverLocation(
    timeoutMs: number,
    signal: AbortSignal,
  ): Promise<string | undefined> {
    if (signal.aborted) return undefined
    return new Promise((resolve) => {
      const socket = this._createSocket('udp4')
      let settled = false
      const finish = (value: string | undefined) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        signal.removeEventListener('abort', onAbort)
        try {
          socket.close()
        } catch {
          // already closed
        }
        resolve(value)
      }
      const onAbort = () => finish(undefined)
      const timer = setTimeout(() => finish(undefined), timeoutMs)
      timer.unref?.()
      signal.addEventListener('abort', onAbort, { once: true })
      socket.on('error', () => finish(undefined))
      socket.on('message', (msg) => {
        const loc = parseLocationHeader(new TextDecoder().decode(msg))
        if (loc !== undefined) finish(loc)
      })
      for (const st of IGD_SEARCH_TARGETS) {
        const payload =
          'M-SEARCH * HTTP/1.1\r\n' +
          'HOST: 239.255.255.250:1900\r\n' +
          `ST: ${st}\r\n` +
          'MAN: "ssdp:discover"\r\n' +
          'MX: 1\r\n\r\n'
        try {
          socket.send(payload, this._discoverPort, this._discoverHost)
        } catch {
          finish(undefined)
          return
        }
      }
    })
  }

  private async _soapPost(
    controlUrl: string,
    action: string,
    bodyInner: string,
    timeoutMs = 1500,
  ): Promise<{ statusCode: number; body: string }> {
    const host = hostAllowedForSsrf(controlUrl)
    if (host === undefined) throw EthereumJSErrorWithoutCode('bad control URL')
    const soap =
      `<?xml version="1.0"?>` +
      `<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">` +
      `<s:Body><u:${action} xmlns:u="${this._serviceType}">` +
      bodyInner +
      `</u:${action}></s:Body></s:Envelope>`
    const soapBytes = new TextEncoder().encode(soap)
    return new Promise((resolve, reject) => {
      const u = new URL(controlUrl)
      const req = http.request(
        {
          hostname: normalizeUrlHost(u.hostname),
          port: u.port || 80,
          path: u.pathname + u.search,
          method: 'POST',
          headers: {
            'Content-Type': 'text/xml; charset="utf-8"',
            SOAPAction: `"${this._serviceType}#${action}"`,
            'Content-Length': soapBytes.byteLength,
          },
        },
        (res) => {
          const statusCode = res.statusCode ?? 0
          void readHttpBodyLimited(res, BODY_LIMIT)
            .then((body) => resolve({ statusCode, body }))
            .catch(reject)
        },
      )
      req.on('error', reject)
      req.setTimeout(timeoutMs, () => {
        req.destroy()
        reject(new Error('IGD SOAP timeout'))
      })
      req.write(soap)
      req.end()
    })
  }

  private async _soapGetExternal(controlUrl: string): Promise<string | undefined> {
    try {
      const { statusCode, body } = await this._soapPost(controlUrl, 'GetExternalIPAddress', '')
      if (statusCode < 200 || statusCode >= 300) return undefined
      return extractTag(body, 'NewExternalIPAddress') ?? extractTag(body, 'NewExternalIpAddress')
    } catch {
      return undefined
    }
  }

  private async _addPortMapping(
    controlUrl: string,
    proto: 'TCP' | 'UDP',
    port: number,
  ): Promise<boolean> {
    try {
      const inner =
        `<NewRemoteHost></NewRemoteHost>` +
        `<NewExternalPort>${port}</NewExternalPort>` +
        `<NewProtocol>${proto}</NewProtocol>` +
        `<NewInternalPort>${port}</NewInternalPort>` +
        `<NewInternalClient>${this._localHost}</NewInternalClient>` +
        `<NewEnabled>1</NewEnabled>` +
        `<NewPortMappingDescription>ethereumjs-devp2p</NewPortMappingDescription>` +
        `<NewLeaseDuration>${LEASE_SEC}</NewLeaseDuration>`
      const { statusCode, body } = await this._soapPost(controlUrl, 'AddPortMapping', inner)
      if (statusCode < 200 || statusCode >= 300) return false
      return !/<(?:[a-z0-9_-]+:)?Fault[\s>]/iu.test(body)
    } catch {
      return false
    }
  }

  private async _deletePortMapping(
    controlUrl: string,
    proto: 'TCP' | 'UDP',
    port: number,
  ): Promise<void> {
    try {
      const inner =
        `<NewRemoteHost></NewRemoteHost>` +
        `<NewExternalPort>${port}</NewExternalPort>` +
        `<NewProtocol>${proto}</NewProtocol>`
      await this._soapPost(controlUrl, 'DeletePortMapping', inner, 400)
    } catch {
      // best-effort
    }
  }
}
