import * as fs from 'node:fs'
import * as path from 'node:path'

import { recordDiagnostic } from '../spine/diagnostics.ts'
import { BAL_SEGMENT_BLOCKS, segmentStart } from '../sync/balRetentionPolicy.ts'

import { sweepStaleTempFiles, writeFileAtomicDurable } from './atomicFile.ts'
import { balTailDir, readBalTailManifest } from './balTailArchive.ts'
import { networkPersistDir } from './peerBook.ts'

import type { NoticeBoard } from '../notify/board.ts'
import type { EthySpine } from '../spine/types.ts'

export type DiskPressureState = 'ok' | 'warn' | 'paused'

export type DiskPressure = {
  state: DiskPressureState
  freeBytes: number
  minBytes: number
  reclaimedBytes: number
  lastCheckedAt: number
}

const GIB = 1024 ** 3
const TICK_MS = 60_000
const TEMP_AGE_MS = 10 * 60_000

export type StatfsShape = { availableBlocks: number; blockSize: number }

export function diskWritesPaused(spine: { diskPressure?: DiskPressure }): boolean {
  return spine.diskPressure?.state === 'paused'
}

function defaultStatfs(target: string): StatfsShape {
  const st = fs.statfsSync(target)
  const availableBlocks = Number(st.bavail)
  return { availableBlocks, blockSize: st.bsize }
}

function freeBytesFromStat(st: StatfsShape): number {
  const product = BigInt(st.availableBlocks) * BigInt(st.blockSize)
  const n = Number(product)
  return Number.isSafeInteger(n) ? n : Number.MAX_SAFE_INTEGER
}

function readActiveRoots(networkDir: string): { active?: string; previous?: string } {
  const activePath = path.join(networkDir, 'active.json')
  if (!fs.existsSync(activePath)) return {}
  try {
    const doc = JSON.parse(fs.readFileSync(activePath, 'utf8')) as {
      stateRoot?: string
      previousStateRoot?: string
    }
    return { active: doc.stateRoot, previous: doc.previousStateRoot }
  } catch {
    return {}
  }
}

export type PruneOpts = {
  maxTempAgeMs: number
  modelDownloadActive?: boolean
  stillBelowWarn?: boolean
  latestBalBlock?: bigint
}

export function pruneReclaimableDiskSpace(
  dataDir: string,
  network: string,
  opts: PruneOpts,
): number {
  let reclaimed = 0
  const networkDir = networkPersistDir(dataDir, network)
  const roots = readActiveRoots(networkDir)
  const pivotsDir = path.join(networkDir, 'pivots')
  if (roots.active !== undefined && fs.existsSync(pivotsDir)) {
    for (const ent of fs.readdirSync(pivotsDir, { withFileTypes: true })) {
      if (!ent.isDirectory()) continue
      const name = ent.name
      if (name === roots.active || name === roots.previous) continue
      const full = path.join(pivotsDir, name)
      const size = dirByteSize(full)
      fs.rmSync(full, { recursive: true, force: true })
      reclaimed += size
    }
  }

  reclaimed += sweepStaleTempFiles(dataDir, {
    maxAgeMs: opts.maxTempAgeMs,
    modelParts: opts.modelDownloadActive !== true,
  })
  reclaimed += sweepStaleTempFiles(networkDir, {
    maxAgeMs: opts.maxTempAgeMs,
    modelParts: opts.modelDownloadActive !== true,
  })

  const logsDir = path.join(dataDir, 'logs')
  if (fs.existsSync(logsDir)) {
    for (const name of fs.readdirSync(logsDir)) {
      if (name.endsWith('.1.log') || name.endsWith('.1.jsonl')) {
        const p = path.join(logsDir, name)
        try {
          const st = fs.statSync(p)
          fs.unlinkSync(p)
          reclaimed += st.size
        } catch {
          // ignore
        }
      }
    }
  }

  if (
    opts.stillBelowWarn === true &&
    roots.active !== undefined &&
    opts.latestBalBlock !== undefined
  ) {
    const pivotDir = path.join(pivotsDir, roots.active)
    const tailDir = balTailDir(pivotDir)
    if (fs.existsSync(tailDir)) {
      const manifest = readBalTailManifest(pivotDir)
      const latest = opts.latestBalBlock
      const floor = latest >= 256n ? latest - 256n : 0n
      let minSeg: bigint | undefined
      for (const name of fs.readdirSync(tailDir)) {
        const m = /^seg-(\d+)\.bin$/u.exec(name)
        if (m === null) continue
        const start = BigInt(m[1]!)
        if (start + BAL_SEGMENT_BLOCKS - 1n < floor) {
          const p = path.join(tailDir, name)
          try {
            const st = fs.statSync(p)
            fs.unlinkSync(p)
            reclaimed += st.size
          } catch {
            // ignore
          }
        } else if (minSeg === undefined || start < minSeg) {
          minSeg = start
        }
      }
      if (manifest !== undefined && minSeg !== undefined) {
        const earliest = minSeg
        const buf = fs.readFileSync(path.join(tailDir, 'manifest.bin'))
        writeFileAtomicDurable(path.join(tailDir, 'manifest.bin'), buf)
        void earliest
      }
    }
  }

  return reclaimed
}

