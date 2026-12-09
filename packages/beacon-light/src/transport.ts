import type { Common } from '@ethereumjs/common'
import { EthereumJSErrorWithoutCode, bytesToHex } from '@ethereumjs/util'
import { sha256 as nobleSha256 } from '@noble/hashes/sha2.js'

import { hashTreeRootBeaconBlockHeader } from './ssz.ts'
import type { Sha256Fn } from './ssz.ts'
import {
  parseLightClientBootstrapJson,
  parseLightClientFinalityUpdateJson,
  parseLightClientOptimisticUpdateJson,
  parseLightClientUpdateJson,
  parseLightClientUpdatesJson,
} from './wire.ts'

import type {
  LightClientBootstrap,
  LightClientFinalityUpdate,
  LightClientOptimisticUpdate,
  LightClientUpdate,
} from './types.ts'

export type FetchImpl = (input: string | URL, init?: RequestInit) => Promise<Response>

export const MAX_BEACON_RESPONSE_BYTES = 2 * 1024 * 1024

export type BeaconLightTransportOpts = {
  common: Common
  /** Tried before `defaultEndpoints`. */
  overrideEndpoint?: string
  fetchImpl?: FetchImpl
  timeoutMs?: number
  sha256?: Sha256Fn
  maxResponseBytes?: number
  /** Allow non-TLS `http:` overrides outside loopback (default false). */
  allowInsecureHttp?: boolean
}

function isLoopbackHost(hostname: string): boolean {
  const h = hostname.toLowerCase()
  return h === 'localhost' || h === '127.0.0.1' || h === '[::1]' || h === '::1'
}

/** Validate beacon REST base URL before use. */
export function validateBeaconEndpoint(url: string, allowInsecureHttp: boolean = false): string {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw EthereumJSErrorWithoutCode(`invalid beacon endpoint URL: ${url}`)
  }
  if (parsed.protocol === 'https:') {
    return normalizeBase(parsed.toString())
  }
  if (parsed.protocol === 'http:') {
    if (isLoopbackHost(parsed.hostname) || allowInsecureHttp) {
      return normalizeBase(parsed.toString())
    }
    throw EthereumJSErrorWithoutCode(
      `insecure http beacon endpoint requires loopback or allowInsecureHttp: ${url}`,
    )
  }
  throw EthereumJSErrorWithoutCode(`unsupported beacon endpoint scheme: ${parsed.protocol}`)
}

async function readJsonBodyLimited(res: Response, maxBytes: number): Promise<unknown> {
  const contentLength = res.headers.get('content-length')
  if (contentLength !== null) {
    const len = Number(contentLength)
    if (Number.isFinite(len) && len > maxBytes) {
      throw new Error(`beacon response body exceeds ${maxBytes} bytes`)
    }
  }
  if (res.body === null) {
    const text = await res.text()
    if (new TextEncoder().encode(text).byteLength > maxBytes) {
      throw new Error(`beacon response body exceeds ${maxBytes} bytes`)
    }
    return JSON.parse(text)
  }
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if (value !== undefined) {
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel()
        throw new Error(`beacon response body exceeds ${maxBytes} bytes`)
      }
      chunks.push(value)
    }
  }
  const merged = new Uint8Array(total)
  let off = 0
  for (const c of chunks) {
    merged.set(c, off)
    off += c.byteLength
  }
  const text = new TextDecoder().decode(merged)
  return JSON.parse(text)
}

function normalizeBase(url: string): string {
  return url.replace(/\/+$/, '')
}

export class BeaconLightTransport {
  public readonly common: Common
  private readonly endpoints: string[]
  private readonly fetchImpl: FetchImpl
  private readonly timeoutMs: number
  private readonly sha256: Sha256Fn
  private readonly maxResponseBytes: number
  private lastGoodEndpoint?: string

  constructor(opts: BeaconLightTransportOpts) {
    const cfg = opts.common.beaconLightClient()
    if (cfg === undefined) {
      throw EthereumJSErrorWithoutCode('beaconLightClient config not available for this chain')
    }
    this.common = opts.common
    const defaults = cfg.defaultEndpoints.map((e) => validateBeaconEndpoint(e, true))
    const override =
      opts.overrideEndpoint !== undefined
        ? validateBeaconEndpoint(opts.overrideEndpoint, opts.allowInsecureHttp === true)
        : undefined
    this.endpoints =
      override !== undefined ? [override, ...defaults.filter((e) => e !== override)] : defaults
    this.fetchImpl = opts.fetchImpl ?? globalThis.fetch.bind(globalThis)
    this.timeoutMs = opts.timeoutMs ?? 12_000
    this.sha256 = opts.sha256 ?? nobleSha256
    this.maxResponseBytes = opts.maxResponseBytes ?? MAX_BEACON_RESPONSE_BYTES
  }

  get activeEndpoint(): string | undefined {
    return this.lastGoodEndpoint
  }

  private async getJson(path: string): Promise<unknown> {
    const order = this.lastGoodEndpoint
      ? [this.lastGoodEndpoint, ...this.endpoints.filter((e) => e !== this.lastGoodEndpoint)]
      : this.endpoints
    let lastError: unknown
    for (const base of order) {
      const url = `${base}${path.startsWith('/') ? path : `/${path}`}`
      try {
        const res = await this.fetchImpl(url, {
          headers: { Accept: 'application/json' },
          signal: AbortSignal.timeout(this.timeoutMs),
        })
        if (!res.ok) {
          lastError = new Error(`HTTP ${res.status} from ${base}`)
          continue
        }
        const json = await readJsonBodyLimited(res, this.maxResponseBytes)
        this.lastGoodEndpoint = base
        return json
      } catch (e) {
        lastError = e
      }
    }
    throw EthereumJSErrorWithoutCode(
      `all beacon endpoints failed: ${(lastError as Error)?.message ?? 'unknown error'}`,
    )
  }

  async fetchBootstrap(blockRootHex: string): Promise<LightClientBootstrap> {
    const root = blockRootHex.startsWith('0x') ? blockRootHex.slice(2) : blockRootHex
    const json = await this.getJson(`/eth/v1/beacon/light_client/bootstrap/0x${root}`)
    return parseLightClientBootstrapJson(json)
  }

  async fetchUpdates(startPeriod: number, count: number): Promise<LightClientUpdate[]> {
    const json = await this.getJson(
      `/eth/v1/beacon/light_client/updates?start_period=${startPeriod}&count=${count}`,
    )
    return parseLightClientUpdatesJson(json)
  }

  async fetchFinalityUpdate(): Promise<LightClientFinalityUpdate> {
    const json = await this.getJson('/eth/v1/beacon/light_client/finality_update')
    return parseLightClientFinalityUpdateJson(json)
  }

  async fetchOptimisticUpdate(): Promise<LightClientOptimisticUpdate> {
    const json = await this.getJson('/eth/v1/beacon/light_client/optimistic_update')
    return parseLightClientOptimisticUpdateJson(json)
  }

  /** Zero-config bootstrap root from latest finality update. */
  async discoverBootstrapBlockRoot(): Promise<string> {
    const fin = await this.fetchFinalityUpdate()
    const root = hashTreeRootBeaconBlockHeader(fin.finalizedHeader.beacon, this.sha256)
    return bytesToHex(root)
  }
}
