import * as fs from 'node:fs'
import * as path from 'node:path'
import { CODE_SHARD_INDEX_RECORD_BYTES, EthyStorageStore, SharedCodeDisk } from '@ethereumjs/devp2p'
import { RLP } from '@ethereumjs/rlp'
import { CompactHash128Set } from '@ethereumjs/statemanager'
import {
  KECCAK256_NULL,
  KECCAK256_RLP,
  binaryAccountToAccount,
  bytesToHex,
  bytesToUnprefixedHex,
  createBlockLevelAccessListFromRLP,
  equalsBytes,
  getBinaryAccountCodeHash,
  getBinaryAccountStorageRoot,
  isBinaryAccountContract,
  isBinaryAccountEmptyStorage,
  unprefixedHexToBytes,
} from '@ethereumjs/util'

import { ethyKeccak256 } from '../crypto/keccak.ts'
import { BucketSegmentEngine } from '../custody/bucketSegmentEngine.ts'
import {
  compareBytes32,
  createSnapBuckets,
  newPrefixCursor,
  snapBucketCursorExhausted,
  syncBucketCursorFields,
} from '../spine/buckets.ts'
import { pruneFloor } from '../sync/balRetentionPolicy.ts'
import { incrementKey32 } from '../sync/syntheticPeer.ts'
import { noteDiskReadMs } from '../telemetry/runtimeTelemetry.ts'

import { writeJSONAtomicDurable } from './atomicFile.ts'
import {
  type BalTailBatchEntry,
  appendBalTailBatch,
  appendBalTailBundle,
  enforceBalTailRetention,
  readBalTailBundle,
  readBalTailManifest,
} from './balTailArchive.ts'
import { decodeHealBundleRlp } from './healBundle.ts'
import {
  BINARY_ACCOUNT_JOURNAL_MAGIC,
  BINARY_ACCOUNT_JOURNAL_RECORD_SIZE,
  accountFromJournalRlp,
  countAccountJournalRecords,
  encodeAccountJournalRecord,
  encodeBinaryAccountJournalAppendBatch,
  encodeBinaryAccountJournalBatch,
  forEachBinaryJournalBatch,
  isBinaryAccountJournalFile,
  journalCursorAfterRecords,
  readAccountJournalFile,
} from './journal.ts'
import {
  type ChunkProofFields,
  appendProofRecordSync,
  proofSidecarPathForJournal,
} from './proofSidecar.ts'
import {
  STORAGE_ETY2_HEADER_BYTES,
  appendEty2IndexRowsAsync,
  encodeEty2Batch,
  encodeEty2BatchFromSortedSlab,
  encodeEty2IndexRow,
  ensureEty2ShardIndex,
  extentFromBatch,
  isEty2StorageShard,
  lookupEty2SlotAsync,
  lookupEty2SlotSync,
  readEty2IndexAccountHashBytesAsync,
  readEty2ShardIndex,
  storageShardIndexPath,
} from './storageShardEty2.ts'

import type { FlatStateManager } from '@ethereumjs/statemanager'
import type { Account } from '@ethereumjs/util'
import type { EthySpine, SnapBucket, SnapBucketStatus, SnapRangeCursor } from '../spine/types.ts'
import type { IngestedAccountMeta } from '../sync/accountSync.ts'
import type { VerifiedBalBlock } from '../sync/balSync.ts'
import type { SnapResumeSaved } from '../sync/resumePolicy.ts'
import type { StorageEty2Extent, StorageEty2ShardIndex } from './storageShardEty2.ts'

export const SNAP_STORE_SCHEMA = 2

/** Magic prefix for framed storage shard batches (WP-08a). */
export const STORAGE_BATCH_MAGIC = new Uint8Array([0x45, 0x54, 0x59, 0x31])

type StorageBatchSpan = {
  batchOffset: number
  accountHashHex: string
  slotCount: number
  batchByteLength: number
}

/** Full journal replay above this row count uses tail-only warmup (WP-04g). */
export const HOT_WARMUP_JOURNAL_RECORDS = 2_000
export const TAIL_WARMUP_JOURNAL_RECORDS = 256

type ChainMeta = { chainId: string; genesisHash: string }

type ActiveMeta = {
  stateRoot: string
  previousStateRoot?: string | null
  baseSyncComplete?: boolean
  lastVerifiedBlockNumber?: string
  ethyBucketsBitmask?: number
  /** Per-nibble ETHY snapshot block (`"0"`..`"15"`), WP-06g. */
  bucketPivotBlocks?: Record<string, string>
  /** WP-16d custody dial persistence. */
  custodyCount?: number
  custodyNodeId?: string
  custodyBuckets?: number[]
  custodyPlanes?: Record<string, { accounts: boolean; code: boolean; storage: boolean }>
  custodyBucketSource?: Record<string, 'ethy' | 'snap-gap-fill' | 'disk'>
}

type PivotMeta = {
  blockNumber: string
  blockHash: string
  stateRoot: string
  anchoredAt: number
}

type SerializedSubRange = {
  origin: string
  limit: string
  journal: string
}

type SerializedBucket = {
  index: number
  prefix: string
  status: SnapBucketStatus
  accountsLoaded: number
  currentLastHash: string
  lastStallReason?: string
  subRanges?: SerializedSubRange[]
}

export type SnapStoreOpenOpts = {
  dataDir: string
  network: string
  chainId: bigint
  genesisHash: string
  enabled: boolean
}

function writeAtomicDoc(filePath: string, value: unknown, opts?: { fsync?: boolean }): void {
  writeJSONAtomicDurable(filePath, value, { fsync: opts?.fsync === true })
}

function readStoredDoc<T>(filePath: string): T {
  return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T
}

const MAX_PENDING_WRITE_BYTES = 32 * 1024 * 1024
const CODE_COALESCE_FLUSH_BYTES = 256 * 1024
const CODE_COALESCE_FLUSH_COUNT = 64
const STORAGE_COALESCE_FLUSH_BYTES = 256 * 1024
const STORAGE_COALESCE_FLUSH_COUNT = 32
const COALESCE_FLUSH_INTERVAL_MS = 250
const MAX_CACHED_STORAGE_ETY2_SHARDS = 4
const MAX_CACHED_SHARED_CODE_SHARDS = 32

export type ContractScanCursor = {
  bucket: number
  byteOffset: number
  segment?: string
}

type SharedCodeShardCache = {
  idxSize: number
  entries: Map<string, { offset: number; length: number }>
}

/** On-disk snap pivot journal for one network. */
export class SnapPivotStore {
  readonly enabled: boolean
  readonly root: string
  private readonly networkDir: string
  private readonly network: string
  private readonly chainId: bigint
  private readonly genesisHash: string
  private activeStateRoot?: string
  private pivotEpoch = 0
  /** When set, account journal writes go to this pivot without flipping `active.json` (WP-11b snap-mint). */
  private shadowPersistRoot?: string
  private restoredContracts: IngestedAccountMeta[] = []
  private lastBuckets?: SnapBucket[]
  private pendingMetadataFlush = false
  private lastMetadataFlushAt = 0
  private dirtyAccountBuckets = new Set<number>()
  private readonly metadataFlushIntervalMs = 2_000
  private readonly accountWriteChains = new Map<string, Promise<void>>()
  /** Journal files that already have the binary magic prefix (live hot path, WP-04f). */
  private readonly initializedAccountFiles = new Set<string>()
  private bucketsFlushInFlight?: Promise<void>
  private readonly journalFdCache = new Map<number, number>()
  private readonly lookupFdCache = new Map<string, number>()
  private readonly lookupFileHandleCache = new Map<
    string,
    Promise<fs.promises.FileHandle | undefined>
  >()
  private readonly lookupRowScratch = Buffer.alloc(BINARY_ACCOUNT_JOURNAL_RECORD_SIZE)
  private readonly lookupWindowScratch = Buffer.alloc(BINARY_ACCOUNT_JOURNAL_RECORD_SIZE * 64)
  private readonly accountJournalMetaCache = new Map<
    string,
    Array<{
      path: string
      recordCount: number
      minKey: Uint8Array
      maxKey: Uint8Array
      min48: number
      max48: number
    }>
  >()
  private readonly pivotBlockNumberCache = new Map<string, bigint>()
  private contractScan?: ContractScanCursor
  private safeContractScan?: ContractScanCursor
  private contractScanComplete = false
  private contractProgress?: {
    codesTotal: number
    codesSynced: number
    storageAccountsTotal: number
    storageAccountsSynced: number
    storageSlotsSynced: number
  }
  private readonly codeWriteChains = new Map<string, Promise<void>>()
  private readonly storageWriteChains = new Map<string, Promise<void>>()
  private readonly pendingCodeWrites = new Map<string, Uint8Array>()
  private readonly pendingStorageWrites = new Map<string, number>()
  private readonly codeShardOffsets = new Map<string, number>()
  private readonly completeChunkOffsets = new Map<string, number>()
  private readonly storageBinOffsets = new Map<string, number>()
  private readonly ensuredStorageDirs = new Set<string>()
  private readonly ensuredCodeDirs = new Set<string>()
  private readonly bufferedCodeShards = new Map<
    string,
    {
      codeDir: string
      bytes: number
      items: Array<{ hex: string; codeHash: Uint8Array; code: Uint8Array }>
    }
  >()
  private readonly bufferedStorageShards = new Map<
    string,
    {
      storageDir: string
      chunksDir?: string
      file: string
      bytes: number
      items: Array<{
        acctHex: string
        accountHash: Uint8Array
        batch: Uint8Array
        completeMeta?: { storageRoot: Uint8Array; chunkBlockNumber: bigint }
      }>
    }
  >()
  /**
   * Batches moved out of `bufferedStorageShards` whose async `.bin`/`.idx` appends are still
   * in flight. Kept readable by `lookupBufferedStorageSlot` until the `finally` block so
   * concurrent `eth_getStorageAt` reads never see an invisibility gap mid-flush.
   */
  private readonly inFlightStorageShards = new Map<
    string,
    Array<ReadonlyArray<{ acctHex: string; batch: Uint8Array }>>
  >()
  private readonly bufferedCompleteShards = new Map<
    string,
    {
      dir: string
      bytes: number
      items: Array<{
        accountHash: Uint8Array
        storageRoot: Uint8Array
        chunkBlockNumber: bigint
        slotsSlab64B: Uint8Array
      }>
    }
  >()
  private coalesceFlushTimer?: ReturnType<typeof setTimeout>
  private pendingWriteBytes = 0
  private lastContractCursorFlushAt = 0
  private contractCursorDirty = false
  private readonly persistedCodeSet = new CompactHash128Set()
  private readonly persistedStorageSet = new CompactHash128Set()
  private persistedCodeIndexComplete = false
  private persistedStorageIndexComplete = false
  private hasCodeOnDiskForRoot?: { root: string; present: boolean }
  private hasStorageOnDiskForRoot?: { root: string; present: boolean }
  private readonly sharedCodeShardIndex = new Map<string, SharedCodeShardCache>()
  private readonly sharedCodeShardOrder: string[] = []
  private readonly codeLookupIndex = new Map<
    string,
    { fileSize: number; entries: Map<string, { offset: number; length: number }> }
  >()
  private readonly storageLookupIndex = new Map<
    string,
    { fileSize: number; batches: StorageBatchSpan[] }
  >()
  private readonly storageEty2Index = new Map<string, StorageEty2ShardIndex>()
  private readonly storageEty2Order: string[] = []
  private pivotBytesCache?: { root: string; bytes: bigint; atMs: number }
  private pivotBytesRefreshInFlight = false
  private restoredHealBlocks: VerifiedBalBlock[] = []
  private contractScanScratchBuf: Buffer | undefined

  private constructor(opts: SnapStoreOpenOpts & { root: string; networkDir: string }) {
    this.enabled = opts.enabled
    this.root = opts.root
    this.networkDir = opts.networkDir
    this.network = opts.network
    this.chainId = opts.chainId
    this.genesisHash = opts.genesisHash.toLowerCase()
  }

  static open(opts: SnapStoreOpenOpts): SnapPivotStore {
    const root = opts.dataDir
    const networkDir = path.join(root, 'networks', opts.network.toLowerCase())
    const store = new SnapPivotStore({ ...opts, root, networkDir })
    if (!opts.enabled) return store
    store.ensureMeta()
    return store
  }

  private ensureMeta(): void {
    fs.mkdirSync(this.networkDir, { recursive: true })
    const metaPath = path.join(this.root, 'meta.json')
    if (!fs.existsSync(metaPath)) {
      writeAtomicDoc(metaPath, { schema: SNAP_STORE_SCHEMA })
    } else {
      const meta = readStoredDoc<{ schema: number; formatVersion?: number }>(metaPath)
      if (meta.formatVersion !== undefined) {
        // Unified manifest from ensureDataDirSchema — do not clobber.
      } else if (meta.schema !== SNAP_STORE_SCHEMA && meta.schema !== 1) {
        throw new Error(`Unsupported snap store schema ${meta.schema}`)
      }
    }
    const chainPath = path.join(this.networkDir, 'chain.json')
    if (!fs.existsSync(chainPath)) {
      writeAtomicDoc(chainPath, {
        chainId: this.chainId.toString(),
        genesisHash: this.genesisHash,
      } satisfies ChainMeta)
      return
    }
    const chain = readStoredDoc<ChainMeta>(chainPath)
    if (chain.genesisHash.toLowerCase() !== this.genesisHash) {
      throw new Error(`Snap store genesis mismatch for ${this.network}`)
    }
    if (BigInt(chain.chainId) !== this.chainId) {
      throw new Error(`Snap store chain id mismatch for ${this.network}`)
    }
  }

  private pivotDir(stateRootHex: string): string {
    const hex = stateRootHex.startsWith('0x') ? stateRootHex.slice(2) : stateRootHex
    return path.join(this.networkDir, 'pivots', hex.toLowerCase())
  }

  private accountFile(bucketIndex: number, stateRootHex: string): string {
    return this.accountJournalPath(bucketIndex, stateRootHex, 'prefix')
  }

  private accountJournalPath(
    bucketIndex: number,
    stateRootHex: string,
    journal: 'prefix' | string,
  ): string {
    const dir = path.join(this.pivotDir(stateRootHex), 'accounts')
    if (journal === 'prefix') {
      return path.join(dir, `${bucketIndex.toString(16)}.bin`)
    }
    return path.join(dir, `${bucketIndex.toString(16)}.${journal}.seg`)
  }

  private listSegmentJournalFiles(bucketIndex: number, stateRootHex: string): string[] {
    const dir = path.join(this.pivotDir(stateRootHex), 'accounts')
    if (!fs.existsSync(dir)) return []
    const prefix = `${bucketIndex.toString(16)}.`
    return fs
      .readdirSync(dir)
      .filter((name) => name.startsWith(prefix) && name.endsWith('.seg'))
      .sort()
      .map((name) => path.join(dir, name))
  }

  /** Read on-disk pivot metadata without replaying journals (WP-04a resume). */
  peekActive(): SnapResumeSaved | undefined {
    if (!this.enabled) return undefined
    const active = this.readActive()
    if (active === undefined) return undefined
    const pivotPath = path.join(this.pivotDir(active.stateRoot), 'pivot.json')
    if (!fs.existsSync(pivotPath)) return undefined
    const pivot = readStoredDoc<PivotMeta>(pivotPath)
    let bucketsDoneCount = 0
    let totalAccountsSaved = 0
    const bucketsPath = path.join(this.pivotDir(active.stateRoot), 'buckets.json')
    if (fs.existsSync(bucketsPath)) {
      const saved = readStoredDoc<{ buckets: SerializedBucket[] }>(bucketsPath).buckets
      bucketsDoneCount = saved.filter((b) => b.status === 'done').length
      totalAccountsSaved = saved.reduce((sum, b) => sum + (b.accountsLoaded ?? 0), 0)
    }
    const pivotBlock = BigInt(pivot.blockNumber)
    let lastVerifiedBlockNumber: bigint | undefined
    if (active.lastVerifiedBlockNumber !== undefined) {
      lastVerifiedBlockNumber = BigInt(active.lastVerifiedBlockNumber)
    } else if (active.baseSyncComplete === true) {
      lastVerifiedBlockNumber = pivotBlock
    }
    if (
      active.baseSyncComplete !== true &&
      bucketsDoneCount === 0 &&
      totalAccountsSaved === 0 &&
      this.heldAccountCount(active.stateRoot) === 0 &&
      (lastVerifiedBlockNumber === undefined || lastVerifiedBlockNumber <= pivotBlock)
    ) {
      return undefined
    }
    return {
      pivotBlockNumber: pivotBlock,
      baseSyncComplete: active.baseSyncComplete === true,
      bucketsDoneCount,
      lastVerifiedBlockNumber,
    }
  }

  /** Wipe pivot journals while keeping peer book and discovery (WP-04a `--fresh`). */
  discardPivots(): void {
    if (!this.enabled) return
    const pivotsRoot = path.join(this.networkDir, 'pivots')
    if (fs.existsSync(pivotsRoot)) {
      fs.rmSync(pivotsRoot, { recursive: true, force: true })
    }
    const triesRoot = path.join(this.networkDir, 'tries')
    if (fs.existsSync(triesRoot)) {
      fs.rmSync(triesRoot, { recursive: true, force: true })
    }
    const activePath = path.join(this.networkDir, 'active.json')
    if (fs.existsSync(activePath)) {
      fs.unlinkSync(activePath)
    }
    this.activeStateRoot = undefined
    this.pivotEpoch += 1
    this.restoredContracts = []
    this.storageBinOffsets.clear()
    this.completeChunkOffsets.clear()
    this.storageEty2Index.clear()
    this.storageEty2Order.length = 0
    this.ensuredStorageDirs.clear()
    this.persistedStorageSet.clear()
    this.persistedStorageIndexComplete = false
    this.hasStorageOnDiskForRoot = undefined
  }

  noteBucketPivot(bucketIndex: number, blockNumber: bigint): void {
    if (!this.enabled) return
    const active = this.readActive()
    if (active === undefined) return
    const key = bucketIndex.toString(16)
    const next: Record<string, string> = { ...(active.bucketPivotBlocks ?? {}) }
    next[key] = blockNumber.toString()
    writeAtomicDoc(path.join(this.networkDir, 'active.json'), {
      ...active,
      bucketPivotBlocks: next,
    } satisfies ActiveMeta)
  }

  getBucketPivotBlocks(): Record<string, string> | undefined {
    if (!this.enabled) return undefined
    return this.readActive()?.bucketPivotBlocks
  }

  getCustodyMeta(): ActiveMeta | undefined {
    if (!this.enabled) return undefined
    return this.readActive()
  }

  persistCustodyAssignment(nodeIdHex: string, count: number, buckets: number[]): void {
    if (!this.enabled) return
    const active = this.readActive()
    if (active === undefined) return
    writeAtomicDoc(path.join(this.networkDir, 'active.json'), {
      ...active,
      custodyNodeId: nodeIdHex,
      custodyCount: count,
      custodyBuckets: buckets,
      custodyPlanes: active.custodyPlanes ?? {},
    } satisfies ActiveMeta)
  }

  updateCustodyPlane(
    bucketIndex: number,
    patch: Partial<{ accounts: boolean; code: boolean; storage: boolean }>,
  ): void {
    if (!this.enabled) return
    if (patch.code === true || patch.storage === true) {
      this.flushBufferedWrites()
    }
    const active = this.readActive()
    if (active === undefined) return
    const key = bucketIndex.toString(16)
    const prev = active.custodyPlanes?.[key] ?? {
      accounts: false,
      code: false,
      storage: false,
    }
    const next: Record<string, { accounts: boolean; code: boolean; storage: boolean }> = {
      ...(active.custodyPlanes ?? {}),
      [key]: {
        accounts: patch.accounts ?? prev.accounts,
        code: patch.code ?? prev.code,
        storage: patch.storage ?? prev.storage,
      },
    }
    writeAtomicDoc(path.join(this.networkDir, 'active.json'), {
      ...active,
      custodyPlanes: next,
    } satisfies ActiveMeta)
  }

  updateCustodyBucketSource(bucketIndex: number, source: 'ethy' | 'snap-gap-fill' | 'disk'): void {
    if (!this.enabled) return
    const active = this.readActive()
    if (active === undefined) return
    const key = bucketIndex.toString(16)
    writeAtomicDoc(path.join(this.networkDir, 'active.json'), {
      ...active,
      custodyBucketSource: {
        ...(active.custodyBucketSource ?? {}),
        [key]: source,
      },
    } satisfies ActiveMeta)
  }

