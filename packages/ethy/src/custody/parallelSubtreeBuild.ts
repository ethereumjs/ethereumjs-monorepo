import * as fs from 'node:fs'
import { createRequire } from 'node:module'
import { availableParallelism } from 'node:os'
import * as path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Worker } from 'node:worker_threads'
import {
  type ExternalLeafStore,
  type ShardSubtreeSummary,
  assembleShardedBinaryPathRoot,
} from '@ethereumjs/mpt'
import { bytesToUnprefixedHex, hexToBytes } from '@ethereumjs/util'

import { ethyKeccak256 } from '../crypto/keccak.ts'
import { moduleUrlFromCjsFilenameOrEsmMeta } from '../net/workerModuleUrl.ts'
import { writeJsonAtomicDurable } from '../persist/atomicFile.ts'
import {
  BINARY_ACCOUNT_JOURNAL_MAGIC,
  BINARY_ACCOUNT_JOURNAL_RECORD_SIZE,
} from '../persist/journal.ts'

import { BucketSegmentEngine } from './bucketSegmentEngine.ts'
import { BucketSubtreeTrie } from './bucketSubtreeTrie.ts'
import {
  type ShardBuildRequest,
  type ShardBuildResponse,
  executeShardBuildJob,
} from './subtreeBuildWorkerEntry.ts'

import type { SnapPivotStore } from '../persist/snapStore.ts'

const CHECKPOINT_FILENAME = 'build-checkpoint.json'
const CHECKPOINT_FLUSH_EVERY = 8
/** Below this row count across journals, run the sharded bulk builder in-process to avoid worker startup cost. */
const WORKER_ROW_THRESHOLD = 4096

const parallelSubtreeBuildEsmUrl: string = import.meta.url

const PARALLEL_BUILD_MODULE_URL: string = moduleUrlFromCjsFilenameOrEsmMeta(
  typeof __filename !== 'undefined' ? __filename : undefined,
  parallelSubtreeBuildEsmUrl,
)

function resolveBuildWorkerEntry(fromModuleUrl: string): string {
  const baseDir = path.dirname(
    fromModuleUrl.startsWith('file:') ? fileURLToPath(fromModuleUrl) : fromModuleUrl,
  )
  for (const name of ['subtreeBuildWorkerEntry.ts', 'subtreeBuildWorkerEntry.js']) {
    const candidate = path.join(baseDir, name)
    if (fs.existsSync(candidate)) return candidate
  }
  return path.join(baseDir, 'subtreeBuildWorkerEntry.js')
}

function buildWorkerExecArgv(entryPath: string, fromModuleUrl: string): string[] {
  if (entryPath.endsWith('.ts')) {
    try {
      const requireFrom = fromModuleUrl.startsWith('file:')
        ? fromModuleUrl
        : pathToFileURL(fromModuleUrl).href
      createRequire(requireFrom).resolve('tsx')
      return ['--import', 'tsx']
    } catch {
      return []
    }
  }
  return []
}

export function defaultSubtreeBuildPoolSize(parallelism?: number): number {
  const p = parallelism ?? availableParallelism()
  return Math.min(6, Math.max(2, p - 2))
}

type SerializedShardSummary =
  | { kind: 'empty'; shard: number }
  | { kind: 'single'; shard: number; keyHex: string; valueHex: string }
  | {
      kind: 'branch'
      shard: number
      extHex: string
      inline: boolean
      refHex: string
    }

type BuildCheckpointFile = {
  journalSig: string
  shards: Record<string, SerializedShardSummary>
}

function serializeSummary(s: ShardSubtreeSummary): SerializedShardSummary {
  if (s.kind === 'empty') return { kind: 'empty', shard: s.shard }
  if (s.kind === 'single') {
    return {
      kind: 'single',
      shard: s.shard,
      keyHex: bytesToUnprefixedHex(s.key),
      valueHex: bytesToUnprefixedHex(s.value),
    }
  }
  return {
    kind: 'branch',
    shard: s.shard,
    extHex: bytesToUnprefixedHex(s.extNibbles),
    inline: s.branchRef.inline,
    refHex: bytesToUnprefixedHex(s.branchRef.inline ? s.branchRef.rlp : s.branchRef.hash),
  }
}

function deserializeSummary(s: SerializedShardSummary): ShardSubtreeSummary {
  if (s.kind === 'empty') return { kind: 'empty', shard: s.shard }
  if (s.kind === 'single') {
    return {
      kind: 'single',
      shard: s.shard,
      key: hexToBytes(`0x${s.keyHex}`),
      value: hexToBytes(`0x${s.valueHex}`),
    }
  }
  const refBytes = hexToBytes(`0x${s.refHex}`)
  return {
    kind: 'branch',
    shard: s.shard,
    extNibbles: s.extHex.length > 0 ? hexToBytes(`0x${s.extHex}`) : new Uint8Array(0),
    branchRef: s.inline ? { inline: true, rlp: refBytes } : { inline: false, hash: refBytes },
  }
}

