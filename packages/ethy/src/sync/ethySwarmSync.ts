import { EthyMessageCodes } from '@ethereumjs/devp2p'
import { RLP } from '@ethereumjs/rlp'
import {
  type BALJSONBlockAccessList,
  bigIntToUnpaddedBytes,
  bytesToBigInt,
  bytesToInt,
  bytesToUnprefixedHex,
  createBlockLevelAccessListFromRLP,
  equalsBytes,
  intToUnpaddedBytes,
} from '@ethereumjs/util'

import {
  activeHardfork,
  chainConfigForNetwork,
  hardforkForHeaderRlp,
} from '../net/chainHardfork.ts'
import { peerIdToBytes } from '../net/pivotHeader.ts'
import { diskWritesPaused } from '../persist/diskWatchdog.ts'
import { computeAccountRangeFraction, syncBucketCursorFields } from '../spine/buckets.ts'
import { setPhase } from '../spine/createSpine.ts'
import { recordDiagnostic } from '../spine/diagnostics.ts'

import { applyBlockBal, extractBlockAccessListHashFromHeaderRlp, pushBalWindow } from './balSync.ts'
import { headFieldsFromHeaderRlp, parentHashFromHeaderRlp } from './blockBundle.ts'
import { primaryCustodyBucket } from './custodyActivation.ts'
import {
  type BucketAssignment,
  type EthySeederDescriptor,
  assignBuckets,
  balApplySegments,
  bucketPivotMinMax,
  peersOnSnapshot,
  seederCoversBalRange,
} from './ethySeederSchedule.ts'
import { verifyProvenAccountChunkJob } from './snapVerifyJob.ts'
import { incrementKey32, ingestedMetaFromBinarySlab } from './syntheticPeer.ts'

import type { ChainConfig } from '@ethereumjs/common'
import type { Devp2pWorkerClient } from '@ethereumjs/devp2p'
import type { FlatStateManager } from '@ethereumjs/statemanager'
import type { ETHEconomyDataManager } from '../economy/economyDataManager.ts'
import type { SnapPivotStore } from '../persist/snapStore.ts'
import type { EthySpine, SnapBucket } from '../spine/types.ts'
import type { IngestedAccountMeta } from './accountSync.ts'
import type { SnapVerifyPool } from './snapVerifyWorker.ts'

const MAX_CHUNK_PIPELINE_SINGLE = 1
const MAX_CHUNK_PIPELINE_MULTI = 2
const MAX_TOTAL_CHUNKS_IN_FLIGHT = 16
const MAX_CHUNK_RETRIES = 2
const MAX_BAL_RANGE = 32
const ACCOUNT_SLAB_STRIDE = 136
const RATE_WINDOW_MS = 10_000

export type EthySwarmSyncOpts = {
  spine: EthySpine
  stateManager: FlatStateManager
  client: Devp2pWorkerClient
  snapStore?: SnapPivotStore
  verifyPool?: SnapVerifyPool
  /** Legacy single-seeder bootstrap (loopback tests). */
  seederPeerId?: string
  seedBucketsBitmask?: number
  chunkStateRoot?: Uint8Array
  pivotBlockNumber?: bigint
  initialSeeders?: EthySeederDescriptor[]
  initialBucketPivotBlocks?: Record<string, string>
  balThroughBlock: bigint
  onAccountsIngested?: (entries: IngestedAccountMeta[]) => void
  onBucketDone?: (bucketIndex: number) => void
  onBucketPivot?: (bucketIndex: number, pivotBlock: bigint) => void
  onAccountsComplete?: () => void
  onSwarmComplete?: () => void
  economy?: ETHEconomyDataManager
  /** Disk-only ETHY fetch into `snapStore` shadow persist root (WP-11b). */
  backgroundMode?: boolean
  /**
   * When true, write verified accounts into `stateManager`, increment `totalAccountsSynced`,
   * and emit `onAccountsIngested` / `onSlabCommitted` even when `backgroundMode` is true.
   * Defaults to `!backgroundMode`; custody background sync sets `backgroundMode: true, writeLiveState: true`.
   */
  writeLiveState?: boolean
  /** Optional hook after a verified live chunk is written (e.g., replay applied BAL blocks). */
  onSlabCommitted?: (
    chunkBlockNumber: bigint,
    rangeOrigin: Uint8Array,
    lastKey: Uint8Array,
  ) => void | Promise<void>
  skipBalCatchUp?: boolean
  persistBuckets?: SnapBucket[]
  backgroundMaxChunksInFlight?: number
  /** When set, sync only these nibble buckets (WP-16d custody background). */
  custodyBuckets?: number[]
  /** Live EL hardfork name (WP-23a); defaults to spine.activeHardfork. */
  hardforkSource?: () => string
  /** Optional ChainConfig for custom/dev networks (WP-23a). */
  chain?: ChainConfig
}

type ManifestEntry = {
  originHash: Uint8Array
  lastHash: Uint8Array
  hasRight: number
}

type ChunkFlight = {
  bucketIndex: number
  originHash: Uint8Array
  originIndex: number
  reqId: bigint
  peerId: string
  chunkStateRoot: Uint8Array
}

type VerifiedChunkCommit = {
  bucketIndex: number
  originHash: Uint8Array
  originIndex: number
  doneKey: string
  peerId: string
  chunkStateRoot: Uint8Array
  chunkBlockNumber: bigint
  proofCopy: Uint8Array[]
  bucketSlab: Uint8Array
  bucketCount: number
  rangeOrigin?: Uint8Array
  lastKey?: Uint8Array
  hasRight: boolean
}

function asBytes(v: unknown): Uint8Array | undefined {
  return v instanceof Uint8Array ? v : undefined
}

function parseBucketManifest(payload: Uint8Array):
  | {
      reqId: bigint
      bucketIndex: number
      entries: ManifestEntry[]
      hasMore: boolean
    }
  | undefined {
  let decoded: unknown
  try {
    decoded = RLP.decode(payload)
  } catch {
    return undefined
  }
  if (!Array.isArray(decoded) || decoded.length < 3) return undefined
  const reqIdRaw = decoded[0]
  const bucketRaw = decoded[1]
  const entriesRaw = decoded[2]
  if (!(reqIdRaw instanceof Uint8Array) || !(bucketRaw instanceof Uint8Array)) return undefined
  if (!Array.isArray(entriesRaw)) return undefined
  const entries: ManifestEntry[] = []
  for (const row of entriesRaw) {
    if (!Array.isArray(row) || row.length < 3) continue
    const origin = asBytes(row[0])
    const last = asBytes(row[1])
    const hasRightRaw = row[2]
    if (origin === undefined || last === undefined) continue
    const hasRight =
      hasRightRaw instanceof Uint8Array && hasRightRaw.length > 0 ? bytesToInt(hasRightRaw) : 0
    entries.push({ originHash: origin, lastHash: last, hasRight })
  }
  let hasMore = false
  if (decoded.length >= 4) {
    const flag = decoded[3]
    if (flag instanceof Uint8Array) {
      hasMore = flag.length > 0 && bytesToInt(flag) !== 0
    }
  }
  return {
    reqId: bytesToBigInt(reqIdRaw),
    bucketIndex: bytesToInt(bucketRaw),
    entries,
    hasMore,
  }
}