  /** WP-25: drop one bucket's on-disk accounts journal and reset pivot metadata for re-sync. */
  resetBucketForResync(bucketIndex: number): void {
    if (!this.enabled) return
    const root = this.activeStateRoot
    if (root === undefined) return
    const nibble = bucketIndex.toString(16)
    const pivotDir = this.pivotDir(root)
    const accountsDir = path.join(pivotDir, 'accounts')
    if (fs.existsSync(accountsDir)) {
      for (const name of fs.readdirSync(accountsDir)) {
        if (name === `${nibble}.bin` || (name.startsWith(`${nibble}.`) && name.endsWith('.seg'))) {
          try {
            fs.unlinkSync(path.join(accountsDir, name))
          } catch {
            // best-effort; quarantine already logged
          }
        }
      }
    }
    const bucketsPath = path.join(pivotDir, 'buckets.json')
    let buckets: SerializedBucket[]
    if (fs.existsSync(bucketsPath)) {
      buckets = readStoredDoc<{ buckets: SerializedBucket[] }>(bucketsPath).buckets
    } else {
      buckets = serializeBuckets(createSnapBuckets())
    }
    const fresh = createSnapBuckets()[bucketIndex]!
    const reset: SerializedBucket = {
      index: bucketIndex,
      prefix: fresh.prefix,
      status: 'pending',
      accountsLoaded: 0,
      currentLastHash: bytesToHex(fresh.currentLastHash),
      subRanges: undefined,
    }
    const idx = buckets.findIndex((b) => b.index === bucketIndex)
    if (idx >= 0) buckets[idx] = reset
    else buckets.push(reset)
    buckets.sort((a, b) => a.index - b.index)
    writeAtomicDoc(bucketsPath, { buckets }, { fsync: true })

    const active = this.readActive()
    if (active !== undefined) {
      const planes: Record<string, { accounts: boolean; code: boolean; storage: boolean }> = {
        ...(active.custodyPlanes ?? {}),
      }
      planes[nibble] = { accounts: false, code: false, storage: false }
      const source = { ...(active.custodyBucketSource ?? {}) }
      delete source[nibble]
      const mask = (active.ethyBucketsBitmask ?? 0) & ~(1 << bucketIndex)
      writeAtomicDoc(
        path.join(this.networkDir, 'active.json'),
        {
          ...active,
          custodyPlanes: planes,
          custodyBucketSource: source,
          ethyBucketsBitmask: mask,
        } satisfies ActiveMeta,
        { fsync: true },
      )
    }
    BucketSegmentEngine.invalidateBucketCache(this.networkDir, bucketIndex)
  }

  closedBucketsMaskFromPlanes(): number {
    const active = this.readActive()
    if (active?.custodyPlanes === undefined) return 0
    let mask = 0
    for (const [hex, row] of Object.entries(active.custodyPlanes)) {
      const b = Number.parseInt(hex, 16)
      if (Number.isNaN(b) || b < 0 || b > 15) continue
      if (row.accounts && row.code && row.storage) mask |= 1 << b
    }
    return mask
  }

  /** Filesystem data root for the active network (WP-11b shadow refresh). */
  dataRoot(): string {
    return this.networkDir
  }

  activePivotStateRoot(): string | undefined {
    return this.activeStateRoot
  }

  /** Shared content-addressed bytecode dir (`networks/<net>/code/<xx>/<rest62>`) served by `SharedCodeDisk`. */
  sharedCodeDir(): string {
    return path.join(this.networkDir, 'code')
  }

  /** Active pivot filesystem root (`pivots/<stateRoot>/`). */
  activePivotRootDir(): string | undefined {
    if (this.activeStateRoot === undefined) return undefined
    return this.pivotDir(this.activeStateRoot)
  }

  /** Active pivot proven storage-chunks dir (`pivots/<stateRoot>/storage-chunks/`) served by `EthyStorageStore`. */
  activePivotStorageChunksDir(): string | undefined {
    const root = this.activePivotRootDir()
    return root !== undefined ? path.join(root, 'storage-chunks') : undefined
  }

  pivotDirForRoot(stateRootHex: string): string {
    return this.pivotDir(stateRootHex)
  }

  setShadowPersistRoot(stateRootHex: string | undefined): void {
    if (!this.enabled) return
    if (stateRootHex === undefined) {
      this.shadowPersistRoot = undefined
      return
    }
    const normalized = stateRootHex.toLowerCase().startsWith('0x')
      ? stateRootHex
      : `0x${stateRootHex}`
    this.shadowPersistRoot = normalized
    this.seedInitializedAccountFiles(normalized)
  }

  shadowPersistTarget(): string | undefined {
    return this.shadowPersistRoot
  }

  private persistStateRoot(): string | undefined {
    return this.shadowPersistRoot ?? this.activeStateRoot
  }

  /** Write `pivot.json` / `buckets.json` under `pivots/<root>/` without activating (WP-11b). */
  prepareShadowPivotFromSeeder(meta: {
    blockNumber: bigint
    stateRoot: Uint8Array
    blockHash?: Uint8Array
  }): string {
    return this.prepareShadowPivotFromHeader({
      blockNumber: meta.blockNumber,
      blockHash: meta.blockHash ?? new Uint8Array(32),
      stateRoot: meta.stateRoot,
    })
  }

  prepareShadowPivotFromHeader(meta: {
    blockNumber: bigint
    blockHash: Uint8Array
    stateRoot: Uint8Array
  }): string {
    if (!this.enabled) return ''
    const stateRootHex = bytesToHex(meta.stateRoot)
    this.beginShadowPivot(stateRootHex)
    const dir = this.pivotDir(stateRootHex)
    writeAtomicDoc(path.join(dir, 'pivot.json'), {
      blockNumber: meta.blockNumber.toString(),
      blockHash: bytesToHex(meta.blockHash),
      stateRoot: stateRootHex,
      anchoredAt: Date.now(),
    } satisfies PivotMeta)
    writeAtomicDoc(path.join(dir, 'buckets.json'), {
      buckets: serializeBuckets(createSnapBuckets()),
    })
    return stateRootHex
  }

  minActiveBucketPivotBlock(): bigint | undefined {
    const rows = this.getBucketPivotBlocks()
    if (rows === undefined) return undefined
    let min: bigint | undefined
    for (const v of Object.values(rows)) {
      const n = BigInt(v)
      if (n === 0n) continue
      if (min === undefined || n < min) min = n
    }
    return min
  }

  healPruneCapForPivotStep(newPivotBlock: bigint, shadowRefreshDisabled: boolean): bigint {
    const active = this.readActive()
    const lastVerified =
      active?.lastVerifiedBlockNumber !== undefined
        ? BigInt(active.lastVerifiedBlockNumber)
        : undefined
    const floor = pruneFloor(this.minActiveBucketPivotBlock(), lastVerified, shadowRefreshDisabled)
    if (floor === undefined || floor <= 0n) return newPivotBlock
    const maxDelete = floor - 1n
    return maxDelete < newPivotBlock ? maxDelete : newPivotBlock
  }

  /** Prepare parallel pivot directory without flipping `active.json` (WP-11b). */
  beginShadowPivot(stateRootHex: string): void {
    if (!this.enabled) return
    const root = this.pivotDir(stateRootHex)
    fs.mkdirSync(path.join(root, 'accounts'), { recursive: true })
    fs.mkdirSync(path.join(root, 'bal-tail'), { recursive: true })
    fs.mkdirSync(path.join(root, 'heal'), { recursive: true })
  }

  shadowPivotHasPivotMeta(stateRootHex: string): boolean {
    if (!this.enabled) return false
    return fs.existsSync(path.join(this.pivotDir(stateRootHex), 'pivot.json'))
  }

  /**
   * Atomically point `active.json` at a prepared shadow pivot with `pivot.json`.
   * Keeps the prior root as `previousStateRoot` and defers deleting older pivots.
   */
  promoteShadowPivotToActive(shadowStateRootHex: string): boolean {
    if (!this.enabled) return false
    if (!this.shadowPivotHasPivotMeta(shadowStateRootHex)) return false
    const prior = this.readActive()
    const nextRoot = shadowStateRootHex.toLowerCase().startsWith('0x')
      ? shadowStateRootHex
      : `0x${shadowStateRootHex}`
    const previousStateRoot = prior?.stateRoot ?? null
    if (prior !== undefined && prior.stateRoot.toLowerCase() === nextRoot.toLowerCase()) {
      return true
    }
    let nextBucketPivots = prior?.bucketPivotBlocks
    try {
      const meta = JSON.parse(
        fs.readFileSync(path.join(this.pivotDir(nextRoot), 'pivot.json'), 'utf8'),
      ) as { blockNumber?: string }
      if (meta.blockNumber !== undefined && meta.blockNumber.length > 0) {
        const updated: Record<string, string> = {}
        for (let b = 0; b < 16; b++) {
          updated[String(b)] = meta.blockNumber
        }
        nextBucketPivots = updated
      }
    } catch {
      // keep prior bucket pivots if pivot.json unreadable
    }
    writeAtomicDoc(path.join(this.networkDir, 'active.json'), {
      stateRoot: nextRoot,
      previousStateRoot,
      baseSyncComplete: prior?.baseSyncComplete ?? true,
      lastVerifiedBlockNumber: prior?.lastVerifiedBlockNumber,
      bucketPivotBlocks: nextBucketPivots,
    } satisfies ActiveMeta)
    this.activeStateRoot = nextRoot
    this.persistedStorageSet.clear()
    this.persistedStorageIndexComplete = false
    this.hasStorageOnDiskForRoot = undefined
    this.seedInitializedAccountFiles(nextRoot)
    const keep = new Set<string>([nextRoot.toLowerCase()])
    if (previousStateRoot !== null && previousStateRoot !== undefined) {
      keep.add(previousStateRoot.toLowerCase())
    }
    const pivotRoot = path.join(this.networkDir, 'pivots')
    if (fs.existsSync(pivotRoot)) {
      for (const name of fs.readdirSync(pivotRoot)) {
        const hex = name.startsWith('0x') ? name : `0x${name}`
        if (keep.has(hex.toLowerCase())) continue
        const doomed = path.join(pivotRoot, name)
        setImmediate(() => {
          try {
            fs.rmSync(doomed, { recursive: true, force: true })
          } catch {
            // retry on next maintenance
          }
        })
      }
    }
    return true
  }

  /**
   * Synchronous size of the directories a shadow refresh actually writes (`accounts/` +
   * `bal-tail/`). Used for shadow-refresh disk headroom checks so `code/`/`storage/`/`heal/`
   * do not inflate the required free space or jump asynchronously mid-check.
   */
  estimateShadowPivotBytes(): bigint {
    if (!this.enabled || this.activeStateRoot === undefined) return 0n
    const root = this.pivotDir(this.activeStateRoot)
    if (!fs.existsSync(root)) return 0n
    let total = 0n
    for (const sub of ['accounts', 'bal-tail']) {
      const subDir = path.join(root, sub)
      if (!fs.existsSync(subDir)) continue
      try {
        for (const ent of fs.readdirSync(subDir, { withFileTypes: true })) {
          if (!ent.isFile()) continue
          try {
            total += BigInt(fs.statSync(path.join(subDir, ent.name)).size)
          } catch {
            // skip
          }
        }
      } catch {
        // skip
      }
    }
    return total
  }

  /**
   * Non-blocking estimate of active pivot disk usage for shadow-refresh headroom checks.
   * Returns a cached result immediately (<1ms) and refreshes `code/`/`storage/`/`heal/`
   * sizes asynchronously so pivots with hundreds of thousands of files never stall the event loop.
   */
  estimateActivePivotBytes(): bigint {
    if (!this.enabled || this.activeStateRoot === undefined) return 0n
    const root = this.pivotDir(this.activeStateRoot)
    const now = Date.now()
    const CACHE_TTL_MS = 5 * 60_000
    if (
      this.pivotBytesCache !== undefined &&
      this.pivotBytesCache.root === root &&
      now - this.pivotBytesCache.atMs < CACHE_TTL_MS
    ) {
      return this.pivotBytesCache.bytes
    }
    if (!fs.existsSync(root)) return 0n
    // Cheap synchronous floor from small directories only (`accounts/` + `bal-tail/`).
    let fastTotal = 0n
    for (const sub of ['accounts', 'bal-tail']) {
      const subDir = path.join(root, sub)
      if (!fs.existsSync(subDir)) continue
      try {
        for (const ent of fs.readdirSync(subDir, { withFileTypes: true })) {
          if (!ent.isFile()) continue
          try {
            fastTotal += BigInt(fs.statSync(path.join(subDir, ent.name)).size)
          } catch {
            // skip
          }
        }
      } catch {
        // skip
      }
    }
    const prev =
      this.pivotBytesCache !== undefined && this.pivotBytesCache.root === root
        ? this.pivotBytesCache.bytes
        : 0n
    const baseline = fastTotal > prev ? fastTotal : prev
    this.pivotBytesCache = { root, bytes: baseline, atMs: now }
    this.schedulePivotBytesRefreshAsync(root)
    return baseline
  }

  private schedulePivotBytesRefreshAsync(root: string): void {
    if (this.pivotBytesRefreshInFlight) return
    this.pivotBytesRefreshInFlight = true
    void (async () => {
      try {
        let total = 0n
        const folders = ['accounts', 'bal-tail', 'code', 'storage', 'heal']
        const SAMPLE_CAP = 256
        for (const sub of folders) {
          const subDir = path.join(root, sub)
          let names: string[]
          try {
            names = await fs.promises.readdir(subDir)
          } catch {
            continue
          }
          if (names.length === 0) continue
          if (names.length <= SAMPLE_CAP * 2) {
            for (let i = 0; i < names.length; i++) {
              try {
                const st = await fs.promises.stat(path.join(subDir, names[i]!))
                if (st.isFile()) total += BigInt(st.size)
              } catch {
                // skip
              }
            }
          } else {
            // Legacy per-file directories can hold 500k+ entries; sample evenly and extrapolate.
            const stride = Math.max(1, Math.floor(names.length / SAMPLE_CAP))
            let sampledBytes = 0n
            let sampledFiles = 0
            for (let i = 0; i < names.length && sampledFiles < SAMPLE_CAP; i += stride) {
              try {
                const st = await fs.promises.stat(path.join(subDir, names[i]!))
                if (st.isFile()) {
                  sampledBytes += BigInt(st.size)
                  sampledFiles++
                }
              } catch {
                // skip
              }
            }
            if (sampledFiles > 0) {
              total += (sampledBytes * BigInt(names.length)) / BigInt(sampledFiles)
            }
          }
        }
        this.pivotBytesCache = { root, bytes: total, atMs: Date.now() }
      } finally {
        this.pivotBytesRefreshInFlight = false
      }
    })()
  }

  markBaseSyncComplete(pivotBlock: bigint): void {
    if (!this.enabled) return
    const active = this.readActive()
    if (active === undefined) return
    let lastVerified = pivotBlock
    if (active.lastVerifiedBlockNumber !== undefined) {
      const existing = BigInt(active.lastVerifiedBlockNumber)
      if (existing > lastVerified) lastVerified = existing
    }
    writeAtomicDoc(path.join(this.networkDir, 'active.json'), {
      ...active,
      baseSyncComplete: true,
      lastVerifiedBlockNumber: lastVerified.toString(),
    } satisfies ActiveMeta)
  }

  /** Rewrite pivot head metadata without changing the active journal directory (WP-04k). */
  updatePivotHead(meta: {
    blockNumber: bigint
    blockHash: Uint8Array
    stateRoot: Uint8Array
  }): void {
    if (!this.enabled) return
    const active = this.readActive()
    if (active === undefined) return
    const stateRootHex = active.stateRoot
    const pivotPath = path.join(this.pivotDir(stateRootHex), 'pivot.json')
    writeAtomicDoc(pivotPath, {
      blockNumber: meta.blockNumber.toString(),
      blockHash: bytesToHex(meta.blockHash),
      stateRoot: bytesToHex(meta.stateRoot),
      anchoredAt: Date.now(),
    } satisfies PivotMeta)
    writeAtomicDoc(path.join(this.networkDir, 'active.json'), {
      ...active,
      lastVerifiedBlockNumber: meta.blockNumber.toString(),
    } satisfies ActiveMeta)
  }

  noteVerifiedBlock(blockNumber: bigint): void {
    if (!this.enabled) return
    const active = this.readActive()
    if (active === undefined) return
    writeAtomicDoc(path.join(this.networkDir, 'active.json'), {
      ...active,
      lastVerifiedBlockNumber: blockNumber.toString(),
    } satisfies ActiveMeta)
  }

  drainRestoredContracts(): IngestedAccountMeta[] {
    const out = this.restoredContracts
    this.restoredContracts = []
    return out
  }

  /** Hydrate spine + state from the active pivot. Returns account count restored. */
  loadInto(spine: EthySpine, stateManager: FlatStateManager): number {
    if (!this.enabled) return 0
    this.restoredContracts = []
    const activePath = path.join(this.networkDir, 'active.json')
    if (!fs.existsSync(activePath)) return 0
    const active = readStoredDoc<ActiveMeta>(activePath)
    this.activeStateRoot = active.stateRoot
    const pivotPath = path.join(this.pivotDir(active.stateRoot), 'pivot.json')
    if (!fs.existsSync(pivotPath)) return 0
    const pivot = readStoredDoc<PivotMeta>(pivotPath)
    spine.pivotBlockNumber = BigInt(pivot.blockNumber)
    spine.pivotStateRoot = unprefixedHexToBytes(
      pivot.stateRoot.startsWith('0x') ? pivot.stateRoot.slice(2) : pivot.stateRoot,
    )
    if (active.lastVerifiedBlockNumber !== undefined) {
      spine.lastVerifiedBlockNumber = BigInt(active.lastVerifiedBlockNumber)
    } else if (active.baseSyncComplete === true) {
      spine.lastVerifiedBlockNumber = spine.pivotBlockNumber
    }
    spine.headBlockNumber = spine.lastVerifiedBlockNumber ?? spine.pivotBlockNumber
    spine.headStateRoot = spine.pivotStateRoot
    if (active.ethyBucketsBitmask !== undefined) {
      spine.ethyBucketsBitmask = active.ethyBucketsBitmask
    }

    const buckets = createSnapBuckets()
    const bucketsPath = path.join(this.pivotDir(active.stateRoot), 'buckets.json')
    let savedBuckets: SerializedBucket[] | undefined
    if (fs.existsSync(bucketsPath)) {
      savedBuckets = readStoredDoc<{ buckets: SerializedBucket[] }>(bucketsPath).buckets
    }

    let restored = 0
    for (let i = 0; i < buckets.length; i++) {
      const bucket = buckets[i]!
      const saved = savedBuckets?.find((b) => b.index === i)
      const lastHashByJournal = new Map<string, Uint8Array>()
      const file = this.accountFile(i, active.stateRoot)
      let journalRecords = 0
      if (fs.existsSync(file)) {
        const raw = fs.readFileSync(file)
        if (isBinaryAccountJournalFile(raw)) {
          const { recordCount, lastHash } = this.restoreBinaryJournalSync(raw, stateManager)
          journalRecords += recordCount
          restored += recordCount
          if (lastHash !== undefined) lastHashByJournal.set('prefix', lastHash)
          const cursor = journalCursorAfterRecords(i, recordCount, lastHash, bucket.startHash)
          bucket.accountsLoaded = cursor.accountsLoaded
          bucket.currentLastHash = cursor.currentLastHash
        } else {
          const { records, lastHash } = readAccountJournalFile(raw)
          journalRecords += records.length
          if (lastHash !== undefined) lastHashByJournal.set('prefix', lastHash)
          for (const row of records) {
            const account = accountFromJournalRlp(row.accountRlp)
            stateManager.putSnapAccountsBatch([{ accountHash: row.accountHash, account }])
            if (
              !equalsBytes(account.codeHash, KECCAK256_NULL) ||
              !equalsBytes(account.storageRoot, KECCAK256_RLP)
            ) {
              this.restoredContracts.push({
                accountHash: row.accountHash,
                codeHash: new Uint8Array(account.codeHash),
                storageRoot: new Uint8Array(account.storageRoot),
              })
            }
            restored++
          }
          const cursor = journalCursorAfterRecords(i, records.length, lastHash, bucket.startHash)
          bucket.accountsLoaded = cursor.accountsLoaded
          bucket.currentLastHash = cursor.currentLastHash
        }
      }
      for (const segFile of this.listSegmentJournalFiles(i, active.stateRoot)) {
        const raw = fs.readFileSync(segFile)
        if (!isBinaryAccountJournalFile(raw)) continue
        const { recordCount, lastHash } = this.restoreBinaryJournalSync(raw, stateManager)
        journalRecords += recordCount
        restored += recordCount
        const segKey = this.segmentKeyFromPath(segFile)
        if (segKey !== undefined && lastHash !== undefined) {
          lastHashByJournal.set(segKey, lastHash)
        }
      }
      bucket.accountsLoaded = journalRecords
      if (saved !== undefined) {
        bucket.status = saved.status
        bucket.lastStallReason = saved.lastStallReason
        if (journalRecords === 0) {
          bucket.accountsLoaded = saved.accountsLoaded
          bucket.currentLastHash = unprefixedHexToBytes(saved.currentLastHash.slice(2))
        }
      }
      if (saved?.subRanges !== undefined) {
        this.applySavedSubRanges(bucket, saved.subRanges, lastHashByJournal)
      } else {
        this.resetPrefixCursorFromBucket(bucket)
      }
      if (((active.ethyBucketsBitmask ?? 0) & (1 << i)) !== 0) {
        bucket.status = 'done'
        bucket.subRanges = []
        bucket.currentLastHash = new Uint8Array(bucket.limitHash)
      }
      syncBucketCursorFields(bucket)
      if (bucket.status === 'done' && !snapBucketCursorExhausted(bucket)) {
        bucket.status = 'pending'
      }
    }
    spine.snapBuckets = buckets
    spine.totalAccountsSynced = stateManager.accountCount()
    if (active.previousStateRoot !== undefined && active.previousStateRoot !== null) {
      const held = this.heldAccountCount(active.previousStateRoot)
      if (held > 0) {
        spine.pivotCarry = { kind: 'previous', accounts: held }
      }
    }
    this.restoredHealBlocks = this.readUnappliedHealBundles(
      BigInt(pivot.blockNumber),
      active.stateRoot,
    )
    return restored
  }