function computeJournalStats(journalFiles: readonly string[]): {
  sig: string
  totalRows: number
} {
  const parts: string[] = []
  let totalRows = 0
  for (const file of journalFiles) {
    if (!fs.existsSync(file)) continue
    const st = fs.statSync(file)
    parts.push(`${path.basename(file)}:${st.size}:${Math.trunc(st.mtimeMs)}`)
    const payload = Math.max(0, st.size - BINARY_ACCOUNT_JOURNAL_MAGIC.length)
    totalRows += Math.floor(payload / BINARY_ACCOUNT_JOURNAL_RECORD_SIZE)
  }
  return { sig: parts.join('|'), totalRows }
}

function shardFilesExist(shardsDir: string, shard: number): boolean {
  const hex = (shard & 0xff).toString(16).padStart(2, '0')
  return (
    fs.existsSync(path.join(shardsDir, `s${hex}.seg`)) &&
    fs.existsSync(path.join(shardsDir, `s${hex}.idx`))
  )
}

function loadCheckpoint(shardsDir: string, expectedSig: string): Map<number, ShardSubtreeSummary> {
  const restored = new Map<number, ShardSubtreeSummary>()
  const cpPath = path.join(shardsDir, CHECKPOINT_FILENAME)
  if (!fs.existsSync(cpPath)) return restored
  try {
    const raw = JSON.parse(fs.readFileSync(cpPath, 'utf8')) as BuildCheckpointFile
    if (raw.journalSig !== expectedSig || raw.shards === undefined) return restored
    for (const entry of Object.values(raw.shards)) {
      if (typeof entry.shard !== 'number' || entry.shard < 0 || entry.shard > 255) continue
      if (entry.kind === 'branch' && !entry.inline && !shardFilesExist(shardsDir, entry.shard)) {
        continue
      }
      restored.set(entry.shard, deserializeSummary(entry))
    }
  } catch {
    return new Map()
  }
  return restored
}

function saveCheckpoint(
  shardsDir: string,
  journalSig: string,
  completed: Map<number, ShardSubtreeSummary>,
): void {
  const cpPath = path.join(shardsDir, CHECKPOINT_FILENAME)
  const shards: Record<string, SerializedShardSummary> = {}
  for (const [s, summary] of completed) {
    shards[String(s)] = serializeSummary(summary)
  }
  const body: BuildCheckpointFile = { journalSig, shards }
  writeJsonAtomicDurable(cpPath, body)
}

function removeCheckpoint(shardsDir: string): void {
  const cpPath = path.join(shardsDir, CHECKPOINT_FILENAME)
  try {
    if (fs.existsSync(cpPath)) fs.unlinkSync(cpPath)
  } catch {
    // ignore
  }
}

export type ParallelBucketSubtreeBuildOpts = {
  dataDir: string
  bucket: number
  snapStore: SnapPivotStore
  leaves?: ExternalLeafStore
  onProgress?: (pct: number) => void
  /** Override automatic worker selection (`true` forces worker threads, `false` forces in-process). */
  useWorkers?: boolean
  /** Override worker thread count (defaults to `defaultSubtreeBuildPoolSize()`). */
  poolSize?: number
}

/**
 * Build a custody bucket's `BinaryPathMPT` across all 256 independent depth-2 shards (`s00..sff`)
 * using single-pass {@link BulkShardWriter}s, parallel `worker_threads`, and per-shard checkpoint
 * resume, then assemble the ≤ 17 top-level nodes and reopen the persisted {@link BucketSubtreeTrie}.
 */