function parseProvenAccountChunk(payload: Uint8Array):
  | {
      reqId: bigint
      bucketIndex: number
      originHash: Uint8Array
      lastHash: Uint8Array
      hasRight: number
      chunkStateRoot: Uint8Array
      chunkBlockNumber: bigint
      binaryAccountsSlab: Uint8Array
      proofNodes: Uint8Array[]
    }
  | undefined {
  let decoded: unknown
  try {
    decoded = RLP.decode(payload)
  } catch {
    return undefined
  }
  if (!Array.isArray(decoded) || decoded.length < 9) return undefined
  const reqIdRaw = decoded[0]
  const bucketRaw = decoded[1]
  const origin = asBytes(decoded[2])
  const last = asBytes(decoded[3])
  const hasRightRaw = decoded[4]
  const root = asBytes(decoded[5])
  const blockRaw = decoded[6]
  const slab = asBytes(decoded[7])
  const proofRaw = decoded[8]
  if (
    !(reqIdRaw instanceof Uint8Array) ||
    !(bucketRaw instanceof Uint8Array) ||
    origin === undefined ||
    last === undefined ||
    root === undefined ||
    slab === undefined ||
    !(blockRaw instanceof Uint8Array)
  ) {
    return undefined
  }
  if (!Array.isArray(proofRaw)) return undefined
  const proofNodes: Uint8Array[] = []
  for (const node of proofRaw) {
    if (!(node instanceof Uint8Array)) return undefined
    proofNodes.push(node)
  }
  const hasRight =
    hasRightRaw instanceof Uint8Array && hasRightRaw.length > 0 ? bytesToInt(hasRightRaw) : 0
  return {
    reqId: bytesToBigInt(reqIdRaw),
    bucketIndex: bytesToInt(bucketRaw),
    originHash: origin,
    lastHash: last,
    hasRight,
    chunkStateRoot: root,
    chunkBlockNumber: bytesToBigInt(blockRaw),
    binaryAccountsSlab: slab,
    proofNodes,
  }
}

type ParsedBalRange = {
  reqId: bigint
  blocks: Array<{
    blockNumber: bigint
    headerRlp: Uint8Array
    balRlp: Uint8Array
  }>
}

function parseBalRange(payload: Uint8Array): ParsedBalRange | undefined {
  let decoded: unknown
  try {
    decoded = RLP.decode(payload)
  } catch {
    return undefined
  }
  if (!Array.isArray(decoded) || decoded.length < 2) return undefined
  const reqIdRaw = decoded[0]
  if (!(reqIdRaw instanceof Uint8Array)) return undefined
  let reqId: bigint
  try {
    reqId = bytesToBigInt(reqIdRaw)
  } catch {
    return undefined
  }
  const rows = decoded[1]
  if (!Array.isArray(rows)) return undefined
  const out: Array<{ blockNumber: bigint; headerRlp: Uint8Array; balRlp: Uint8Array }> = []
  for (const row of rows) {
    if (!Array.isArray(row) || row.length < 3) continue
    const numRaw = row[0]
    const header = asBytes(row[1])
    const bal = asBytes(row[2])
    if (!(numRaw instanceof Uint8Array) || header === undefined || bal === undefined) continue
    out.push({
      blockNumber: bytesToBigInt(numRaw),
      headerRlp: header,
      balRlp: bal,
    })
  }
  return { reqId, blocks: out }
}

type BalFlight = {
  reqId: bigint
  peerId: string
  startBlock: bigint
  count: number
  prevBlockHash: Uint8Array
}

function filterSlabToBucket(slab: Uint8Array, bucketIndex: number): Uint8Array {
  let allMatch = true
  let matchCount = 0
  for (let off = 0; off + ACCOUNT_SLAB_STRIDE <= slab.length; off += ACCOUNT_SLAB_STRIDE) {
    if (slab[off]! >> 4 === bucketIndex) {
      matchCount++
    } else {
      allMatch = false
    }
  }
  if (allMatch) return slab
  if (matchCount === 0) return new Uint8Array(0)
  const out = new Uint8Array(matchCount * ACCOUNT_SLAB_STRIDE)
  let outOff = 0
  for (let off = 0; off + ACCOUNT_SLAB_STRIDE <= slab.length; off += ACCOUNT_SLAB_STRIDE) {
    if (slab[off]! >> 4 === bucketIndex) {
      out.set(slab.subarray(off, off + ACCOUNT_SLAB_STRIDE), outOff)
      outOff += ACCOUNT_SLAB_STRIDE
    }
  }
  return out
}

export class EthySwarmSynchronizer {
  private readonly opts: EthySwarmSyncOpts
  private readonly seeders = new Map<string, EthySeederDescriptor>()
  private bucketAssignments = new Map<number, BucketAssignment>()
  private readonly bucketPivotBlocks = Array.from({ length: 16 }, () => 0n)
  private crossSnapshot = false
  private readonly chunkPeerRoundRobin = new Map<string, number>()
  private balPeerRoundRobin = 0
  private nextReqId = 1n
  private readonly chunkFlights = new Map<string, ChunkFlight>()
  private readonly manifestRequested = new Set<number>()
  private readonly manifestOrigins = new Map<number, Uint8Array[]>()
  private readonly manifestPaging = new Map<number, Uint8Array[]>()
  private readonly pendingManifestReqId = new Map<number, bigint>()
  private readonly nextOriginCursor = new Map<number, number>()
  private readonly nextCommitCursor = new Map<number, number>()
  private readonly reorderBuffers = new Map<number, Map<number, VerifiedChunkCommit>>()
  private readonly retryQueue = new Map<
    number,
    Array<{ originHash: Uint8Array; originIndex: number }>
  >()
  private readonly chunkRetries = new Map<string, number>()
  private readonly chunksDone = new Set<string>()
  private readonly bucketDoneCount = new Map<number, number>()
  private readonly bucketsDone = new Set<number>()
  private roundRobinBucket = 0
  private expectedManifestCount = 0
  private manifestsLogged = false
  private started = false
  private balNext: bigint
  private balInFlight = false
  private balFlight: BalFlight | undefined
  private balChainTipHash: Uint8Array | undefined
  private lastBalBatchAt = 0
  private accountsPassComplete = false
  private stopped = false
  private lastRateAt = Date.now()
  private lastAccountCount = 0
  private readonly rateSamples: Array<{ at: number; count: number }> = []
  private readonly maxChunksInFlight: number