  /** Same as {@link loadInto} but yields on the event loop so the TUI stays responsive. */
  async loadIntoAsync(spine: EthySpine, stateManager: FlatStateManager): Promise<number> {
    if (!this.enabled) return 0
    this.restoredContracts = []
    const activePath = path.join(this.networkDir, 'active.json')
    if (!fs.existsSync(activePath)) return 0
    const active = readStoredDoc<ActiveMeta>(activePath)
    this.activeStateRoot = active.stateRoot
    const pivotPath = path.join(this.pivotDir(active.stateRoot), 'pivot.json')
    if (!fs.existsSync(pivotPath)) return 0
    const pivot = readStoredDoc<PivotMeta>(pivotPath)
    spine.pivotBlockNumber = BigInt(pivot.blockNumber)
    spine.pivotStateRoot = unprefixedHexToBytes(
      pivot.stateRoot.startsWith('0x') ? pivot.stateRoot.slice(2) : pivot.stateRoot,
    )
    if (active.lastVerifiedBlockNumber !== undefined) {
      spine.lastVerifiedBlockNumber = BigInt(active.lastVerifiedBlockNumber)
    } else if (active.baseSyncComplete === true) {
      spine.lastVerifiedBlockNumber = spine.pivotBlockNumber
    }
    spine.headBlockNumber = spine.lastVerifiedBlockNumber ?? spine.pivotBlockNumber
    spine.headStateRoot = spine.pivotStateRoot
    if (active.ethyBucketsBitmask !== undefined) {
      spine.ethyBucketsBitmask = active.ethyBucketsBitmask
    }

    const buckets = createSnapBuckets()
    const bucketsPath = path.join(this.pivotDir(active.stateRoot), 'buckets.json')
    let savedBuckets: SerializedBucket[] | undefined
    if (fs.existsSync(bucketsPath)) {
      savedBuckets = readStoredDoc<{ buckets: SerializedBucket[] }>(bucketsPath).buckets
    }
    for (let i = 0; i < buckets.length; i++) {
      const saved = savedBuckets?.find((b) => b.index === i)
      if (saved === undefined) continue
      const bucket = buckets[i]!
      bucket.status = saved.status
      bucket.lastStallReason = saved.lastStallReason
      bucket.accountsLoaded = saved.accountsLoaded
      bucket.currentLastHash = unprefixedHexToBytes(saved.currentLastHash.slice(2))
    }
    spine.snapBuckets = buckets
    if (spine.ethyBucketsBitmask === undefined || spine.ethyBucketsBitmask === 0) {
      const derivedMask = this.ethyBucketsBitmaskFromBuckets(buckets)
      if (derivedMask > 0) spine.ethyBucketsBitmask = derivedMask
    }

    let restored = 0
    let sliceStart = Date.now()
    const maybeYield = async (): Promise<void> => {
      if (Date.now() - sliceStart < 4) return
      await new Promise<void>((resolve) => setImmediate(resolve))
      sliceStart = Date.now()
    }

    for (let i = 0; i < buckets.length; i++) {
      const bucket = buckets[i]!
      const saved = savedBuckets?.find((b) => b.index === i)
      const lastHashByJournal = new Map<string, Uint8Array>()
      const file = this.accountFile(i, active.stateRoot)
      let journalRecords = 0
      if (fs.existsSync(file)) {
        const stat = await fs.promises.stat(file)
        const recordCountOnDisk =
          stat.size > BINARY_ACCOUNT_JOURNAL_MAGIC.length
            ? Math.floor(
                (stat.size - BINARY_ACCOUNT_JOURNAL_MAGIC.length) /
                  BINARY_ACCOUNT_JOURNAL_RECORD_SIZE,
              )
            : 0
        const magicOk =
          stat.size >= BINARY_ACCOUNT_JOURNAL_MAGIC.length &&
          (await this.fileHasBinaryJournalMagic(file))
        if (magicOk && recordCountOnDisk > HOT_WARMUP_JOURNAL_RECORDS) {
          const { lastHash } = await this.warmBinaryJournalTail(file, stateManager)
          journalRecords += recordCountOnDisk
          restored += recordCountOnDisk
          if (lastHash !== undefined) {
            lastHashByJournal.set('prefix', lastHash)
            const cursor = journalCursorAfterRecords(
              i,
              recordCountOnDisk,
              lastHash,
              bucket.startHash,
            )
            bucket.accountsLoaded = cursor.accountsLoaded
            bucket.currentLastHash = cursor.currentLastHash
          }
        } else if (magicOk && recordCountOnDisk > 0) {
          const raw = new Uint8Array(await fs.promises.readFile(file))
          const { recordCount, lastHash } = await this.restoreBinaryJournalAsync(
            i,
            raw,
            stateManager,
            bucket,
            spine,
            maybeYield,
          )
          journalRecords += recordCount
          restored += recordCount
          if (recordCount > 0 && lastHash !== undefined) {
            lastHashByJournal.set('prefix', lastHash)
            const cursor = journalCursorAfterRecords(i, recordCount, lastHash, bucket.startHash)
            bucket.accountsLoaded = cursor.accountsLoaded
            bucket.currentLastHash = cursor.currentLastHash
          }
        } else if (stat.size > 0 && !magicOk) {
          const raw = new Uint8Array(await fs.promises.readFile(file))
          const { records, lastHash } = readAccountJournalFile(raw)
          journalRecords += records.length
          if (lastHash !== undefined) lastHashByJournal.set('prefix', lastHash)
          for (const row of records) {
            const account = accountFromJournalRlp(row.accountRlp)
            stateManager.putSnapAccountsBatch([{ accountHash: row.accountHash, account }])
            if (
              !equalsBytes(account.codeHash, KECCAK256_NULL) ||
              !equalsBytes(account.storageRoot, KECCAK256_RLP)
            ) {
              this.restoredContracts.push({
                accountHash: row.accountHash,
                codeHash: new Uint8Array(account.codeHash),
                storageRoot: new Uint8Array(account.storageRoot),
              })
            }
            restored++
            await maybeYield()
          }
          const cursor = journalCursorAfterRecords(i, records.length, lastHash, bucket.startHash)
          bucket.accountsLoaded = cursor.accountsLoaded
          bucket.currentLastHash = cursor.currentLastHash
        }
      }
      for (const segFile of this.listSegmentJournalFiles(i, active.stateRoot)) {
        const stat = await fs.promises.stat(segFile)
        const segRecords =
          stat.size > BINARY_ACCOUNT_JOURNAL_MAGIC.length
            ? Math.floor(
                (stat.size - BINARY_ACCOUNT_JOURNAL_MAGIC.length) /
                  BINARY_ACCOUNT_JOURNAL_RECORD_SIZE,
              )
            : 0
        if (segRecords <= 0 || !(await this.fileHasBinaryJournalMagic(segFile))) continue
        const segKey = this.segmentKeyFromPath(segFile)
        if (segRecords > HOT_WARMUP_JOURNAL_RECORDS) {
          const { lastHash } = await this.warmBinaryJournalTail(segFile, stateManager)
          journalRecords += segRecords
          restored += segRecords
          if (segKey !== undefined && lastHash !== undefined) {
            lastHashByJournal.set(segKey, lastHash)
          }
        } else {
          const raw = new Uint8Array(await fs.promises.readFile(segFile))
          const { recordCount, lastHash } = await this.restoreBinaryJournalAsync(
            i,
            raw,
            stateManager,
            bucket,
            spine,
            maybeYield,
          )
          journalRecords += recordCount
          restored += recordCount
          if (segKey !== undefined && lastHash !== undefined) {
            lastHashByJournal.set(segKey, lastHash)
          }
        }
      }
      bucket.accountsLoaded = journalRecords
      if (saved !== undefined) {
        bucket.status = saved.status
        bucket.lastStallReason = saved.lastStallReason
        if (journalRecords === 0) {
          bucket.accountsLoaded = saved.accountsLoaded
          bucket.currentLastHash = unprefixedHexToBytes(saved.currentLastHash.slice(2))
        }
      }
      if (saved?.subRanges !== undefined) {
        this.applySavedSubRanges(bucket, saved.subRanges, lastHashByJournal)
      } else {
        this.resetPrefixCursorFromBucket(bucket)
      }
      if (((active.ethyBucketsBitmask ?? 0) & (1 << i)) !== 0) {
        bucket.status = 'done'
        bucket.subRanges = []
        bucket.currentLastHash = new Uint8Array(bucket.limitHash)
      }
      syncBucketCursorFields(bucket)
      if (bucket.status === 'done' && !snapBucketCursorExhausted(bucket)) {
        bucket.status = 'pending'
      }
    }
    spine.snapBuckets = buckets
    const logicalTotal = buckets.reduce((sum, b) => sum + b.accountsLoaded, 0)
    stateManager.setSyncedAccountCount(logicalTotal)
    spine.totalAccountsSynced = logicalTotal
    await this.loadContractScanCursorAsync(active.stateRoot, maybeYield)
    if (active.previousStateRoot !== undefined && active.previousStateRoot !== null) {
      const held = this.heldAccountCount(active.previousStateRoot)
      if (held > 0) {
        spine.pivotCarry = { kind: 'previous', accounts: held }
      }
    }
    this.restoredHealBlocks = await this.readUnappliedHealBundlesAsync(
      BigInt(pivot.blockNumber),
      active.stateRoot,
      maybeYield,
    )
    return restored
  }

  /** Buffered BAL blocks restored from disk for {@link BalChainStreamer.restoreBuffered}. */
  takeRestoredHealBlocks(): VerifiedBalBlock[] {
    const out = this.restoredHealBlocks
    this.restoredHealBlocks = []
    return out
  }

  /** Whether code/storage sync must still scan on-disk account journals (WP-04g). */
  contractScanRemaining(): boolean {
    if (!this.enabled || this.contractScanComplete) return false
    return this.contractScan !== undefined
  }

  /** Whether on-disk journal contract scanning has moved completely past `bucketIndex`. */
  isBucketContractScanComplete(bucketIndex: number): boolean {
    if (!this.enabled || this.contractScanComplete) return true
    if (this.contractScan === undefined) return true
    return this.contractScan.bucket > bucketIndex
  }

  /**
   * Exact byte-level contract-scan progress (`0..1`) for a single account bucket,
   * using the safe watermark cursor when available so progress reflects completed
   * downloads rather than speculative read-ahead. Returns `undefined` when no
   * on-disk journals exist for the bucket.
   */
  bucketContractScanFraction(bucketIndex: number): number | undefined {
    if (!this.enabled || this.activeStateRoot === undefined) return undefined
    if (this.contractScanComplete) return 1
    const cursor = this.safeContractScan ?? this.contractScan
    if (cursor === undefined) return undefined
    if (cursor.bucket > bucketIndex) return 1
    if (cursor.bucket < bucketIndex) return 0
    const magic = BINARY_ACCOUNT_JOURNAL_MAGIC.length
    const statPayload = (p: string): number => {
      try {
        if (!fs.existsSync(p)) return 0
        return Math.max(0, fs.statSync(p).size - magic)
      } catch {
        return 0
      }
    }
    const prefixPath = this.accountJournalPath(bucketIndex, this.activeStateRoot, 'prefix')
    const segmentPaths = this.listSegmentJournalFiles(bucketIndex, this.activeStateRoot)
    const files: Array<{ key: string | undefined; payloadBytes: number }> = [
      { key: undefined, payloadBytes: statPayload(prefixPath) },
    ]
    for (const segPath of segmentPaths) {
      const segKey = this.segmentKeyFromPath(segPath)
      if (segKey === undefined) continue
      files.push({ key: segKey, payloadBytes: statPayload(segPath) })
    }
    let totalBytes = 0
    for (const f of files) totalBytes += f.payloadBytes
    if (totalBytes === 0) return undefined
    let doneBytes = 0
    for (const f of files) {
      if (f.key === cursor.segment) {
        doneBytes += Math.min(f.payloadBytes, Math.max(0, cursor.byteOffset - magic))
        break
      }
      doneBytes += f.payloadBytes
    }
    return Math.min(1, Math.max(0, doneBytes / totalBytes))
  }

  /** Fraction (`0.0 .. 1.0`) of the 16 account buckets scanned by `contractScan` (WP-06f). */
  contractScanFraction(): number {
    if (!this.enabled || this.contractScanComplete) return 1
    if (this.contractScan === undefined || this.activeStateRoot === undefined) return 0
    const b = Math.min(16, Math.max(0, this.contractScan.bucket))
    if (b >= 16) return 1
    const file = this.contractScanJournalFile()
    let withinBucket = 0
    if (file !== undefined && fs.existsSync(file)) {
      try {
        const size = fs.statSync(file).size
        if (size > BINARY_ACCOUNT_JOURNAL_MAGIC.length) {
          withinBucket = Math.min(
            1,
            Math.max(
              0,
              (this.contractScan.byteOffset - BINARY_ACCOUNT_JOURNAL_MAGIC.length) /
                (size - BINARY_ACCOUNT_JOURNAL_MAGIC.length),
            ),
          )
        }
      } catch {
        // ignore stat error
      }
    }
    return (b + withinBucket) / 16
  }

  private checkAnyCodeOnDisk(): boolean {
    const rootKey = this.activeStateRoot ?? ''
    if (this.hasCodeOnDiskForRoot?.root === rootKey) {
      return this.hasCodeOnDiskForRoot.present
    }
    let present = false
    const sharedDir = path.join(this.networkDir, 'code')
    try {
      if (fs.existsSync(sharedDir) && fs.readdirSync(sharedDir).length > 0) {
        present = true
      }
    } catch {
      // ignore missing/unreadable dir
    }
    if (!present) {
      const pivotDir = this.activePivotRootDir()
      if (pivotDir !== undefined) {
        const localDir = path.join(pivotDir, 'code')
        try {
          if (fs.existsSync(localDir) && fs.readdirSync(localDir).length > 0) {
            present = true
          }
        } catch {
          // ignore
        }
      }
    }
    this.hasCodeOnDiskForRoot = { root: rootKey, present }
    return present
  }

  private checkAnyStorageOnDisk(): boolean {
    if (this.storageEty2Index.size > 0 || this.storageLookupIndex.size > 0) return true
    const rootKey = this.activeStateRoot ?? ''
    if (this.hasStorageOnDiskForRoot?.root === rootKey) {
      return this.hasStorageOnDiskForRoot.present
    }
    let present = false
    if (this.activeStateRoot !== undefined) {
      const storageDir = path.join(this.pivotDir(this.activeStateRoot), 'storage')
      try {
        if (fs.existsSync(storageDir) && fs.readdirSync(storageDir).length > 0) {
          present = true
        }
      } catch {
        // ignore
      }
    }
    this.hasStorageOnDiskForRoot = { root: rootKey, present }
    return present
  }

  /** True when async code/storage write queues hold >= 32 MiB waiting on disk. */
  writeBackpressure(): boolean {
    return this.pendingWriteBytes >= MAX_PENDING_WRITE_BYTES
  }

  /** Total bytes currently queued in async code/storage disk write chains. */
  pendingWriteBytesCount(): number {
    return this.pendingWriteBytes
  }

  private setStorageEty2Cached(file: string, idx: StorageEty2ShardIndex): void {
    const existing = this.storageEty2Order.indexOf(file)
    if (existing >= 0) this.storageEty2Order.splice(existing, 1)
    this.storageEty2Index.set(file, idx)
    this.storageEty2Order.push(file)
    while (this.storageEty2Order.length > MAX_CACHED_STORAGE_ETY2_SHARDS) {
      const evict = this.storageEty2Order.shift()
      if (evict !== undefined) this.storageEty2Index.delete(evict)
    }
  }

  private loadSharedCodeShardIndex(shard: string): SharedCodeShardCache | undefined {
    const idxPath = path.join(this.networkDir, 'code', `shard-${shard}.idx`)
    let stat: fs.Stats
    try {
      stat = fs.statSync(idxPath)
    } catch {
      return undefined
    }
    const alignedSize =
      Math.floor(stat.size / CODE_SHARD_INDEX_RECORD_BYTES) * CODE_SHARD_INDEX_RECORD_BYTES
    let cached = this.sharedCodeShardIndex.get(shard)
    if (cached !== undefined && cached.idxSize === alignedSize) {
      const pos = this.sharedCodeShardOrder.indexOf(shard)
      if (pos >= 0) {
        this.sharedCodeShardOrder.splice(pos, 1)
        this.sharedCodeShardOrder.push(shard)
      }
      return cached
    }
    if (cached === undefined || alignedSize < cached.idxSize) {
      cached = { idxSize: 0, entries: new Map() }
      this.sharedCodeShardIndex.set(shard, cached)
      this.sharedCodeShardOrder.push(shard)
      while (this.sharedCodeShardOrder.length > MAX_CACHED_SHARED_CODE_SHARDS) {
        const evict = this.sharedCodeShardOrder.shift()
        if (evict !== undefined) this.sharedCodeShardIndex.delete(evict)
      }
    }
    const delta = alignedSize - cached.idxSize
    if (delta > 0) {
      const buf = Buffer.allocUnsafe(delta)
      const fd = fs.openSync(idxPath, 'r')
      try {
        const n = fs.readSync(fd, buf, 0, delta, cached.idxSize)
        const usable = Math.floor(n / CODE_SHARD_INDEX_RECORD_BYTES) * CODE_SHARD_INDEX_RECORD_BYTES
        for (let off = 0; off < usable; off += CODE_SHARD_INDEX_RECORD_BYTES) {
          const hex = buf.subarray(off, off + 32).toString('hex')
          const offset = Number(buf.readBigUInt64BE(off + 32))
          const length = buf.readUInt32BE(off + 40)
          cached.entries.set(hex, { offset, length })
        }
        cached.idxSize += usable
      } finally {
        fs.closeSync(fd)
      }
    }
    return cached
  }

  hasPersistedCode(codeHash: Uint8Array): boolean {
    if (!this.enabled || codeHash.length !== 32) return false
    if (this.persistedCodeSet.hasBytes(codeHash)) return true
    if (this.persistedCodeIndexComplete) return false
    const hex = bytesToHex(codeHash).slice(2).toLowerCase()
    if (this.pendingCodeWrites.has(hex)) return true
    if (this.persistedCodeSet.size === 0 && !this.checkAnyCodeOnDisk()) return false
    const shard = hex.slice(0, 2)
    const shardIdx = this.loadSharedCodeShardIndex(shard)
    if (shardIdx?.entries.has(hex) === true) {
      this.markCodePersistedBytes(codeHash)
      return true
    }
    const sharedPath = path.join(this.networkDir, 'code', shard, hex.slice(2))
    if (fs.existsSync(sharedPath)) {
      this.markCodePersistedBytes(codeHash)
      return true
    }
    const pivotDir = this.activePivotRootDir()
    if (pivotDir !== undefined) {
      const localPath = path.join(pivotDir, 'code', `${hex}.bin`)
      if (fs.existsSync(localPath)) {
        this.markCodePersistedBytes(codeHash)
        return true
      }
    }
    return false
  }

