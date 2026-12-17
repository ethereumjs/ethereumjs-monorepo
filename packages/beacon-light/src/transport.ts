import {
  EthereumJSErrorWithoutCode,
  bytesToHex,
  readResponseBytesWithLimit,
} from '@ethereumjs/util'
import { sha256 as nobleSha256 } from '@noble/hashes/sha2.js'

import { UnsupportedConsensusForkError, assertKnownConsensusForkVersion } from './proofLayout.ts'
import { hashTreeRootBeaconBlockHeader, hashTreeRootSyncCommittee } from './ssz.ts'
import {
  parseLightClientBootstrapJson,
  parseLightClientFinalityUpdateJson,
  parseLightClientOptimisticUpdateJson,
  parseLightClientUpdateJson,
  parseLightClientUpdatesJson,
} from './wire.ts'

import type { Common } from '@ethereumjs/common'
import type { Sha256Fn } from './ssz.ts'
import type {
  LightClientBootstrap,
  LightClientFinalityUpdate,
  LightClientOptimisticUpdate,
  LightClientUpdate,
} from './types.ts'

export type FetchImpl = (input: string | URL, init?: RequestInit) => Promise<Response>

export const MAX_BEACON_RESPONSE_BYTES = 2 * 1024 * 1024

export type BootstrapQuorumResult = {
  blockRoot: string
  slot: number
  agreedEndpoints: number
  totalEndpoints: number
  quorumMode: 'quorum' | 'single_endpoint'
}

export class BootstrapQuorumError extends Error {
  readonly attempts: Array<{
    endpoint: string
    blockRoot?: string
    slot?: number
    message: string
  }>

  constructor(
    message: string,
    attempts: Array<{ endpoint: string; blockRoot?: string; slot?: number; message: string }>,
  ) {
    super(message)
    this.name = 'BootstrapQuorumError'
    this.attempts = attempts
  }
}