  constructor(opts: EthySwarmSyncOpts) {
    this.opts = opts
    this.maxChunksInFlight =
      opts.backgroundMode === true
        ? (opts.backgroundMaxChunksInFlight ?? 4)
        : MAX_TOTAL_CHUNKS_IN_FLIGHT
    const anchor = opts.pivotBlockNumber ?? 0n
    this.balNext =
      opts.spine.lastVerifiedBlockNumber !== undefined &&
      opts.spine.lastVerifiedBlockNumber > anchor
        ? opts.spine.lastVerifiedBlockNumber + 1n
        : anchor + 1n
    if (opts.initialBucketPivotBlocks !== undefined) {
      for (let b = 0; b < 16; b++) {
        const raw =
          opts.initialBucketPivotBlocks[b.toString(16)] ??
          opts.initialBucketPivotBlocks[b.toString(10)]
        if (raw !== undefined) {
          this.bucketPivotBlocks[b] = BigInt(raw)
        }
      }
    }
    this.lastAccountCount = opts.spine.totalAccountsSynced
    for (const b of opts.spine.snapBuckets) {
      if (b.status === 'done') {
        this.bucketsDone.add(b.index)
      }
    }
    if (opts.initialSeeders !== undefined) {
      for (const s of opts.initialSeeders) this.upsertSeeder(s)
    } else if (
      opts.seederPeerId !== undefined &&
      opts.chunkStateRoot !== undefined &&
      opts.pivotBlockNumber !== undefined &&
      opts.seedBucketsBitmask !== undefined
    ) {
      this.upsertSeeder({
        peerId: opts.seederPeerId,
        basePivotRoot: opts.chunkStateRoot,
        basePivotBlock: opts.pivotBlockNumber,
        bucketsBitmask: opts.seedBucketsBitmask,
        balEarliestBlock: opts.pivotBlockNumber,
        balLatestBlock: opts.balThroughBlock,
      })
    }
  }

  upsertSeeder(seeder: EthySeederDescriptor): void {
    this.seeders.set(seeder.peerId.toLowerCase(), seeder)
    this.rebuildAssignments()
  }

  /** Chunk sync progress `0..100` for one bucket once its manifest has arrived. */
  bucketSyncPct(bucketIndex: number): number | undefined {
    if (this.bucketsDone.has(bucketIndex)) return 100
    const origins = this.manifestOrigins.get(bucketIndex)
    if (origins === undefined || origins.length === 0) return undefined
    const done = this.bucketDoneCount.get(bucketIndex) ?? 0
    return Math.min(99, Math.round((done / origins.length) * 100))
  }

  removeSeeder(peerId: string): void {
    this.seeders.delete(peerId.toLowerCase())
    this.rebuildAssignments()
  }

  syncSeeders(seeders: EthySeederDescriptor[]): void {
    const nextIds = new Set(seeders.map((s) => s.peerId.toLowerCase()))
    for (const id of [...this.seeders.keys()]) {
      if (!nextIds.has(id)) {
        this.seeders.delete(id)
      }
    }
    for (const s of seeders) {
      this.seeders.set(s.peerId.toLowerCase(), s)
    }
    this.rebuildAssignments()
  }

  getBucketPivotBlocks(): readonly bigint[] {
    return this.bucketPivotBlocks
  }

  private persistBuckets(): SnapBucket[] {
    return this.opts.persistBuckets ?? this.opts.spine.snapBuckets
  }

  getAnchorPivotBlock(): bigint {
    const { bMin } = bucketPivotMinMax(this.bucketPivotBlocks)
    if (bMin > 0n) return bMin
    const first = this.seeders.values().next().value
    return first?.basePivotBlock ?? this.opts.pivotBlockNumber ?? 0n
  }

  private rebuildAssignments(): void {
    const load = new Map<string, number>()
    for (const flight of this.chunkFlights.values()) {
      load.set(flight.peerId, (load.get(flight.peerId) ?? 0) + 1)
    }
    const allSeeders = [...this.seeders.values()]
    const assigned = assignBuckets(allSeeders, load)
    if (assigned === undefined) return

    for (let b = 0; b < 16; b++) {
      if (!this.bucketInCustody(b)) continue
      const existing = this.bucketAssignments.get(b)
      const bucketLocked =
        this.manifestOrigins.has(b) ||
        this.bucketsDone.has(b) ||
        (this.bucketDoneCount.get(b) ?? 0) > 0
      if (existing !== undefined && bucketLocked) {
        const matchingPeers = peersOnSnapshot(
          allSeeders,
          existing.basePivotBlock,
          existing.basePivotRoot,
        )
        if (matchingPeers.length > 0) {
          this.bucketAssignments.set(b, {
            peerId: matchingPeers[0]!.peerId,
            basePivotBlock: existing.basePivotBlock,
            basePivotRoot: existing.basePivotRoot,
          })
          continue
        }
      }
      const nextAssign = assigned.assignments.get(b)
      if (nextAssign !== undefined) {
        this.bucketAssignments.set(b, nextAssign)
        if (this.bucketPivotBlocks[b] === 0n || !bucketLocked) {
          this.bucketPivotBlocks[b] = assigned.bucketPivotBlocks[b] ?? 0n
        }
      }
    }
    const { uniform } = bucketPivotMinMax(this.bucketPivotBlocks)
    this.crossSnapshot = !uniform

    if (this.started && !this.stopped && !this.accountsPassComplete) {
      const mask = this.seedMaskUnion()
      for (let b = 0; b < 16; b++) {
        if (!this.bucketInCustody(b)) continue
        if ((mask & (1 << b)) === 0) continue
        if (this.bucketsDone.has(b) || this.manifestRequested.has(b)) continue
        this.requestManifest(b)
      }
      this.pumpAllBuckets()
    }
  }

  private seedMaskUnion(): number {
    let mask = 0
    for (const s of this.seeders.values()) mask |= s.bucketsBitmask
    return mask
  }

  private bucketInCustody(bucketIndex: number): boolean {
    const list = this.opts.custodyBuckets
    if (list !== undefined && list.length > 0 && !list.includes(bucketIndex)) return false
    if (this.opts.backgroundMode === true) {
      const snapGap = this.opts.spine.custodySnapGapFillBuckets
      if (snapGap !== undefined && snapGap.includes(bucketIndex)) return false
    }
    if (list === undefined || list.length === 0) return true
    return list.includes(bucketIndex)
  }

  private requiredBuckets(): number[] {
    const list = this.opts.custodyBuckets
    if (list === undefined || list.length === 0) {
      return Array.from({ length: 16 }, (_, i) => i)
    }
    return [...list]
  }

  private assignmentForBucket(bucketIndex: number): BucketAssignment | undefined {
    return this.bucketAssignments.get(bucketIndex)
  }

  private maxPipelineForBucket(bucketIndex: number): number {
    const a = this.assignmentForBucket(bucketIndex)
    if (a === undefined) return MAX_CHUNK_PIPELINE_SINGLE
    const n = peersOnSnapshot([...this.seeders.values()], a.basePivotBlock, a.basePivotRoot).length
    return n > 1 ? MAX_CHUNK_PIPELINE_MULTI : MAX_CHUNK_PIPELINE_SINGLE
  }

  private pickChunkPeer(bucketIndex: number, snapshotKey: string): string | undefined {
    const a = this.assignmentForBucket(bucketIndex)
    if (a === undefined) return undefined
    const peers = peersOnSnapshot([...this.seeders.values()], a.basePivotBlock, a.basePivotRoot)
    if (peers.length === 0) return a.peerId
    if (peers.length === 1) return peers[0]!.peerId
    const idx = this.chunkPeerRoundRobin.get(snapshotKey) ?? 0
    const peer = peers[idx % peers.length]!
    this.chunkPeerRoundRobin.set(snapshotKey, (idx + 1) % peers.length)
    return peer.peerId
  }