export async function buildBucketSubtreeParallel(
  opts: ParallelBucketSubtreeBuildOpts,
): Promise<BucketSubtreeTrie> {
  const shardsDir = BucketSegmentEngine.shardsDirForBucket(opts.dataDir, opts.bucket)
  fs.mkdirSync(shardsDir, { recursive: true })

  const journalFiles = opts.snapStore.accountJournalPathsForBucket(opts.bucket)
  const { sig: journalSig, totalRows } = computeJournalStats(journalFiles)
  const completed = loadCheckpoint(shardsDir, journalSig)
  const remaining: number[] = []
  for (let s = 0; s < 256; s++) {
    if (!completed.has(s)) remaining.push(s)
  }

  let lastPct = -1
  const reportProgress = () => {
    if (opts.onProgress === undefined) return
    const pct = Math.min(99, Math.floor((completed.size / 256) * 100))
    if (pct > lastPct) {
      lastPct = pct
      opts.onProgress(pct)
    }
  }
  reportProgress()

  const useWorkers = opts.useWorkers ?? totalRows >= WORKER_ROW_THRESHOLD
  const externalLeaves = opts.leaves !== undefined
  const omitLeafNodes = opts.leaves?.findByPrefix !== undefined
  let completedSinceFlush = 0

  const noteShardComplete = (summary: ShardSubtreeSummary) => {
    completed.set(summary.shard, summary)
    completedSinceFlush++
    reportProgress()
    if (completedSinceFlush >= CHECKPOINT_FLUSH_EVERY) {
      completedSinceFlush = 0
      saveCheckpoint(shardsDir, journalSig, completed)
    }
  }

  if (remaining.length > 0) {
    if (!useWorkers) {
      for (const shard of remaining) {
        const summary = await executeShardBuildJob({
          journalFiles,
          bucket: opts.bucket,
          shard,
          shardsDir,
          externalLeaves,
          omitLeafNodes,
        })
        noteShardComplete(summary)
        // Yield cooperatively between shards when running in-process.
        await new Promise<void>((r) => setImmediate(r))
      }
    } else {
      await runShardsInWorkerPool({
        shards: remaining,
        journalFiles,
        bucket: opts.bucket,
        shardsDir,
        externalLeaves,
        omitLeafNodes,
        poolSize: opts.poolSize ?? defaultSubtreeBuildPoolSize(),
        onShardComplete: noteShardComplete,
      })
    }
    if (completedSinceFlush > 0) {
      saveCheckpoint(shardsDir, journalSig, completed)
    }
  }

  // Drop any stale pre-build BucketSegmentEngine singleton so the engine opens the fresh shards.
  BucketSegmentEngine.invalidateBucketCache(opts.dataDir, opts.bucket)
  const engine = await BucketSegmentEngine.open(opts.dataDir, opts.bucket)
  await assembleShardedBinaryPathRoot([...completed.values()], {
    bucket: opts.bucket,
    store: engine.accountStore(),
    keccak256: ethyKeccak256,
    externalLeaves,
    omitLeafNodes,
  })
  removeCheckpoint(shardsDir)

  return BucketSubtreeTrie.reopen({
    bucket: opts.bucket,
    dataDir: opts.dataDir,
    leaves: opts.leaves,
  })
}

async function runShardsInWorkerPool(opts: {
  shards: readonly number[]
  journalFiles: string[]
  bucket: number
  shardsDir: string
  externalLeaves: boolean
  omitLeafNodes: boolean
  poolSize: number
  onShardComplete: (summary: ShardSubtreeSummary) => void
}): Promise<void> {
  const workerCount = Math.max(1, Math.min(opts.poolSize, opts.shards.length))
  const entry = resolveBuildWorkerEntry(PARALLEL_BUILD_MODULE_URL)
  const execArgv = buildWorkerExecArgv(entry, PARALLEL_BUILD_MODULE_URL)
  const workers: Worker[] = []
  let nextIdx = 0
  let nextReqId = 1

  const runWorkerLoop = (worker: Worker): Promise<void> =>
    new Promise<void>((resolve, reject) => {
      let currentId = -1
      const dispatchNext = () => {
        if (nextIdx >= opts.shards.length) {
          resolve()
          return
        }
        const shard = opts.shards[nextIdx++]!
        currentId = nextReqId++
        const req: ShardBuildRequest = {
          id: currentId,
          journalFiles: opts.journalFiles,
          bucket: opts.bucket,
          shard,
          shardsDir: opts.shardsDir,
          externalLeaves: opts.externalLeaves,
          omitLeafNodes: opts.omitLeafNodes,
        }
        worker.postMessage(req)
      }

      worker.on('message', (msg: ShardBuildResponse) => {
        if (msg.id !== currentId) return
        if (!msg.ok) {
          reject(new Error(msg.error))
          return
        }
        opts.onShardComplete(msg.summary)
        dispatchNext()
      })
      worker.on('error', (err) => reject(err))
      worker.on('exit', (code) => {
        if (nextIdx < opts.shards.length && code !== 0) {
          reject(new Error(`Subtree build worker exited with code ${code}`))
        }
      })
      dispatchNext()
    })

  try {
    const loops: Promise<void>[] = []
    for (let i = 0; i < workerCount; i++) {
      const w = new Worker(entry, { execArgv })
      workers.push(w)
      loops.push(runWorkerLoop(w))
    }
    await Promise.all(loops)
  } finally {
    await Promise.all(
      workers.map((w) =>
        w.terminate().catch(() => {
          // ignore
        }),
      ),
    )
  }
}