  hasPersistedStorageAccount(accountHash: Uint8Array): boolean {
    if (!this.enabled || accountHash.length !== 32) return false
    if (this.persistedStorageSet.hasBytes(accountHash)) return true
    if (this.persistedStorageIndexComplete) return false
    const hex = bytesToHex(accountHash).slice(2).toLowerCase()
    if (this.pendingStorageWrites.has(hex)) return true
    if (this.persistedStorageSet.size === 0 && !this.checkAnyStorageOnDisk()) {
      return false
    }
    if (this.probeStorageAccountPersisted(hex)) {
      this.markStoragePersistedBytes(accountHash)
      return true
    }
    return false
  }

  private markCodePersisted(hex: string): void {
    this.persistedCodeSet.addHex(hex)
    this.hasCodeOnDiskForRoot = { root: this.activeStateRoot ?? '', present: true }
  }

  private markCodePersistedBytes(bytes: Uint8Array, offset = 0): void {
    this.persistedCodeSet.addBytes(bytes, offset)
    this.hasCodeOnDiskForRoot = { root: this.activeStateRoot ?? '', present: true }
  }

  private markStoragePersisted(hex: string): void {
    this.persistedStorageSet.addHex(hex)
    this.hasStorageOnDiskForRoot = { root: this.activeStateRoot ?? '', present: true }
  }

  private markStoragePersistedBytes(bytes: Uint8Array, offset = 0): void {
    this.persistedStorageSet.addBytes(bytes, offset)
    this.hasStorageOnDiskForRoot = { root: this.activeStateRoot ?? '', present: true }
  }

  private probeStorageAccountPersisted(accountHex: string): boolean {
    if (!this.enabled || this.activeStateRoot === undefined) return false
    const storageDir = path.join(this.pivotDir(this.activeStateRoot), 'storage')
    const shard = accountHex.slice(0, 2)
    const shardFile = path.join(storageDir, `shard-${shard}.bin`)
    let cached = this.storageEty2Index.get(shardFile)
    if (cached !== undefined) {
      if (cached.byAccount.has(accountHex)) return true
    } else {
      const idxPath = storageShardIndexPath(shardFile)
      if (fs.existsSync(idxPath) && fs.existsSync(shardFile)) {
        try {
          const stat = fs.statSync(shardFile)
          const loaded = readEty2ShardIndex(idxPath, stat.size)
          if (loaded !== undefined) {
            this.setStorageEty2Cached(shardFile, loaded)
            cached = loaded
            if (cached.byAccount.has(accountHex)) return true
          }
        } catch {
          // ignore
        }
      }
    }
    const direct = path.join(storageDir, `${accountHex}.bin`)
    if (fs.existsSync(direct)) return true
    const legacy = this.storageLookupIndex.get(shardFile)
    if (legacy !== undefined) {
      for (const batch of legacy.batches) {
        if (batch.accountHashHex === accountHex) return true
      }
    }
    return false
  }

  /** Arm on-disk journal contract scan when live ingest exceeds in-memory contract task cap. */
  enableContractScan(): void {
    if (!this.enabled || this.contractScanComplete || this.contractScan !== undefined) return
    this.contractScan = { bucket: 0, byteOffset: BINARY_ACCOUNT_JOURNAL_MAGIC.length }
  }

  /** Return a copy of the current journal scan read-head before pulling the next batch. */
  snapshotContractScanCursor(): ContractScanCursor | undefined {
    if (!this.enabled || this.contractScanComplete) return undefined
    if (this.contractScan === undefined) {
      return { bucket: 0, byteOffset: BINARY_ACCOUNT_JOURNAL_MAGIC.length }
    }
    return {
      bucket: this.contractScan.bucket,
      byteOffset: this.contractScan.byteOffset,
      segment: this.contractScan.segment,
    }
  }

  /**
   * Set the safe checkpoint cursor (the oldest in-flight batch whose tasks have not yet finished
   * downloading and persisting). `contract-scan.json` persists this cursor instead of the
   * speculative read-ahead offset so restarts never skip in-memory queued contracts.
   */
  setSafeContractScanCursor(cursor: ContractScanCursor | undefined): void {
    this.safeContractScan =
      cursor !== undefined
        ? { bucket: cursor.bucket, byteOffset: cursor.byteOffset, segment: cursor.segment }
        : undefined
  }

  /** Pull the next window of contract rows from sorted bucket journals. */
  nextContractScanBatch(
    maxRows: number,
    opts?: { skipPersisted?: boolean },
  ): IngestedAccountMeta[] {
    if (!this.enabled || this.activeStateRoot === undefined || this.contractScanComplete) {
      return []
    }
    if (this.contractScan === undefined) {
      this.contractScan = { bucket: 0, byteOffset: BINARY_ACCOUNT_JOURNAL_MAGIC.length }
    }
    const out: IngestedAccountMeta[] = []
    const rowSize = BINARY_ACCOUNT_JOURNAL_RECORD_SIZE
    const chunkRows = 512
    const chunkBuf =
      this.contractScanScratchBuf ??
      (this.contractScanScratchBuf = Buffer.allocUnsafe(chunkRows * rowSize))
    const canSkipPersisted =
      opts?.skipPersisted === true &&
      this.persistedCodeIndexComplete &&
      this.persistedStorageIndexComplete
    const maxRowsScanned = canSkipPersisted ? 16_384 : Number.POSITIVE_INFINITY
    let rowsScanned = 0
    while (out.length < maxRows && rowsScanned < maxRowsScanned && this.contractScan.bucket < 16) {
      const file = this.contractScanJournalFile()
      if (file === undefined || !fs.existsSync(file)) {
        this.advanceContractScanToNextJournal()
        continue
      }
      const stat = fs.statSync(file)
      if (stat.size <= this.contractScan.byteOffset) {
        this.advanceContractScanToNextJournal()
        continue
      }
      const fd = fs.openSync(file, 'r')
      const maybeMisaligned = (stat.size - BINARY_ACCOUNT_JOURNAL_MAGIC.length) % rowSize !== 0
      try {
        while (
          out.length < maxRows &&
          rowsScanned < maxRowsScanned &&
          this.contractScan.byteOffset + rowSize <= stat.size
        ) {
          const remainingBytes = stat.size - this.contractScan.byteOffset
          const rowsToRead = Math.min(chunkRows, Math.floor(remainingBytes / rowSize))
          if (rowsToRead <= 0) break
          const bytesToRead = rowsToRead * rowSize
          const n = fs.readSync(fd, chunkBuf, 0, bytesToRead, this.contractScan.byteOffset)
          const rowsRead = Math.floor(n / rowSize)
          if (rowsRead <= 0) break
          for (let r = 0; r < rowsRead; r++) {
            const base = r * rowSize
            if (
              maybeMisaligned &&
              chunkBuf[base] === BINARY_ACCOUNT_JOURNAL_MAGIC[0] &&
              chunkBuf[base + 1] === BINARY_ACCOUNT_JOURNAL_MAGIC[1] &&
              chunkBuf[base + 2] === BINARY_ACCOUNT_JOURNAL_MAGIC[2] &&
              chunkBuf[base + 3] === BINARY_ACCOUNT_JOURNAL_MAGIC[3]
            ) {
              // Recover cleanly from legacy pre-fix mid-file magic headers by skipping 4 bytes and re-reading aligned rows.
              this.contractScan.byteOffset += BINARY_ACCOUNT_JOURNAL_MAGIC.length
              break
            }
            this.contractScan.byteOffset += rowSize
            rowsScanned++
            const binaryAccount = chunkBuf.subarray(base + 32, base + rowSize)
            const hasCode = isBinaryAccountContract(binaryAccount)
            const hasStorage = !isBinaryAccountEmptyStorage(binaryAccount)
            if (!hasCode && !hasStorage) {
              continue
            }
            if (canSkipPersisted) {
              const missingCode =
                hasCode && !this.persistedCodeSet.hasBytes(getBinaryAccountCodeHash(binaryAccount))
              const missingStorage =
                hasStorage && !this.persistedStorageSet.hasBytes(chunkBuf.subarray(base, base + 32))
              if (!missingCode && !missingStorage) {
                continue
              }
            }
            out.push({
              accountHash: new Uint8Array(chunkBuf.subarray(base, base + 32)),
              codeHash: new Uint8Array(getBinaryAccountCodeHash(binaryAccount)),
              storageRoot: new Uint8Array(getBinaryAccountStorageRoot(binaryAccount)),
            })
            if (out.length >= maxRows) break
          }
        }
      } finally {
        fs.closeSync(fd)
      }
      if (this.contractScan.byteOffset + rowSize > stat.size) {
        this.advanceContractScanToNextJournal()
      }
    }
    if (this.contractScan !== undefined && this.contractScan.bucket >= 16) {
      this.contractScanComplete = true
      this.contractScan = undefined
      this.persistContractScanCursor()
    }
    return out
  }

  private resetPrefixCursorFromBucket(bucket: SnapBucket): void {
    if (compareBytes32(bucket.currentLastHash, bucket.limitHash) >= 0) {
      bucket.subRanges = []
      return
    }
    bucket.subRanges = [
      newPrefixCursor(bucket.index, bucket.currentLastHash, bucket.limitHash, bucket.index),
    ]
  }

  private segmentKeyFromPath(filePath: string): string | undefined {
    const base = path.basename(filePath)
    if (!base.endsWith('.seg')) return undefined
    const dot = base.indexOf('.')
    if (dot < 0) return undefined
    return base.slice(dot + 1, -4)
  }

  private applySavedSubRanges(
    bucket: SnapBucket,
    saved: SerializedSubRange[],
    lastHashByJournal: ReadonlyMap<string, Uint8Array>,
  ): void {
    if (saved.length === 0) {
      bucket.subRanges = []
      bucket.currentLastHash = new Uint8Array(bucket.limitHash)
      return
    }
    const ranges: SnapRangeCursor[] = []
    for (let idx = 0; idx < saved.length; idx++) {
      const s = saved[idx]!
      const journal = s.journal === 'prefix' ? 'prefix' : s.journal
      if (journal.startsWith('refresh-')) continue
      let origin = unprefixedHexToBytes(s.origin.replace(/^0x/i, ''))
      const limit = unprefixedHexToBytes(s.limit.replace(/^0x/i, ''))
      const lastHash = lastHashByJournal.get(journal)
      if (lastHash !== undefined) {
        const next = incrementKey32(lastHash)
        if (compareBytes32(next, origin) > 0) {
          origin = next
        }
      }
      if (compareBytes32(origin, limit) <= 0) {
        ranges.push({
          id: bucket.index * 1000 + idx,
          bucketIndex: bucket.index,
          origin,
          limit,
          journal,
        })
      }
    }
    bucket.subRanges = ranges
  }

  private contractScanJournalFile(): string | undefined {
    if (this.activeStateRoot === undefined || this.contractScan === undefined) return undefined
    const journal = this.contractScan.segment ?? 'prefix'
    return this.accountJournalPath(this.contractScan.bucket, this.activeStateRoot, journal)
  }

  private advanceContractScanToNextJournal(): void {
    if (this.contractScan === undefined || this.activeStateRoot === undefined) return
    const segments = this.listSegmentJournalFiles(this.contractScan.bucket, this.activeStateRoot)
      .map((f) => this.segmentKeyFromPath(f))
      .filter((k): k is string => k !== undefined)
    if (this.contractScan.segment === undefined) {
      if (segments.length > 0) {
        this.contractScan.segment = segments[0]!
        this.contractScan.byteOffset = BINARY_ACCOUNT_JOURNAL_MAGIC.length
        return
      }
      this.contractScan.bucket++
      this.contractScan.byteOffset = BINARY_ACCOUNT_JOURNAL_MAGIC.length
      return
    }
    const curIdx = segments.indexOf(this.contractScan.segment)
    if (curIdx >= 0 && curIdx + 1 < segments.length) {
      this.contractScan.segment = segments[curIdx + 1]!
      this.contractScan.byteOffset = BINARY_ACCOUNT_JOURNAL_MAGIC.length
      return
    }
    this.contractScan.bucket++
    this.contractScan.segment = undefined
    this.contractScan.byteOffset = BINARY_ACCOUNT_JOURNAL_MAGIC.length
  }

  private buildCodeShardIndex(file: string): Map<string, { offset: number; length: number }> {
    const entries = new Map<string, { offset: number; length: number }>()
    try {
      const stat = fs.statSync(file)
      const fd = fs.openSync(file, 'r')
      const header = Buffer.alloc(36)
      try {
        let offset = 0
        while (offset + 36 <= stat.size) {
          const n = fs.readSync(fd, header, 0, 36, offset)
          if (n < 36) break
          const hashHex = header.subarray(0, 32).toString('hex')
          const len = header.readUInt32BE(32)
          entries.set(hashHex, { offset: offset + 36, length: len })
          offset += 36 + len
        }
      } finally {
        fs.closeSync(fd)
      }
    } catch {
      // ignore malformed shard
    }
    return entries
  }

  /** Cold bytecode lookup for {@link FlatStateManager} (shared `code/shard-*.bin`, legacy `code/<xx>/<rest>`, and pivot `code/shard-*.bin`). */
  lookupCodeByHash(codeHash: Uint8Array): Uint8Array | undefined {
    if (!this.enabled) return undefined
    const hashHex = bytesToHex(codeHash).slice(2).toLowerCase()
    const pending = this.pendingCodeWrites.get(hashHex)
    if (pending !== undefined) return new Uint8Array(pending)
    if (this.persistedCodeIndexComplete && !this.persistedCodeSet.hasBytes(codeHash)) {
      return undefined
    }
    if (this.persistedCodeSet.size === 0 && !this.checkAnyCodeOnDisk()) {
      return undefined
    }
    const shard = hashHex.slice(0, 2)
    const shardIdx = this.loadSharedCodeShardIndex(shard)
    const shardEntry = shardIdx?.entries.get(hashHex)
    if (shardEntry !== undefined) {
      const shardBin = path.join(this.networkDir, 'code', `shard-${shard}.bin`)
      try {
        const fd = fs.openSync(shardBin, 'r')
        const buf = Buffer.allocUnsafe(shardEntry.length)
        try {
          const n = fs.readSync(fd, buf, 0, shardEntry.length, shardEntry.offset)
          if (n === shardEntry.length) return new Uint8Array(buf)
        } finally {
          fs.closeSync(fd)
        }
      } catch {
        // fall through to legacy paths
      }
    }
    const sharedPath = path.join(this.networkDir, 'code', shard, hashHex.slice(2))
    if (fs.existsSync(sharedPath)) {
      try {
        return new Uint8Array(fs.readFileSync(sharedPath))
      } catch {
        // fall through to legacy shard
      }
    }
    if (this.activeStateRoot === undefined) {
      const active = this.readActive()
      if (active === undefined) return undefined
      this.activeStateRoot = active.stateRoot
    }
    const file = path.join(this.pivotDir(this.activeStateRoot), 'code', `shard-${shard}.bin`)
    if (!fs.existsSync(file)) return undefined
    const stat = fs.statSync(file)
    let cached = this.codeLookupIndex.get(file)
    if (cached === undefined || cached.fileSize !== stat.size) {
      cached = { fileSize: stat.size, entries: this.buildCodeShardIndex(file) }
      this.codeLookupIndex.set(file, cached)
    }
    const entry = cached.entries.get(hashHex)
    if (entry === undefined) return undefined
    const fd = fs.openSync(file, 'r')
    const buf = Buffer.alloc(entry.length)
    try {
      const n = fs.readSync(fd, buf, 0, entry.length, entry.offset)
      if (n < entry.length) return undefined
      return new Uint8Array(buf)
    } finally {
      fs.closeSync(fd)
    }
  }

  sampleAccountsFromDisk(opts: {
    prefixHex?: string
    limit: number
    sortByBalanceDesc?: boolean
  }): Array<{ accountHash: Uint8Array; account: Account }> {
    if (!this.enabled || opts.limit <= 0) return []
    if (this.activeStateRoot === undefined) {
      const active = this.readActive()
      if (active === undefined) return []
      this.activeStateRoot = active.stateRoot
    }
    const prefix = opts.prefixHex?.trim().replace(/^0x/i, '').toLowerCase() ?? ''
    const nibble = prefix.length > 0 ? Number.parseInt(prefix.slice(0, 1), 16) : undefined
    const buckets =
      nibble !== undefined && !Number.isNaN(nibble)
        ? [nibble]
        : Array.from({ length: 16 }, (_, i) => i)
    const rows: Array<{ accountHash: Uint8Array; account: Account }> = []
    const rowSize = BINARY_ACCOUNT_JOURNAL_RECORD_SIZE
    const payloadStart = BINARY_ACCOUNT_JOURNAL_MAGIC.length
    const isTopBalanceScan = opts.sortByBalanceDesc === true
    for (const bucket of buckets) {
      if (!isTopBalanceScan && rows.length >= opts.limit) break
      const files = [
        this.accountFile(bucket, this.activeStateRoot),
        ...this.listSegmentJournalFiles(bucket, this.activeStateRoot),
      ]
      for (const file of files) {
        if (!isTopBalanceScan && rows.length >= opts.limit) break
        if (!fs.existsSync(file)) continue
        const stat = fs.statSync(file)
        const recordCount = Math.floor((stat.size - payloadStart) / rowSize)
        if (recordCount <= 0) continue
        const want = Math.min(recordCount, isTopBalanceScan ? 256 : opts.limit - rows.length)
        const start = isTopBalanceScan
          ? Math.max(payloadStart, stat.size - want * rowSize)
          : payloadStart
        const maxPerFile = isTopBalanceScan ? want : opts.limit - rows.length
        let readInFile = 0
        const fd = fs.openSync(file, 'r')
        const rowBuf = Buffer.alloc(rowSize)
        try {
          for (
            let offset = start;
            offset + rowSize <= stat.size && readInFile < maxPerFile;
            offset += rowSize
          ) {
            fs.readSync(fd, rowBuf, 0, rowSize, offset)
            const accountHash = new Uint8Array(rowBuf.subarray(0, 32))
            const hashHex = bytesToHex(accountHash).slice(2).toLowerCase()
            if (prefix.length > 0 && !hashHex.startsWith(prefix)) continue
            const account = binaryAccountToAccount(new Uint8Array(rowBuf.subarray(32, rowSize)))
            rows.push({ accountHash, account })
            readInFile++
          }
        } finally {
          fs.closeSync(fd)
        }
      }
    }
    if (isTopBalanceScan && rows.length > 1) {
      rows.sort((a, b) => (a.account.balance > b.account.balance ? -1 : 1))
    }
    return rows.slice(0, opts.limit)
  }

  /** On-disk account journal paths for one nibble bucket at the active pivot (WP-16f). */
  accountJournalPathsForBucket(bucketIndex: number): string[] {
    if (!this.enabled) return []
    if (this.activeStateRoot === undefined) {
      const active = this.readActive()
      if (active === undefined) return []
      this.activeStateRoot = active.stateRoot
      this.seedInitializedAccountFiles(active.stateRoot)
    }
    return [
      this.accountFile(bucketIndex, this.activeStateRoot),
      ...this.listSegmentJournalFiles(bucketIndex, this.activeStateRoot),
    ]
  }

  /** Cold account lookup for {@link FlatStateManager} (sorted binary journals). */
  lookupBinaryAccountByHash(accountHash: Uint8Array): Uint8Array | undefined {
    if (!this.enabled) return undefined
    if (this.activeStateRoot === undefined) {
      const active = this.readActive()
      if (active === undefined) return undefined
      this.activeStateRoot = active.stateRoot
      this.seedInitializedAccountFiles(active.stateRoot)
    }
    const nibble = accountHash[0]! >> 4
    for (const meta of this.loadAccountJournalMeta(nibble, this.activeStateRoot)) {
      if (
        compareBytes32(accountHash, meta.minKey) < 0 ||
        compareBytes32(accountHash, meta.maxKey) > 0
      ) {
        continue
      }
      const hit = this.lookupBinaryAccountInFile(meta, accountHash)
      if (hit !== undefined) return hit
    }
    return undefined
  }