  private pickBalPeer(fromBlock: bigint, count: bigint): string | undefined {
    const all = [...this.seeders.values()]
    let candidates = all.filter((s) => seederCoversBalRange(s, fromBlock, count))
    if (candidates.length === 0) {
      candidates = all.filter(
        (s) => s.balEarliestBlock <= fromBlock && s.balLatestBlock >= fromBlock,
      )
    }
    if (candidates.length === 0) return undefined
    const peer = candidates[this.balPeerRoundRobin % candidates.length]!
    this.balPeerRoundRobin = (this.balPeerRoundRobin + 1) % candidates.length
    return peer.peerId
  }

  start(): void {
    this.started = true
    this.rebuildAssignments()
    const mask = this.seedMaskUnion()
    let seededCount = 0
    for (let b = 0; b < 16; b++) {
      if (!this.bucketInCustody(b)) continue
      if ((mask & (1 << b)) === 0) continue
      if (this.bucketsDone.has(b)) continue
      seededCount++
    }
    this.expectedManifestCount = seededCount
    if (seededCount === 0) {
      this.maybeFinishAccountsPass()
      return
    }
    recordDiagnostic(this.opts.spine, {
      subsystem: 'ethy',
      severity: 'info',
      message: `ETHY swarm sync started at pivot #${this.getAnchorPivotBlock().toString()} (${seededCount}/16 buckets, ${this.seeders.size} seeders)`,
    })
    for (let b = 0; b < 16; b++) {
      if (!this.bucketInCustody(b)) continue
      if ((mask & (1 << b)) === 0) continue
      if (this.bucketsDone.has(b)) continue
      this.requestManifest(b)
    }
  }

  /** Re-evaluate custody bucket eligibility when SNAP gap-fill yields a bucket back to ETHY/0. */
  refreshCustodyScope(): void {
    if (!this.started || this.stopped) return
    if (
      this.opts.backgroundMode === true &&
      this.requiredBuckets().some((b) => this.bucketInCustody(b) && !this.bucketsDone.has(b))
    ) {
      this.accountsPassComplete = false
    }
    this.rebuildAssignments()
  }

  stop(): void {
    this.stopped = true
  }

  isActive(): boolean {
    if (this.stopped) return false
    if (!this.accountsPassComplete) return true
    return this.balNext <= this.opts.balThroughBlock
  }

  handleMessage(peerId: string, code: number, payload: Uint8Array): void {
    if (this.stopped || !this.seeders.has(peerId.toLowerCase())) return
    if (code === EthyMessageCodes.BUCKET_MANIFEST) {
      void this.onBucketManifest(payload)
      return
    }
    if (code === EthyMessageCodes.PROVEN_ACCOUNT_CHUNK) {
      void this.onProvenChunk(payload)
      return
    }
    if (code === EthyMessageCodes.BAL_RANGE) {
      void this.onBalRange(peerId, payload)
    }
  }

  private flightKey(reqId: bigint): string {
    return reqId.toString()
  }

  private chunkDoneKey(bucket: number, origin: Uint8Array): string {
    return `${bucket}:${bytesToUnprefixedHex(origin)}`
  }

  private requestManifest(bucketIndex: number, afterOriginHash?: Uint8Array): void {
    const assign = this.assignmentForBucket(bucketIndex)
    const peerId = assign?.peerId
    if (peerId === undefined) return
    if (afterOriginHash === undefined) {
      this.manifestRequested.add(bucketIndex)
      this.manifestPaging.set(bucketIndex, [])
    }
    const reqId = this.nextReqId++
    this.pendingManifestReqId.set(bucketIndex, reqId)
    const tail: unknown[] = [bigIntToUnpaddedBytes(reqId), intToUnpaddedBytes(bucketIndex)]
    if (afterOriginHash !== undefined) {
      tail.push(afterOriginHash, intToUnpaddedBytes(2048))
    }
    const payload = RLP.encode(tail as never)
    this.opts.client.sendEthyMessage(
      peerIdToBytes(peerId),
      EthyMessageCodes.GET_BUCKET_MANIFEST,
      payload,
    )
  }

  private pumpChunks(bucketIndex: number): boolean {
    if (this.stopped || this.bucketsDone.has(bucketIndex)) return false
    if (this.chunkFlights.size >= this.maxChunksInFlight) return false
    const all = this.manifestOrigins.get(bucketIndex)
    if (all === undefined || all.length === 0) return false
    let inFlight = 0
    for (const flight of this.chunkFlights.values()) {
      if (flight.bucketIndex === bucketIndex) inFlight++
    }
    if (inFlight >= this.maxPipelineForBucket(bucketIndex)) return false

    let sentAny = false
    const retries = this.retryQueue.get(bucketIndex)
    while (
      inFlight < this.maxPipelineForBucket(bucketIndex) &&
      this.chunkFlights.size < this.maxChunksInFlight &&
      retries !== undefined &&
      retries.length > 0
    ) {
      const retry = retries.shift()!
      if (this.chunksDone.has(this.chunkDoneKey(bucketIndex, retry.originHash))) continue
      const alreadyQueued = [...this.chunkFlights.values()].some(
        (f) => f.bucketIndex === bucketIndex && equalsBytes(f.originHash, retry.originHash),
      )
      if (alreadyQueued) continue
      this.sendChunkRequest(bucketIndex, retry.originHash, retry.originIndex)
      inFlight++
      sentAny = true
    }

    let cursor = this.nextOriginCursor.get(bucketIndex) ?? 0
    while (
      inFlight < this.maxPipelineForBucket(bucketIndex) &&
      this.chunkFlights.size < this.maxChunksInFlight &&
      cursor < all.length
    ) {
      const originIndex = cursor
      const origin = all[cursor]!
      cursor++
      if (this.chunksDone.has(this.chunkDoneKey(bucketIndex, origin))) continue
      const alreadyQueued = [...this.chunkFlights.values()].some(
        (f) => f.bucketIndex === bucketIndex && equalsBytes(f.originHash, origin),
      )
      if (alreadyQueued) continue
      this.sendChunkRequest(bucketIndex, origin, originIndex)
      inFlight++
      sentAny = true
    }
    this.nextOriginCursor.set(bucketIndex, cursor)
    return sentAny
  }

  private sendChunkRequest(bucketIndex: number, origin: Uint8Array, originIndex: number): void {
    const assign = this.assignmentForBucket(bucketIndex)
    if (assign === undefined) return
    const snapKey = `${assign.basePivotBlock}:${bytesToUnprefixedHex(assign.basePivotRoot)}`
    const peerId = this.pickChunkPeer(bucketIndex, snapKey)
    if (peerId === undefined) return
    const reqId = this.nextReqId++
    const payload = RLP.encode([
      bigIntToUnpaddedBytes(reqId),
      intToUnpaddedBytes(bucketIndex),
      origin,
    ] as never)
    this.opts.client.sendEthyMessage(
      peerIdToBytes(peerId),
      EthyMessageCodes.GET_PROVEN_ACCOUNT_CHUNK,
      payload,
    )
    this.chunkFlights.set(this.flightKey(reqId), {
      bucketIndex,
      originHash: origin,
      originIndex,
      reqId,
      peerId,
      chunkStateRoot: new Uint8Array(assign.basePivotRoot),
    })
  }