function dirByteSize(root: string): number {
  let total = 0
  const walk = (dir: string) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name)
      if (ent.isDirectory()) walk(full)
      else if (ent.isFile()) {
        try {
          total += fs.statSync(full).size
        } catch {
          // ignore
        }
      }
    }
  }
  try {
    walk(root)
  } catch {
    // ignore
  }
  return total
}

function classifyFree(free: number, minBytes: number, prev: DiskPressureState): DiskPressureState {
  if (prev === 'paused') {
    if (free < minBytes * 1.15) return 'paused'
  }
  if (free >= minBytes * 1.5) return 'ok'
  if (free >= minBytes) return 'warn'
  return 'paused'
}

export function startDiskWatchdog(opts: {
  dataDir: string
  network: string
  minDiskGb: number
  spine: EthySpine
  notices?: NoticeBoard
  statfsFn?: (path: string) => StatfsShape
  nowFn?: () => number
  intervalMs?: number
}): { checkNow(): DiskPressure; stop(): void } {
  const statfsFn = opts.statfsFn ?? defaultStatfs
  const nowFn = opts.nowFn ?? Date.now
  const intervalMs = opts.intervalMs ?? TICK_MS

  if (opts.minDiskGb === 0) {
    const off: DiskPressure = {
      state: 'ok',
      freeBytes: 0,
      minBytes: 0,
      reclaimedBytes: 0,
      lastCheckedAt: nowFn(),
    }
    opts.spine.diskPressure = off
    return {
      checkNow: () => off,
      stop: () => {},
    }
  }

  const minBytes = opts.minDiskGb * GIB
  const networkDir = networkPersistDir(opts.dataDir, opts.network)
  const statPath = fs.existsSync(networkDir) ? networkDir : opts.dataDir

  let timer: NodeJS.Timeout | undefined
  let prevState: DiskPressureState = 'ok'

  const checkNow = (): DiskPressure => {
    const freeBytes = freeBytesFromStat(statfsFn(statPath))
    let reclaimedBytes = 0
    let state = classifyFree(freeBytes, minBytes, prevState)

    if (state === 'warn' || (state !== 'paused' && freeBytes < minBytes)) {
      reclaimedBytes = pruneReclaimableDiskSpace(opts.dataDir, opts.network, {
        maxTempAgeMs: TEMP_AGE_MS,
        modelDownloadActive: opts.spine.managedAi?.phase === 'downloading',
        stillBelowWarn: state !== 'ok',
        latestBalBlock: opts.spine.lastVerifiedBlockNumber,
      })
      const after = freeBytesFromStat(statfsFn(statPath))
      state = classifyFree(after, minBytes, prevState)
      if (freeBytes < minBytes && after < minBytes) state = 'paused'
    }

    const now = nowFn()
    if (state === 'warn') {
      opts.notices?.post(
        {
          key: 'disk-warn',
          level: 'warn',
          text: `Low disk space (${(freeBytes / GIB).toFixed(2)} GiB free; floor ${opts.minDiskGb} GiB).`,
        },
        now,
      )
      recordDiagnostic(opts.spine, { subsystem: 'disk', severity: 'warn', message: 'disk warn' })
    } else {
      opts.notices?.clear('disk-warn', now)
    }

    if (state === 'paused') {
      opts.notices?.post(
        {
          key: 'disk-paused',
          level: 'alert',
          text: `Disk writes paused (${(freeBytes / GIB).toFixed(2)} GiB free; need ${opts.minDiskGb} GiB). Free space or lower --min-disk-gb.`,
        },
        now,
      )
    } else {
      opts.notices?.clear('disk-paused', now)
    }

    prevState = state
    const pressure: DiskPressure = {
      state,
      freeBytes,
      minBytes,
      reclaimedBytes,
      lastCheckedAt: nowFn(),
    }
    opts.spine.diskPressure = pressure
    return pressure
  }

  checkNow()
  timer = setInterval(checkNow, intervalMs)
  timer.unref?.()

  return {
    checkNow,
    stop: () => {
      if (timer !== undefined) clearInterval(timer)
      timer = undefined
    },
  }
}