  /** Parallel cold account prefetch for {@link FlatStateManager.consumeBALBatch} (WP-14). */
  async lookupBinaryAccountsBatchAsync(
    accountHashes: Uint8Array[],
    concurrency = 32,
  ): Promise<Map<string, Uint8Array | undefined>> {
    const out = new Map<string, Uint8Array | undefined>()
    if (!this.enabled || accountHashes.length === 0) return out
    const root = this.activeStateRoot ?? this.readActive()?.stateRoot
    if (root === undefined) return out
    const unique: Array<{ hash: Uint8Array; key: string; nibble: number }> = []
    const seen = new Set<string>()
    for (const hash of accountHashes) {
      if (hash.length !== 32) continue
      const key = bytesToHex(hash).slice(2).toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      unique.push({ hash, key, nibble: (hash[0]! >>> 4) & 0x0f })
    }
    if (unique.length === 0) return out

    // Preload small journal metadata headers per touched nibble once before fanning out async reads.
    const metaByNibble = new Map<
      number,
      Array<{
        path: string
        recordCount: number
        minKey: Uint8Array
        maxKey: Uint8Array
        min48: number
        max48: number
      }>
    >()
    for (const item of unique) {
      if (!metaByNibble.has(item.nibble)) {
        metaByNibble.set(item.nibble, this.loadAccountJournalMeta(item.nibble, root))
      }
    }

    let cursor = 0
    const worker = async () => {
      const rowBuf = Buffer.allocUnsafe(BINARY_ACCOUNT_JOURNAL_RECORD_SIZE)
      const windowBuf = Buffer.allocUnsafe(BINARY_ACCOUNT_JOURNAL_RECORD_SIZE * 64)
      while (cursor < unique.length) {
        const i = cursor++
        const { hash, key, nibble } = unique[i]!
        const metaList = metaByNibble.get(nibble)
        let hit: Uint8Array | undefined
        if (metaList !== undefined) {
          for (const meta of metaList) {
            if (compareBytes32(hash, meta.minKey) < 0 || compareBytes32(hash, meta.maxKey) > 0) {
              continue
            }
            hit = await this.lookupBinaryAccountInFileAsync(meta, hash, rowBuf, windowBuf)
            if (hit !== undefined) break
          }
        }
        out.set(key, hit)
      }
    }
    const n = Math.min(concurrency, unique.length)
    await Promise.all(Array.from({ length: n }, () => worker()))
    return out
  }

  private getPivotBlockNumberCached(stateRootHex: string): bigint | undefined {
    const key = stateRootHex.toLowerCase()
    const cached = this.pivotBlockNumberCache.get(key)
    if (cached !== undefined) return cached
    const pivotPath = path.join(this.pivotDir(stateRootHex), 'pivot.json')
    if (!fs.existsSync(pivotPath)) return undefined
    try {
      const pivot = JSON.parse(fs.readFileSync(pivotPath, 'utf8')) as { blockNumber?: string }
      if (pivot.blockNumber === undefined) return undefined
      const num = BigInt(pivot.blockNumber)
      this.pivotBlockNumberCache.set(key, num)
      return num
    } catch {
      return undefined
    }
  }

  appendBalTailBatch(entries: BalTailBatchEntry[]): void {
    if (!this.enabled || this.activeStateRoot === undefined || entries.length === 0) return
    const pivotRoot = this.pivotDir(this.activeStateRoot)
    appendBalTailBatch(pivotRoot, entries)
    if (
      this.shadowPersistRoot !== undefined &&
      this.shadowPersistRoot.toLowerCase() !== this.activeStateRoot.toLowerCase()
    ) {
      const shadowRootDir = this.pivotDir(this.shadowPersistRoot)
      const shadowPivotBlock = this.getPivotBlockNumberCached(this.shadowPersistRoot) ?? 0n
      const shadowEntries = entries.filter((e) => e.blockNumber > shadowPivotBlock)
      if (shadowEntries.length > 0) {
        appendBalTailBatch(shadowRootDir, shadowEntries)
      }
    }
    const activePivotBlock = this.getPivotBlockNumberCached(this.activeStateRoot)
    const minEarliest = activePivotBlock !== undefined ? activePivotBlock + 1n : undefined
    enforceBalTailRetention(pivotRoot, { minEarliest })
  }

  private journalMetaCacheKey(nibble: number, stateRootHex: string): string {
    return `${stateRootHex.toLowerCase()}:${nibble.toString(16)}`
  }

  private closeCachedFileHandle(file: string): void {
    const pending = this.lookupFileHandleCache.get(file)
    if (pending === undefined) return
    this.lookupFileHandleCache.delete(file)
    void pending.then((fh) => fh?.close().catch(() => {}))
  }

  private invalidateAccountJournalMeta(nibble: number): void {
    const root = this.activeStateRoot ?? this.readActive()?.stateRoot
    if (root === undefined) return
    const key = this.journalMetaCacheKey(nibble, root)
    const existing = this.accountJournalMetaCache.get(key)
    if (existing !== undefined) {
      for (const meta of existing) {
        this.closeCachedFileHandle(meta.path)
      }
    }
    this.accountJournalMetaCache.delete(key)
  }

  private loadAccountJournalMeta(
    nibble: number,
    stateRootHex: string,
  ): Array<{
    path: string
    recordCount: number
    minKey: Uint8Array
    maxKey: Uint8Array
    min48: number
    max48: number
  }> {
    const cacheKey = this.journalMetaCacheKey(nibble, stateRootHex)
    const cached = this.accountJournalMetaCache.get(cacheKey)
    if (cached !== undefined) return cached
    const files = [
      this.accountFile(nibble, stateRootHex),
      ...this.listSegmentJournalFiles(nibble, stateRootHex),
    ]
    const payloadStart = BINARY_ACCOUNT_JOURNAL_MAGIC.length
    const rowSize = BINARY_ACCOUNT_JOURNAL_RECORD_SIZE
    const journalFiles: Array<{
      path: string
      recordCount: number
      minKey: Uint8Array
      maxKey: Uint8Array
      min48: number
      max48: number
    }> = []
    const scratch = this.lookupRowScratch
    for (const file of files) {
      if (!fs.existsSync(file)) continue
      let fd = this.lookupFdCache.get(file)
      if (fd === undefined) {
        try {
          fd = fs.openSync(file, 'r')
          this.lookupFdCache.set(file, fd)
        } catch {
          continue
        }
      }
      let size = 0
      try {
        size = fs.fstatSync(fd).size
      } catch {
        continue
      }
      const recordCount = Math.floor((size - payloadStart) / rowSize)
      if (recordCount <= 0) continue
      fs.readSync(fd, scratch, 0, rowSize, payloadStart)
      const minKey = new Uint8Array(scratch.subarray(0, 32))
      const lastOff = payloadStart + (recordCount - 1) * rowSize
      fs.readSync(fd, scratch, 0, rowSize, lastOff)
      const maxKey = new Uint8Array(scratch.subarray(0, 32))
      journalFiles.push({
        path: file,
        recordCount,
        minKey,
        maxKey,
        min48: SnapPivotStore.hashTop48Num(minKey),
        max48: SnapPivotStore.hashTop48Num(maxKey),
      })
    }
    this.accountJournalMetaCache.set(cacheKey, journalFiles)
    return journalFiles
  }

  private getLookupFileHandle(file: string): Promise<fs.promises.FileHandle | undefined> {
    let pending = this.lookupFileHandleCache.get(file)
    if (pending === undefined) {
      pending = fs.promises.open(file, 'r').catch(() => undefined)
      this.lookupFileHandleCache.set(file, pending)
    }
    return pending
  }

  private static hashTop48Num(accountHash: Uint8Array): number {
    return (
      accountHash[0]! * 2 ** 40 +
      accountHash[1]! * 2 ** 32 +
      accountHash[2]! * 2 ** 24 +
      accountHash[3]! * 2 ** 16 +
      accountHash[4]! * 2 ** 8 +
      accountHash[5]!
    )
  }

  private static binarySearchWindow(
    window: Buffer,
    windowRows: number,
    rowSize: number,
    accountHash: Uint8Array,
  ): Uint8Array | undefined {
    let wlo = 0
    let whi = windowRows - 1
    while (wlo <= whi) {
      const wm = (wlo + whi) >>> 1
      const off = wm * rowSize
      const cmp = compareBytes32(window.subarray(off, off + 32), accountHash)
      if (cmp === 0) {
        return new Uint8Array(window.subarray(off + 32, off + rowSize))
      }
      if (cmp < 0) wlo = wm + 1
      else whi = wm - 1
    }
    return undefined
  }

  private lookupBinaryAccountInFile(
    meta: { path: string; recordCount: number; min48: number; max48: number },
    accountHash: Uint8Array,
  ): Uint8Array | undefined {
    const file = meta.path
    let fd = this.lookupFdCache.get(file)
    if (fd === undefined) {
      if (!fs.existsSync(file)) return undefined
      try {
        fd = fs.openSync(file, 'r')
        this.lookupFdCache.set(file, fd)
      } catch {
        return undefined
      }
    }
    const payloadStart = BINARY_ACCOUNT_JOURNAL_MAGIC.length
    const rowSize = BINARY_ACCOUNT_JOURNAL_RECORD_SIZE
    const recordCount = meta.recordCount
    if (recordCount <= 0) return undefined
    const rowBuf = this.lookupRowScratch
    const windowBuf = this.lookupWindowScratch
    let lo = 0
    let hi = recordCount - 1
    let lo48 = meta.min48
    let hi48 = meta.max48
    const target48 = SnapPivotStore.hashTop48Num(accountHash)
    let interpolationSteps = 0
    while (lo <= hi) {
      if (hi - lo < 64) {
        const windowRows = hi - lo + 1
        const windowBytes = windowRows * rowSize
        const baseOff = payloadStart + lo * rowSize
        fs.readSync(fd, windowBuf, 0, windowBytes, baseOff)
        return SnapPivotStore.binarySearchWindow(windowBuf, windowRows, rowSize, accountHash)
      }
      let mid: number
      if (interpolationSteps < 6 && hi48 > lo48) {
        const ratio = (target48 - lo48) / (hi48 - lo48)
        mid = lo + Math.floor(Math.max(0, Math.min(1, ratio)) * (hi - lo))
        if (mid <= lo) mid = lo + 1
        else if (mid >= hi) mid = hi - 1
        interpolationSteps += 1
      } else {
        mid = (lo + hi) >>> 1
      }
      const offset = payloadStart + mid * rowSize
      fs.readSync(fd, rowBuf, 0, rowSize, offset)
      const cmp = compareBytes32(rowBuf.subarray(0, 32), accountHash)
      if (cmp === 0) {
        return new Uint8Array(rowBuf.subarray(32, rowSize))
      }
      const mid48 = SnapPivotStore.hashTop48Num(rowBuf)
      if (cmp < 0) {
        lo = mid + 1
        lo48 = mid48
      } else {
        hi = mid - 1
        hi48 = mid48
      }
    }
    return undefined
  }

  private async lookupBinaryAccountInFileAsync(
    meta: { path: string; recordCount: number; min48: number; max48: number },
    accountHash: Uint8Array,
    rowBuf: Buffer,
    windowBuf: Buffer,
  ): Promise<Uint8Array | undefined> {
    const fh = await this.getLookupFileHandle(meta.path)
    if (fh === undefined) return undefined
    const payloadStart = BINARY_ACCOUNT_JOURNAL_MAGIC.length
    const rowSize = BINARY_ACCOUNT_JOURNAL_RECORD_SIZE
    const recordCount = meta.recordCount
    if (recordCount <= 0) return undefined
    let lo = 0
    let hi = recordCount - 1
    let lo48 = meta.min48
    let hi48 = meta.max48
    const target48 = SnapPivotStore.hashTop48Num(accountHash)
    let interpolationSteps = 0
    try {
      while (lo <= hi) {
        if (hi - lo < 64) {
          const windowRows = hi - lo + 1
          const windowBytes = windowRows * rowSize
          const baseOff = payloadStart + lo * rowSize
          await fh.read(windowBuf, 0, windowBytes, baseOff)
          return SnapPivotStore.binarySearchWindow(windowBuf, windowRows, rowSize, accountHash)
        }
        let mid: number
        if (interpolationSteps < 6 && hi48 > lo48) {
          const ratio = (target48 - lo48) / (hi48 - lo48)
          mid = lo + Math.floor(Math.max(0, Math.min(1, ratio)) * (hi - lo))
          if (mid <= lo) mid = lo + 1
          else if (mid >= hi) mid = hi - 1
          interpolationSteps += 1
        } else {
          mid = (lo + hi) >>> 1
        }
        const offset = payloadStart + mid * rowSize
        await fh.read(rowBuf, 0, rowSize, offset)
        const cmp = compareBytes32(rowBuf.subarray(0, 32), accountHash)
        if (cmp === 0) {
          return new Uint8Array(rowBuf.subarray(32, rowSize))
        }
        const mid48 = SnapPivotStore.hashTop48Num(rowBuf)
        if (cmp < 0) {
          lo = mid + 1
          lo48 = mid48
        } else {
          hi = mid - 1
          hi48 = mid48
        }
      }
      return undefined
    } catch {
      this.closeCachedFileHandle(meta.path)
      return undefined
    }
  }

  /**
   * Account journals still on a pivot directory.
   * Trust `buckets.json` only for a bucket that has a non-empty journal file.
   * A saved count with no file is ignored. A file with no saved count is scanned.
   */
  private heldAccountCount(stateRootHex: string): number {
    const dir = this.pivotDir(stateRootHex)
    const accountsDir = path.join(dir, 'accounts')
    if (!fs.existsSync(accountsDir)) return 0
    let saved: SerializedBucket[] | undefined
    const bucketsPath = path.join(dir, 'buckets.json')
    if (fs.existsSync(bucketsPath)) {
      saved = readStoredDoc<{ buckets: SerializedBucket[] }>(bucketsPath).buckets
    }
    const countedSavedBuckets = new Set<number>()
    let total = 0
    for (const name of fs.readdirSync(accountsDir)) {
      const isPrefix = /^[0-9a-f]\.bin$/i.test(name)
      const isSegment = /^[0-9a-f]\..+\.seg$/i.test(name)
      if (!isPrefix && !isSegment) continue
      const filePath = path.join(accountsDir, name)
      const statSize = fs.statSync(filePath).size
      if (statSize === 0) continue
      const index = Number.parseInt(name.slice(0, 1), 16)
      const row = saved?.find((b) => b.index === index)
      if (row !== undefined && row.accountsLoaded > 0) {
        if (!countedSavedBuckets.has(index)) {
          countedSavedBuckets.add(index)
          total += row.accountsLoaded
        }
        continue
      }
      if (
        statSize >= BINARY_ACCOUNT_JOURNAL_MAGIC.length &&
        this.fileHasBinaryJournalMagicSync(filePath)
      ) {
        total += Math.floor(
          (statSize - BINARY_ACCOUNT_JOURNAL_MAGIC.length) / BINARY_ACCOUNT_JOURNAL_RECORD_SIZE,
        )
      } else {
        total += countAccountJournalRecords(new Uint8Array(fs.readFileSync(filePath)))
      }
    }
    return total
  }

  private fileHasBinaryJournalMagicSync(filePath: string): boolean {
    const head = Buffer.alloc(BINARY_ACCOUNT_JOURNAL_MAGIC.length)
    const fd = fs.openSync(filePath, 'r')
    try {
      const n = fs.readSync(fd, head, 0, head.length, 0)
      if (n < BINARY_ACCOUNT_JOURNAL_MAGIC.length) return false
    } finally {
      fs.closeSync(fd)
    }
    for (let i = 0; i < BINARY_ACCOUNT_JOURNAL_MAGIC.length; i++) {
      if (head[i] !== BINARY_ACCOUNT_JOURNAL_MAGIC[i]) return false
    }
    return true
  }

  /** Create or switch active pivot; prune to active + previous only. */
  activatePivot(meta: { blockNumber: bigint; blockHash: Uint8Array; stateRoot: Uint8Array }): void {
    if (!this.enabled) return
    const stateRootHex = bytesToHex(meta.stateRoot)
    const prior = this.readActive()
    let previousStateRoot: string | null = null
    if (prior !== undefined) {
      if (prior.stateRoot.toLowerCase() !== stateRootHex.toLowerCase()) {
        previousStateRoot = prior.stateRoot
        this.storageBinOffsets.clear()
        this.completeChunkOffsets.clear()
        this.storageEty2Index.clear()
        this.storageEty2Order.length = 0
        this.ensuredStorageDirs.clear()
      } else {
        previousStateRoot = prior.previousStateRoot ?? null
      }
    }
    const dir = this.pivotDir(stateRootHex)
    fs.mkdirSync(path.join(dir, 'accounts'), { recursive: true })
    fs.mkdirSync(path.join(dir, 'code'), { recursive: true })
    fs.mkdirSync(path.join(dir, 'storage'), { recursive: true })
    const pivotPath = path.join(dir, 'pivot.json')
    if (!fs.existsSync(pivotPath)) {
      writeAtomicDoc(pivotPath, {
        blockNumber: meta.blockNumber.toString(),
        blockHash: bytesToHex(meta.blockHash),
        stateRoot: stateRootHex,
        anchoredAt: Date.now(),
      } satisfies PivotMeta)
      writeAtomicDoc(path.join(dir, 'buckets.json'), {
        buckets: serializeBuckets(createSnapBuckets()),
      })
    }
    if (prior !== undefined && prior.stateRoot.toLowerCase() === stateRootHex.toLowerCase()) {
      writeAtomicDoc(path.join(this.networkDir, 'active.json'), {
        ...prior,
        stateRoot: stateRootHex,
        previousStateRoot,
      } satisfies ActiveMeta)
    } else {
      writeAtomicDoc(path.join(this.networkDir, 'active.json'), {
        stateRoot: stateRootHex,
        previousStateRoot,
      } satisfies ActiveMeta)
    }
    this.activeStateRoot = stateRootHex
    this.seedInitializedAccountFiles(stateRootHex)
    this.prunePivots(stateRootHex, previousStateRoot)
  }

  private seedInitializedAccountFiles(stateRootHex: string): void {
    this.initializedAccountFiles.clear()
    for (const fd of this.lookupFdCache.values()) {
      try {
        fs.closeSync(fd)
      } catch {
        // ignore
      }
    }
    this.lookupFdCache.clear()
    for (const file of [...this.lookupFileHandleCache.keys()]) {
      this.closeCachedFileHandle(file)
    }
    this.accountJournalMetaCache.clear()
    this.pivotBlockNumberCache.clear()
    const dir = path.join(this.pivotDir(stateRootHex), 'accounts')
    if (!fs.existsSync(dir)) return
    for (const name of fs.readdirSync(dir)) {
      if (!name.endsWith('.bin') && !name.endsWith('.seg')) continue
      const file = path.join(dir, name)
      try {
        if (fs.statSync(file).size > 0) this.initializedAccountFiles.add(file)
      } catch {
        // race with concurrent append
      }
    }
  }

  private readActive(): ActiveMeta | undefined {
    const activePath = path.join(this.networkDir, 'active.json')
    if (!fs.existsSync(activePath)) return undefined
    return readStoredDoc<ActiveMeta>(activePath)
  }

  private prunePivots(activeHex: string, previousHex: string | null): void {
    const pivotsRoot = path.join(this.networkDir, 'pivots')
    if (!fs.existsSync(pivotsRoot)) return
    const keep = new Set<string>()
    keep.add(activeHex.slice(2).toLowerCase())
    if (previousHex !== null) {
      keep.add(previousHex.replace(/^0x/i, '').toLowerCase())
    }
    for (const name of fs.readdirSync(pivotsRoot)) {
      if (keep.has(name.toLowerCase())) continue
      fs.rmSync(path.join(pivotsRoot, name), { recursive: true, force: true })
    }
  }

  private pushContractRowsFromSlab(slab: Uint8Array): void {
    const stride = 136
    for (let offset = 0; offset + stride <= slab.length; offset += stride) {
      const accountHash = slab.subarray(offset, offset + 32)
      const binaryAccount = slab.subarray(offset + 32, offset + stride)
      if (!isBinaryAccountContract(binaryAccount) && isBinaryAccountEmptyStorage(binaryAccount)) {
        continue
      }
      this.restoredContracts.push({
        accountHash: new Uint8Array(accountHash),
        codeHash: new Uint8Array(getBinaryAccountCodeHash(binaryAccount)),
        storageRoot: new Uint8Array(getBinaryAccountStorageRoot(binaryAccount)),
      })
    }
  }

