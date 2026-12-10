import * as dgram from 'node:dgram'

import { isPublicRoutableIp } from '../rlpx/subnet.ts'

import type { NatMapper, NatMappingResult } from './types.ts'

const LEASE_SEC = 3600
const REFRESH_MS = 1800 * 1000
const DEFAULT_NAT_PMP_PORT = 5351

export type NatPmpSend = (
  gatewayHost: string,
  payload: Uint8Array,
  timeoutMs: number,
  signal?: AbortSignal,
) => Promise<Uint8Array>

export type NatPmpMapperOpts = {
  gateway: string
  /** Gateway UDP port (default RFC 6886 port 5351; overridable for local tests). */
  gatewayPort?: number
  internalTcpPort: number
  internalUdpPort: number
  send?: NatPmpSend
  createSocket?: typeof dgram.createSocket
}

function createDefaultSend(
  gatewayPort: number,
  createSocket: typeof dgram.createSocket,
): NatPmpSend {
  return (gatewayHost, payload, timeoutMs, signal) =>
    new Promise((resolve, reject) => {
      if (signal?.aborted === true) {
        reject(new Error('NAT-PMP aborted'))
        return
      }
      const socket = createSocket('udp4')
      let settled = false
      const cleanup = () => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
        try {
          socket.close()
        } catch {
          // already closed
        }
      }
      const onAbort = () => {
        if (settled) return
        settled = true
        cleanup()
        reject(new Error('NAT-PMP aborted'))
      }
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        cleanup()
        reject(new Error('NAT-PMP timeout'))
      }, timeoutMs)
      timer.unref?.()
      signal?.addEventListener('abort', onAbort, { once: true })
      socket.once('message', (msg) => {
        if (settled) return
        settled = true
        cleanup()
        resolve(new Uint8Array(msg))
      })
      socket.once('error', (err) => {
        if (settled) return
        settled = true
        cleanup()
        reject(err)
      })
      try {
        socket.send(payload, gatewayPort, gatewayHost)
      } catch (err) {
        if (!settled) {
          settled = true
          cleanup()
          reject(err)
        }
      }
    })
}

function readU16(buf: Uint8Array, off: number): number {
  return ((buf[off]! << 8) | buf[off + 1]!) >>> 0
}

/** RFC 6886 NAT-PMP UDP client (zero external dependencies). */
export class NatPmpMapper implements NatMapper {
  private readonly _gateway: string
  private readonly _tcpPort: number
  private readonly _udpPort: number
  private readonly _send: NatPmpSend
  private _refreshTimer: NodeJS.Timeout | null = null
  private _externalIp?: string
  private _mappedTcp?: number
  private _mappedUdp?: number
  private _stopped = false

  constructor(opts: NatPmpMapperOpts) {
    this._gateway = opts.gateway
    this._tcpPort = opts.internalTcpPort
    this._udpPort = opts.internalUdpPort
    const gatewayPort = opts.gatewayPort ?? DEFAULT_NAT_PMP_PORT
    this._send =
      opts.send ?? createDefaultSend(gatewayPort, opts.createSocket ?? dgram.createSocket)
  }

  async start(signal: AbortSignal): Promise<NatMappingResult | undefined> {
    if (this._stopped || signal.aborted || this._gateway.length === 0) return undefined
    const ext = await this._requestExternal(1500, signal)
    if (ext === undefined || signal.aborted) return undefined
    const tcp = await this._mapPort(2, this._tcpPort, 1500, signal)
    const udp = await this._mapPort(1, this._udpPort, 1500, signal)
    if (tcp === undefined && udp === undefined) return undefined
    this._externalIp = ext
    this._mappedTcp = tcp
    this._mappedUdp = udp
    this._scheduleRefresh(signal)
    return {
      reachability: 'port_mapped',
      externalIp: this._externalIp,
      ...(this._mappedTcp !== undefined ? { mappedTcpPort: this._mappedTcp } : {}),
      ...(this._mappedUdp !== undefined ? { mappedUdpPort: this._mappedUdp } : {}),
      source: 'pmp',
    }
  }

  async stop(): Promise<void> {
    this._stopped = true
    if (this._refreshTimer !== null) {
      clearTimeout(this._refreshTimer)
      this._refreshTimer = null
    }
    const deletes: Promise<void>[] = []
    if (this._mappedTcp !== undefined) deletes.push(this._deleteMapping(2, this._tcpPort))
    if (this._mappedUdp !== undefined) deletes.push(this._deleteMapping(1, this._udpPort))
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
    if (this._stopped || signal.aborted) return
    try {
      const tcp = await this._mapPort(2, this._tcpPort, 1500, signal)
      const udp = await this._mapPort(1, this._udpPort, 1500, signal)
      if (tcp !== undefined) this._mappedTcp = tcp
      if (udp !== undefined) this._mappedUdp = udp
    } catch {
      // Keep last mapping until stop; retry on next refresh cycle.
    }
    this._scheduleRefresh(signal)
  }

  private async _requestExternal(
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<string | undefined> {
    let res: Uint8Array
    try {
      const req = new Uint8Array([0, 0])
      res = await this._send(this._gateway, req, timeoutMs, signal)
    } catch {
      return undefined
    }
    // RFC 6886 §3.2: [ver=0, op=128, result(u16), epoch(u32), ipv4(4B)] = 12 bytes
    if (res.length < 12 || res[0] !== 0 || res[1] !== 128 || readU16(res, 2) !== 0) {
      return undefined
    }
    const ip = `${res[8]!}.${res[9]!}.${res[10]!}.${res[11]!}`
    if (!isPublicRoutableIp(ip)) return undefined
    return ip
  }

  private async _mapPort(
    op: number,
    internalPort: number,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<number | undefined> {
    // RFC 6886 §3.3 request: [ver=0, op, reserved(u16)=0, internalPort(u16), externalPort(u16), lifetime(u32)]
    const req = new Uint8Array(12)
    req[0] = 0
    req[1] = op
    req[4] = (internalPort >>> 8) & 0xff
    req[5] = internalPort & 0xff
    req[6] = (internalPort >>> 8) & 0xff
    req[7] = internalPort & 0xff
    const lease = LEASE_SEC
    req[8] = (lease >>> 24) & 0xff
    req[9] = (lease >>> 16) & 0xff
    req[10] = (lease >>> 8) & 0xff
    req[11] = lease & 0xff
    let res: Uint8Array
    try {
      res = await this._send(this._gateway, req, timeoutMs, signal)
    } catch {
      return undefined
    }
    // RFC 6886 §3.3 response: [ver=0, op=128+op, result(u16), epoch(u32), internalPort(u16), mappedExternalPort(u16), lifetime(u32)] = 16 bytes
    if (res.length < 16 || res[0] !== 0 || res[1] !== 128 + op || readU16(res, 2) !== 0) {
      return undefined
    }
    const mappedExternal = readU16(res, 10)
    return mappedExternal > 0 ? mappedExternal : undefined
  }

  private async _deleteMapping(op: number, internalPort: number): Promise<void> {
    const req = new Uint8Array(12)
    req[0] = 0
    req[1] = op
    req[4] = (internalPort >>> 8) & 0xff
    req[5] = internalPort & 0xff
    // externalPort = 0 and lifetime = 0 per RFC 6886 §3.4 delete mapping
    try {
      await this._send(this._gateway, req, 400)
    } catch {
      // best-effort
    }
  }
}
