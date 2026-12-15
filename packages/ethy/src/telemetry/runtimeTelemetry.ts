import { type IntervalHistogram, monitorEventLoopDelay } from 'node:perf_hooks'

import type { EthySpine, RuntimeHealthSnapshot } from '../spine/types.ts'

/** Process-wide hooks for hot paths (BAL apply, custody miss) without threading refs. */
let active: RuntimeTelemetry | undefined

export function bindRuntimeTelemetry(rt: RuntimeTelemetry | undefined): void {
  active = rt
}

export function noteBalApplyMs(ms: number): void {
  active?.noteBalApplyMs(ms)
}

export function noteColdMissMs(ms: number): void {
  active?.noteColdMissMs(ms)
}

export function noteDiskReadMs(ms: number): void {
  active?.noteDiskReadMs(ms)
}

const SAMPLE_INTERVAL_MS = 5_000
const RSS_TREND_WINDOW_MS = 3_600_000

export class RuntimeTelemetry {
  private readonly eventLoop: IntervalHistogram
  private timer?: ReturnType<typeof setInterval>
  private spine?: EthySpine
  private rssSamples: Array<{ t: number; rss: number }> = []
  private lastBalApplyMs?: number
  private lastColdMissMs?: number
  private lastDiskReadMs?: number

  constructor(resolutionMs = 20) {
    this.eventLoop = monitorEventLoopDelay({ resolution: resolutionMs })
  }

  arm(spine: EthySpine): void {
    this.spine = spine
  }

  start(): void {
    if (this.timer !== undefined) return
    this.eventLoop.enable()
    this.timer = setInterval(() => this.sample(), SAMPLE_INTERVAL_MS)
    this.timer.unref?.()
    this.sample()
  }

  stop(): void {
    if (this.timer !== undefined) {
      clearInterval(this.timer)
      this.timer = undefined
    }
    this.eventLoop.disable()
  }

  /** Exposed for unit tests (no timer). */
  sampleNow(): void {
    this.sample()
  }

  noteBalApplyMs(ms: number): void {
    if (!Number.isFinite(ms) || ms < 0) return
    this.lastBalApplyMs = ms
  }

  noteColdMissMs(ms: number): void {
    if (!Number.isFinite(ms) || ms < 0) return
    this.lastColdMissMs = ms
  }

  noteDiskReadMs(ms: number): void {
    if (!Number.isFinite(ms) || ms < 0) return
    this.lastDiskReadMs = ms
  }

  private sample(): void {
    if (this.spine === undefined) return
    const mem = process.memoryUsage()
    const now = Date.now()
    this.rssSamples.push({ t: now, rss: mem.rss })
    const cutoff = now - RSS_TREND_WINDOW_MS
    while (this.rssSamples.length > 0 && this.rssSamples[0]!.t < cutoff) {
      this.rssSamples.shift()
    }

    const toMb = (n: number) => Math.round((n / (1024 * 1024)) * 10) / 10
    let rssTrendMbPerHour: number | undefined
    if (this.rssSamples.length >= 2) {
      const first = this.rssSamples[0]!
      const last = this.rssSamples[this.rssSamples.length - 1]!
      const dtH = (last.t - first.t) / RSS_TREND_WINDOW_MS
      if (dtH > 0.01) {
        rssTrendMbPerHour = Math.round(((last.rss - first.rss) / (1024 * 1024) / dtH) * 10) / 10
      }
    }

    const snap: RuntimeHealthSnapshot = {
      sampledAtMs: now,
      rssMb: toMb(mem.rss),
      heapUsedMb: toMb(mem.heapUsed),
      externalMb: toMb(mem.external),
      arrayBuffersMb: toMb(mem.arrayBuffers ?? 0),
      eventLoopP50Ms:
        this.eventLoop.percentile(50) > 0
          ? Math.round((this.eventLoop.percentile(50) / 1e6) * 100) / 100
          : undefined,
      eventLoopP99Ms:
        this.eventLoop.percentile(99) > 0
          ? Math.round((this.eventLoop.percentile(99) / 1e6) * 100) / 100
          : undefined,
      balApplyMs: this.lastBalApplyMs,
      subtreeApplyMs: this.spine.subtreeApplyMs,
      coldMissMs: this.lastColdMissMs,
      diskReadMs: this.lastDiskReadMs,
      rssTrendMbPerHour,
    }
    this.spine.runtimeHealth = snap
    this.eventLoop.reset()
  }
}