  private restoreBinaryJournalSync(
    raw: Uint8Array,
    stateManager: FlatStateManager,
  ): { recordCount: number; lastHash?: Uint8Array } {
    if (!isBinaryAccountJournalFile(raw)) {
      return { recordCount: 0 }
    }
    let recordCount = 0
    let lastHash: Uint8Array | undefined
    const payloadStart = BINARY_ACCOUNT_JOURNAL_MAGIC.length
    const rowSize = 136
    const totalRows = Math.floor((raw.length - payloadStart) / rowSize)
    const batchRows = 4000
    for (let rowStart = 0; rowStart < totalRows; rowStart += batchRows) {
      const batchCount = Math.min(batchRows, totalRows - rowStart)
      const byteStart = payloadStart + rowStart * rowSize
      const slab = raw.subarray(byteStart, byteStart + batchCount * rowSize)
      stateManager.putSnapBinaryAccountsFromSlab(slab)
      this.pushContractRowsFromSlab(slab)
      recordCount += batchCount
      const lastRowOffset = byteStart + (batchCount - 1) * rowSize
      lastHash = raw.subarray(lastRowOffset, lastRowOffset + 32)
    }
    return { recordCount, lastHash }
  }

  private async restoreBinaryJournalAsync(
    bucketIndex: number,
    raw: Uint8Array,
    stateManager: FlatStateManager,
    bucket: SnapBucket,
    spine: EthySpine,
    maybeYield: () => Promise<void>,
  ): Promise<{ recordCount: number; lastHash?: Uint8Array }> {
    let recordCount = 0
    let lastHash: Uint8Array | undefined
    // 1,000 rows stays inside the main-thread turn budget under v8 coverage.
    // A 4,000-row slab was ~40ms on the CI coverage job.
    await forEachBinaryJournalBatch(raw, 1000, async (slab, lastHashInBatch) => {
      stateManager.putSnapBinaryAccountsFromSlab(slab)
      this.pushContractRowsFromSlab(slab)
      const batchRows = slab.length / 136
      recordCount += batchRows
      lastHash = lastHashInBatch
      const cursor = journalCursorAfterRecords(
        bucketIndex,
        recordCount,
        lastHashInBatch,
        bucket.startHash,
      )
      bucket.accountsLoaded = cursor.accountsLoaded
      bucket.currentLastHash = cursor.currentLastHash
      spine.totalAccountsSynced = stateManager.accountCount()
      await maybeYield()
    })
    return { recordCount, lastHash }
  }

  /** Active pivot `accounts/` directory for ETHY/0 worker serving (WP-06c). */
  activePivotAccountsDir(): string | undefined {
    if (!this.enabled || this.activeStateRoot === undefined) return undefined
    return path.join(this.pivotDir(this.activeStateRoot), 'accounts')
  }

  ethyBucketsBitmaskFromBuckets(buckets: readonly SnapBucket[]): number {
    let mask = 0
    for (const b of buckets) {
      if (b.status === 'done') mask |= 1 << b.index
    }
    return mask
  }

  persistEthyBucketsBitmask(mask: number): void {
    if (!this.enabled) return
    const active = this.readActive()
    if (active === undefined) return
    writeAtomicDoc(path.join(this.networkDir, 'active.json'), {
      ...active,
      ethyBucketsBitmask: mask,
    } satisfies ActiveMeta)
  }

  /** Live path: one async append per verified account slab (magic prefix on empty file). */
  appendVerifiedSlabAsync(
    bucketIndex: number,
    slab: Uint8Array,
    buckets: SnapBucket[],
    journal: 'prefix' | string = 'prefix',
    proof?: ChunkProofFields,
  ): Promise<void> {
    const root = this.persistStateRoot()
    if (!this.enabled || root === undefined || slab.length === 0) {
      return Promise.resolve()
    }
    this.lastBuckets = buckets
    const epoch = this.pivotEpoch
    const file = this.accountJournalPath(bucketIndex, root, journal)
    const prior = this.accountWriteChains.get(file) ?? Promise.resolve()
    const next = prior
      .catch(() => undefined)
      .then(async () => {
        if (epoch !== this.pivotEpoch || !fs.existsSync(this.networkDir)) return
        const priorSize = fs.existsSync(file) ? fs.statSync(file).size : 0
        const writeMagic = priorSize === 0
        try {
          if (writeMagic) {
            await fs.promises.mkdir(path.dirname(file), { recursive: true })
          }
          const slabByteOffset = writeMagic ? BINARY_ACCOUNT_JOURNAL_MAGIC.length : priorSize
          const body = writeMagic
            ? Buffer.concat([Buffer.from(BINARY_ACCOUNT_JOURNAL_MAGIC), Buffer.from(slab)])
            : slab
          await fs.promises.appendFile(file, body)
          this.initializedAccountFiles.add(file)
          if (proof !== undefined) {
            const proofFile = proofSidecarPathForJournal(file)
            appendProofRecordSync(proofFile, {
              ...proof,
              slabByteOffset,
              slabByteLength: slab.length,
            })
          }
        } catch (err: unknown) {
          if (typeof err === 'object' && err !== null && 'code' in err && err.code === 'ENOENT') {
            return
          }
          throw err
        }
        this.dirtyAccountBuckets.add(bucketIndex)
        this.invalidateAccountJournalMeta(bucketIndex)
        this.pendingMetadataFlush = true
        this.maybeFlushMetadata(false)
      })
    this.accountWriteChains.set(file, next)
    return next
  }

  appendVerifiedRange(
    bucketIndex: number,
    records: Array<{ accountHash: Uint8Array; binaryAccount: Uint8Array }>,
    buckets: SnapBucket[],
  ): void {
    const root = this.persistStateRoot()
    if (!this.enabled || root === undefined || records.length === 0) return
    this.lastBuckets = buckets
    const file = this.accountFile(bucketIndex, root)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const fileEmpty = !fs.existsSync(file) || fs.statSync(file).size === 0
    const batch =
      fileEmpty && records.length > 0
        ? encodeBinaryAccountJournalBatch(records)
        : encodeBinaryAccountJournalAppendBatch(records)
    const fd = fs.openSync(file, 'a')
    try {
      fs.writeSync(fd, batch)
    } finally {
      fs.closeSync(fd)
    }
    this.dirtyAccountBuckets.add(bucketIndex)
    this.invalidateAccountJournalMeta(bucketIndex)
    this.pendingMetadataFlush = true
    this.maybeFlushMetadata(false)
  }

  /** Legacy variable-length RLP journal append (resume in-progress pivots only). */
  appendVerifiedRangeLegacy(
    bucketIndex: number,
    records: Array<{ accountHash: Uint8Array; accountRlp: Uint8Array }>,
    buckets: SnapBucket[],
  ): void {
    const root = this.persistStateRoot()
    if (!this.enabled || root === undefined || records.length === 0) return
    this.lastBuckets = buckets
    const file = this.accountFile(bucketIndex, root)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const chunks: Uint8Array[] = records.map((row) => encodeAccountJournalRecord(row))
    const batch = Buffer.concat(chunks.map((c) => Buffer.from(c)))
    const fd = fs.openSync(file, 'a')
    try {
      fs.writeSync(fd, batch)
    } finally {
      fs.closeSync(fd)
    }
    this.dirtyAccountBuckets.add(bucketIndex)
    this.invalidateAccountJournalMeta(bucketIndex)
    this.pendingMetadataFlush = true
    this.maybeFlushMetadata(false)
  }

  maybeFlushMetadata(force: boolean): void {
    if (!this.enabled || this.persistStateRoot() === undefined) return
    const now = Date.now()
    if (!force && now - this.lastMetadataFlushAt < this.metadataFlushIntervalMs) return
    if (!this.pendingMetadataFlush && !force) return
    if (this.lastBuckets !== undefined) {
      if (force) {
        this.flushBuckets(this.lastBuckets)
      } else {
        void this.flushBucketsAsync(this.lastBuckets)
      }
    }
    const dirty = [...this.dirtyAccountBuckets]
    this.dirtyAccountBuckets.clear()
    this.pendingMetadataFlush = false
    this.lastMetadataFlushAt = now
    if (force) {
      for (const bucketIndex of dirty) this.fsyncBucketSync(bucketIndex)
    }
  }