  private seedersForBucket(bucket: number): number {
    let n = 0
    for (const s of this.seeders.values()) {
      if ((s.bucketsBitmask & (1 << bucket)) !== 0) n++
    }
    return n
  }

  private pumpAllBuckets(): void {
    if (this.stopped || this.accountsPassComplete) return
    const required = this.requiredBuckets()
    const primary = primaryCustodyBucket(required, this.opts.spine, (b) => this.seedersForBucket(b))
    const order =
      primary !== undefined ? [primary, ...required.filter((b) => b !== primary)] : [...required]
    for (let pass = 0; pass < 2; pass++) {
      for (const b of order) {
        if (this.chunkFlights.size >= this.maxChunksInFlight) return
        if ((this.seedMaskUnion() & (1 << b)) === 0) continue
        if (!this.bucketInCustody(b)) continue
        if (this.bucketsDone.has(b)) continue
        this.pumpChunks(b)
      }
    }
  }

  private async onBucketManifest(payload: Uint8Array): Promise<void> {
    const parsed = parseBucketManifest(payload)
    if (parsed === undefined) return
    const expectedReqId = this.pendingManifestReqId.get(parsed.bucketIndex)
    if (expectedReqId !== undefined && parsed.reqId !== expectedReqId) return
    if (expectedReqId === undefined && this.manifestOrigins.has(parsed.bucketIndex)) return
    const prev = this.manifestPaging.get(parsed.bucketIndex) ?? []
    const seen = new Set(prev.map((o) => bytesToUnprefixedHex(o)))
    const pageOrigins: Uint8Array[] = []
    for (const e of parsed.entries) {
      const hex = bytesToUnprefixedHex(e.originHash)
      if (seen.has(hex)) continue
      seen.add(hex)
      pageOrigins.push(new Uint8Array(e.originHash))
    }
    const origins = prev.concat(pageOrigins)
    if (parsed.hasMore && pageOrigins.length > 0) {
      this.manifestPaging.set(parsed.bucketIndex, origins)
      const last = pageOrigins[pageOrigins.length - 1]!
      this.requestManifest(parsed.bucketIndex, last)
      return
    }
    this.pendingManifestReqId.delete(parsed.bucketIndex)
    this.manifestPaging.delete(parsed.bucketIndex)
    this.manifestOrigins.set(parsed.bucketIndex, origins)
    this.nextOriginCursor.set(parsed.bucketIndex, 0)
    this.nextCommitCursor.set(parsed.bucketIndex, 0)
    this.reorderBuffers.set(parsed.bucketIndex, new Map())
    this.bucketDoneCount.set(parsed.bucketIndex, 0)
    if (
      !this.manifestsLogged &&
      this.expectedManifestCount > 0 &&
      this.manifestOrigins.size >= this.expectedManifestCount
    ) {
      this.manifestsLogged = true
      let totalChunks = 0
      for (const list of this.manifestOrigins.values()) totalChunks += list.length
      recordDiagnostic(this.opts.spine, {
        subsystem: 'ethy',
        severity: 'info',
        message: `ETHY manifests received: ${totalChunks.toLocaleString('en-US')} chunks across ${this.manifestOrigins.size} buckets`,
      })
    }
    if (origins.length === 0) {
      const bucket = this.opts.spine.snapBuckets[parsed.bucketIndex]
      if (bucket !== undefined && !this.bucketsDone.has(parsed.bucketIndex)) {
        this.bucketsDone.add(parsed.bucketIndex)
        bucket.status = 'done'
        bucket.subRanges = []
        syncBucketCursorFields(bucket)
        this.opts.onBucketDone?.(parsed.bucketIndex)
        const pb = this.bucketPivotBlocks[parsed.bucketIndex]
        if (pb > 0n) this.opts.onBucketPivot?.(parsed.bucketIndex, pb)
      }
      this.maybeFinishAccountsPass()
      return
    }
    const bucket = this.opts.spine.snapBuckets[parsed.bucketIndex]
    const assign = this.assignmentForBucket(parsed.bucketIndex)
    if (bucket !== undefined && bucket.status === 'pending') {
      bucket.status = 'syncing'
      if (assign !== undefined) bucket.assignedPeerId = assign.peerId
    }
    this.pumpAllBuckets()
  }

  private async onProvenChunk(payload: Uint8Array): Promise<void> {
    const parsed = parseProvenAccountChunk(payload)
    if (parsed === undefined) return
    const flight = this.chunkFlights.get(this.flightKey(parsed.reqId))
    if (flight === undefined || flight.bucketIndex !== parsed.bucketIndex) {
      return
    }
    this.chunkFlights.delete(this.flightKey(parsed.reqId))
    const doneKey = this.chunkDoneKey(flight.bucketIndex, flight.originHash)
    if (!equalsBytes(parsed.chunkStateRoot, flight.chunkStateRoot)) {
      this.noteChunkFailure(
        flight.bucketIndex,
        flight.originHash,
        flight.originIndex,
        doneKey,
        'chunk state root mismatch',
      )
      return
    }
    if (!equalsBytes(parsed.originHash, flight.originHash)) {
      this.noteChunkFailure(
        flight.bucketIndex,
        flight.originHash,
        flight.originIndex,
        doneKey,
        'chunk origin hash mismatch',
      )
      return
    }
    if (parsed.binaryAccountsSlab.length === 0) {
      this.noteChunkFailure(
        flight.bucketIndex,
        flight.originHash,
        flight.originIndex,
        doneKey,
        'empty proven chunk',
      )
      return
    }
    const proofCopy = parsed.proofNodes.map((n) => {
      const c = new Uint8Array(n.length)
      c.set(n)
      return c
    })
    const verifyArgs = {
      chunkStateRoot: flight.chunkStateRoot,
      originHash: flight.originHash,
      binaryAccountsSlab: parsed.binaryAccountsSlab,
      proofNodes: proofCopy,
      hasRightHint: parsed.hasRight !== 0,
    }
    let result: Awaited<ReturnType<typeof verifyProvenAccountChunkJob>>
    try {
      result =
        this.opts.verifyPool !== undefined
          ? await this.opts.verifyPool.verifyProvenAccountChunk(verifyArgs)
          : await verifyProvenAccountChunkJob(verifyArgs)
    } catch {
      return
    }
    if (this.stopped) return
    if (!result.ok || result.slab === undefined || result.count === 0) {
      this.noteChunkFailure(
        parsed.bucketIndex,
        parsed.originHash,
        flight.originIndex,
        doneKey,
        result.reason ?? 'ETHY proven chunk verify failed',
      )
      return
    }
    if (parsed.chunkBlockNumber > 0n && (this.bucketPivotBlocks[parsed.bucketIndex] ?? 0n) === 0n) {
      this.bucketPivotBlocks[parsed.bucketIndex] = parsed.chunkBlockNumber
      const { uniform } = bucketPivotMinMax(this.bucketPivotBlocks)
      this.crossSnapshot = !uniform
    }
    const bucketSlab = filterSlabToBucket(result.slab, parsed.bucketIndex)
    const bucketCount = bucketSlab.length / ACCOUNT_SLAB_STRIDE
    let reorder = this.reorderBuffers.get(parsed.bucketIndex)
    if (reorder === undefined) {
      reorder = new Map()
      this.reorderBuffers.set(parsed.bucketIndex, reorder)
    }
    reorder.set(flight.originIndex, {
      bucketIndex: parsed.bucketIndex,
      originHash: parsed.originHash,
      originIndex: flight.originIndex,
      doneKey,
      peerId: flight.peerId,
      chunkStateRoot: parsed.chunkStateRoot,
      chunkBlockNumber: parsed.chunkBlockNumber,
      proofCopy,
      bucketSlab,
      bucketCount,
      rangeOrigin: result.rangeOrigin,
      lastKey: result.lastKey,
      hasRight: result.hasRight,
    })
    this.flushOrderedBucketCommits(parsed.bucketIndex)
    this.pumpAllBuckets()
    this.maybeFinishAccountsPass()
  }

