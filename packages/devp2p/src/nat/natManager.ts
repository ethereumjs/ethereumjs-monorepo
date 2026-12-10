import { isPublicRoutableIp } from '../rlpx/subnet.ts'
import { resolveNatPmpGateway } from './gateway.ts'
import { IgdMapper } from './igdMapper.ts'
import { NatPmpMapper } from './natPmp.ts'
import type { NatConfig, NatMapper, NatMappingResult, NatReachability } from './types.ts'

const AUTO_START_MS = 1500
const STOP_BUDGET_MS = 500

export type NatManagerHooks = {
  onPinExternalIp?: (ip: string, udpPort?: number) => void
}

export type NatManagerOpts = {
  config: NatConfig
  tcpPort: number
  udpPort: number
  localHost?: string
  hooks?: NatManagerHooks
  createPmp?: (gateway: string) => NatMapper
  createIgd?: () => NatMapper
  resolveGateway?: () => string | undefined
}

/** Coordinates optional NAT-PMP / UPnP IGD port mapping for devp2p worker hosts. */
export class NatManager {
  private readonly _config: NatConfig
  private readonly _tcpPort: number
  private readonly _udpPort: number
  private readonly _localHost: string
  private readonly _hooks: NatManagerHooks
  private readonly _createPmp: (gateway: string) => NatMapper
  private readonly _createIgd: () => NatMapper
  private readonly _resolveGateway: () => string | undefined
  private _active: NatMapper | null = null
  private _composite: NatMapper[] = []
  private _reachability: NatReachability = 'unknown'
  private _result: NatMappingResult = { reachability: 'unknown' }

  constructor(opts: NatManagerOpts) {
    this._config = opts.config
    this._tcpPort = opts.tcpPort
    this._udpPort = opts.udpPort
    this._localHost = opts.localHost ?? '127.0.0.1'
    this._hooks = opts.hooks ?? {}
    this._resolveGateway = opts.resolveGateway ?? (() => resolveNatPmpGateway())
    this._createPmp =
      opts.createPmp ??
      ((gateway) =>
        new NatPmpMapper({
          gateway,
          internalTcpPort: opts.tcpPort,
          internalUdpPort: opts.udpPort,
        }))
    this._createIgd =
      opts.createIgd ??
      (() =>
        new IgdMapper({
          internalTcpPort: opts.tcpPort,
          internalUdpPort: opts.udpPort,
          localHost: this._localHost,
        }))
  }

  snapshot(): NatMappingResult {
    return { ...this._result }
  }

  async start(signal?: AbortSignal): Promise<NatMappingResult> {
    const mode = this._config.mode
    if (mode === 'none') {
      this._result = { reachability: 'nat' }
      this._reachability = 'nat'
      return this._result
    }
    if (mode === 'extip') {
      if (!isPublicRoutableIp(this._config.ip)) {
        this._result = { reachability: 'nat' }
        return this._result
      }
      this._hooks.onPinExternalIp?.(this._config.ip, this._udpPort)
      this._result = { reachability: 'public', externalIp: this._config.ip, source: 'extip' }
      this._reachability = 'public'
      return this._result
    }

    const abort = signal ?? new AbortController().signal
    const mapperPromise = this._mapperForMode(mode, abort)
    const raced = await Promise.race([
      mapperPromise,
      new Promise<NatMappingResult | undefined>((resolve) => {
        const t = setTimeout(() => resolve(undefined), AUTO_START_MS)
        t.unref?.()
      }),
    ])
    if (raced !== undefined && raced.reachability === 'port_mapped') {
      this._result = raced
      this._reachability = 'port_mapped'
      if (raced.externalIp !== undefined) {
        this._hooks.onPinExternalIp?.(raced.externalIp, this._udpPort)
      }
      return this._result
    }
    this._result = { reachability: 'nat' }
    this._reachability = 'nat'
    return this._result
  }

  async stop(): Promise<void> {
    const mappers = [...this._composite, ...(this._active !== null ? [this._active] : [])]
    this._composite = []
    this._active = null
    await Promise.race([
      Promise.allSettled(mappers.map((m) => m.stop())),
      new Promise<void>((resolve) => {
        const t = setTimeout(resolve, STOP_BUDGET_MS)
        t.unref?.()
      }),
    ])
  }

  private async _mapperForMode(
    mode: NatConfig['mode'],
    signal: AbortSignal,
  ): Promise<NatMappingResult | undefined> {
    if (mode === 'pmp') {
      const gw = this._resolveGateway()
      if (gw === undefined) return undefined
      const mapper = this._createPmp(gw)
      this._active = mapper
      return mapper.start(signal)
    }
    if (mode === 'igd') {
      const mapper = this._createIgd()
      this._active = mapper
      return mapper.start(signal)
    }
    if (mode === 'auto') {
      const runners: Promise<NatMappingResult | undefined>[] = []
      const gw = this._resolveGateway()
      if (gw !== undefined) {
        const pmp = this._createPmp(gw)
        this._composite.push(pmp)
        runners.push(pmp.start(signal))
      }
      const igd = this._createIgd()
      this._composite.push(igd)
      runners.push(igd.start(signal))
      if (runners.length === 0) return undefined
      try {
        return await Promise.race(
          runners.map((p) =>
            p.then((r) => {
              if (r?.reachability === 'port_mapped') return r
              return new Promise<NatMappingResult | undefined>(() => {})
            }),
          ),
        )
      } catch {
        return undefined
      }
    }
    return undefined
  }
}
