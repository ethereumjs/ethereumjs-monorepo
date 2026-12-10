import * as dgram from 'node:dgram'
import * as http from 'node:http'
import * as https from 'node:https'

import { isPublicRoutableIp } from '../rlpx/subnet.ts'
import type { NatMapper, NatMappingResult } from './types.ts'

const LEASE_SEC = 3600
const REFRESH_MS = 1800 * 1000
const BODY_LIMIT = 64 * 1024

export type IgdHttpFetch = (url: string, hostAllow: string) => Promise<string>

export type IgdMapperOpts = {
  internalTcpPort: number
  internalUdpPort: number
  localHost: string
  msearchHost?: string
  msearchPort?: number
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

function hostAllowedForSsrf(url: string): string | undefined {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return undefined
  }
  if (parsed.protocol !== 'http:') return undefined
  const host = parsed.hostname
  if (host.includes(':') && !host.startsWith('[')) {
    // hostname must be literal
    if (!/^\d{1,3}(\.\d{1,3}){3}$/u.test(host)) return undefined
  } else if (!/^\d{1,3}(\.\d{1,3}){3}$/u.test(host) && host !== 'localhost') {
    return undefined
  }
  if (isPublicRoutableIp(host)) return undefined
  return host
}

function extractTag(xml: string, tag: string): string | undefined {
  const re = new RegExp(`<${tag}[^>]*>([^<]*)</${tag}>`, 'iu')
  const m = re.exec(xml)
  return m?.[1]?.trim()
}

function joinControlUrl(base: string, controlPath: string): string | undefined {
  try {
    const u = new URL(base)
    if (controlPath.startsWith('http')) return controlPath
    if (controlPath.startsWith('/')) return `${u.protocol}//${u.host}${controlPath}`
    const dir = u.pathname.replace(/\/[^/]*$/u, '')
    return `${u.protocol}//${u.host}${dir}/${controlPath}`
  } catch {
    return undefined
  }
}

function readHttpBodyLimited(res: http.IncomingMessage, maxBytes: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Uint8Array[] = []
    let total = 0
    res.on('data', (chunk: Buffer) => {
      total += chunk.length
      if (total > maxBytes) {
        res.destroy()
        reject(new Error('IGD body too large'))
        return
      }
      chunks.push(new Uint8Array(chunk))
    })
    res.on('end', () => {
      const len = chunks.reduce((n, c) => n + c.length, 0)
      const out = new Uint8Array(len)
      let off = 0
      for (const c of chunks) {
        out.set(c, off)
        off += c.length
      }
      resolve(new TextDecoder().decode(out))
    })
    res.on('error', reject)
  })
}

async function defaultHttpFetch(url: string, hostAllow: string): Promise<string> {
  const allowed = hostAllowedForSsrf(url)
  if (allowed === undefined || allowed !== hostAllow) {
    throw new Error('IGD LOCATION rejected by SSRF guard')
  }
  return new Promise((resolve, reject) => {
    const lib = url.startsWith('https:') ? https : http
    const req = lib.get(url, (res) => {
      void readHttpBodyLimited(res, BODY_LIMIT).then(resolve).catch(reject)
    })
    req.on('error', reject)
    req.setTimeout(2000, () => {
      req.destroy()
      reject(new Error('IGD HTTP timeout'))
    })
  })
}

export class IgdMapper implements NatMapper {
  private readonly _tcpPort: number
  private readonly _udpPort: number
  private readonly _localHost: string
  private readonly _msearchHost: string
  private readonly _msearchPort: number
  private readonly _createSocket: typeof dgram.createSocket
  private readonly _httpFetch: IgdHttpFetch
  private _controlUrl?: string
  private _externalIp?: string
  private _refreshTimer: NodeJS.Timeout | null = null

  constructor(opts: IgdMapperOpts) {
    this._tcpPort = opts.internalTcpPort
    this._udpPort = opts.internalUdpPort
    this._localHost = opts.localHost
    this._msearchHost = opts.msearchHost ?? '239.255.255.250'
    this._msearchPort = opts.msearchPort ?? 1900
    this._createSocket = opts.createSocket ?? dgram.createSocket
    this._httpFetch = opts.httpFetch ?? defaultHttpFetch
  }

