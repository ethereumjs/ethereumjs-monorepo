import { isPublicRoutableIp } from '../rlpx/subnet.ts'
import { pickAdvertisedIPv4 } from '../util.ts'

import { resolveNatPmpGateway } from './gateway.ts'
import { IgdMapper } from './igdMapper.ts'
import { NatPmpMapper } from './natPmp.ts'

import type { NatConfig, NatMapper, NatMappingResult } from './types.ts'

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
  private readonly _udpPort: number
  private readonly _localHost: string
  private readonly _hooks: NatManagerHooks
  private readonly _createPmp: (gateway: string) => NatMapper
  private readonly _createIgd: () => NatMapper
  private readonly _resolveGateway: () => string | undefined
  private _active: NatMapper | null = null
  private _composite: NatMapper[] = []
  private _startController: AbortController | null = null
  private _result: NatMappingResult = { reachability: 'unknown' }

  constructor(opts: NatManagerOpts) {
    this._config = opts.config
    this._udpPort = opts.udpPort
    this._localHost =
      opts.localHost !== undefined && opts.localHost !== '0.0.0.0' && opts.localHost !== '127.0.0.1'
        ? opts.localHost
        : pickAdvertisedIPv4()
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
      return this._result
    }
    if (mode === 'extip') {
      if (!isPublicRoutableIp(this._config.ip)) {
        this._result = { reachability: 'nat' }
        return this._result
      }
      this._hooks.onPinExternalIp?.(this._config.ip, this._udpPort)
      this._result = { reachability: 'public', externalIp: this._config.ip, source: 'extip' }
      return this._result
    }

    const controller = new AbortController()
    this._startController = controller
    const onExternalAbort = () => controller.abort()
    if (signal !== undefined) {
      if (signal.aborted) controller.abort()
      else signal.addEventListener('abort', onExternalAbort, { once: true })
    }

    let timeoutId: NodeJS.Timeout | undefined
    const timeoutPromise = new Promise<NatMappingResult | undefined>((resolve) => {
      timeoutId = setTimeout(() => {
        controller.abort()
        resolve(undefined)
      }, AUTO_START_MS)
      timeoutId.unref?.()
    })

    let raced: NatMappingResult | undefined
    try {
      raced = await Promise.race([this._mapperForMode(mode, controller.signal), timeoutPromise])
    } finally {
      if (timeoutId !== undefined) clearTimeout(timeoutId)
      signal?.removeEventListener('abort', onExternalAbort)
    }

    if (raced !== undefined && raced.reachability === 'port_mapped') {
      this._result = raced
      if (raced.externalIp !== undefined) {
        this._hooks.onPinExternalIp?.(raced.externalIp, this._udpPort)
      }
      return this._result
    }
    controller.abort()
    this._result = { reachability: 'nat' }
    return this._result
  }

  async stop(): Promise<void> {
    this._startController?.abort()
    this._startController = null
    const mappers = [...this._composite, ...(this._active !== null ? [this._active] : [])]
    this._composite = []
    this._active = null
    if (mappers.length === 0) return
    let timeoutId: NodeJS.Timeout | undefined
    try {
      await Promise.race([
        Promise.allSettled(mappers.map((m) => m.stop())),
        new Promise<void>((resolve) => {
          timeoutId = setTimeout(resolve, STOP_BUDGET_MS)
          timeoutId.unref?.()
        }),
      ])
    } finally {
      if (timeoutId !== undefined) clearTimeout(timeoutId)
    }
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
      const promises: Array<Promise<NatMappingResult | undefined>> = []
      const gw = this._resolveGateway()
      if (gw !== undefined) {
        const pmp = this._createPmp(gw)
        this._composite.push(pmp)
        promises.push(pmp.start(signal))
      }
      const igd = this._createIgd()
      this._composite.push(igd)
      promises.push(igd.start(signal))
      return firstMappedResult(promises)
    }
    return undefined
  }
}

/** ES2020-safe race returning the first `port_mapped` result, or `undefined` as soon as all settle unmapped. */
function firstMappedResult(
  promises: Array<Promise<NatMappingResult | undefined>>,
): Promise<NatMappingResult | undefined> {
  if (promises.length === 0) return Promise.resolve(undefined)
  return new Promise((resolve) => {
    let remaining = promises.length
    let done = false
    for (const p of promises) {
      p.then(
        (res) => {
          if (done) return
          if (res?.reachability === 'port_mapped') {
            done = true
            resolve(res)
            return
          }
          remaining--
          if (remaining === 0) {
            done = true
            resolve(undefined)
          }
        },
        () => {
          if (done) return
          remaining--
          if (remaining === 0) {
            done = true
            resolve(undefined)
          }
        },
      )
    }
  })
}