  private flushOrderedBucketCommits(bucketIndex: number): void {
    const reorder = this.reorderBuffers.get(bucketIndex)
    if (reorder === undefined || reorder.size === 0) return
    let nextIdx = this.nextCommitCursor.get(bucketIndex) ?? 0
    while (reorder.has(nextIdx)) {
      const item = reorder.get(nextIdx)!
      reorder.delete(nextIdx)
      nextIdx++
      this.nextCommitCursor.set(bucketIndex, nextIdx)
      this.commitVerifiedChunk(item)
    }
  }

  private commitVerifiedChunk(item: VerifiedChunkCommit): void {
    const {
      bucketIndex,
      doneKey,
      peerId,
      chunkStateRoot,
      chunkBlockNumber,
      proofCopy,
      bucketSlab,
      bucketCount,
      rangeOrigin,
      lastKey,
      hasRight,
    } = item
    const ingestLive = this.opts.writeLiveState ?? this.opts.backgroundMode !== true
    if (bucketSlab.length > 0 && ingestLive) {
      if (
        this.opts.snapStore !== undefined &&
        this.opts.snapStore.enabled &&
        this.opts.stateManager.residentAccountCount() >= 450_000
      ) {
        this.opts.stateManager.setSyncedAccountCount(
          this.opts.stateManager.accountCount() + bucketCount,
        )
      } else {
        this.opts.stateManager.putSnapBinaryAccountsFromSlab(bucketSlab)
      }
      this.opts.onAccountsIngested?.(ingestedMetaFromBinarySlab(bucketSlab))
    }
    const buckets = this.persistBuckets()
    const bucket = buckets[bucketIndex]
    if (bucket !== undefined) {
      bucket.accountsLoaded += bucketCount
      if (ingestLive) {
        this.opts.spine.totalAccountsSynced += bucketCount
      }
      const lastInBucket =
        bucketSlab.length >= ACCOUNT_SLAB_STRIDE
          ? bucketSlab.subarray(
              bucketSlab.length - ACCOUNT_SLAB_STRIDE,
              bucketSlab.length - ACCOUNT_SLAB_STRIDE + 32,
            )
          : lastKey
      if (lastInBucket instanceof Uint8Array) {
        bucket.currentLastHash = new Uint8Array(lastInBucket)
        if (bucket.subRanges !== undefined && bucket.subRanges.length > 0) {
          bucket.subRanges[0]!.origin = incrementKey32(lastInBucket)
        }
      }
    }
    const slabReplay =
      bucketSlab.length > 0 &&
      ingestLive &&
      rangeOrigin instanceof Uint8Array &&
      lastKey instanceof Uint8Array
        ? this.opts.onSlabCommitted?.(chunkBlockNumber, rangeOrigin, lastKey)
        : undefined
    const now = Date.now()
    const dt = (now - this.lastRateAt) / 1000
    if (ingestLive && dt >= 0.5) {
      this.rateSamples.push({ at: now, count: this.opts.spine.totalAccountsSynced })
      const cutoff = now - RATE_WINDOW_MS
      while (this.rateSamples.length > 2 && this.rateSamples[1]!.at <= cutoff) {
        this.rateSamples.shift()
      }
      const anchor = this.rateSamples[0]
      const windowSec = anchor !== undefined && now > anchor.at ? (now - anchor.at) / 1000 : dt
      const windowDelta =
        anchor !== undefined && now > anchor.at
          ? this.opts.spine.totalAccountsSynced - anchor.count
          : this.opts.spine.totalAccountsSynced - this.lastAccountCount
      if (windowDelta > 0 && windowSec > 0) {
        const rawRateSec = windowDelta / windowSec
        const prevSec = this.opts.spine.accountsPerSec
        const rateSec = prevSec > 0 ? 0.65 * prevSec + 0.35 * rawRateSec : rawRateSec
        this.opts.spine.accountsPerSec = rateSec
        this.opts.spine.accountsPerMin = rateSec * 60
        const frac = computeAccountRangeFraction(this.opts.spine.snapBuckets)
        if (frac >= 0.005 && frac < 1 && rateSec > 0) {
          const remaining = this.opts.spine.totalAccountsSynced * ((1 - frac) / frac)
          const rawEta = remaining / (rateSec * 60)
          const prevEta = this.opts.spine.snapEtaMinutes
          this.opts.spine.snapEtaMinutes =
            prevEta !== undefined && prevEta > 0 ? 0.75 * prevEta + 0.25 * rawEta : rawEta
        }
      }
      this.lastAccountCount = this.opts.spine.totalAccountsSynced
      this.lastRateAt = now
    }
    const proof =
      rangeOrigin !== undefined && lastKey instanceof Uint8Array
        ? {
            slabByteOffset: 0,
            slabByteLength: bucketSlab.length,
            originHash: rangeOrigin,
            lastHash: lastKey,
            hasRight: hasRight ? 1 : 0,
            chunkStateRoot,
            chunkBlockNumber,
            proofNodes: proofCopy,
          }
        : undefined
    if (bucketSlab.length > 0 && !diskWritesPaused(this.opts.spine)) {
      void this.opts.snapStore?.appendVerifiedSlabAsync(
        bucketIndex,
        bucketSlab,
        buckets,
        'prefix',
        proof,
      )
    }
    if (!this.chunksDone.has(doneKey)) {
      this.chunksDone.add(doneKey)
      this.bucketDoneCount.set(bucketIndex, (this.bucketDoneCount.get(bucketIndex) ?? 0) + 1)
    }
    const pending = this.manifestOrigins.get(bucketIndex) ?? []
    const doneInBucket = this.bucketDoneCount.get(bucketIndex) ?? 0
    const allDone = pending.length > 0 && doneInBucket >= pending.length
    const bucketFinished = allDone || (hasRight && pending.length === 0)
    if (bucketFinished && !this.bucketsDone.has(bucketIndex)) {
      this.bucketsDone.add(bucketIndex)
      const finishBucket = () => {
        if (this.stopped) return
        if (bucket !== undefined) {
          bucket.status = 'done'
          bucket.subRanges = []
          syncBucketCursorFields(bucket)
        }
        recordDiagnostic(this.opts.spine, {
          subsystem: 'ethy',
          severity: 'info',
          peerId,
          bucketIndex,
          message: `ETHY bucket 0x${bucketIndex.toString(16)} complete (${(bucket?.accountsLoaded ?? 0).toLocaleString('en-US')} accounts, ${this.bucketsDone.size}/16 buckets)`,
        })
        this.opts.onBucketDone?.(bucketIndex)
        const pb = this.bucketPivotBlocks[bucketIndex]
        if (pb > 0n) this.opts.onBucketPivot?.(bucketIndex, pb)
      }
      if (slabReplay instanceof Promise) {
        void slabReplay.then(finishBucket, finishBucket)
      } else {
        finishBucket()
      }
    }
  }