  async start(signal: AbortSignal): Promise<NatMappingResult | undefined> {
    if (signal.aborted) return undefined
    const location = await this._discoverLocation(1500)
    if (location === undefined) return undefined
    const host = hostAllowedForSsrf(location)
    if (host === undefined) return undefined
    let xml: string
    try {
      xml = await this._httpFetch(location, host)
    } catch {
      return undefined
    }
    if (/<!DOCTYPE/iu.test(xml) || /<!ENTITY/iu.test(xml)) return undefined
    const urlBase = extractTag(xml, 'URLBase') ?? location
    const controlRel =
      extractTag(xml, 'controlURL') ??
      extractTag(xml, 'ControlURL') ??
      extractTag(xml, 'controlUrl')
    if (controlRel === undefined) return undefined
    const controlUrl = joinControlUrl(urlBase, controlRel)
    if (controlUrl === undefined) return undefined
    const controlHost = hostAllowedForSsrf(controlUrl)
    if (controlHost === undefined || controlHost !== host) return undefined
    this._controlUrl = controlUrl
    this._externalIp = await this._soapGetExternal(controlUrl)
    if (this._externalIp === undefined) return undefined
    const tcpOk = await this._addPortMapping(controlUrl, 'TCP', this._tcpPort)
    const udpOk = await this._addPortMapping(controlUrl, 'UDP', this._udpPort)
    if (!tcpOk && !udpOk) return undefined
    this._scheduleRefresh(signal)
    return {
      reachability: 'port_mapped',
      externalIp: this._externalIp,
      mappedTcpPort: this._tcpPort,
      mappedUdpPort: this._udpPort,
      source: 'igd',
    }
  }

  async stop(): Promise<void> {
    if (this._refreshTimer !== null) {
      clearTimeout(this._refreshTimer)
      this._refreshTimer = null
    }
    if (this._controlUrl === undefined) return
    await Promise.allSettled([
      this._deletePortMapping(this._controlUrl, 'TCP', this._tcpPort),
      this._deletePortMapping(this._controlUrl, 'UDP', this._udpPort),
    ])
  }

  private _scheduleRefresh(signal: AbortSignal): void {
    const timer = setTimeout(() => {
      void this.start(signal).catch(() => {})
    }, REFRESH_MS)
    timer.unref?.()
    this._refreshTimer = timer
  }

  private async _discoverLocation(timeoutMs: number): Promise<string | undefined> {
    const payload =
      'M-SEARCH * HTTP/1.1\r\n' +
      'HOST: 239.255.255.250:1900\r\n' +
      'ST: urn:schemas-upnp-org:device:InternetGatewayDevice:1\r\n' +
      'MAN: "ssdp:discover"\r\n' +
      'MX: 1\r\n\r\n'
    return new Promise((resolve) => {
      const socket = this._createSocket('udp4')
      const timer = setTimeout(() => {
        socket.close()
        resolve(undefined)
      }, timeoutMs)
      timer.unref?.()
      socket.on('message', (msg) => {
        clearTimeout(timer)
        socket.close()
        resolve(parseLocationHeader(new TextDecoder().decode(msg)))
      })
      socket.send(payload, this._msearchPort, this._msearchHost)
    })
  }

  private async _soapPost(controlUrl: string, action: string, bodyInner: string): Promise<string> {
    const host = hostAllowedForSsrf(controlUrl)
    if (host === undefined) throw new Error('bad control URL')
    const soap =
      `<?xml version="1.0"?>` +
      `<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">` +
      `<s:Body><u:${action} xmlns:u="urn:schemas-upnp-org:service:WANIPConnection:1">` +
      bodyInner +
      `</u:${action}></s:Body></s:Envelope>`
    return new Promise((resolve, reject) => {
      const u = new URL(controlUrl)
      const req = http.request(
        {
          hostname: u.hostname,
          port: u.port || 80,
          path: u.pathname + u.search,
          method: 'POST',
          headers: {
            'Content-Type': 'text/xml; charset="utf-8"',
            SOAPAction: `"urn:schemas-upnp-org:service:WANIPConnection:1#${action}"`,
            'Content-Length': Buffer.byteLength(soap),
          },
        },
        (res) => {
          void readHttpBodyLimited(res, BODY_LIMIT).then(resolve).catch(reject)
        },
      )
      req.on('error', reject)
      req.write(soap)
      req.end()
    })
  }

  private async _soapGetExternal(controlUrl: string): Promise<string | undefined> {
    try {
      const xml = await this._soapPost(controlUrl, 'GetExternalIPAddress', '')
      const ip = extractTag(xml, 'NewExternalIPAddress') ?? extractTag(xml, 'NewExternalIpAddress')
      return ip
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
      const xml = await this._soapPost(controlUrl, 'AddPortMapping', inner)
      return !/error/i.test(xml)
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
      await this._soapPost(controlUrl, 'DeletePortMapping', inner)
    } catch {
      // best-effort
    }
  }
}