  private flushBucketsAsync(buckets: SnapBucket[]): Promise<void> {
    const root = this.persistStateRoot()
    if (!this.enabled || root === undefined) return Promise.resolve()
    this.lastBuckets = buckets
    const dir = this.pivotDir(root)
    const filePath = path.join(dir, 'buckets.json')
    const payload = `${JSON.stringify({ buckets: serializeBuckets(buckets) }, null, 2)}\n`
    const run = async () => {
      await fs.promises.mkdir(dir, { recursive: true })
      const tmp = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`
      let fh: fs.promises.FileHandle | undefined
      try {
        fh = await fs.promises.open(tmp, 'wx')
        await fh.writeFile(payload, 'utf8')
        await fh.close()
        fh = undefined
        await fs.promises.rename(tmp, filePath)
      } catch (err) {
        if (fh !== undefined) {
          try {
            await fh.close()
          } catch {
            // ignore
          }
        }
        try {
          if (fs.existsSync(tmp)) await fs.promises.unlink(tmp)
        } catch {
          // ignore
        }
        const code = (err as NodeJS.ErrnoException).code
        if (code !== 'ENOENT') throw err
      }
    }
    this.bucketsFlushInFlight = (this.bucketsFlushInFlight ?? Promise.resolve()).then(run)
    return this.bucketsFlushInFlight
  }

  private fsyncBucketSync(bucketIndex: number): void {
    const root = this.persistStateRoot()
    if (root === undefined) return
    const files = [
      this.accountFile(bucketIndex, root),
      ...this.listSegmentJournalFiles(bucketIndex, root),
    ]
    for (const file of files) {
      if (!fs.existsSync(file)) continue
      const fd = fs.openSync(file, 'r')
      try {
        fs.fsyncSync(fd)
      } finally {
        fs.closeSync(fd)
      }
    }
  }

  private async fsyncBucketsAsync(bucketIndexes: number[]): Promise<void> {
    const root = this.persistStateRoot()
    if (root === undefined) return
    for (const bucketIndex of bucketIndexes) {
      const file = this.accountFile(bucketIndex, root)
      try {
        const handle = await fs.promises.open(file, 'r')
        try {
          await handle.sync()
        } finally {
          await handle.close()
        }
      } catch {
        // journal not on disk yet
      }
      await new Promise<void>((resolve) => setImmediate(resolve))
    }
  }

  flushBuckets(buckets: SnapBucket[]): void {
    const root = this.persistStateRoot()
    if (!this.enabled || root === undefined) return
    this.lastBuckets = buckets
    const dir = this.pivotDir(root)
    const filePath = path.join(dir, 'buckets.json')
    if (this.bucketsFlushInFlight !== undefined) {
      this.bucketsFlushInFlight = this.bucketsFlushInFlight.then(() => {
        writeAtomicDoc(filePath, {
          buckets: serializeBuckets(buckets),
        })
      })
      return
    }
    writeAtomicDoc(filePath, {
      buckets: serializeBuckets(buckets),
    })
  }

  private scheduleCoalesceFlush(): void {
    if (this.coalesceFlushTimer !== undefined) return
    this.coalesceFlushTimer = setTimeout(() => {
      this.coalesceFlushTimer = undefined
      this.flushBufferedWrites()
    }, COALESCE_FLUSH_INTERVAL_MS)
    this.coalesceFlushTimer.unref?.()
  }

  /** Kick off async disk appends for all buffered per-shard code/storage/complete batches. */
  flushBufferedWrites(): void {
    if (this.coalesceFlushTimer !== undefined) {
      clearTimeout(this.coalesceFlushTimer)
      this.coalesceFlushTimer = undefined
    }
    for (const shard of [...this.bufferedCodeShards.keys()]) {
      this.flushBufferedCodeShard(shard)
    }
    for (const file of [...this.bufferedStorageShards.keys()]) {
      this.flushBufferedStorageShard(file)
    }
    for (const shard of [...this.bufferedCompleteShards.keys()]) {
      this.flushBufferedCompleteShard(shard)
    }
  }

  private flushBufferedCodeShard(shard: string): void {
    const buf = this.bufferedCodeShards.get(shard)
    if (buf === undefined || buf.items.length === 0) return
    this.bufferedCodeShards.delete(shard)
    const { codeDir, bytes: weight, items: list } = buf
    const chainKey = `shared-code:${shard}`
    const prior = this.codeWriteChains.get(chainKey) ?? Promise.resolve()
    const next = prior
      .catch(() => undefined)
      .then(async () => {
        try {
          await SharedCodeDisk.appendShardBatchAsync(
            codeDir,
            list,
            this.codeShardOffsets,
            this.ensuredCodeDirs,
          )
        } catch {
          // Never poison downstream chained writes or leak pendingWriteBytes on transient I/O errors.
        } finally {
          this.pendingWriteBytes = Math.max(0, this.pendingWriteBytes - weight)
          for (const item of list) {
            if (this.pendingCodeWrites.get(item.hex) === item.code) {
              this.pendingCodeWrites.delete(item.hex)
            }
          }
          if (this.codeWriteChains.get(chainKey) === next) this.codeWriteChains.delete(chainKey)
        }
      })
    this.codeWriteChains.set(chainKey, next)
  }

  private flushBufferedCompleteShard(shard: string): void {
    const buf = this.bufferedCompleteShards.get(shard)
    if (buf === undefined || buf.items.length === 0) return
    this.bufferedCompleteShards.delete(shard)
    const { dir, bytes: weight, items: list } = buf
    const chainKey = `storage-chunks:${shard}`
    const prior = this.storageWriteChains.get(chainKey) ?? Promise.resolve()
    const next = prior
      .catch(() => undefined)
      .then(async () => {
        try {
          await EthyStorageStore.writeDiskCompleteBatchAsync(dir, list, this.completeChunkOffsets)
        } catch {
          // Never poison downstream chained writes or leak pendingWriteBytes on transient I/O errors.
        } finally {
          this.pendingWriteBytes = Math.max(0, this.pendingWriteBytes - weight)
          if (this.storageWriteChains.get(chainKey) === next) {
            this.storageWriteChains.delete(chainKey)
          }
        }
      })
    this.storageWriteChains.set(chainKey, next)
  }

  private flushBufferedStorageShard(file: string): Promise<void> {
    const buf = this.bufferedStorageShards.get(file)
    if (buf === undefined || buf.items.length === 0) return Promise.resolve()
    this.bufferedStorageShards.delete(file)
    const { storageDir, chunksDir, bytes: weight, items: list } = buf
    let inFlight = this.inFlightStorageShards.get(file)
    if (inFlight === undefined) {
      inFlight = []
      this.inFlightStorageShards.set(file, inFlight)
    }
    inFlight.push(list)
    const idxPath = storageShardIndexPath(file)
    let combinedBinLen = 0
    for (const entry of list) combinedBinLen += entry.batch.byteLength
    const combinedBin = Buffer.allocUnsafe(combinedBinLen)
    let bPos = 0
    for (const entry of list) {
      combinedBin.set(entry.batch, bPos)
      bPos += entry.batch.byteLength
    }
    const prior = this.storageWriteChains.get(file) ?? Promise.resolve()
    const next = prior
      .catch(() => undefined)
      .then(async () => {
        try {
          if (!this.ensuredStorageDirs.has(storageDir)) {
            await fs.promises.mkdir(storageDir, { recursive: true })
            this.ensuredStorageDirs.add(storageDir)
          }
          let offset = this.storageBinOffsets.get(file)
          if (offset === undefined) {
            try {
              offset = (await fs.promises.stat(file)).size
            } catch {
              offset = 0
            }
          }
          const idxRows: Buffer[] = []
          const extents: Array<{ acctHex: string; extent: StorageEty2Extent }> = []
          const completeRefs: Array<{
            accountHash: Uint8Array
            storageRoot: Uint8Array
            chunkBlockNumber: bigint
            shardPayloadOffset: number
            slotCount: number
          }> = []
          let curOff = offset
          for (const entry of list) {
            const extent = extentFromBatch(entry.batch, curOff)
            if (extent !== undefined) {
              idxRows.push(encodeEty2IndexRow(entry.accountHash, extent))
              extents.push({
                acctHex: entry.acctHex,
                extent,
              })
              if (entry.completeMeta !== undefined && chunksDir !== undefined) {
                completeRefs.push({
                  accountHash: entry.accountHash,
                  storageRoot: entry.completeMeta.storageRoot,
                  chunkBlockNumber: entry.completeMeta.chunkBlockNumber,
                  shardPayloadOffset: curOff + STORAGE_ETY2_HEADER_BYTES,
                  slotCount: extent.slotCount,
                })
              }
            }
            curOff += entry.batch.byteLength
          }
          await fs.promises.appendFile(file, combinedBin)
          this.storageBinOffsets.set(file, curOff)
          if (idxRows.length > 0) {
            await appendEty2IndexRowsAsync(idxPath, Buffer.concat(idxRows))
          }
          if (completeRefs.length > 0 && chunksDir !== undefined) {
            try {
              await EthyStorageStore.writeDiskCompleteRefBatchAsync(
                chunksDir,
                completeRefs,
                this.ensuredStorageDirs,
              )
            } catch {
              // Keep primary ETY2 shard persistence and offset tracking intact even if ref-index write fails.
            }
          }
          const existingIdx = this.storageEty2Index.get(file)
          if (existingIdx !== undefined) {
            for (const { acctHex, extent } of extents) {
              let extList = existingIdx.byAccount.get(acctHex)
              if (extList === undefined) {
                extList = []
                existingIdx.byAccount.set(acctHex, extList)
              }
              extList.push(extent)
            }
            existingIdx.fileSize = curOff
          }
        } catch {
          // Never poison downstream chained writes or leak pendingWriteBytes on transient I/O errors.
        } finally {
          const activeInFlight = this.inFlightStorageShards.get(file)
          if (activeInFlight !== undefined) {
            const idx = activeInFlight.indexOf(list)
            if (idx >= 0) activeInFlight.splice(idx, 1)
            if (activeInFlight.length === 0) this.inFlightStorageShards.delete(file)
          }
          this.pendingWriteBytes = Math.max(0, this.pendingWriteBytes - weight)
          for (const entry of list) {
            const left = (this.pendingStorageWrites.get(entry.acctHex) ?? 1) - 1
            if (left <= 0) this.pendingStorageWrites.delete(entry.acctHex)
            else this.pendingStorageWrites.set(entry.acctHex, left)
          }
          if (this.storageWriteChains.get(file) === next) this.storageWriteChains.delete(file)
        }
      })
    this.storageWriteChains.set(file, next)
    return next
  }

  /** Wait for in-flight `storage/shard-*.bin` appends (tests). */
  async flushStorageWrites(): Promise<void> {
    this.flushBufferedWrites()
    await Promise.all([...this.storageWriteChains.values()])
  }

  /** Wait for async journal appends and bucket metadata flushes (tests and clean shutdown). */
  async drainPendingFlushes(): Promise<void> {
    this.flushBufferedWrites()
    await Promise.all([...this.accountWriteChains.values()])
    await Promise.all([...this.codeWriteChains.values(), ...this.storageWriteChains.values()])
    if (this.bucketsFlushInFlight !== undefined) {
      await this.bucketsFlushInFlight
      this.bucketsFlushInFlight = undefined
    }
    if (this.contractCursorDirty) {
      this.persistContractScanCursor()
    }
  }

  flushAll(buckets: SnapBucket[]): void {
    this.flushBufferedWrites()
    this.flushBuckets(buckets)
    this.maybeFlushMetadata(true)
    if (this.contractCursorDirty) {
      this.persistContractScanCursor()
    }
  }

  appendCode(codeHash: Uint8Array, code: Uint8Array): void {
    this.appendCodeBatch([{ codeHash, code }])
    if (codeHash.length === 32) {
      const shard = codeHash[0]!.toString(16).padStart(2, '0')
      this.flushBufferedCodeShard(shard)
    }
  }

  /**
   * Append a batch of verified bytecodes into sharded `networks/<net>/code/shard-XX.{bin,idx}`.
   * Collapses 128 per-file atomic renames per SNAP reply into batched sequential appends with
   * exact backpressure accounting.
   */
  appendCodeBatch(entries: ReadonlyArray<{ codeHash: Uint8Array; code: Uint8Array }>): void {
    if (!this.enabled || entries.length === 0) return
    const codeDir = path.join(this.networkDir, 'code')
    let needsTimer = false
    for (const { codeHash, code } of entries) {
      if (codeHash.length !== 32) continue
      if (this.persistedCodeSet.hasBytes(codeHash)) continue
      const hex = bytesToHex(codeHash).slice(2).toLowerCase()
      this.markCodePersistedBytes(codeHash)
      const copy = new Uint8Array(code)
      this.pendingCodeWrites.set(hex, copy)
      const shard = hex.slice(0, 2)
      const weight = copy.byteLength + 80
      this.pendingWriteBytes += weight
      let buf = this.bufferedCodeShards.get(shard)
      if (buf === undefined) {
        buf = { codeDir, bytes: 0, items: [] }
        this.bufferedCodeShards.set(shard, buf)
      }
      buf.bytes += weight
      buf.items.push({ hex, codeHash: new Uint8Array(codeHash), code: copy })
      if (buf.bytes >= CODE_COALESCE_FLUSH_BYTES || buf.items.length >= CODE_COALESCE_FLUSH_COUNT) {
        this.flushBufferedCodeShard(shard)
      } else {
        needsTimer = true
      }
    }
    if (needsTimer) {
      this.scheduleCoalesceFlush()
    }
  }

  /** Persist a verified complete storage trie slab (`kind = 2`) for direct `EthyStorageStore` peer re-serving. */
  appendProvenStorageComplete(opts: {
    accountHash: Uint8Array
    storageRoot: Uint8Array
    chunkBlockNumber: bigint
    slotsSlab64B: Uint8Array
  }): void {
    this.appendProvenStorageCompleteBatch([opts])
    if (opts.accountHash.length === 32) {
      const shard = opts.accountHash[0]!.toString(16).padStart(2, '0')
      this.flushBufferedCompleteShard(shard)
    }
  }

  /**
   * Persist a batch of verified complete storage trie slabs (`kind = 2`) into sharded
   * `storage-chunks/complete-XX.{bin,idx}` files with bounded write backpressure.
   */
  appendProvenStorageCompleteBatch(
    items: ReadonlyArray<{
      accountHash: Uint8Array
      storageRoot: Uint8Array
      chunkBlockNumber: bigint
      slotsSlab64B: Uint8Array
    }>,
  ): void {
    if (!this.enabled || items.length === 0) return
    const dir = this.activePivotStorageChunksDir()
    if (dir === undefined) return
    let needsTimer = false
    for (const opts of items) {
      if (opts.accountHash.length !== 32 || opts.slotsSlab64B.length === 0) continue
      const shard = opts.accountHash[0]!.toString(16).padStart(2, '0')
      const weight = opts.slotsSlab64B.byteLength + 128
      this.pendingWriteBytes += weight
      let buf = this.bufferedCompleteShards.get(shard)
      if (buf === undefined) {
        buf = { dir, bytes: 0, items: [] }
        this.bufferedCompleteShards.set(shard, buf)
      }
      buf.bytes += weight
      buf.items.push({
        accountHash: new Uint8Array(opts.accountHash),
        storageRoot: new Uint8Array(opts.storageRoot),
        chunkBlockNumber: opts.chunkBlockNumber,
        slotsSlab64B: new Uint8Array(opts.slotsSlab64B),
      })
      if (
        buf.bytes >= STORAGE_COALESCE_FLUSH_BYTES ||
        buf.items.length >= STORAGE_COALESCE_FLUSH_COUNT
      ) {
        this.flushBufferedCompleteShard(shard)
      } else {
        needsTimer = true
      }
    }
    if (needsTimer) {
      this.scheduleCoalesceFlush()
    }
  }

  /** Persist a verified `kind = 1` proven storage chunk + boundary proofs for direct `EthyStorageStore` peer re-serving. */
  appendProvenStorageChunk(opts: {
    accountHash: Uint8Array
    storageRoot: Uint8Array
    chunkBlockNumber: bigint
    originSlotHash: Uint8Array
    lastSlotHash: Uint8Array
    hasRight: number
    slotsSlab64B: Uint8Array
    proofNodes: Uint8Array[]
  }): void {
    if (!this.enabled) return
    const dir = this.activePivotStorageChunksDir()
    if (dir === undefined) return
    try {
      EthyStorageStore.writeDiskChunk(dir, opts)
    } catch {
      // Best-effort serving mirror.
    }
  }

  appendHealBal(blockNumber: bigint, balRlp: Uint8Array): void {
    if (!this.enabled || this.activeStateRoot === undefined || balRlp.length === 0) return
    const healDir = path.join(this.pivotDir(this.activeStateRoot), 'heal')
    fs.mkdirSync(healDir, { recursive: true })
    const file = path.join(healDir, `${blockNumber.toString()}.bal`)
    fs.writeFileSync(file, balRlp)
  }

  /** Persist a verified block+BAL bundle for snap-stream resume (WP-06d). */
  appendHealBundle(entry: VerifiedBalBlock): void {
    if (!this.enabled || this.activeStateRoot === undefined) return
    if (entry.balRlp === undefined || entry.balRlp.length === 0) return
    this.appendBalTailBatch([
      {
        blockNumber: entry.blockNumber,
        headerRlp: entry.headerRlp,
        balRlp: entry.balRlp,
      },
    ])
  }

  pruneHealBundlesUpTo(blockNumber: bigint): void {
    if (!this.enabled || this.activeStateRoot === undefined) return
    const healDir = path.join(this.pivotDir(this.activeStateRoot), 'heal')
    if (!fs.existsSync(healDir)) return
    for (const name of fs.readdirSync(healDir)) {
      const n = name.endsWith('.bundle.rlp')
        ? BigInt(name.replace(/\.bundle\.rlp$/, ''))
        : name.endsWith('.bal')
          ? BigInt(name.replace(/\.bal$/, ''))
          : undefined
      if (n !== undefined && n <= blockNumber) {
        try {
          fs.unlinkSync(path.join(healDir, name))
        } catch {
          // already removed
        }
      }
    }
  }

  private static balTailBundleToVerifiedBlock(
    blockNumber: bigint,
    headerRlp: Uint8Array,
    balRlp: Uint8Array,
  ): VerifiedBalBlock {
    const blockHash = ethyKeccak256(headerRlp)
    let stateRoot: Uint8Array = new Uint8Array(32)
    try {
      const decoded = RLP.decode(headerRlp)
      if (Array.isArray(decoded) && decoded[3] instanceof Uint8Array && decoded[3].length === 32) {
        stateRoot = decoded[3]
      }
    } catch {
      // keep zero stateRoot fallback for minimal synthetic test headers
    }
    return {
      blockNumber,
      blockHash,
      stateRoot,
      headerRlp,
      balRlp,
    }
  }

  private async readUnappliedHealBundlesAsync(
    pivotBlock: bigint,
    stateRootHex: string,
    maybeYield: () => Promise<void>,
  ): Promise<VerifiedBalBlock[]> {
    const pivotDir = this.pivotDir(stateRootHex)
    const healDir = path.join(pivotDir, 'heal')
    const manifest = readBalTailManifest(pivotDir)
    const legacyFiles = new Map<bigint, string>()
    if (fs.existsSync(healDir)) {
      for (const name of await fs.promises.readdir(healDir)) {
        if (!name.endsWith('.bundle.rlp')) continue
        const n = BigInt(name.replace(/\.bundle\.rlp$/, ''))
        if (n > pivotBlock) legacyFiles.set(n, path.join(healDir, name))
      }
    }
    const maxLegacy =
      legacyFiles.size > 0
        ? [...legacyFiles.keys()].reduce((a, b) => (b > a ? b : a), pivotBlock)
        : pivotBlock
    const maxTarget =
      manifest !== undefined && manifest.latest > maxLegacy ? manifest.latest : maxLegacy
    if (maxTarget <= pivotBlock) return []

    const out: VerifiedBalBlock[] = []
    for (let expect = pivotBlock + 1n; expect <= maxTarget; expect += 1n) {
      const tail = readBalTailBundle(pivotDir, expect)
      if (tail !== undefined) {
        out.push(SnapPivotStore.balTailBundleToVerifiedBlock(expect, tail.headerRlp, tail.balRlp))
        await maybeYield()
        continue
      }
      const legacyPath = legacyFiles.get(expect)
      if (legacyPath === undefined) break
      const raw = new Uint8Array(await fs.promises.readFile(legacyPath))
      const decoded = decodeHealBundleRlp(raw)
      if (decoded === undefined) break
      out.push(decoded)
      await maybeYield()
    }
    return out
  }

  private readUnappliedHealBundles(pivotBlock: bigint, stateRootHex: string): VerifiedBalBlock[] {
    const pivotDir = this.pivotDir(stateRootHex)
    const healDir = path.join(pivotDir, 'heal')
    const manifest = readBalTailManifest(pivotDir)
    const legacyFiles = new Map<bigint, string>()
    if (fs.existsSync(healDir)) {
      for (const name of fs.readdirSync(healDir)) {
        if (!name.endsWith('.bundle.rlp')) continue
        const n = BigInt(name.replace(/\.bundle\.rlp$/, ''))
        if (n > pivotBlock) legacyFiles.set(n, path.join(healDir, name))
      }
    }
    const maxLegacy =
      legacyFiles.size > 0
        ? [...legacyFiles.keys()].reduce((a, b) => (b > a ? b : a), pivotBlock)
        : pivotBlock
    const maxTarget =
      manifest !== undefined && manifest.latest > maxLegacy ? manifest.latest : maxLegacy
    if (maxTarget <= pivotBlock) return []

    const out: VerifiedBalBlock[] = []
    for (let expect = pivotBlock + 1n; expect <= maxTarget; expect += 1n) {
      const tail = readBalTailBundle(pivotDir, expect)
      if (tail !== undefined) {
        out.push(SnapPivotStore.balTailBundleToVerifiedBlock(expect, tail.headerRlp, tail.balRlp))
        continue
      }
      const legacyPath = legacyFiles.get(expect)
      if (legacyPath === undefined) break
      const raw = new Uint8Array(fs.readFileSync(legacyPath))
      const decoded = decodeHealBundleRlp(raw)
      if (decoded === undefined) break
      out.push(decoded)
    }
    return out
  }

  /** Replay heal BAL files from previous (if any) and active pivot dirs (D-059). */
  async replayPersistedHealBalJournal(stateManager: FlatStateManager): Promise<number> {
    if (!this.enabled) return 0
    const active = this.readActive()
    if (active === undefined) return 0
    let applied = 0
    if (active.previousStateRoot !== undefined && active.previousStateRoot !== null) {
      applied += await this.replayHealDir(active.previousStateRoot, stateManager)
    }
    applied += await this.replayHealDir(active.stateRoot, stateManager)
    return applied
  }

  private async replayHealDir(
    stateRootHex: string,
    stateManager: FlatStateManager,
  ): Promise<number> {
    const healDir = path.join(this.pivotDir(stateRootHex), 'heal')
    if (!fs.existsSync(healDir)) return 0
    const names = fs
      .readdirSync(healDir)
      .filter((n) => n.endsWith('.bal'))
      .sort((a, b) => {
        const na = BigInt(a.replace(/\.bal$/, ''))
        const nb = BigInt(b.replace(/\.bal$/, ''))
        return na < nb ? -1 : na > nb ? 1 : 0
      })
    let count = 0
    for (const name of names) {
      const rlp = new Uint8Array(fs.readFileSync(path.join(healDir, name)))
      if (rlp.length === 0) continue
      const bal = createBlockLevelAccessListFromRLP(rlp)
      await stateManager.consumeBAL(bal.toJSON())
      count++
    }
    return count
  }

  private async fileHasBinaryJournalMagic(file: string): Promise<boolean> {
    const head = Buffer.alloc(BINARY_ACCOUNT_JOURNAL_MAGIC.length)
    const fd = await fs.promises.open(file, 'r')
    try {
      await fd.read(head, 0, head.length, 0)
    } finally {
      await fd.close()
    }
    for (let i = 0; i < BINARY_ACCOUNT_JOURNAL_MAGIC.length; i++) {
      if (head[i] !== BINARY_ACCOUNT_JOURNAL_MAGIC[i]) return false
    }
    return true
  }

  private async warmBinaryJournalTail(
    file: string,
    stateManager: FlatStateManager,
  ): Promise<{ lastHash?: Uint8Array }> {
    const stat = await fs.promises.stat(file)
    const payloadStart = BINARY_ACCOUNT_JOURNAL_MAGIC.length
    const rowSize = BINARY_ACCOUNT_JOURNAL_RECORD_SIZE
    const recordCount = Math.floor((stat.size - payloadStart) / rowSize)
    const tailRows = Math.min(TAIL_WARMUP_JOURNAL_RECORDS, recordCount)
    const tailStart = payloadStart + (recordCount - tailRows) * rowSize
    const buf = Buffer.alloc(tailRows * rowSize)
    const fd = await fs.promises.open(file, 'r')
    try {
      await fd.read(buf, 0, buf.length, tailStart)
    } finally {
      await fd.close()
    }
    stateManager.putSnapBinaryAccountsFromSlab(new Uint8Array(buf))
    const lastRowOffset = (tailRows - 1) * rowSize
    const lastHash = new Uint8Array(buf.subarray(lastRowOffset, lastRowOffset + 32))
    return { lastHash }
  }

  private contractScanPath(stateRootHex: string): string {
    return path.join(this.pivotDir(stateRootHex), 'contract-scan.json')
  }

  private async loadContractScanCursorAsync(
    stateRootHex: string,
    maybeYield: () => Promise<void>,
  ): Promise<void> {
    this.contractScanComplete = false
    this.safeContractScan = undefined
    this.contractProgress = undefined
    this.persistedCodeSet.clear()
    this.persistedStorageSet.clear()
    this.persistedCodeIndexComplete = false
    this.persistedStorageIndexComplete = false
    this.hasCodeOnDiskForRoot = undefined
    this.hasStorageOnDiskForRoot = undefined
    const p = this.contractScanPath(stateRootHex)
    let doc:
      | {
          bucket: number
          byteOffset: number
          segment?: string
          done?: boolean
          codesTotal?: number
          codesSynced?: number
          storageAccountsTotal?: number
          storageAccountsSynced?: number
          storageSlotsSynced?: number
        }
      | undefined
    if (fs.existsSync(p)) {
      try {
        doc = readStoredDoc<NonNullable<typeof doc>>(p)
      } catch {
        doc = undefined
      }
    }
    // Fast path: when contract scan already completed on disk, skip scanning
    // all code/storage shards on startup (which can hold millions of slots).
    if (doc?.done === true) {
      if (
        doc.codesTotal !== undefined ||
        doc.codesSynced !== undefined ||
        doc.storageAccountsTotal !== undefined
      ) {
        const codesSynced = doc.codesSynced ?? 0
        const storageAccountsSynced = doc.storageAccountsSynced ?? 0
        this.contractProgress = {
          codesTotal: Math.max(doc.codesTotal ?? 0, codesSynced),
          codesSynced,
          storageAccountsTotal: Math.max(doc.storageAccountsTotal ?? 0, storageAccountsSynced),
          storageAccountsSynced,
          storageSlotsSynced: doc.storageSlotsSynced ?? 0,
        }
      }
      this.contractScanComplete = true
      this.contractScan = undefined
      return
    }

    await this.indexExistingCodeAndStorageDirsAsync(stateRootHex, maybeYield)
    const indexedCodes = this.persistedCodeSet.size
    const indexedStorageAccounts = this.persistedStorageSet.size
    if (doc === undefined) {
      this.contractScan = { bucket: 0, byteOffset: BINARY_ACCOUNT_JOURNAL_MAGIC.length }
      if (indexedCodes > 0 || indexedStorageAccounts > 0) {
        this.contractProgress = {
          codesTotal: indexedCodes,
          codesSynced: indexedCodes,
          storageAccountsTotal: indexedStorageAccounts,
          storageAccountsSynced: indexedStorageAccounts,
          storageSlotsSynced: 0,
        }
      }
      return
    }
    if (
      doc.codesTotal !== undefined ||
      doc.codesSynced !== undefined ||
      doc.storageAccountsTotal !== undefined ||
      indexedCodes > 0 ||
      indexedStorageAccounts > 0
    ) {
      const codesSynced = Math.max(doc.codesSynced ?? 0, indexedCodes)
      const storageAccountsSynced = Math.max(doc.storageAccountsSynced ?? 0, indexedStorageAccounts)
      this.contractProgress = {
        codesTotal: Math.max(doc.codesTotal ?? 0, codesSynced),
        codesSynced,
        storageAccountsTotal: Math.max(doc.storageAccountsTotal ?? 0, storageAccountsSynced),
        storageAccountsSynced,
        storageSlotsSynced: doc.storageSlotsSynced ?? 0,
      }
    }
    this.contractScan = {
      bucket: doc.bucket ?? 0,
      byteOffset: doc.byteOffset ?? BINARY_ACCOUNT_JOURNAL_MAGIC.length,
      segment: doc.segment,
    }
  }

  private async indexExistingCodeAndStorageDirsAsync(
    stateRootHex: string,
    maybeYield: () => Promise<void>,
  ): Promise<void> {
    const sharedCodeDir = path.join(this.networkDir, 'code')
    if (fs.existsSync(sharedCodeDir)) {
      try {
        for (const name of await fs.promises.readdir(sharedCodeDir)) {
          if (name.startsWith('shard-') && name.endsWith('.idx')) {
            await this.scanCodeShardIdxHashesAsync(path.join(sharedCodeDir, name), maybeYield)
          } else if (/^[0-9a-f]{2}$/i.test(name)) {
            const subDir = path.join(sharedCodeDir, name)
            try {
              const entries = await fs.promises.readdir(subDir)
              const prefix = name.toLowerCase()
              let scanned = 0
              for (const f of entries) {
                if (f.length === 62 && !f.includes('.')) {
                  this.markCodePersisted(`${prefix}${f.toLowerCase()}`)
                }
                scanned++
                if ((scanned & 0x3ff) === 0) await maybeYield()
              }
            } catch {
              // ignore non-directory or read error
            }
          }
          await maybeYield()
        }
      } catch {
        // ignore read error
      }
    }
    const dir = this.pivotDir(stateRootHex)
    const codeDir = path.join(dir, 'code')
    if (fs.existsSync(codeDir)) {
      try {
        for (const name of await fs.promises.readdir(codeDir)) {
          if (name.endsWith('.bin') && name.length === 68 && !name.startsWith('shard-')) {
            this.markCodePersisted(name.slice(0, 64).toLowerCase())
          } else if (name.startsWith('shard-') && name.endsWith('.bin')) {
            await this.scanCodeShardHashesAsync(path.join(codeDir, name), maybeYield)
          }
          await maybeYield()
        }
      } catch {
        // ignore read error
      }
    }
    const storageDir = path.join(dir, 'storage')
    if (fs.existsSync(storageDir)) {
      try {
        for (const name of await fs.promises.readdir(storageDir)) {
          if (name.endsWith('.bin') && name.length === 68 && !name.startsWith('shard-')) {
            this.markStoragePersisted(name.slice(0, 64).toLowerCase())
          } else if (name.startsWith('shard-') && name.endsWith('.bin')) {
            const shardPath = path.join(storageDir, name)
            const idxPath = storageShardIndexPath(shardPath)
            if (fs.existsSync(idxPath)) {
              // Stream raw 32-byte account hashes straight into the zero-GC CompactHash128Set.
              await readEty2IndexAccountHashBytesAsync(
                idxPath,
                (buf, off) => this.markStoragePersistedBytes(buf, off),
                maybeYield,
              )
            } else {
              const batches = await this.buildStorageShardBatchIndexAsync(shardPath, maybeYield)
              if (batches !== undefined) {
                for (const b of batches) {
                  this.markStoragePersisted(b.accountHashHex)
                }
              }
            }
          }
          await maybeYield()
        }
      } catch {
        // ignore read error
      }
    }
    this.persistedCodeIndexComplete = true
    this.persistedStorageIndexComplete = true
  }

  private async scanCodeShardIdxHashesAsync(
    filePath: string,
    maybeYield: () => Promise<void>,
  ): Promise<void> {
    let fh: fs.promises.FileHandle | undefined
    try {
      fh = await fs.promises.open(filePath, 'r')
      const chunkRecords = 1024
      const chunkBuf = Buffer.allocUnsafe(chunkRecords * CODE_SHARD_INDEX_RECORD_BYTES)
      let filePos = 0
      while (true) {
        const { bytesRead } = await fh.read(chunkBuf, 0, chunkBuf.length, filePos)
        const usable =
          Math.floor(bytesRead / CODE_SHARD_INDEX_RECORD_BYTES) * CODE_SHARD_INDEX_RECORD_BYTES
        if (usable <= 0) break
        for (let off = 0; off < usable; off += CODE_SHARD_INDEX_RECORD_BYTES) {
          this.markCodePersistedBytes(chunkBuf, off)
        }
        filePos += usable
        await maybeYield()
        if (bytesRead < chunkBuf.length) break
      }
    } catch {
      // ignore missing/truncated idx
    } finally {
      await fh?.close()
    }
  }

  private async scanCodeShardHashesAsync(
    filePath: string,
    maybeYield: () => Promise<void>,
  ): Promise<void> {
    try {
      const buf = await fs.promises.readFile(filePath)
      if (buf.length < 36) return
      let offset = 0
      let scanned = 0
      while (offset + 36 <= buf.length) {
        const len = buf.readUInt32BE(offset + 32)
        this.markCodePersistedBytes(buf, offset)
        offset += 36 + len
        scanned++
        if ((scanned & 0x3ff) === 0) await maybeYield()
      }
    } catch {
      // ignore malformed tail
    }
  }

  /** Restored contract counters for {@link SnapCodeAndStorageSynchronizer} (WP-06f). */
  takeContractProgress():
    | {
        codesTotal: number
        codesSynced: number
        storageAccountsTotal: number
        storageAccountsSynced: number
        storageSlotsSynced: number
      }
    | undefined {
    return this.contractProgress
  }

  persistContractProgress(
    codesTotal: number,
    codesSynced: number,
    storageAccountsTotal: number,
    storageAccountsSynced: number,
    storageSlotsSynced: number,
    opts?: { force?: boolean },
  ): void {
    this.contractProgress = {
      codesTotal,
      codesSynced,
      storageAccountsTotal,
      storageAccountsSynced,
      storageSlotsSynced,
    }
    this.contractCursorDirty = true
    const now = Date.now()
    if (
      opts?.force === true ||
      this.contractScanComplete ||
      now - this.lastContractCursorFlushAt >= 2_000
    ) {
      this.persistContractScanCursor()
    }
  }

  private persistContractScanCursor(): void {
    if (!this.enabled || this.activeStateRoot === undefined) return
    const p = this.contractScanPath(this.activeStateRoot)
    const progress = this.contractProgress
    if (this.contractScanComplete && this.safeContractScan === undefined) {
      writeAtomicDoc(p, {
        done: true,
        ...(progress ?? {}),
      })
      this.lastContractCursorFlushAt = Date.now()
      this.contractCursorDirty = false
      return
    }
    const cursorToSave = this.safeContractScan ?? this.contractScan
    if (cursorToSave === undefined) return
    writeAtomicDoc(p, {
      bucket: cursorToSave.bucket,
      byteOffset: cursorToSave.byteOffset,
      segment: cursorToSave.segment,
      ...(progress ?? {}),
    })
    this.lastContractCursorFlushAt = Date.now()
    this.contractCursorDirty = false
  }

  appendStorageSlots(
    accountHash: Uint8Array,
    slots: Array<{ slotHash: Uint8Array; value: Uint8Array }>,
  ): Promise<void> {
    if (slots.length === 0) return Promise.resolve()
    return this.appendStorageSlotsBatch([{ accountHash, slots }])
  }

  /**
   * Append a batch of verified storage slot groups into `storage/shard-XX.{bin,idx}`.
   * Groups accounts by shard, collapses up to 64 accounts per SNAP reply into 1 async `.bin`
   * append + 1 async `.idx` append per shard (zero sync index writes), tracks byte backpressure,
   * and updates `storageEty2Index` only when that shard is already hot in the bounded LRU.
   */
  appendStorageSlotsBatch(
    items: ReadonlyArray<{
      accountHash: Uint8Array
      slots: Array<{ slotHash: Uint8Array; value: Uint8Array }>
    }>,
  ): Promise<void> {
    if (!this.enabled || this.activeStateRoot === undefined || items.length === 0) {
      return Promise.resolve()
    }
    const pivot = this.pivotDir(this.activeStateRoot)
    const storageDir = path.join(pivot, 'storage')
    const promises: Promise<void>[] = []
    let needsTimer = false
    for (const { accountHash, slots } of items) {
      if (accountHash.length !== 32 || slots.length === 0) continue
      const acctHex = bytesToHex(accountHash).slice(2).toLowerCase()
      this.markStoragePersistedBytes(accountHash)
      this.pendingStorageWrites.set(acctHex, (this.pendingStorageWrites.get(acctHex) ?? 0) + 1)
      const shard = accountHash[0]!.toString(16).padStart(2, '0')
      const file = path.join(storageDir, `shard-${shard}.bin`)
      const batch = encodeEty2Batch(accountHash, slots)
      const weight = batch.byteLength + 140
      this.pendingWriteBytes += weight
      let buf = this.bufferedStorageShards.get(file)
      if (buf === undefined) {
        buf = { storageDir, file, bytes: 0, items: [] }
        this.bufferedStorageShards.set(file, buf)
      }
      buf.bytes += weight
      buf.items.push({ acctHex, accountHash: new Uint8Array(accountHash), batch })
      if (
        buf.bytes >= STORAGE_COALESCE_FLUSH_BYTES ||
        buf.items.length >= STORAGE_COALESCE_FLUSH_COUNT
      ) {
        promises.push(this.flushBufferedStorageShard(file))
      } else {
        needsTimer = true
      }
    }
    if (needsTimer) {
      this.scheduleCoalesceFlush()
    }
    if (promises.length === 0) return Promise.resolve()
    return promises.length === 1 ? promises[0]! : Promise.all(promises).then(() => undefined)
  }

  /**
   * Append a batch of pre-sorted 64B-per-slot storage slabs directly into coalesced
   * `storage/shard-XX.{bin,idx}` buffers (zero re-sorting, zero per-slot object traversal).
   * When `completeMeta` is provided, also emits a zero-duplication 84B pointer row in
   * `storage-chunks/complete-ref-XX.idx` so `EthyStorageStore` serves `kind=2` slabs directly
   * from `storage/shard-XX.bin` without duplicating slab bytes to `complete-XX.bin`.
   */
  appendStorageSlabBatch(
    items: ReadonlyArray<{
      accountHash: Uint8Array
      sortedSlab64B: Uint8Array
      completeMeta?: { storageRoot: Uint8Array; chunkBlockNumber: bigint }
    }>,
  ): Promise<void> {
    if (!this.enabled || this.activeStateRoot === undefined || items.length === 0) {
      return Promise.resolve()
    }
    const pivot = this.pivotDir(this.activeStateRoot)
    const storageDir = path.join(pivot, 'storage')
    const chunksDir = path.join(pivot, 'storage-chunks')
    const promises: Promise<void>[] = []
    let needsTimer = false
    for (const { accountHash, sortedSlab64B, completeMeta } of items) {
      if (accountHash.length !== 32 || sortedSlab64B.byteLength < 64) continue
      const acctHex = bytesToHex(accountHash).slice(2).toLowerCase()
      this.markStoragePersistedBytes(accountHash)
      this.pendingStorageWrites.set(acctHex, (this.pendingStorageWrites.get(acctHex) ?? 0) + 1)
      const shard = accountHash[0]!.toString(16).padStart(2, '0')
      const file = path.join(storageDir, `shard-${shard}.bin`)
      const batch = encodeEty2BatchFromSortedSlab(accountHash, sortedSlab64B)
      const weight = batch.byteLength + 140
      this.pendingWriteBytes += weight
      let buf = this.bufferedStorageShards.get(file)
      if (buf === undefined) {
        buf = { storageDir, chunksDir, file, bytes: 0, items: [] }
        this.bufferedStorageShards.set(file, buf)
      } else if (buf.chunksDir === undefined) {
        buf.chunksDir = chunksDir
      }
      buf.bytes += weight
      buf.items.push({
        acctHex,
        accountHash: new Uint8Array(accountHash),
        batch,
        completeMeta:
          completeMeta !== undefined
            ? {
                storageRoot: new Uint8Array(completeMeta.storageRoot),
                chunkBlockNumber: completeMeta.chunkBlockNumber,
              }
            : undefined,
      })
      if (
        buf.bytes >= STORAGE_COALESCE_FLUSH_BYTES ||
        buf.items.length >= STORAGE_COALESCE_FLUSH_COUNT
      ) {
        promises.push(this.flushBufferedStorageShard(file))
      } else {
        needsTimer = true
      }
    }
    if (needsTimer) {
      this.scheduleCoalesceFlush()
    }
    if (promises.length === 0) return Promise.resolve()
    return promises.length === 1 ? promises[0]! : Promise.all(promises).then(() => undefined)
  }

  private storageShardFile(accountHash: Uint8Array): string | undefined {
    if (!this.enabled) return undefined
    if (this.activeStateRoot === undefined) {
      const active = this.readActive()
      if (active === undefined) return undefined
      this.activeStateRoot = active.stateRoot
    }
    const shard = accountHash[0]!.toString(16).padStart(2, '0')
    return path.join(this.pivotDir(this.activeStateRoot), 'storage', `shard-${shard}.bin`)
  }

  private scanEty1BatchIndexFd(fd: number, fileSize: number): StorageBatchSpan[] | undefined {
    const batches: StorageBatchSpan[] = []
    const head = Buffer.alloc(40)
    let offset = 0
    while (offset + 8 <= fileSize) {
      if (fs.readSync(fd, head, 0, 8, offset) < 8) break
      if (!equalsBytes(new Uint8Array(head.subarray(0, 4)), STORAGE_BATCH_MAGIC)) break
      const slotCount = head.readUInt32BE(4)
      const dataOffset = offset + 8
      if (dataOffset + 32 > fileSize) break
      if (fs.readSync(fd, head, 0, 32, dataOffset) < 32) break
      const accountHashHex = head.subarray(0, 32).toString('hex')
      let pos = dataOffset + 32
      for (let i = 0; i < slotCount; i++) {
        if (pos + 36 > fileSize) {
          pos = fileSize + 1
          break
        }
        if (fs.readSync(fd, head, 0, 36, pos) < 36) {
          pos = fileSize + 1
          break
        }
        const valueLen = head.readUInt32BE(32)
        pos += 36 + valueLen
      }
      if (pos > fileSize) break
      const batchByteLength = pos - offset
      batches.push({
        batchOffset: offset,
        accountHashHex,
        slotCount,
        batchByteLength,
      })
      offset += batchByteLength
    }
    return batches.length > 0 ? batches : undefined
  }

  private parseStorageShardBatchIndexSync(buf: Buffer): StorageBatchSpan[] | undefined {
    if (buf.length < 8) return undefined
    if (!equalsBytes(new Uint8Array(buf.subarray(0, 4)), STORAGE_BATCH_MAGIC)) {
      return undefined
    }
    const batches: StorageBatchSpan[] = []
    let offset = 0
    while (offset + 8 <= buf.length) {
      if (!equalsBytes(new Uint8Array(buf.subarray(offset, offset + 4)), STORAGE_BATCH_MAGIC)) {
        break
      }
      const slotCount = buf.readUInt32BE(offset + 4)
      const dataOffset = offset + 8
      if (dataOffset + 32 > buf.length) break
      const accountHashHex = buf.subarray(dataOffset, dataOffset + 32).toString('hex')
      let pos = dataOffset + 32
      for (let i = 0; i < slotCount; i++) {
        if (pos + 36 > buf.length) {
          pos = buf.length + 1
          break
        }
        const valueLen = buf.readUInt32BE(pos + 32)
        pos += 36 + valueLen
      }
      if (pos > buf.length) break
      const batchByteLength = pos - offset
      batches.push({
        batchOffset: offset,
        accountHashHex,
        slotCount,
        batchByteLength,
      })
      offset += batchByteLength
    }
    return batches
  }

  private async buildStorageShardBatchIndexAsync(
    file: string,
    maybeYield: () => Promise<void>,
  ): Promise<StorageBatchSpan[] | undefined> {
    try {
      const stat = await fs.promises.stat(file)
      const magic = Buffer.alloc(4)
      const fd = fs.openSync(file, 'r')
      try {
        fs.readSync(fd, magic, 0, 4, 0)
        if (isEty2StorageShard(magic)) {
          const idx = ensureEty2ShardIndex(file)
          if (idx !== undefined) this.setStorageEty2Cached(file, idx)
          return undefined
        }
        const batches = this.scanEty1BatchIndexFd(fd, stat.size)
        if (batches !== undefined)
          this.storageLookupIndex.set(file, { fileSize: stat.size, batches })
        await maybeYield()
        return batches
      } finally {
        fs.closeSync(fd)
      }
    } catch {
      return undefined
    }
  }

  private buildStorageShardBatchIndex(file: string): StorageBatchSpan[] | undefined {
    try {
      const stat = fs.statSync(file)
      const magic = Buffer.alloc(4)
      const fd = fs.openSync(file, 'r')
      try {
        if (fs.readSync(fd, magic, 0, 4, 0) < 4) return undefined
        if (isEty2StorageShard(magic)) return undefined
        return this.scanEty1BatchIndexFd(fd, stat.size)
      } finally {
        fs.closeSync(fd)
      }
    } catch {
      return undefined
    }
  }

  /** Cold storage slot lookup for {@link FlatStateManager} (`storage/shard-*.bin` journals). */
  lookupStorageByHash(accountHash: Uint8Array, slotHash: Uint8Array): Uint8Array | undefined {
    const diskT0 = Date.now()
    try {
      return this.lookupStorageByHashSyncBody(accountHash, slotHash)
    } finally {
      noteDiskReadMs(Date.now() - diskT0)
    }
  }

  private lookupBufferedStorageSlotInItems(
    items: ReadonlyArray<{ acctHex: string; batch: Uint8Array }>,
    acctHex: string,
    slotHash: Uint8Array,
  ): Uint8Array | undefined {
    for (let i = items.length - 1; i >= 0; i--) {
      const entry = items[i]!
      if (entry.acctHex !== acctHex) continue
      const batch = entry.batch
      if (batch.byteLength < 40) continue
      const slotCount = new DataView(batch.buffer, batch.byteOffset + 4, 4).getUint32(0, false)
      let lo = 0
      let hi = slotCount - 1
      while (lo <= hi) {
        const mid = (lo + hi) >>> 1
        const rowOff = 40 + mid * 64
        const cmp = compareBytes32(batch.subarray(rowOff, rowOff + 32), slotHash)
        if (cmp === 0) {
          const raw32 = batch.subarray(rowOff + 32, rowOff + 64)
          let start = 0
          while (start < 32 && raw32[start] === 0) start++
          return new Uint8Array(raw32.subarray(start))
        }
        if (cmp < 0) lo = mid + 1
        else hi = mid - 1
      }
    }
    return undefined
  }

  private lookupBufferedStorageSlot(
    file: string,
    accountHash: Uint8Array,
    slotHash: Uint8Array,
  ): Uint8Array | undefined {
    const buf = this.bufferedStorageShards.get(file)
    const inFlight = this.inFlightStorageShards.get(file)
    if (
      (buf === undefined || buf.items.length === 0) &&
      (inFlight === undefined || inFlight.length === 0)
    ) {
      return undefined
    }
    const acctHex = bytesToHex(accountHash).slice(2).toLowerCase()
    if (buf !== undefined && buf.items.length > 0) {
      const hit = this.lookupBufferedStorageSlotInItems(buf.items, acctHex, slotHash)
      if (hit !== undefined) return hit
    }
    if (inFlight !== undefined) {
      for (let i = inFlight.length - 1; i >= 0; i--) {
        const hit = this.lookupBufferedStorageSlotInItems(inFlight[i]!, acctHex, slotHash)
        if (hit !== undefined) return hit
      }
    }
    return undefined
  }

  private lookupStorageByHashSyncBody(
    accountHash: Uint8Array,
    slotHash: Uint8Array,
  ): Uint8Array | undefined {
    if (!this.enabled) return undefined
    const file = this.storageShardFile(accountHash)
    if (file === undefined) return undefined
    const buffered = this.lookupBufferedStorageSlot(file, accountHash, slotHash)
    if (buffered !== undefined) return buffered
    if (!fs.existsSync(file)) return undefined
    const idxPath = storageShardIndexPath(file)
    const stat = fs.statSync(file)
    let ety2Cached = this.storageEty2Index.get(file)
    if (ety2Cached === undefined || ety2Cached.fileSize !== stat.size) {
      if (fs.existsSync(idxPath) && fs.statSync(idxPath).size > 0) {
        ety2Cached = readEty2ShardIndex(idxPath, stat.size)
        if (ety2Cached !== undefined) this.setStorageEty2Cached(file, ety2Cached)
      } else {
        const built = ensureEty2ShardIndex(file)
        if (built !== undefined) {
          ety2Cached = built
          this.setStorageEty2Cached(file, ety2Cached)
        }
      }
    }
    if (ety2Cached !== undefined) {
      const hit = lookupEty2SlotSync(file, ety2Cached, accountHash, slotHash)
      if (hit !== undefined) return hit
    }
    let cached = this.storageLookupIndex.get(file)
    if (cached === undefined || cached.fileSize !== stat.size) {
      const batches = this.buildStorageShardBatchIndex(file)
      if (batches === undefined) return undefined
      cached = { fileSize: stat.size, batches }
      this.storageLookupIndex.set(file, cached)
    }
    const accountHex = bytesToHex(accountHash).slice(2).toLowerCase()
    const slotHex = bytesToHex(slotHash).slice(2).toLowerCase()
    const fd = fs.openSync(file, 'r')
    const scratch = Buffer.alloc(64)
    try {
      for (let bi = cached.batches.length - 1; bi >= 0; bi--) {
        const batch = cached.batches[bi]!
        if (batch.accountHashHex !== accountHex) continue
        let pos = batch.batchOffset + 8 + 32
        for (let i = 0; i < batch.slotCount; i++) {
          const n = fs.readSync(fd, scratch, 0, 36, pos)
          if (n < 36) break
          const rowSlotHex = scratch.subarray(0, 32).toString('hex')
          const valueLen = scratch.readUInt32BE(32)
          pos += 36
          if (rowSlotHex === slotHex) {
            if (valueLen === 0) return new Uint8Array(0)
            const buf = Buffer.alloc(valueLen)
            const vn = fs.readSync(fd, buf, 0, valueLen, pos)
            if (vn < valueLen) return undefined
            return new Uint8Array(buf)
          }
          pos += valueLen
        }
      }
    } finally {
      fs.closeSync(fd)
    }
    return undefined
  }

  /** Async cold storage slot lookup (WP-18) — same semantics as {@link lookupStorageByHash}. */
  async lookupStorageByHashAsync(
    accountHash: Uint8Array,
    slotHash: Uint8Array,
  ): Promise<Uint8Array | undefined> {
    if (!this.enabled) return undefined
    const file = this.storageShardFile(accountHash)
    if (file === undefined) return undefined
    const buffered = this.lookupBufferedStorageSlot(file, accountHash, slotHash)
    if (buffered !== undefined) return buffered
    if (!fs.existsSync(file)) return undefined
    const stat = await fs.promises.stat(file)
    const idxPath = storageShardIndexPath(file)
    let cached = this.storageEty2Index.get(file)
    if (cached === undefined || cached.fileSize !== stat.size) {
      const idxStat = await fs.promises.stat(idxPath).catch(() => undefined)
      const built =
        idxStat !== undefined && idxStat.size > 0
          ? readEty2ShardIndex(idxPath, stat.size)
          : ensureEty2ShardIndex(file)
      if (built !== undefined) {
        cached = built
        this.setStorageEty2Cached(file, cached)
      }
    }
    if (cached !== undefined) {
      const hit = await lookupEty2SlotAsync(file, cached, accountHash, slotHash)
      if (hit !== undefined) return hit
    }
    return this.lookupStorageByHash(accountHash, slotHash)
  }
}

function serializeBuckets(buckets: SnapBucket[]): SerializedBucket[] {
  return buckets.map((b) => ({
    index: b.index,
    prefix: b.prefix,
    status: b.status,
    accountsLoaded: b.accountsLoaded,
    currentLastHash: bytesToHex(b.currentLastHash),
    lastStallReason: b.lastStallReason,
    subRanges: b.subRanges
      ?.filter((c) => c.refresh !== true)
      .map((c) => ({
        origin: bytesToHex(c.origin),
        limit: bytesToHex(c.limit),
        journal: c.journal,
      })),
  }))
}

export function snapBucketsUnfinished(buckets: readonly SnapBucket[]): boolean {
  return buckets.some((b) => b.status !== 'done')
}