  private noteChunkFailure(
    bucketIndex: number,
    originHash: Uint8Array,
    originIndex: number,
    doneKey: string,
    reason: string,
  ): void {
    const attempts = (this.chunkRetries.get(doneKey) ?? 0) + 1
    this.chunkRetries.set(doneKey, attempts)
    recordDiagnostic(this.opts.spine, {
      subsystem: 'ethy',
      severity: 'warn',
      message: `${reason} (origin=0x${bytesToUnprefixedHex(originHash).slice(0, 12)}… attempt=${attempts}/${MAX_CHUNK_RETRIES + 1})`,
      peerId: this.assignmentForBucket(bucketIndex)?.peerId,
      bucketIndex,
    })
    if (attempts <= MAX_CHUNK_RETRIES) {
      const q = this.retryQueue.get(bucketIndex) ?? []
      q.push({ originHash, originIndex })
      this.retryQueue.set(bucketIndex, q)
    }
    this.pumpAllBuckets()
    this.maybeFinishAccountsPass()
  }

  private maybeFinishAccountsPass(): void {
    if (this.accountsPassComplete) return
    const mask = this.seedMaskUnion()
    const required = this.requiredBuckets()
    if (this.opts.backgroundMode === true) {
      // In custody background mode, keep accepting newly arrived seeders or buckets
      // preempted from SNAP gap-fill until every required custody bucket is done.
      for (const b of required) {
        if (!this.bucketsDone.has(b)) return
      }
    } else {
      for (const b of required) {
        if ((mask & (1 << b)) === 0) continue
        if (!this.bucketsDone.has(b)) return
      }
    }
    this.accountsPassComplete = true
    if (this.opts.backgroundMode === true) {
      recordDiagnostic(this.opts.spine, {
        subsystem: 'ethy',
        severity: 'info',
        message: 'Shadow ETHY accounts pass complete',
      })
      this.opts.onAccountsComplete?.()
      if (this.opts.skipBalCatchUp === true) {
        this.balNext = this.opts.balThroughBlock + 1n
        this.opts.onSwarmComplete?.()
      }
      return
    }
    this.opts.spine.accountsPerSec = 0
    this.opts.spine.snapEtaMinutes = undefined
    recordDiagnostic(this.opts.spine, {
      subsystem: 'ethy',
      severity: 'info',
      message: `ETHY accounts pass complete (${this.opts.spine.totalAccountsSynced.toLocaleString('en-US')} accounts)`,
    })
    const anchor = this.getAnchorPivotBlock()
    if (
      this.opts.spine.lastVerifiedBlockNumber !== undefined &&
      this.opts.spine.lastVerifiedBlockNumber > anchor
    ) {
      this.balNext = this.opts.spine.lastVerifiedBlockNumber + 1n
    } else {
      this.balNext = anchor + 1n
    }
    const latestPeerHead = this.opts.spine.bestPeerHead
    if (latestPeerHead !== undefined && latestPeerHead > this.opts.balThroughBlock) {
      this.opts.balThroughBlock = latestPeerHead
    }
    this.opts.onAccountsComplete?.()
    if (this.balNext > this.opts.balThroughBlock) {
      this.opts.onSwarmComplete?.()
      return
    }
    const total = Number(this.opts.balThroughBlock - this.balNext + 1n)
    setPhase(this.opts.spine, 'BAL_CATCHUP')
    this.opts.spine.balCatchUp = {
      fromBlock: this.balNext,
      applied: 0,
      total,
    }
    this.lastBalBatchAt = Date.now()
    this.requestBalRange()
  }

  private requestBalRange(): void {
    if (this.stopped || this.balInFlight) return
    if (this.balNext > this.opts.balThroughBlock) return
    this.balInFlight = true
    const reqId = this.nextReqId++
    const count = Number(
      this.balNext + BigInt(MAX_BAL_RANGE) > this.opts.balThroughBlock
        ? this.opts.balThroughBlock - this.balNext + 1n
        : BigInt(MAX_BAL_RANGE),
    )
    const peerId = this.pickBalPeer(this.balNext, BigInt(count))
    if (peerId === undefined) {
      this.balInFlight = false
      this.balFlight = undefined
      this.balNext = this.opts.balThroughBlock + 1n
      this.opts.onSwarmComplete?.()
      return
    }
    const prevHash =
      this.balChainTipHash ?? (this.balNext > 0n ? new Uint8Array(32) : new Uint8Array(32))
    this.balFlight = {
      reqId,
      peerId: peerId.toLowerCase(),
      startBlock: this.balNext,
      count,
      prevBlockHash: new Uint8Array(prevHash),
    }
    const payload = RLP.encode([
      bigIntToUnpaddedBytes(reqId),
      bigIntToUnpaddedBytes(this.balNext),
      intToUnpaddedBytes(count),
    ] as never)
    this.opts.client.sendEthyMessage(peerIdToBytes(peerId), EthyMessageCodes.GET_BAL_RANGE, payload)
  }

