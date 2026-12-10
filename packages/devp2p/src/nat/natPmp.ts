import * as dgram from 'node:dgram'

import type { NatMapper, NatMappingResult } from './types.ts'

const LEASE_SEC = 3600
const REFRESH_MS = 1800 * 1000

export type NatPmpSend = (
  gatewayHost: string,
  payload: Uint8Array,
  timeoutMs: number,
) => Promise<Uint8Array>

export type NatPmpMapperOpts = {
  gateway: string
  internalTcpPort: number
  internalUdpPort: number
  send?: NatPmpSend
  createSocket?: typeof dgram.createSocket
}

function defaultSend(
  gatewayHost: string,
  payload: Uint8Array,
  timeoutMs: number,
): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const socket = dgram.createSocket('udp4')
    const timer = setTimeout(() => {
      socket.close()
      reject(new Error('NAT-PMP timeout'))
    }, timeoutMs)
    timer.unref?.()
    socket.once('message', (msg) => {
      clearTimeout(timer)
      socket.close()
      resolve(new Uint8Array(msg))
    })
    socket.once('error', (err) => {
      clearTimeout(timer)
      socket.close()
      reject(err)
    })
    socket.send(payload, 5351, gatewayHost)
  })
}

function readU32(buf: Uint8Array, off: number): number {
  return ((buf[off]! << 24) >>> 0) + (buf[off + 1]! << 16) + (buf[off + 2]! << 8) + buf[off + 3]!
}

export class NatPmpMapper implements NatMapper {
  private readonly _gateway: string
  private readonly _tcpPort: number
  private readonly _udpPort: number
  private readonly _send: NatPmpSend
  private _refreshTimer: NodeJS.Timeout | null = null
  private _externalIp?: string
  private _mappedTcp?: number
  private _mappedUdp?: number

  constructor(opts: NatPmpMapperOpts) {
    this._gateway = opts.gateway
    this._tcpPort = opts.internalTcpPort
    this._udpPort = opts.internalUdpPort
    this._send = opts.send ?? defaultSend
  }

  async start(signal: AbortSignal): Promise<NatMappingResult | undefined> {
    if (signal.aborted) return undefined
    const ext = await this._requestExternal(2000)
    if (ext === undefined) return undefined
    this._externalIp = ext
    const tcp = await this._mapPort(2, this._tcpPort, 2000)
    const udp = await this._mapPort(1, this._udpPort, 2000)
    if (tcp === undefined && udp === undefined) return undefined
    this._mappedTcp = tcp ?? this._tcpPort
    this._mappedUdp = udp ?? this._udpPort
    this._scheduleRefresh(signal)
    return {
      reachability: 'port_mapped',
      externalIp: this._externalIp,
      mappedTcpPort: this._mappedTcp,
      mappedUdpPort: this._mappedUdp,
      source: 'pmp',
    }
  }

  async stop(): Promise<void> {
    if (this._refreshTimer !== null) {
      clearTimeout(this._refreshTimer)
      this._refreshTimer = null
    }
    await Promise.allSettled([
      this._deleteMapping(2, this._tcpPort),
      this._deleteMapping(1, this._udpPort),
    ])
  }

  private _scheduleRefresh(signal: AbortSignal): void {
    const timer = setTimeout(() => {
      void this.start(signal).catch(() => {})
    }, REFRESH_MS)
    timer.unref?.()
    this._refreshTimer = timer
  }

  private async _requestExternal(timeoutMs: number): Promise<string | undefined> {
    let res: Uint8Array
    try {
      const req = new Uint8Array([0, 0])
      res = await this._send(this._gateway, req, timeoutMs)
    } catch {
      return undefined
    }
    if (res.length < 12 || res[0] !== 0 || res[1] !== 128 || res[2] !== 0) return undefined
    const b0 = res[4]!
    const b1 = res[5]!
    const b2 = res[6]!
    const b3 = res[7]!
    return `${b0}.${b1}.${b2}.${b3}`
  }

  private async _mapPort(
    op: number,
    internalPort: number,
    timeoutMs: number,
  ): Promise<number | undefined> {
    const req = new Uint8Array(12)
    req[0] = 0
    req[1] = op
    req[4] = (internalPort >>> 8) & 0xff
    req[5] = internalPort & 0xff
    req[6] = 0
    req[7] = 0
    const lease = LEASE_SEC
    req[8] = (lease >>> 24) & 0xff
    req[9] = (lease >>> 16) & 0xff
    req[10] = (lease >>> 8) & 0xff
    req[11] = lease & 0xff
    let res: Uint8Array
    try {
      res = await this._send(this._gateway, req, timeoutMs)
    } catch {
      return undefined
    }
    if (res.length < 16 || res[0] !== 0 || res[1] !== 128 || res[2] !== 0) return undefined
    return readU32(res, 8)
  }

  private async _deleteMapping(op: number, internalPort: number): Promise<void> {
    const req = new Uint8Array(12)
    req[0] = 0
    req[1] = op
    req[4] = (internalPort >>> 8) & 0xff
    req[5] = internalPort & 0xff
    try {
      await this._send(this._gateway, req, 500)
    } catch {
      // best-effort
    }
  }
}