export type BeaconLightTransportOpts = {
  common: Common
  /** Tried before `defaultEndpoints`. */
  overrideEndpoint?: string
  /** When non-empty, replaces `defaultEndpoints` (after `overrideEndpoint` prepend when set). */
  endpoints?: string[]
  /** When true, bootstrap requires matching block root across a quorum of endpoints. */
  requireQuorum?: boolean
  /** Injects test `fetch`; defaults to `globalThis.fetch` (Node ≥ 18). */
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

function normalizeBase(url: string): string {
  return url.replace(/\/+$/, '')
}

/**
 * Layer 2 — beacon REST client for `/eth/v1/beacon/light_client/*` objects.
 *
 * Fetches bootstrap, optimistic, and finality updates and parses them with the shared wire
 * helpers. Does not verify sync committee signatures — pass payloads to {@link BeaconLightClient}.
 */
export class BeaconLightTransport {
  public readonly common: Common
  private readonly endpoints: string[]
  private readonly requireQuorum: boolean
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
    const customEndpoints =
      opts.endpoints !== undefined && opts.endpoints.length > 0
        ? opts.endpoints.map((e) => validateBeaconEndpoint(e, opts.allowInsecureHttp === true))
        : undefined
    const baseList = customEndpoints ?? defaults
    this.endpoints =
      override !== undefined ? [override, ...baseList.filter((e) => e !== override)] : baseList
    this.requireQuorum = opts.requireQuorum === true
    this.fetchImpl = opts.fetchImpl ?? globalThis.fetch.bind(globalThis)
    this.timeoutMs = opts.timeoutMs ?? 12_000
    this.sha256 = opts.sha256 ?? nobleSha256
    this.maxResponseBytes = opts.maxResponseBytes ?? MAX_BEACON_RESPONSE_BYTES
  }

  get activeEndpoint(): string | undefined {
    return this.lastGoodEndpoint
  }

  get endpointCount(): number {
    return this.endpoints.length
  }

  private async getJsonFrom(
    base: string,
    path: string,
  ): Promise<{ json: unknown; consensusVersion?: string }> {
    const url = `${base}${path.startsWith('/') ? path : `/${path}`}`
    const res = await this.fetchImpl(url, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(this.timeoutMs),
    })
    if (!res.ok) {
      throw EthereumJSErrorWithoutCode(`HTTP ${res.status} from ${base}`)
    }
    const consensusVersion = res.headers.get('Eth-Consensus-Version') ?? undefined
    const body = await readResponseBytesWithLimit(res, this.maxResponseBytes)
    const json = JSON.parse(new TextDecoder().decode(body))
    return { json, consensusVersion: consensusVersion ?? undefined }
  }

  private async getJson(path: string): Promise<unknown> {
    const order = this.lastGoodEndpoint
      ? [this.lastGoodEndpoint, ...this.endpoints.filter((e) => e !== this.lastGoodEndpoint)]
      : this.endpoints
    let lastError: unknown
    for (const base of order) {
      try {
        const { json, consensusVersion } = await this.getJsonFrom(base, path)
        if (consensusVersion !== undefined && consensusVersion.length > 0) {
          assertKnownConsensusForkVersion(consensusVersion)
        }
        this.lastGoodEndpoint = base
        return json
      } catch (e) {
        if (e instanceof UnsupportedConsensusForkError) {
          throw e
        }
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

  /** Zero-config bootstrap root from latest finality update (first responding endpoint). */
  async discoverBootstrapBlockRoot(): Promise<string> {
    const result = await this.discoverBootstrapWithQuorum()
    return result.blockRoot
  }

  /** Multi-endpoint bootstrap checkpoint quorum for weak-subjectivity-safe discovery. */
  async discoverBootstrapWithQuorum(opts?: {
    minAgreement?: number
    maxEpochSkew?: number
    requireQuorum?: boolean
  }): Promise<BootstrapQuorumResult> {
    const maxEpochSkew = opts?.maxEpochSkew ?? 4
    const totalEndpoints = this.endpoints.length
    const requireQuorum = opts?.requireQuorum === true || this.requireQuorum
    const minAgreement = opts?.minAgreement ?? (totalEndpoints >= 2 || requireQuorum ? 2 : 1)

    if (totalEndpoints < 2) {
      if (requireQuorum || minAgreement > 1) {
        throw new BootstrapQuorumError('bootstrap quorum required but fewer than 2 endpoints', [])
      }
      const base = this.endpoints[0]
      if (base === undefined) {
        throw new BootstrapQuorumError('no beacon endpoints configured', [])
      }
      try {
        const { json, consensusVersion } = await this.getJsonFrom(
          base,
          '/eth/v1/beacon/light_client/finality_update',
        )
        if (consensusVersion !== undefined && consensusVersion.length > 0) {
          assertKnownConsensusForkVersion(consensusVersion)
        }
        const fin = parseLightClientFinalityUpdateJson(json)
        const root = hashTreeRootBeaconBlockHeader(fin.finalizedHeader.beacon, this.sha256)
        this.lastGoodEndpoint = base
        return {
          blockRoot: bytesToHex(root),
          slot: fin.finalizedHeader.beacon.slot,
          agreedEndpoints: 1,
          totalEndpoints: 1,
          quorumMode: 'single_endpoint',
        }
      } catch (e) {
        if (e instanceof UnsupportedConsensusForkError) {
          throw e
        }
        throw new BootstrapQuorumError((e as Error).message, [
          { endpoint: base, message: (e as Error).message },
        ])
      }
    }

    const path = '/eth/v1/beacon/light_client/finality_update'
    const settled = await Promise.allSettled(
      this.endpoints.map(async (base) => {
        const { json, consensusVersion } = await this.getJsonFrom(base, path)
        if (consensusVersion !== undefined && consensusVersion.length > 0) {
          assertKnownConsensusForkVersion(consensusVersion)
        }
        const fin = parseLightClientFinalityUpdateJson(json)
        const root = bytesToHex(
          hashTreeRootBeaconBlockHeader(fin.finalizedHeader.beacon, this.sha256),
        )
        return {
          endpoint: base,
          blockRoot: root,
          slot: fin.finalizedHeader.beacon.slot,
        }
      }),
    )

    const attempts: BootstrapQuorumError['attempts'] = []
    const successes: Array<{ endpoint: string; blockRoot: string; slot: number }> = []
    for (let i = 0; i < settled.length; i++) {
      const base = this.endpoints[i]!
      const result = settled[i]!
      if (result.status === 'fulfilled') {
        successes.push(result.value)
      } else {
        if (result.reason instanceof UnsupportedConsensusForkError) {
          throw result.reason
        }
        attempts.push({ endpoint: base, message: (result.reason as Error).message })
      }
    }

    if (successes.length === 0) {
      throw new BootstrapQuorumError('all beacon finality endpoints failed', attempts)
    }

    if (successes.length < minAgreement) {
      throw new BootstrapQuorumError(
        `bootstrap quorum not reached: ${successes.length}/${minAgreement} endpoints responded`,
        [
          ...successes.map((s) => ({
            endpoint: s.endpoint,
            blockRoot: s.blockRoot,
            slot: s.slot,
            message: 'insufficient quorum',
          })),
          ...attempts,
        ],
      )
    }

    const bySlot = new Map<number, Map<string, string[]>>()
    for (const s of successes) {
      let roots = bySlot.get(s.slot)
      if (roots === undefined) {
        roots = new Map()
        bySlot.set(s.slot, roots)
      }
      const list = roots.get(s.blockRoot) ?? []
      list.push(s.endpoint)
      roots.set(s.blockRoot, list)
    }
    for (const [slot, roots] of bySlot) {
      if (roots.size > 1) {
        throw new BootstrapQuorumError(
          `conflicting finalized roots at slot ${slot} across beacon endpoints`,
          successes.map((s) => ({
            endpoint: s.endpoint,
            blockRoot: s.blockRoot,
            slot: s.slot,
            message: 'same-slot root conflict',
          })),
        )
      }
    }

    const rootCounts = new Map<string, { count: number; slot: number; endpoints: string[] }>()
    for (const s of successes) {
      const prev = rootCounts.get(s.blockRoot)
      if (prev === undefined) {
        rootCounts.set(s.blockRoot, { count: 1, slot: s.slot, endpoints: [s.endpoint] })
      } else {
        prev.count++
        prev.endpoints.push(s.endpoint)
      }
    }

    for (const [blockRoot, info] of rootCounts) {
      if (info.count >= minAgreement) {
        this.lastGoodEndpoint = info.endpoints[0]
        return {
          blockRoot,
          slot: info.slot,
          agreedEndpoints: info.count,
          totalEndpoints,
          quorumMode: 'quorum',
        }
      }
    }

    const slotsPerEpoch = this.common.beaconLightClient()?.slotsPerEpoch ?? 32
    const slots = successes.map((s) => s.slot)
    const minSlot = Math.min(...slots)
    const maxSlot = Math.max(...slots)
    const skewEpochs = Math.floor((maxSlot - minSlot) / slotsPerEpoch)
    if (skewEpochs > maxEpochSkew) {
      throw new BootstrapQuorumError(
        `beacon endpoint finality skew ${skewEpochs} epochs exceeds max ${maxEpochSkew}`,
        successes.map((s) => ({
          endpoint: s.endpoint,
          blockRoot: s.blockRoot,
          slot: s.slot,
          message: 'epoch skew',
        })),
      )
    }

    const rMinEntry = successes.reduce((best, s) => (s.slot < best.slot ? s : best))
    const rMin = rMinEntry.blockRoot
    const bootstrapPath = `/eth/v1/beacon/light_client/bootstrap/${rMin}`
    const bootstrapSettled = await Promise.allSettled(
      successes.map(async (s) => {
        const { json, consensusVersion } = await this.getJsonFrom(s.endpoint, bootstrapPath)
        if (consensusVersion !== undefined && consensusVersion.length > 0) {
          assertKnownConsensusForkVersion(consensusVersion)
        }
        const bootstrap = parseLightClientBootstrapJson(json)
        return { endpoint: s.endpoint, bootstrap }
      }),
    )

    let headerRootHex: string | undefined
    let committeeRootHex: string | undefined
    let bootstrapAgreed = 0
    for (let i = 0; i < bootstrapSettled.length; i++) {
      const result = bootstrapSettled[i]!
      const ep = successes[i]!.endpoint
      if (result.status !== 'fulfilled') {
        if (result.reason instanceof UnsupportedConsensusForkError) {
          throw result.reason
        }
        attempts.push({
          endpoint: ep,
          message: `bootstrap cross-check failed: ${(result.reason as Error).message}`,
        })
        continue
      }
      const { bootstrap } = result.value
      const headerRoot = bytesToHex(
        hashTreeRootBeaconBlockHeader(bootstrap.header.beacon, this.sha256),
      )
      const committeeRoot = bytesToHex(
        hashTreeRootSyncCommittee(bootstrap.currentSyncCommittee, this.sha256),
      )
      if (headerRoot !== rMin) {
        throw new BootstrapQuorumError(`bootstrap header root mismatch for ${rMin}`, [
          ...attempts,
          { endpoint: ep, blockRoot: headerRoot, message: 'header root mismatch' },
        ])
      }
      if (headerRootHex === undefined) {
        headerRootHex = headerRoot
        committeeRootHex = committeeRoot
      } else if (committeeRootHex !== committeeRoot) {
        throw new BootstrapQuorumError('bootstrap sync committee root mismatch across endpoints', [
          ...attempts,
          { endpoint: ep, blockRoot: headerRoot, message: 'committee root mismatch' },
        ])
      }
      bootstrapAgreed++
    }

    if (bootstrapAgreed < minAgreement) {
      throw new BootstrapQuorumError(
        `bootstrap cross-check quorum not reached (${bootstrapAgreed}/${minAgreement})`,
        attempts,
      )
    }

    this.lastGoodEndpoint = rMinEntry.endpoint
    return {
      blockRoot: rMin,
      slot: rMinEntry.slot,
      agreedEndpoints: bootstrapAgreed,
      totalEndpoints,
      quorumMode: 'quorum',
    }
  }
}