  private async onBalRange(peerId: string, payload: Uint8Array): Promise<void> {
    this.balInFlight = false
    const parsed = parseBalRange(payload)
    const flight = this.balFlight
    this.balFlight = undefined
    if (parsed === undefined || parsed.blocks.length === 0) {
      recordDiagnostic(this.opts.spine, {
        subsystem: 'bal',
        severity: 'warn',
        message: 'ETHY BAL_RANGE empty or malformed',
        peerId,
      })
      this.requestBalRange()
      return
    }
    if (
      flight === undefined ||
      parsed.reqId !== flight.reqId ||
      peerId.toLowerCase() !== flight.peerId
    ) {
      recordDiagnostic(this.opts.spine, {
        subsystem: 'bal',
        severity: 'warn',
        message: 'ETHY BAL_RANGE dropped: reqId/peer mismatch',
        peerId,
      })
      return
    }
    const blocks = parsed.blocks
    const chain = this.opts.chain ?? chainConfigForNetwork(this.opts.spine.network)
    const fallbackHardfork =
      this.opts.hardforkSource?.() ?? this.opts.spine.activeHardfork ?? activeHardfork(chain)
    const verifiedRows: Array<{
      block: (typeof blocks)[number]
      fields: ReturnType<typeof headFieldsFromHeaderRlp>
      balJson?: BALJSONBlockAccessList
    }> = []

    let expectedNumber = flight.startBlock
    let prevHash = flight.prevBlockHash
    for (const block of blocks) {
      if (block.blockNumber !== expectedNumber) {
        recordDiagnostic(this.opts.spine, {
          subsystem: 'bal',
          severity: 'warn',
          message: `ETHY BAL_RANGE sequence gap at #${block.blockNumber.toString()} (expected #${expectedNumber.toString()})`,
          peerId,
        })
        return
      }
      expectedNumber += 1n
      const blockHardfork =
        block.headerRlp.length > 0
          ? hardforkForHeaderRlp(block.headerRlp, chain, fallbackHardfork)
          : fallbackHardfork
      const fields =
        block.headerRlp.length > 0
          ? headFieldsFromHeaderRlp(block.headerRlp, chain, blockHardfork)
          : null
      if (fields === null || fields.number !== block.blockNumber) {
        recordDiagnostic(this.opts.spine, {
          subsystem: 'bal',
          severity: 'warn',
          message: `ETHY BAL_RANGE missing or mismatched header at #${block.blockNumber.toString()}`,
          peerId,
        })
        return
      }
      if (block.blockNumber === flight.startBlock) {
        const parent = parentHashFromHeaderRlp(block.headerRlp, chain)
        if (
          parent === undefined ||
          (prevHash.some((b) => b !== 0) && !equalsBytes(parent, prevHash))
        ) {
          recordDiagnostic(this.opts.spine, {
            subsystem: 'bal',
            severity: 'warn',
            message: `ETHY BAL_RANGE parent hash mismatch at #${block.blockNumber.toString()}`,
            peerId,
          })
          return
        }
      } else if (verifiedRows.length > 0) {
        const parent = parentHashFromHeaderRlp(block.headerRlp, chain)
        const priorFields = verifiedRows[verifiedRows.length - 1]!.fields
        if (
          parent === undefined ||
          priorFields === null ||
          !equalsBytes(parent, priorFields.blockHash)
        ) {
          recordDiagnostic(this.opts.spine, {
            subsystem: 'bal',
            severity: 'warn',
            message: `ETHY BAL_RANGE chain discontinuity at #${block.blockNumber.toString()}`,
            peerId,
          })
          return
        }
      }
      const expectedBalHash = extractBlockAccessListHashFromHeaderRlp(
        block.headerRlp,
        chain,
        blockHardfork,
      )
      if (expectedBalHash !== null && block.balRlp.length === 0) {
        recordDiagnostic(this.opts.spine, {
          subsystem: 'bal',
          severity: 'warn',
          message: `ETHY BAL_RANGE block #${block.blockNumber.toString()} rejected: missing BAL for non-empty header hash`,
          peerId,
        })
        return
      }
      if (block.balRlp.length > 0) {
        let balJson: BALJSONBlockAccessList | undefined
        try {
          const bal = createBlockLevelAccessListFromRLP(block.balRlp)
          if (expectedBalHash !== null && !equalsBytes(bal.hash(), expectedBalHash)) {
            recordDiagnostic(this.opts.spine, {
              subsystem: 'bal',
              severity: 'warn',
              message: `ETHY BAL_RANGE block #${block.blockNumber.toString()} rejected: BAL hash mismatch`,
              peerId,
            })
            return
          }
          balJson = bal.toJSON()
        } catch {
          recordDiagnostic(this.opts.spine, {
            subsystem: 'bal',
            severity: 'warn',
            message: `ETHY BAL_RANGE block #${block.blockNumber.toString()} rejected: BAL decode failed`,
            peerId,
          })
          return
        }
        verifiedRows.push({ block, fields, balJson })
      } else {
        verifiedRows.push({ block, fields })
      }
      prevHash = fields.blockHash
    }

    const rowsWithBal = verifiedRows
      .filter(
        (r): r is typeof r & { balJson: NonNullable<typeof r.balJson> } => r.balJson !== undefined,
      )
      .map((r) => ({ blockNumber: r.block.blockNumber, balJson: r.balJson }))

    const segments = balApplySegments(this.bucketPivotBlocks, rowsWithBal)
    for (const seg of segments) {
      const opts =
        seg.shouldApplyAccount !== undefined
          ? { shouldApplyAccount: seg.shouldApplyAccount }
          : undefined
      await this.opts.stateManager.consumeBALBatch(seg.accessLists, opts)
    }

    for (let i = 0; i < verifiedRows.length; i++) {
      const { block, fields, balJson } = verifiedRows[i]!
      if (balJson !== undefined) {
        pushBalWindow(this.opts.spine, block.blockNumber, balJson)
        this.opts.spine.appliedBalCount = (this.opts.spine.appliedBalCount ?? 0) + 1
      }
      const nearHead = this.opts.balThroughBlock <= block.blockNumber + 64n
      if (block.headerRlp.length > 0 && nearHead) {
        this.opts.economy?.noteBundle({
          blockNumber: block.blockNumber,
          headerRlp: block.headerRlp,
          balJson,
          balRlp: block.balRlp,
        })
      }
      const pivot = this.opts.spine.pivotBlockNumber
      if (
        fields !== null &&
        pivot !== undefined &&
        block.blockNumber > pivot &&
        block.balRlp.length > 0
      ) {
        this.opts.snapStore?.appendHealBundle({
          blockNumber: block.blockNumber,
          blockHash: fields.blockHash,
          stateRoot: fields.stateRoot,
          headerRlp: block.headerRlp,
          balRlp: block.balRlp,
        })
      } else if (block.balRlp.length > 0) {
        this.opts.snapStore?.appendHealBal(block.blockNumber, block.balRlp)
      }
      this.opts.spine.lastVerifiedBlockNumber = block.blockNumber
      this.opts.spine.headBlockNumber = block.blockNumber
      if (fields !== null) {
        this.opts.spine.headStateRoot = fields.stateRoot
        this.balChainTipHash = fields.blockHash
      }
      this.balNext = block.blockNumber + 1n
    }

    const now = Date.now()
    const dt = (now - this.lastBalBatchAt) / 1000
    this.lastBalBatchAt = now
    const latestPeerHead = this.opts.spine.bestPeerHead
    if (latestPeerHead !== undefined && latestPeerHead > this.opts.balThroughBlock) {
      this.opts.balThroughBlock = latestPeerHead
    }
    if (this.opts.spine.balCatchUp !== undefined) {
      const from = this.opts.spine.balCatchUp.fromBlock
      this.opts.spine.balCatchUp.total = Math.max(1, Number(this.opts.balThroughBlock - from + 1n))
      this.opts.spine.balCatchUp.applied = Math.min(
        this.opts.spine.balCatchUp.total,
        Number(this.balNext - from),
      )
      if (dt > 0 && blocks.length > 0) {
        this.opts.spine.balCatchUp.blocksPerSec = blocks.length / dt
      }
    }
    if (this.balNext <= this.opts.balThroughBlock) {
      this.requestBalRange()
    } else {
      this.opts.onSwarmComplete?.()
    }
  }
}
