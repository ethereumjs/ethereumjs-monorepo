import { peekBlockHeaderRlp } from '@ethereumjs/block'
import { Common, Holesky, Hoodi, Mainnet, Sepolia } from '@ethereumjs/common'

import type { ChainConfig } from '@ethereumjs/common'

import { ethyKeccak256 } from '../crypto/keccak.ts'

const CHAINS: Record<string, ChainConfig> = {
  mainnet: Mainnet,
  sepolia: Sepolia,
  hoodi: Hoodi,
  holesky: Holesky,
}

export const MAX_CLOCK_LEAD_SEC = 60

const COMMON_CACHE_MAX = 8
const commonCache = new Map<string, Common>()

export function chainConfigForNetwork(network: string): ChainConfig {
  const chain = CHAINS[network.toLowerCase()]
  if (chain === undefined) {
    throw new Error(`Unsupported network for P2P: ${network}`)
  }
  return chain
}

function scheduleIndex(common: Common, hardfork: string): number {
  const rows = common.hardforks()
  const idx = rows.findIndex((r) => r.name === hardfork)
  return idx >= 0 ? idx : 0
}

function hardforkAtTimestamp(chain: ChainConfig, nowSec: bigint): string {
  const common = new Common({ chain })
  return common.getHardforkBy({ timestamp: nowSec })
}

/** Active EL hardfork at an injectable wall-clock second (timestamp forks). */
export function activeHardforkAt(chain: ChainConfig, nowSec?: bigint): string {
  const sec = nowSec ?? BigInt(Math.floor(Date.now() / 1000))
  return hardforkAtTimestamp(chain, sec)
}

/** Active EL hardfork at the current wall-clock second. */
export function activeHardfork(chain: ChainConfig): string {
  return activeHardforkAt(chain)
}

export function nextScheduledHardfork(
  chain: ChainConfig,
  nowSec?: bigint,
): { name: string; timestamp: bigint } | null {
  const sec = nowSec ?? BigInt(Math.floor(Date.now() / 1000))
  const common = new Common({ chain })
  for (const row of common.hardforks()) {
    if (row.timestamp === undefined) continue
    const ts = typeof row.timestamp === 'bigint' ? row.timestamp : BigInt(row.timestamp)
    if (ts > sec) {
      return { name: row.name, timestamp: ts }
    }
  }
  return null
}

export function commonForBlock(
  chain: ChainConfig,
  blockNumber: bigint,
  timestamp: bigint,
  opts?: { customCrypto?: Common['customCrypto']; fallbackHardfork?: string },
): Common {
  const fallback = opts?.fallbackHardfork ?? activeHardfork(chain)
  const crypto = opts?.customCrypto ?? { keccak256: ethyKeccak256 }
  if (timestamp === 0n) {
    return new Common({ chain, hardfork: fallback, customCrypto: crypto })
  }
  const probe = new Common({ chain, hardfork: fallback, customCrypto: crypto })
  try {
    probe.setHardforkBy({ blockNumber, timestamp })
  } catch {
    probe.setHardforkBy({ timestamp })
  }
  const hf = probe.hardfork()
  if (opts?.customCrypto !== undefined) {
    return new Common({ chain, hardfork: hf, customCrypto: crypto })
  }
  const cacheKey = `${chain.name}:${hf}`
  let cached = commonCache.get(cacheKey)
  if (cached === undefined) {
    cached = new Common({ chain, hardfork: hf, customCrypto: crypto })
    if (commonCache.size >= COMMON_CACHE_MAX) {
      const first = commonCache.keys().next().value as string
      commonCache.delete(first)
    }
    commonCache.set(cacheKey, cached)
  }
  return cached
}

export function hardforkForHeaderRlp(
  headerRlp: Uint8Array,
  chain: ChainConfig,
  fallbackHardfork: string,
): string {
  const peek = peekBlockHeaderRlp(headerRlp)
  if (peek === undefined) return fallbackHardfork
  const common = commonForBlock(chain, peek.number, peek.timestamp, { fallbackHardfork })
  return common.hardfork()
}

/** EIP-2124 fork hash advertised in ETH STATUS for `hardfork`. */
export function advertisedForkHash(chain: ChainConfig, hardfork: string): string {
  return new Common({ chain, hardfork }).forkHash()
}

export type HardforkSnapshot = {
  hardfork: string
  forkHash: string
  next: { name: string; timestamp: bigint } | null
  rolloverCount: number
  triggeredAt?: bigint
}

type ChangeListener = (prev: HardforkSnapshot, next: HardforkSnapshot) => void

export class HardforkTracker {
  private readonly chain: ChainConfig
  private readonly trustWallClock: boolean
  private verifiedHeaderTimestamp = 0n
  private snapshotValue: HardforkSnapshot
  private readonly listeners = new Set<ChangeListener>()

  constructor(opts: { chain: ChainConfig; nowSec?: bigint; trustWallClock?: boolean }) {
    this.chain = opts.chain
    this.trustWallClock = opts.trustWallClock === true
    const nowSec = opts.nowSec ?? BigInt(Math.floor(Date.now() / 1000))
    const hf = activeHardforkAt(this.chain, nowSec)
    this.snapshotValue = {
      hardfork: hf,
      forkHash: advertisedForkHash(this.chain, hf),
      next: nextScheduledHardfork(this.chain, nowSec),
      rolloverCount: 0,
    }
  }

  currentHardfork(): string {
    return this.snapshotValue.hardfork
  }

  snapshot(): HardforkSnapshot {
    return {
      ...this.snapshotValue,
      next: this.snapshotValue.next ? { ...this.snapshotValue.next } : null,
    }
  }

  onChange(cb: ChangeListener): () => void {
    this.listeners.add(cb)
    return () => this.listeners.delete(cb)
  }

  private candidateHardfork(input?: {
    nowSec?: bigint
    blockNumber?: bigint
    timestamp?: bigint
  }): string {
    if (input?.timestamp !== undefined && input.timestamp > 0n) {
      if (input.blockNumber !== undefined) {
        const common = new Common({ chain: this.chain })
        try {
          common.setHardforkBy({ blockNumber: input.blockNumber, timestamp: input.timestamp })
          return common.hardfork()
        } catch {
          return activeHardforkAt(this.chain, input.timestamp)
        }
      }
      return activeHardforkAt(this.chain, input.timestamp)
    }
    let nowSec = input?.nowSec ?? BigInt(Math.floor(Date.now() / 1000))
    if (
      !this.trustWallClock &&
      this.verifiedHeaderTimestamp > 0n &&
      nowSec > this.verifiedHeaderTimestamp + BigInt(MAX_CLOCK_LEAD_SEC)
    ) {
      nowSec = this.verifiedHeaderTimestamp + BigInt(MAX_CLOCK_LEAD_SEC)
    }
    return activeHardforkAt(this.chain, nowSec)
  }

  evaluate(input?: { nowSec?: bigint; blockNumber?: bigint; timestamp?: bigint }): boolean {
    const name = this.candidateHardfork(input)
    const current = this.snapshotValue
    const chainCommon = new Common({ chain: this.chain })
    if (scheduleIndex(chainCommon, name) < scheduleIndex(chainCommon, current.hardfork)) {
      return false
    }
    if (name === current.hardfork) return false
    const prev = this.snapshot()
    const effectiveSec =
      input?.timestamp !== undefined && input.timestamp > 0n
        ? input.timestamp
        : (input?.nowSec ?? BigInt(Math.floor(Date.now() / 1000)))
    this.snapshotValue = {
      hardfork: name,
      forkHash: advertisedForkHash(this.chain, name),
      next: nextScheduledHardfork(this.chain, effectiveSec),
      rolloverCount: current.rolloverCount + 1,
      triggeredAt: input?.timestamp,
    }
    const next = this.snapshot()
    for (const cb of this.listeners) {
      try {
        cb(prev, next)
      } catch {
        // listener failures must not block rollover
      }
    }
    return true
  }

  observeVerifiedHeader(blockNumber: bigint, timestamp: bigint, nowSec?: bigint): boolean {
    if (timestamp > this.verifiedHeaderTimestamp) {
      this.verifiedHeaderTimestamp = timestamp
    }
    return this.evaluate({ blockNumber, timestamp, nowSec })
  }
}
