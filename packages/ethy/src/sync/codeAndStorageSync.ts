import * as fs from 'node:fs'
import * as path from 'node:path'
import { RLP } from '@ethereumjs/rlp'
import {
  type BALJSONBlockAccessList,
  KECCAK256_NULL,
  KECCAK256_RLP,
  bigIntToUnpaddedBytes,
  bytesToUnprefixedHex,
  equalsBytes,
  getBinaryAccountCodeHash,
  getBinaryAccountStorageRoot,
  hexToBytes,
  setLengthLeft,
} from '@ethereumjs/util'

import { ethyKeccak256 } from '../crypto/keccak.ts'
import { storageSlotsToKindSlab } from '../custody/custodyStorageCodec.ts'
import {
  type ContractScanCursor,
  type SnapPivotStore,
  snapBucketsUnfinished,
} from '../persist/snapStore.ts'
import { enqueueProtocol } from '../runtime/lanes.ts'
import { recordDiagnostic } from '../spine/diagnostics.ts'

import { CONTRACT_SPILL_ROW_BYTES, MAX_IN_MEMORY_CONTRACT_TASKS } from './contractSpillFile.ts'
import { type SnapSchedulePeer, maxCodeStorageInFlightForPeer } from './snapSchedulePolicy.ts'
import { snapReplyRequestId, verifyStorageRangeJob } from './snapVerifyJob.ts'
import { SnapVerifyPool } from './snapVerifyWorker.ts'
import { isAccountHashSynced } from './syncedAccountHash.ts'
import { incrementKey32 } from './syntheticPeer.ts'

import type { FlatStateManager } from '@ethereumjs/statemanager'
import type { EthySpine } from '../spine/types.ts'
import type { IngestedAccountMeta } from './accountSync.ts'
import type { SnapPeerFlightTracker } from './snapFlight.ts'
import type { SnapTransport } from './snapTransport.ts'

export { MAX_IN_MEMORY_CONTRACT_TASKS } from './contractSpillFile.ts'

const CODE_RESPONSE_BYTES = 1024 * 1024
const STORAGE_RESPONSE_BYTES = 1024 * 1024
const MAX_CODE_HASHES = 256
const MAX_STORAGE_ACCOUNTS_PER_REQ = 256
const CODE_STORAGE_PIPELINE_CAP = 12
const STORAGE_REFRESH_RETRY_HOLD_MS = 2_000
const CONTRACT_RATE_IDLE_SEC = 5
const RANGE_TIMEOUT_MS = 20_000
const STORAGE_LIMIT = new Uint8Array(32).fill(0xff)
const CODE_HASH_BLOOM_BITS = 1 << 25 // 33,554,432 bits = 4 MiB fixed memory (<0.7% FP at 2.6M keys)
const MISSED_CODE_BLOOM_BITS = 1 << 19 // 524,288 bits = 64 KiB fixed memory
const MAX_STORAGE_ROOT_CACHE_ENTRIES = 4_096
const MAX_STORAGE_ROOT_CACHE_BYTES = 8 * 1024 * 1024
const MAX_CACHEABLE_SLAB_BYTES = 16_384 // <= 256 slots per cached duplicate storageRoot

/** Fixed-size, lazily allocated zero-string-alloc Bloom filter for 32-byte hashes. */
class CodeHashBloom {
  private bits?: Uint8Array
  private readonly bitCount: number
  private readonly mask: number

  constructor(bitCount: number = CODE_HASH_BLOOM_BITS) {
    this.bitCount = bitCount
    this.mask = bitCount - 1
  }

  private indices(h: Uint8Array): [number, number, number] {
    // Mix all 32 bytes into 3 independent indices (fast, zero-alloc, works for both real keccak and synthetic hashes).
    let h0 = 0x811c9dc5
    let h1 = 0x9e3779b9
    let h2 = 0x85ebca6b
    for (let i = 0; i < 32; i++) {
      const b = h[i]!
      h0 = Math.imul(h0 ^ b, 0x01000193)
      h1 = Math.imul(h1 ^ b, 0x27d4eb2d)
      h2 = Math.imul(h2 ^ b, 0x165667b1)
    }
    return [(h0 >>> 0) & this.mask, (h1 >>> 0) & this.mask, (h2 >>> 0) & this.mask]
  }

  has(h: Uint8Array): boolean {
    const bits = this.bits
    if (bits === undefined) return false
    const [i0, i1, i2] = this.indices(h)
    return (
      (bits[i0 >>> 3]! & (1 << (i0 & 7))) !== 0 &&
      (bits[i1 >>> 3]! & (1 << (i1 & 7))) !== 0 &&
      (bits[i2 >>> 3]! & (1 << (i2 & 7))) !== 0
    )
  }

  /** Returns true if the hash was not yet present and inserts it. */
  addIfNew(h: Uint8Array): boolean {
    const bits = (this.bits ??= new Uint8Array(this.bitCount >>> 3))
    const [i0, i1, i2] = this.indices(h)
    const b0 = 1 << (i0 & 7)
    const b1 = 1 << (i1 & 7)
    const b2 = 1 << (i2 & 7)
    const present =
      (bits[i0 >>> 3]! & b0) !== 0 && (bits[i1 >>> 3]! & b1) !== 0 && (bits[i2 >>> 3]! & b2) !== 0
    if (present) return false
    bits[i0 >>> 3]! |= b0
    bits[i1 >>> 3]! |= b1
    bits[i2 >>> 3]! |= b2
    return true
  }
}

type StorageTask = {
  accountHash: Uint8Array
  storageRoot: Uint8Array
  origin: Uint8Array
  /** Proof is in the worker. The task is not in flight, and must not be requested again yet. */
  verifying: boolean
  missRetries: number
  /** Brief delay after retry #1 so an account-refresh cursor can update a stale storageRoot. */
  retryAfterMs?: number
  /** Disk-scan batch watermark id so `contract-scan.json` never outruns unfinished tasks. */
  scanBatchId?: number
}

type CodeTask = {
  codeHash: Uint8Array
  /** Reply is in flight or verifying in the worker; must not be requested again yet. */
  verifying: boolean
  missRetries: number
  scanBatchId?: number
}

type InFlightStorage = {
  reqId: bigint
  sentAt: number
  accountKeys: string[]
  origin: Uint8Array
  rootGeneration: number
}
type InFlightCodes = { reqId: bigint; sentAt: number; hashes: Uint8Array[]; rootGeneration: number }

function inFlightKey(peerId: string, reqId: bigint): string {
  return `${peerId}:${reqId.toString()}`
}

function peerIdFromFlightKey(key: string): string {
  const i = key.lastIndexOf(':')
  return i >= 0 ? key.slice(0, i) : key
}

function isFreshStorageOrigin(origin: Uint8Array): boolean {
  for (const b of origin) {
    if (b !== 0) return false
  }
  return true
}

function accountHashKey(accountHash: Uint8Array): string {
  return bytesToUnprefixedHex(accountHash)
}

function codeHashKey(codeHash: Uint8Array): string {
  return bytesToUnprefixedHex(codeHash)
}

export type SnapCodeAndStorageSynchronizerOpts = {
  spine: EthySpine
  stateManager: FlatStateManager
  transport: SnapTransport
  flightTracker: SnapPeerFlightTracker
  getSnapPeers: () => SnapSchedulePeer[]
  snapStore?: SnapPivotStore
  peerBusy: (peerId: string) => boolean
  verifyPool?: SnapVerifyPool
  maxInMemoryContractTasks?: number
  /** Test-only spill file when no {@link SnapPivotStore} is attached. */
  contractSpillPath?: string
  onBalRefreshAccount?: (accountHash: Uint8Array) => void
  onPeerResponse?: (peerId: string, rttMs: number) => void
  onPeerTimeout?: (peerId: string) => void
  targetBuckets?: readonly number[]
  /** Fired once per bucket when its accounts are finished and zero code tasks remain (WP-20). */
  onCodeBucketDone?: (bucketIndex: number) => void
  /** Fired once per bucket when its accounts are finished and zero storage tasks remain (WP-20). */
  onStorageBucketDone?: (bucketIndex: number) => void
}

export class SnapCodeAndStorageSynchronizer {
  private readonly spine: EthySpine
  private readonly stateManager: FlatStateManager
  private readonly transport: SnapTransport
  private readonly flightTracker: SnapPeerFlightTracker
  private readonly getSnapPeers: () => SnapSchedulePeer[]
  private readonly snapStore?: SnapPivotStore
  private readonly peerBusy: (peerId: string) => boolean
  private readonly verifyPool: SnapVerifyPool
  private readonly maxInMemoryContractTasks: number
  private readonly contractSpillPath?: string
  private readonly onBalRefreshAccount?: (accountHash: Uint8Array) => void
  private readonly onPeerResponse?: (peerId: string, rttMs: number) => void
  private readonly onPeerTimeout?: (peerId: string) => void
  private readonly onCodeBucketDone?: (bucketIndex: number) => void
  private readonly onStorageBucketDone?: (bucketIndex: number) => void
  private targetBucketSet: Set<number> | undefined
  private activeBucket: number | undefined
  private readonly bucketsByCodeHash = new Map<string, Set<number>>()
  private readonly accountsFinishedBuckets = new Set<number>()
  private readonly codeDoneBuckets = new Set<number>()
  private readonly storageDoneBuckets = new Set<number>()
  private contractsSpilledOnDisk = 0
  private contractSpillReadOffset = 0
  private readonly contractSpillBuffer: Uint8Array[] = []
  private readonly completedStorageAccountBloom = new CodeHashBloom()
  private readonly seenCodeHashBloom = new CodeHashBloom()
  private readonly seenStorageAccountBloom = new CodeHashBloom()
  private readonly missedCodeHashBloom = new CodeHashBloom(MISSED_CODE_BLOOM_BITS)
  private readonly completedStorageRootCache = new Map<string, Uint8Array>()
  private completedStorageRootCacheBytes = 0
  private countedUniqueCodes = 0
  private countedUniqueStorageAccounts = 0
  private liveIngestSawSpill = false
  private hasRestoredTotals = false
  private lastContractsDone = 0
  private lastContractRateAt = Date.now()
  private dispatchSlotCounter = 0
  private reqId = 1n
  private nextScanBatchId = 1
  private activeScanBatchId: number | undefined
  private readonly scanBatchWatermarks = new Map<
    number,
    { cursor: ContractScanCursor; remaining: number }
  >()
  private readonly codeQueue = new Map<string, CodeTask>()
  private readonly pendingStorage = new Map<string, StorageTask>()
  private storageInFlight = new Map<string, InFlightStorage>()
  private codesInFlight = new Map<string, InFlightCodes>()
  private detachStorage?: () => void
  private detachCodes?: () => void
  private tickTimer?: ReturnType<typeof setInterval>

  constructor(opts: SnapCodeAndStorageSynchronizerOpts) {
    this.spine = opts.spine
    this.stateManager = opts.stateManager
    this.transport = opts.transport
    this.flightTracker = opts.flightTracker
    this.getSnapPeers = opts.getSnapPeers
    this.snapStore = opts.snapStore
    this.peerBusy = opts.peerBusy
    this.verifyPool = opts.verifyPool ?? new SnapVerifyPool({ inProcess: true })
    this.maxInMemoryContractTasks = opts.maxInMemoryContractTasks ?? MAX_IN_MEMORY_CONTRACT_TASKS
    this.contractSpillPath = opts.contractSpillPath
    this.onBalRefreshAccount = opts.onBalRefreshAccount
    this.onPeerResponse = opts.onPeerResponse
    this.onPeerTimeout = opts.onPeerTimeout
    this.onCodeBucketDone = opts.onCodeBucketDone
    this.onStorageBucketDone = opts.onStorageBucketDone
    this.targetBucketSet =
      opts.targetBuckets !== undefined && opts.targetBuckets.length > 0
        ? new Set(opts.targetBuckets)
        : undefined
  }

  setTargetBuckets(buckets: readonly number[] | undefined): void {
    this.targetBucketSet =
      buckets !== undefined && buckets.length > 0 ? new Set(buckets) : undefined
    if (this.targetBucketSet !== undefined) {
      for (const [key, task] of this.pendingStorage) {
        const b = task.accountHash[0]! >> 4
        if (!this.targetBucketSet.has(b)) {
          this.deletePendingStorage(key)
        }
      }
      for (const [codeKey, bucketSet] of this.bucketsByCodeHash) {
        for (const b of bucketSet) {
          if (!this.targetBucketSet.has(b)) bucketSet.delete(b)
        }
        if (bucketSet.size === 0) {
          this.deleteCodeQueueTask(codeKey)
        }
      }
    }
  }

  setActiveBucket(bucketIndex: number | undefined): void {
    this.activeBucket = bucketIndex
  }

  markAccountsFinished(bucketIndex: number): void {
    this.accountsFinishedBuckets.add(bucketIndex)
    this.checkScopedBucketCompletion()
  }

  private isBucketBacklogDrained(bucketIndex: number): boolean {
    if (this.contractsSpilledOnDisk > 0) return false
    if (this.snapStore !== undefined) {
      return this.snapStore.isBucketContractScanComplete(bucketIndex)
    }
    return true
  }

  private checkScopedBucketCompletion(): void {
    if (
      this.contractsBacklogSize() === 0 &&
      this.codeQueue.size === 0 &&
      this.pendingStorage.size === 0
    ) {
      const codeSynced = this.spine.codesSynced
      const storSynced = this.spine.storageAccountsSynced ?? 0
      if (
        this.spine.codesTotal !== codeSynced ||
        this.spine.storageAccountsTotal !== storSynced ||
        (this.spine.contractsPerSec ?? 0) !== 0
      ) {
        this.spine.codesTotal = codeSynced
        this.spine.storageAccountsTotal = storSynced
        this.spine.contractsPerSec = 0
        this.spine.storageEtaMinutes = undefined
        this.snapStore?.persistContractProgress(
          codeSynced,
          codeSynced,
          storSynced,
          storSynced,
          this.spine.storageSlotsSynced,
        )
      }
    }
    if (this.onCodeBucketDone === undefined && this.onStorageBucketDone === undefined) return
    for (const b of this.accountsFinishedBuckets) {
      if (this.targetBucketSet !== undefined && !this.targetBucketSet.has(b)) continue
      if (!this.isBucketBacklogDrained(b)) continue
      if (!this.codeDoneBuckets.has(b)) {
        let hasCodeForBucket = false
        for (const codeKey of this.codeQueue.keys()) {
          if (this.bucketsByCodeHash.get(codeKey)?.has(b) === true) {
            hasCodeForBucket = true
            break
          }
        }
        if (!hasCodeForBucket) {
          this.codeDoneBuckets.add(b)
          this.onCodeBucketDone?.(b)
        }
      }
      if (!this.storageDoneBuckets.has(b)) {
        let hasStorageForBucket = false
        for (const task of this.pendingStorage.values()) {
          if (task.accountHash[0]! >> 4 === b) {
            hasStorageForBucket = true
            break
          }
        }
        if (!hasStorageForBucket) {
          this.storageDoneBuckets.add(b)
          this.onStorageBucketDone?.(b)
        }
      }
    }
  }

  start(): void {
    if (this.detachStorage !== undefined) return
    this.detachStorage = this.transport.onStorageRanges((peerId, payload) => {
      void this.handleStorageRanges(peerId, payload)
    })
    this.detachCodes = this.transport.onByteCodes((peerId, payload) => {
      void this.handleByteCodes(peerId, payload)
    })
    this.tickTimer = setInterval(() => this.schedule(), 50)
    this.tickTimer.unref?.()
    this.schedule()
  }

  stop(): void {
    this.flushContractSpillBuffer()
    this.spine.contractsPerSec = 0
    this.spine.storageEtaMinutes = undefined
    this.snapStore?.persistContractProgress(
      this.spine.codesTotal ?? 0,
      this.spine.codesSynced,
      this.spine.storageAccountsTotal ?? 0,
      this.spine.storageAccountsSynced ?? 0,
      this.spine.storageSlotsSynced,
      { force: true },
    )
    this.detachStorage?.()
    this.detachCodes?.()
    this.detachStorage = undefined
    this.detachCodes = undefined
    if (this.tickTimer !== undefined) clearInterval(this.tickTimer)
  }

  noteAccounts(
    entries: IngestedAccountMeta[],
    opts?: { fromDiskRefill?: boolean; isRefresh?: boolean },
  ): void {
    const fromDiskRefill = opts?.fromDiskRefill === true
    const isRefresh = opts?.isRefresh === true
    let spilled = false
    for (const { accountHash, codeHash, storageRoot } of entries) {
      const bucketIndex = accountHash[0]! >> 4
      if (this.targetBucketSet !== undefined && !this.targetBucketSet.has(bucketIndex)) {
        continue
      }
      const hasCode = !equalsBytes(codeHash, KECCAK256_NULL)
      const hasStorage = !equalsBytes(storageRoot, KECCAK256_RLP)
      if (!hasCode && !hasStorage) {
        if (isRefresh && this.pendingStorage.size > 0) {
          this.deletePendingStorage(accountHashKey(accountHash))
        }
        continue
      }

      // Single-account refresh replies (from stale storageRoot retries after a pivot step) must
      // ALWAYS update an existing pendingStorage entry even when the in-memory queue is at cap.
      if (isRefresh && this.pendingStorage.size > 0) {
        const key = accountHashKey(accountHash)
        const existing = this.pendingStorage.get(key)
        if (existing !== undefined) {
          if (!hasStorage) {
            this.deletePendingStorage(key)
          } else if (!equalsBytes(existing.storageRoot, storageRoot)) {
            existing.storageRoot = new Uint8Array(storageRoot)
            existing.origin = new Uint8Array(32)
            existing.verifying = false
            existing.missRetries = 0
            existing.retryAfterMs = undefined
          } else {
            existing.retryAfterMs = undefined
          }
          continue
        }
      }

      // Fast-path when both in-memory queues are full and journal contract-scan is available:
      // arm the disk contract scan without per-row hex allocations, unbounded Set growth,
      // or disk existence probes on the hot SNAP account-ingestion path.
      const codeSpillFast =
        !fromDiskRefill &&
        this.snapStore !== undefined &&
        this.codeQueue.size >= this.maxInMemoryContractTasks
      const storageSpillFast =
        !fromDiskRefill &&
        this.snapStore !== undefined &&
        this.pendingStorage.size >= this.maxInMemoryContractTasks
      if (codeSpillFast && storageSpillFast) {
        this.liveIngestSawSpill = true
        this.snapStore!.enableContractScan()
        if (hasCode && this.seenCodeHashBloom.addIfNew(codeHash)) {
          this.countedUniqueCodes++
          this.spine.codesTotal = (this.spine.codesTotal ?? 0) + 1
        }
        if (hasStorage && this.seenStorageAccountBloom.addIfNew(accountHash)) {
          this.countedUniqueStorageAccounts++
          this.spine.storageAccountsTotal = (this.spine.storageAccountsTotal ?? 0) + 1
        }
        spilled = true
        continue
      }

      const ownedHash = new Uint8Array(accountHash)
      let rowSpilled = false
      if (hasCode) {
        if (codeSpillFast) {
          this.liveIngestSawSpill = true
          this.snapStore!.enableContractScan()
          if (this.seenCodeHashBloom.addIfNew(codeHash)) {
            this.countedUniqueCodes++
            this.spine.codesTotal = (this.spine.codesTotal ?? 0) + 1
          }
          spilled = true
        } else if (!this.missedCodeHashBloom.has(codeHash)) {
          const key = codeHashKey(codeHash)
          const inCodeQueue = this.codeQueue.has(key)
          const alreadyHaveCode =
            !inCodeQueue &&
            (this.snapStore?.hasPersistedCode(codeHash) === true ||
              this.stateManager.hasCodeInMemory(codeHash))
          if (
            (!fromDiskRefill || !this.hasRestoredTotals) &&
            this.seenCodeHashBloom.addIfNew(codeHash)
          ) {
            this.countedUniqueCodes++
            if (!alreadyHaveCode || fromDiskRefill) {
              this.spine.codesTotal = (this.spine.codesTotal ?? 0) + 1
            }
          }
          if (!alreadyHaveCode && !inCodeQueue) {
            if (!fromDiskRefill && this.codeQueue.size >= this.maxInMemoryContractTasks) {
              if (this.snapStore !== undefined) {
                this.snapStore.enableContractScan()
              } else {
                this.spillContractRow(ownedHash, codeHash, storageRoot)
                rowSpilled = true
              }
              spilled = true
            } else {
              const scanBatchId = fromDiskRefill ? this.activeScanBatchId : undefined
              if (scanBatchId !== undefined) this.trackScanBatchTask(scanBatchId)
              this.codeQueue.set(key, {
                codeHash: new Uint8Array(codeHash),
                verifying: false,
                missRetries: 0,
                scanBatchId,
              })
              let bucketSet = this.bucketsByCodeHash.get(key)
              if (bucketSet === undefined) {
                bucketSet = new Set()
                this.bucketsByCodeHash.set(key, bucketSet)
              }
              bucketSet.add(bucketIndex)
            }
          } else if (!alreadyHaveCode && inCodeQueue) {
            let bucketSet = this.bucketsByCodeHash.get(key)
            if (bucketSet === undefined) {
              bucketSet = new Set()
              this.bucketsByCodeHash.set(key, bucketSet)
            }
            bucketSet.add(bucketIndex)
          }
        }
      }
      if (hasStorage) {
        if (storageSpillFast) {
          this.liveIngestSawSpill = true
          this.snapStore!.enableContractScan()
          if (this.seenStorageAccountBloom.addIfNew(accountHash)) {
            this.countedUniqueStorageAccounts++
            this.spine.storageAccountsTotal = (this.spine.storageAccountsTotal ?? 0) + 1
          }
          spilled = true
        } else {
          const key = accountHashKey(ownedHash)
          const alreadyHaveStorage =
            this.completedStorageAccountBloom.has(ownedHash) ||
            this.snapStore?.hasPersistedStorageAccount(ownedHash) === true
          if (alreadyHaveStorage) {
            this.completedStorageAccountBloom.addIfNew(ownedHash)
          }
          if (
            (!fromDiskRefill || !this.hasRestoredTotals) &&
            this.seenStorageAccountBloom.addIfNew(ownedHash)
          ) {
            this.countedUniqueStorageAccounts++
            if (!alreadyHaveStorage || fromDiskRefill) {
              this.spine.storageAccountsTotal = (this.spine.storageAccountsTotal ?? 0) + 1
            }
          }
          if (!alreadyHaveStorage) {
            const cachedSlab = this.lookupCachedStorageRoot(storageRoot)
            if (cachedSlab !== undefined && !this.pendingStorage.has(key)) {
              const slotCount = Math.floor(cachedSlab.byteLength / 64)
              this.spine.storageSlotsSynced += slotCount
              this.spine.storageAccountsSynced = (this.spine.storageAccountsSynced ?? 0) + 1
              this.completedStorageAccountBloom.addIfNew(ownedHash)
              if (this.snapStore !== undefined) {
                void this.snapStore.appendStorageSlabBatch([
                  {
                    accountHash: ownedHash,
                    sortedSlab64B: cachedSlab,
                    completeMeta: {
                      storageRoot: new Uint8Array(storageRoot),
                      chunkBlockNumber: this.spine.pivotBlockNumber ?? 0n,
                    },
                  },
                ])
              } else {
                this.stateManager.putSnapStorageBatch(
                  ownedHash,
                  this.decodeSlabToSlots(cachedSlab),
                  { clean: false },
                )
              }
              continue
            }
            const existing = this.pendingStorage.get(key)
            if (existing !== undefined) {
              if (!equalsBytes(existing.storageRoot, storageRoot)) {
                existing.storageRoot = new Uint8Array(storageRoot)
                existing.origin = new Uint8Array(32)
                existing.verifying = false
                existing.missRetries = 0
                existing.retryAfterMs = undefined
              }
            } else if (
              !fromDiskRefill &&
              this.pendingStorage.size >= this.maxInMemoryContractTasks
            ) {
              if (this.snapStore !== undefined) {
                this.snapStore.enableContractScan()
              } else if (!rowSpilled) {
                this.spillContractRow(ownedHash, codeHash, storageRoot)
              }
              spilled = true
            } else {
              const scanBatchId = fromDiskRefill ? this.activeScanBatchId : undefined
              if (scanBatchId !== undefined) this.trackScanBatchTask(scanBatchId)
              this.pendingStorage.set(key, {
                accountHash: ownedHash,
                storageRoot: new Uint8Array(storageRoot),
                origin: new Uint8Array(32),
                verifying: false,
                missRetries: 0,
                scanBatchId,
              })
            }
          }
        }
      }
    }
    if (spilled && this.snapStore !== undefined && !fromDiskRefill) {
      this.snapStore.persistContractProgress(
        this.spine.codesTotal ?? 0,
        this.spine.codesSynced,
        this.spine.storageAccountsTotal ?? 0,
        this.spine.storageAccountsSynced ?? 0,
        this.spine.storageSlotsSynced,
      )
    }
    this.publishPending()
  }

  /** Spilled + journal-backed tasks not yet in memory (tests / metrics). */
  contractsBacklogSize(): number {
    if (this.snapStore?.contractScanRemaining() === true) return 1
    return this.contractsSpilledOnDisk
  }

  clearPending(): void {
    this.codeQueue.clear()
    this.pendingStorage.clear()
    this.storageInFlight.clear()
    this.codesInFlight.clear()
    this.publishPending()
  }

  /** Drop in-flight work and refresh storage roots after a pivot heal (D-058). */
  refreshAfterPivotHeal(): void {
    this.storageInFlight.clear()
    this.codesInFlight.clear()
    for (const task of this.codeQueue.values()) {
      task.verifying = false
    }
    for (const [key, task] of this.pendingStorage) {
      const binary = this.stateManager.getBinaryAccountByHash(task.accountHash)
      if (binary === undefined) {
        this.deletePendingStorage(key)
        continue
      }
      const storageRoot = getBinaryAccountStorageRoot(binary)
      if (equalsBytes(storageRoot, KECCAK256_RLP)) {
        this.deletePendingStorage(key)
        continue
      }
      if (!equalsBytes(task.storageRoot, storageRoot)) {
        task.storageRoot = new Uint8Array(storageRoot)
        task.origin = new Uint8Array(32)
        task.missRetries = 0
        task.retryAfterMs = undefined
      }
      task.verifying = false
    }
    this.publishPending()
  }

  noteBalApplied(bal: BALJSONBlockAccessList): void {
    for (const row of bal) {
      const address = hexToBytes(row.address)
      if (address.length !== 20) continue
      const touchedStorageOrCode = row.storageChanges.length > 0 || row.codeChanges.length > 0
      if (!touchedStorageOrCode) continue
      const accountHash = ethyKeccak256(address)
      if (
        this.spine.phase === 'SNAP_SYNCING' &&
        isAccountHashSynced(accountHash, this.spine.snapBuckets)
      ) {
        this.onBalRefreshAccount?.(accountHash)
      }
      this.invalidateAccount(accountHash)
    }
    this.publishPending()
  }

  pendingDone(): boolean {
    return (
      this.codeQueue.size === 0 &&
      this.pendingStorage.size === 0 &&
      this.storageInFlight.size === 0 &&
      this.codesInFlight.size === 0 &&
      !this.snapStore?.contractScanRemaining() &&
      this.contractsSpilledOnDisk === 0
    )
  }

  invalidateAccount(accountHash: Uint8Array): void {
    const accKey = accountHashKey(accountHash)
    const binary = this.stateManager.getBinaryAccountByHash(accountHash)
    if (binary !== undefined) {
      const storageRoot = getBinaryAccountStorageRoot(binary)
      if (!equalsBytes(storageRoot, KECCAK256_RLP)) {
        const existing = this.pendingStorage.get(accKey)
        if (existing !== undefined) {
          existing.storageRoot = new Uint8Array(storageRoot)
          existing.origin = new Uint8Array(32)
          existing.missRetries = 0
          existing.verifying = false
          existing.retryAfterMs = undefined
        } else {
          this.pendingStorage.set(accKey, {
            accountHash: new Uint8Array(accountHash),
            storageRoot: new Uint8Array(storageRoot),
            origin: new Uint8Array(32),
            verifying: false,
            missRetries: 0,
          })
        }
      } else {
        this.deletePendingStorage(accKey)
      }
      const codeHash = getBinaryAccountCodeHash(binary)
      if (!equalsBytes(codeHash, KECCAK256_NULL)) {
        this.deleteCodeQueueTask(codeHashKey(codeHash))
      }
    } else {
      this.deletePendingStorage(accKey)
    }
  }

  private codeHashesClaimedByFlights(): Set<string> {
    const claimed = new Set<string>()
    for (const flight of this.codesInFlight.values()) {
      for (const h of flight.hashes) {
        claimed.add(codeHashKey(h))
      }
    }
    return claimed
  }

  private storageKeysInFlight(): Set<string> {
    const keys = new Set<string>()
    for (const flight of this.storageInFlight.values()) {
      for (const k of flight.accountKeys) keys.add(k)
    }
    return keys
  }

  private nextCodeBatch(max: number, claimed: Set<string>): CodeTask[] {
    const batch: CodeTask[] = []
    if (this.activeBucket !== undefined) {
      for (const [key, task] of this.codeQueue) {
        if (task.verifying || claimed.has(key)) continue
        if (this.bucketsByCodeHash.get(key)?.has(this.activeBucket) !== true) continue
        batch.push(task)
        if (batch.length >= max) return batch
      }
    }
    for (const [key, task] of this.codeQueue) {
      if (task.verifying || claimed.has(key)) continue
      if (
        this.activeBucket !== undefined &&
        this.bucketsByCodeHash.get(key)?.has(this.activeBucket) === true
      ) {
        continue
      }
      batch.push(task)
      if (batch.length >= max) break
    }
    return batch
  }

  private cacheCompleteStorageRoot(storageRoot: Uint8Array, slab: Uint8Array): void {
    if (slab.byteLength === 0 || slab.byteLength > MAX_CACHEABLE_SLAB_BYTES) return
    const key = bytesToUnprefixedHex(storageRoot)
    const existing = this.completedStorageRootCache.get(key)
    if (existing !== undefined) {
      this.completedStorageRootCache.delete(key)
      this.completedStorageRootCache.set(key, existing)
      return
    }
    const copy = new Uint8Array(slab.byteLength)
    copy.set(slab)
    this.completedStorageRootCache.set(key, copy)
    this.completedStorageRootCacheBytes += copy.byteLength
    while (
      this.completedStorageRootCache.size > MAX_STORAGE_ROOT_CACHE_ENTRIES ||
      this.completedStorageRootCacheBytes > MAX_STORAGE_ROOT_CACHE_BYTES
    ) {
      const oldestKey = this.completedStorageRootCache.keys().next().value
      if (oldestKey === undefined) break
      const oldestVal = this.completedStorageRootCache.get(oldestKey)
      this.completedStorageRootCache.delete(oldestKey)
      if (oldestVal !== undefined) {
        this.completedStorageRootCacheBytes = Math.max(
          0,
          this.completedStorageRootCacheBytes - oldestVal.byteLength,
        )
      }
    }
  }

  private lookupCachedStorageRoot(storageRoot: Uint8Array): Uint8Array | undefined {
    if (this.completedStorageRootCache.size === 0) return undefined
    const key = bytesToUnprefixedHex(storageRoot)
    const hit = this.completedStorageRootCache.get(key)
    if (hit !== undefined) {
      this.completedStorageRootCache.delete(key)
      this.completedStorageRootCache.set(key, hit)
    }
    return hit
  }

  private decodeSlabToSlots(slab: Uint8Array): Array<{ slotHash: Uint8Array; value: Uint8Array }> {
    const count = Math.floor(slab.byteLength / 64)
    const out = new Array<{ slotHash: Uint8Array; value: Uint8Array }>(count)
    for (let i = 0; i < count; i++) {
      const off = i * 64
      const slotHash = new Uint8Array(slab.subarray(off, off + 32))
      const raw32 = slab.subarray(off + 32, off + 64)
      let start = 0
      while (start < 32 && raw32[start] === 0) start++
      out[i] = { slotHash, value: new Uint8Array(raw32.subarray(start)) }
    }
    return out
  }

  private collectStorageBatch(
    max: number,
    now: number,
    inFlight: Set<string>,
    bucketFilter: 'active' | 'other' | 'all',
  ): StorageTask[] {
    const batch: StorageTask[] = []
    const cacheResolvedBatches: Array<{
      accountHash: Uint8Array
      sortedSlab64B: Uint8Array
      completeMeta: { storageRoot: Uint8Array; chunkBlockNumber: bigint }
    }> = []
    const blockNum = this.spine.pivotBlockNumber ?? 0n
    for (const [key, task] of this.pendingStorage) {
      if (bucketFilter === 'active' && task.accountHash[0]! >> 4 !== this.activeBucket) continue
      if (bucketFilter === 'other' && task.accountHash[0]! >> 4 === this.activeBucket) continue
      if (task.verifying || inFlight.has(key)) continue
      if (task.retryAfterMs !== undefined && task.retryAfterMs > now) continue
      if (isFreshStorageOrigin(task.origin)) {
        const cachedSlab = this.lookupCachedStorageRoot(task.storageRoot)
        if (cachedSlab !== undefined) {
          const slotCount = Math.floor(cachedSlab.byteLength / 64)
          this.spine.storageSlotsSynced += slotCount
          if (this.snapStore !== undefined) {
            cacheResolvedBatches.push({
              accountHash: task.accountHash,
              sortedSlab64B: cachedSlab,
              completeMeta: { storageRoot: task.storageRoot, chunkBlockNumber: blockNum },
            })
          } else {
            this.stateManager.putSnapStorageBatch(
              task.accountHash,
              this.decodeSlabToSlots(cachedSlab),
              { clean: false },
            )
          }
          this.markStorageAccountDone(key, task.accountHash)
          continue
        }
      }
      if (batch.length === 0) {
        batch.push(task)
        if (!isFreshStorageOrigin(task.origin)) break
        if (batch.length >= max) break
        continue
      }
      if (!isFreshStorageOrigin(task.origin)) break
      batch.push(task)
      if (batch.length >= max) break
    }
    if (cacheResolvedBatches.length > 0) {
      void this.snapStore?.appendStorageSlabBatch(cacheResolvedBatches)
      this.publishPending()
      this.checkScopedBucketCompletion()
    }
    return batch
  }

  private nextStorageBatch(max: number, now: number, inFlight: Set<string>): StorageTask[] {
    if (this.activeBucket !== undefined) {
      const activeBatch = this.collectStorageBatch(max, now, inFlight, 'active')
      if (activeBatch.length > 0) return activeBatch
      return this.collectStorageBatch(max, now, inFlight, 'other')
    }
    return this.collectStorageBatch(max, now, inFlight, 'all')
  }

  private refreshContractRate(now: number): void {
    const done = this.spine.codesSynced + (this.spine.storageAccountsSynced ?? 0)
    const dt = (now - this.lastContractRateAt) / 1000
    if (dt >= CONTRACT_RATE_IDLE_SEC) {
      const delta = done - this.lastContractsDone
      this.spine.contractsPerSec = delta > 0 ? delta / dt : 0
      this.lastContractsDone = done
      this.lastContractRateAt = now
      const codeRem = Math.max(
        0,
        Math.max(this.spine.codesTotal ?? 0, this.spine.codesSynced + this.spine.codesQueued) -
          this.spine.codesSynced,
      )
      const storRem = Math.max(
        0,
        Math.max(
          this.spine.storageAccountsTotal ?? 0,
          (this.spine.storageAccountsSynced ?? 0) + this.spine.storageQueued,
        ) - (this.spine.storageAccountsSynced ?? 0),
      )
      const rem = codeRem + storRem
      const rate = (this.spine.contractsPerSec ?? 0) * 60
      this.spine.storageEtaMinutes = rate > 0 && rem > 0 ? rem / rate : undefined
    }
  }

  private schedule(): void {
    if (
      this.spine.snapPaused ||
      this.spine.pivotBridging !== undefined ||
      this.spine.pivotStateRoot === undefined
    ) {
      return
    }
    if (this.targetBucketSet === undefined) {
      if (snapBucketsUnfinished(this.spine.snapBuckets)) return
    } else {
      const anyScopedDone =
        this.accountsFinishedBuckets.size > 0 ||
        this.spine.snapBuckets.some(
          (b) => this.targetBucketSet!.has(b.index) && b.status === 'done',
        )
      if (!anyScopedDone) return
    }
    this.refillContractTasksFromDisk()
    this.checkScopedBucketCompletion()
    const now = Date.now()
    this.refreshContractRate(now)
    this.expireStale(now)
    if (this.snapStore?.writeBackpressure() === true) return
    const peers = this.getSnapPeers().filter((p) => p.caps.some((c) => c.startsWith('snap')))
    if (peers.length === 0) return

    const claimedCodes = this.codeHashesClaimedByFlights()
    const inFlightStorage = this.storageKeysInFlight()

    const dispatchCode = (peerId: string, depth: number): boolean => {
      const codeBatch = this.nextCodeBatch(MAX_CODE_HASHES, claimedCodes)
      if (codeBatch.length === 0) return false
      const hashes = codeBatch.map((t) => t.codeHash)
      const reqId = this.reqId++
      if (!this.flightTracker.tryClaim(peerId, { kind: 'byteCodes', reqId, sentAt: now }, depth)) {
        return false
      }
      for (const t of codeBatch) t.verifying = true
      for (const h of hashes) claimedCodes.add(codeHashKey(h))
      const flightKey = inFlightKey(peerId, reqId)
      this.codesInFlight.set(flightKey, {
        reqId,
        sentAt: now,
        hashes,
        rootGeneration: this.flightTracker.rootGeneration,
      })
      this.transport.sendByteCodes(peerId, encodeGetByteCodes(reqId, hashes, CODE_RESPONSE_BYTES))
      return true
    }

    const dispatchStorage = (peerId: string, depth: number): boolean => {
      const batch = this.nextStorageBatch(MAX_STORAGE_ACCOUNTS_PER_REQ, now, inFlightStorage)
      if (batch.length === 0) return false
      const reqId = this.reqId++
      if (!this.flightTracker.tryClaim(peerId, { kind: 'storage', reqId, sentAt: now }, depth)) {
        return false
      }
      const accountKeys = batch.map((t) => accountHashKey(t.accountHash))
      for (const k of accountKeys) inFlightStorage.add(k)
      const origin = new Uint8Array(batch[0]!.origin)
      for (const t of batch) t.verifying = true
      const flightKey = inFlightKey(peerId, reqId)
      this.storageInFlight.set(flightKey, {
        reqId,
        sentAt: now,
        accountKeys,
        origin,
        rootGeneration: this.flightTracker.rootGeneration,
      })
      this.transport.sendStorageRanges(
        peerId,
        encodeGetStorageRanges(
          reqId,
          this.spine.pivotStateRoot!,
          batch.map((t) => t.accountHash),
          origin,
          STORAGE_LIMIT,
          STORAGE_RESPONSE_BYTES,
        ),
      )
      return true
    }

    for (const peer of peers) {
      if (this.peerBusy(peer.id)) continue
      const depth = Math.min(CODE_STORAGE_PIPELINE_CAP, maxCodeStorageInFlightForPeer(peer))
      while (this.flightTracker.inFlightCount(peer.id) < depth) {
        // Weight storage higher when storage backlog dominates (storage ranges carry trie
        // proof/multi-page overhead and outnumber unique bytecodes ~2:1 on Sepolia/mainnet).
        const slot = this.dispatchSlotCounter++
        let tryStorageFirst = false
        if (this.pendingStorage.size > 0) {
          if (this.pendingStorage.size > this.codeQueue.size * 2) {
            tryStorageFirst = (slot & 3) !== 0
          } else if (this.pendingStorage.size > this.codeQueue.size) {
            tryStorageFirst = slot % 3 !== 0
          } else {
            tryStorageFirst = (slot & 1) === 1
          }
        }
        if (tryStorageFirst) {
          if (dispatchStorage(peer.id, depth)) continue
          if (dispatchCode(peer.id, depth)) continue
        } else {
          if (dispatchCode(peer.id, depth)) continue
          if (dispatchStorage(peer.id, depth)) continue
        }
        break
      }
    }
  }

  private expireStale(now: number): void {
    for (const [key, flight] of this.storageInFlight) {
      if (now - flight.sentAt < RANGE_TIMEOUT_MS) continue
      const peerId = peerIdFromFlightKey(key)
      this.storageInFlight.delete(key)
      this.flightTracker.release(peerId, flight.reqId)
      this.onPeerTimeout?.(peerId)
      for (const accKey of flight.accountKeys) {
        const task = this.pendingStorage.get(accKey)
        if (task !== undefined) task.verifying = false
      }
    }
    for (const [key, flight] of this.codesInFlight) {
      if (now - flight.sentAt < RANGE_TIMEOUT_MS) continue
      const peerId = peerIdFromFlightKey(key)
      this.codesInFlight.delete(key)
      this.flightTracker.release(peerId, flight.reqId)
      this.onPeerTimeout?.(peerId)
      for (const h of flight.hashes) {
        const task = this.codeQueue.get(codeHashKey(h))
        if (task !== undefined) task.verifying = false
      }
    }
  }

  private trackScanBatchTask(batchId: number): void {
    const entry = this.scanBatchWatermarks.get(batchId)
    if (entry !== undefined) entry.remaining++
  }

  private releaseScanBatchTask(batchId: number | undefined): void {
    if (batchId === undefined) return
    const entry = this.scanBatchWatermarks.get(batchId)
    if (entry === undefined) return
    entry.remaining--
    if (entry.remaining <= 0) {
      this.scanBatchWatermarks.delete(batchId)
      this.syncSafeContractScanCursor()
    }
  }

  private syncSafeContractScanCursor(): void {
    if (this.snapStore === undefined) return
    const oldest = this.scanBatchWatermarks.values().next().value
    this.snapStore.setSafeContractScanCursor(oldest?.cursor)
  }

  private deletePendingStorage(key: string): StorageTask | undefined {
    const task = this.pendingStorage.get(key)
    if (task === undefined) return undefined
    this.pendingStorage.delete(key)
    this.releaseScanBatchTask(task.scanBatchId)
    return task
  }

  private deleteCodeQueueTask(key: string): CodeTask | undefined {
    const task = this.codeQueue.get(key)
    if (task === undefined) return undefined
    this.codeQueue.delete(key)
    this.bucketsByCodeHash.delete(key)
    this.releaseScanBatchTask(task.scanBatchId)
    return task
  }

  private markStorageAccountDone(accountKey: string, accountHash?: Uint8Array): void {
    const task = this.deletePendingStorage(accountKey)
    const hash = accountHash ?? task?.accountHash
    if (hash !== undefined) {
      this.completedStorageAccountBloom.addIfNew(hash)
    }
    this.spine.storageAccountsSynced = (this.spine.storageAccountsSynced ?? 0) + 1
  }

  private handleStorageProofFailure(
    task: StorageTask,
    accountKey: string,
    peerId: string,
    reason?: string,
  ): void {
    task.verifying = false
    task.missRetries++
    this.pendingStorage.delete(accountKey)
    this.pendingStorage.set(accountKey, task)
    if (task.missRetries === 1 && this.onBalRefreshAccount !== undefined) {
      if (reason?.includes('root mismatch') === true) {
        task.retryAfterMs = Date.now() + STORAGE_REFRESH_RETRY_HOLD_MS
      }
      this.onBalRefreshAccount(task.accountHash)
    }
    if (task.missRetries > 2) {
      this.markStorageAccountDone(accountKey, task.accountHash)
      recordDiagnostic(this.spine, {
        subsystem: 'snap',
        severity: 'warn',
        peerId,
        message: reason ?? 'storage range failed',
      })
    }
  }

  private async handleStorageRanges(peerId: string, payload: Uint8Array): Promise<void> {
    const replyId = snapReplyRequestId(payload)
    if (replyId === undefined || this.spine.pivotStateRoot === undefined) return
    const flightKey = inFlightKey(peerId, replyId)
    const flight = this.storageInFlight.get(flightKey)
    if (flight === undefined) return
    if (flight.rootGeneration !== this.flightTracker.rootGeneration) {
      this.storageInFlight.delete(flightKey)
      this.flightTracker.release(peerId, flight.reqId)
      for (const accKey of flight.accountKeys) {
        const task = this.pendingStorage.get(accKey)
        if (task !== undefined) task.verifying = false
      }
      return
    }
    this.storageInFlight.delete(flightKey)
    this.flightTracker.release(peerId, flight.reqId)
    const tasks = flight.accountKeys
      .map((k) => this.pendingStorage.get(k))
      .filter((t): t is StorageTask => t !== undefined)
    if (tasks.length === 0) return

    const accounts = tasks.map((t) => ({
      accountHash: t.accountHash,
      storageRoot: t.storageRoot,
    }))
    const packSlabs = this.snapStore !== undefined
    let result: Awaited<ReturnType<SnapVerifyPool['verifyStorageRange']>>
    try {
      result = await this.verifyPool.verifyStorageRange({
        accounts,
        origin: flight.origin,
        payload,
        packSlabs,
      })
    } catch {
      for (const t of tasks) {
        const key = accountHashKey(t.accountHash)
        this.handleStorageProofFailure(t, key, peerId, 'storage verify threw')
      }
      await new Promise<void>((resolve) => {
        enqueueProtocol(() => {
          this.publishPending()
          resolve()
        })
      })
      return
    }
    await new Promise<void>((resolve) => {
      enqueueProtocol(() => {
        try {
          if (!result.ok) {
            for (const t of tasks) {
              const key = accountHashKey(t.accountHash)
              this.handleStorageProofFailure(t, key, peerId, result.reason)
            }
            this.publishPending()
            return
          }
          const rows = result.perAccount ?? []
          let verifiedOkCount = 0
          const storageSlabBatches: Array<{
            accountHash: Uint8Array
            sortedSlab64B: Uint8Array
            completeMeta?: { storageRoot: Uint8Array; chunkBlockNumber: bigint }
          }> = []
          const packedSlab = result.packedSlotsSlab
          const chunkBlockNumber = this.spine.pivotBlockNumber ?? 0n
          for (const row of rows) {
            const task = tasks[row.accountIndex]
            if (task === undefined) continue
            const accKey = accountHashKey(task.accountHash)
            if (!row.ok) {
              this.handleStorageProofFailure(task, accKey, peerId, row.reason)
              continue
            }
            verifiedOkCount++
            task.verifying = false
            const slotCount = row.slotCount ?? row.slots?.length ?? 0
            const slab =
              packedSlab !== undefined &&
              row.slabOffset !== undefined &&
              row.slabLength !== undefined &&
              row.slabLength > 0
                ? packedSlab.subarray(row.slabOffset, row.slabOffset + row.slabLength)
                : storageSlotsToKindSlab(row.slots)
            const isLastRow = row.accountIndex === rows.length - 1
            const isCompleteTrie =
              !isLastRow ||
              (!row.hasRight &&
                isFreshStorageOrigin(flight.origin) &&
                (result.proofNodes === undefined || result.proofNodes.length === 0))
            if (slotCount > 0) {
              if (this.snapStore === undefined && row.slots !== undefined) {
                this.stateManager.putSnapStorageBatch(task.accountHash, row.slots, {
                  clean: false,
                })
              }
              this.spine.storageSlotsSynced += slotCount
              if (slab.length > 0) {
                storageSlabBatches.push({
                  accountHash: task.accountHash,
                  sortedSlab64B: slab,
                  completeMeta: isCompleteTrie
                    ? { storageRoot: task.storageRoot, chunkBlockNumber }
                    : undefined,
                })
              }
            }
            if (isCompleteTrie && slab.length > 0) {
              this.cacheCompleteStorageRoot(task.storageRoot, slab)
            } else if (
              isLastRow &&
              result.proofNodes !== undefined &&
              result.proofNodes.length > 0 &&
              row.lastKey !== undefined
            ) {
              this.snapStore?.appendProvenStorageChunk({
                accountHash: task.accountHash,
                storageRoot: task.storageRoot,
                chunkBlockNumber,
                originSlotHash: flight.origin,
                lastSlotHash: row.lastKey,
                hasRight: row.hasRight ? 1 : 0,
                slotsSlab64B: slab,
                proofNodes: result.proofNodes,
              })
            }
            if (row.hasRight && row.lastKey !== undefined) {
              task.origin = incrementKey32(row.lastKey)
            } else {
              this.markStorageAccountDone(accKey)
            }
          }
          if (verifiedOkCount > 0) {
            this.onPeerResponse?.(peerId, Math.max(1, Date.now() - flight.sentAt))
          }
          if (storageSlabBatches.length > 0) {
            void this.snapStore?.appendStorageSlabBatch(storageSlabBatches)
          }
          for (const t of tasks) {
            if (t.verifying) t.verifying = false
          }
          this.snapStore?.persistContractProgress(
            this.spine.codesTotal ?? 0,
            this.spine.codesSynced,
            this.spine.storageAccountsTotal ?? 0,
            this.spine.storageAccountsSynced ?? 0,
            this.spine.storageSlotsSynced,
          )
          this.publishPending()
          this.checkScopedBucketCompletion()
          this.schedule()
        } finally {
          resolve()
        }
      })
    })
  }

  private releaseCodeFlightVerifying(hashes: ReadonlyArray<Uint8Array>): void {
    for (const h of hashes) {
      const task = this.codeQueue.get(codeHashKey(h))
      if (task !== undefined) task.verifying = false
    }
  }

  private async handleByteCodes(peerId: string, payload: Uint8Array): Promise<void> {
    const replyId = snapReplyRequestId(payload)
    if (replyId === undefined) return
    const flightKey = inFlightKey(peerId, replyId)
    const flight = this.codesInFlight.get(flightKey)
    if (flight === undefined) return
    if (flight.rootGeneration !== this.flightTracker.rootGeneration) {
      this.codesInFlight.delete(flightKey)
      this.flightTracker.release(peerId, flight.reqId)
      this.releaseCodeFlightVerifying(flight.hashes)
      return
    }
    this.codesInFlight.delete(flightKey)
    this.flightTracker.release(peerId, flight.reqId)

    let result: Awaited<ReturnType<SnapVerifyPool['verifyByteCodes']>>
    try {
      result = await this.verifyPool.verifyByteCodes({
        expectedHashes: flight.hashes,
        payload,
      })
    } catch {
      this.releaseCodeFlightVerifying(flight.hashes)
      return
    }
    if (!result.ok) {
      this.releaseCodeFlightVerifying(flight.hashes)
      return
    }

    await new Promise<void>((resolve) => {
      enqueueProtocol(() => {
        try {
          const matchedSet = new Set<number>()
          const verifiedCodes: Array<{ codeHash: Uint8Array; code: Uint8Array }> = []
          for (let i = 0; i < result.matchedIndices.length; i++) {
            const idx = result.matchedIndices[i]!
            const hash = flight.hashes[idx]
            if (hash === undefined) continue
            matchedSet.add(idx)
            const off = result.offsets[i]!
            const len = result.lengths[i]!
            const raw = result.packedCodes.subarray(off, off + len)
            const cKey = codeHashKey(hash)
            const doneTask = this.codeQueue.get(cKey)
            if (doneTask === undefined) continue
            if (this.snapStore === undefined) {
              this.stateManager.putCodeByHash(hash, new Uint8Array(raw), { clean: false })
            }
            this.spine.codesSynced++
            verifiedCodes.push({ codeHash: hash, code: raw })
            this.deleteCodeQueueTask(cKey)
          }
          if (verifiedCodes.length > 0) {
            this.onPeerResponse?.(peerId, Math.max(1, Date.now() - flight.sentAt))
            this.snapStore?.appendCodeBatch(verifiedCodes)
          }
          // Per SNAP/1 spec, peers stop filling ByteCodes once they hit the soft byte cap
          // (commonly 256 KiB or 512 KiB). Remaining hashes after a near-cap reply were truncated,
          // not missing — keep them queued without penalty.
          const likelyTruncated =
            result.receivedCount > 0 &&
            result.receivedBytes >= Math.min(Math.floor(CODE_RESPONSE_BYTES * 0.75), 192 * 1024)
          if (!likelyTruncated) {
            for (let i = 0; i < flight.hashes.length; i++) {
              if (matchedSet.has(i)) continue
              const missed = flight.hashes[i]!
              const key = codeHashKey(missed)
              const task = this.codeQueue.get(key)
              if (task !== undefined) {
                task.verifying = false
                task.missRetries++
                if (task.missRetries >= 3) {
                  this.deleteCodeQueueTask(key)
                  this.missedCodeHashBloom.addIfNew(missed)
                  this.spine.codesSynced++
                  recordDiagnostic(this.spine, {
                    subsystem: 'snap',
                    severity: 'warn',
                    peerId,
                    message: `bytecode miss for ${bytesToHexShort(missed)}`,
                  })
                }
              }
            }
          }
          this.releaseCodeFlightVerifying(flight.hashes)
          this.snapStore?.persistContractProgress(
            this.spine.codesTotal ?? 0,
            this.spine.codesSynced,
            this.spine.storageAccountsTotal ?? 0,
            this.spine.storageAccountsSynced ?? 0,
            this.spine.storageSlotsSynced,
          )
          this.publishPending()
          this.checkScopedBucketCompletion()
          this.schedule()
        } finally {
          resolve()
        }
      })
    })
  }

  private publishPending(): void {
    this.spine.codesQueued = this.codeQueue.size
    this.spine.storageQueued = this.pendingStorage.size
  }

  private spillContractRow(
    accountHash: Uint8Array,
    codeHash: Uint8Array,
    storageRoot: Uint8Array,
  ): void {
    if (this.contractSpillPath === undefined) return
    const row = new Uint8Array(CONTRACT_SPILL_ROW_BYTES)
    row.set(accountHash.subarray(0, 32), 0)
    row.set(codeHash.subarray(0, 32), 32)
    row.set(storageRoot.subarray(0, 32), 64)
    this.contractSpillBuffer.push(row)
    this.contractsSpilledOnDisk++
    if (this.contractSpillBuffer.length >= 256) {
      this.flushContractSpillBuffer()
    }
  }

  private flushContractSpillBuffer(): void {
    if (this.contractSpillPath === undefined || this.contractSpillBuffer.length === 0) return
    const totalBytes = this.contractSpillBuffer.length * CONTRACT_SPILL_ROW_BYTES
    const batch = new Uint8Array(totalBytes)
    let off = 0
    for (const row of this.contractSpillBuffer) {
      batch.set(row, off)
      off += CONTRACT_SPILL_ROW_BYTES
    }
    this.contractSpillBuffer.length = 0
    fs.mkdirSync(path.dirname(this.contractSpillPath), { recursive: true })
    fs.appendFileSync(this.contractSpillPath, batch)
  }

  private refillContractTasksFromDisk(): void {
    this.flushContractSpillBuffer()
    const refillStartMs = Date.now()
    let batchesPulled = 0
    const MAX_REFILL_BATCHES_PER_TICK = 64
    const MAX_REFILL_BUDGET_MS = 8
    while (
      batchesPulled < MAX_REFILL_BATCHES_PER_TICK &&
      this.codeQueue.size < this.maxInMemoryContractTasks &&
      this.pendingStorage.size < this.maxInMemoryContractTasks &&
      (this.snapStore?.contractScanRemaining() === true || this.contractsSpilledOnDisk > 0)
    ) {
      if (batchesPulled > 0 && Date.now() - refillStartMs >= MAX_REFILL_BUDGET_MS) break
      if (this.snapStore !== undefined) {
        const startCursor = this.snapStore.snapshotContractScanCursor()
        const batch = this.snapStore.nextContractScanBatch(512, {
          skipPersisted: this.hasRestoredTotals,
        })
        if (batch.length === 0) {
          if (!this.snapStore.contractScanRemaining()) break
          // Skipped a full window of already-persisted contracts on resume; advance safe watermark.
          this.syncSafeContractScanCursor()
          batchesPulled++
          continue
        }
        batchesPulled++
        let batchId: number | undefined
        if (startCursor !== undefined) {
          batchId = this.nextScanBatchId++
          this.scanBatchWatermarks.set(batchId, { cursor: startCursor, remaining: 0 })
        }
        this.activeScanBatchId = batchId
        try {
          this.noteAccounts(batch, { fromDiskRefill: true })
        } finally {
          this.activeScanBatchId = undefined
        }
        if (batchId !== undefined) {
          const entry = this.scanBatchWatermarks.get(batchId)
          if (entry !== undefined && entry.remaining === 0) {
            this.scanBatchWatermarks.delete(batchId)
          }
          this.syncSafeContractScanCursor()
        }
        if (!this.hasRestoredTotals && !this.liveIngestSawSpill) {
          const frac = this.snapStore.contractScanFraction()
          if (frac >= 0.005) {
            this.spine.codesTotal = Math.max(
              this.spine.codesSynced + this.codeQueue.size,
              this.countedUniqueCodes,
              Math.round(this.countedUniqueCodes / frac),
            )
            this.spine.storageAccountsTotal = Math.max(
              (this.spine.storageAccountsSynced ?? 0) + this.pendingStorage.size,
              this.countedUniqueStorageAccounts,
              Math.round(this.countedUniqueStorageAccounts / frac),
            )
          }
        }
        continue
      }
      if (this.contractSpillPath === undefined || !fs.existsSync(this.contractSpillPath)) break
      const stat = fs.statSync(this.contractSpillPath)
      const availBytes = stat.size - this.contractSpillReadOffset
      if (availBytes < CONTRACT_SPILL_ROW_BYTES) {
        this.contractsSpilledOnDisk = 0
        this.contractSpillReadOffset = 0
        break
      }
      const batchRows = Math.min(256, Math.floor(availBytes / CONTRACT_SPILL_ROW_BYTES))
      batchesPulled++
      const buf = Buffer.alloc(batchRows * CONTRACT_SPILL_ROW_BYTES)
      const fd = fs.openSync(this.contractSpillPath, 'r')
      try {
        fs.readSync(fd, buf, 0, buf.length, this.contractSpillReadOffset)
      } finally {
        fs.closeSync(fd)
      }
      this.contractSpillReadOffset += buf.length
      this.contractsSpilledOnDisk = Math.max(
        0,
        Math.floor((stat.size - this.contractSpillReadOffset) / CONTRACT_SPILL_ROW_BYTES),
      )
      const entries: IngestedAccountMeta[] = []
      for (let i = 0; i < batchRows; i++) {
        const base = i * CONTRACT_SPILL_ROW_BYTES
        entries.push({
          accountHash: new Uint8Array(buf.subarray(base, base + 32)),
          codeHash: new Uint8Array(buf.subarray(base + 32, base + 64)),
          storageRoot: new Uint8Array(buf.subarray(base + 64, base + 96)),
        })
      }
      this.noteAccounts(entries, { fromDiskRefill: true })
    }
  }

  /** Restore contract totals after session resume (WP-06f). */
  restoreContractTotals(totals: {
    codesTotal: number
    codesSynced: number
    storageAccountsTotal: number
    storageAccountsSynced: number
    storageSlotsSynced: number
  }): void {
    this.spine.codesTotal = totals.codesTotal
    this.spine.codesSynced = totals.codesSynced
    this.spine.storageAccountsTotal = totals.storageAccountsTotal
    this.spine.storageAccountsSynced = totals.storageAccountsSynced
    this.spine.storageSlotsSynced = totals.storageSlotsSynced
    this.lastContractsDone = totals.codesSynced + totals.storageAccountsSynced
    this.hasRestoredTotals =
      totals.codesTotal > totals.codesSynced ||
      totals.storageAccountsTotal > totals.storageAccountsSynced ||
      this.snapStore?.contractScanRemaining() !== true
  }
}

export function encodeGetByteCodes(
  reqId: bigint,
  codeHashes: Uint8Array[],
  responseBytes: number,
): Uint8Array {
  return RLP.encode([
    bigIntToUnpaddedBytes(reqId),
    codeHashes.map((h) => setLengthLeft(h, 32)),
    bigIntToUnpaddedBytes(BigInt(responseBytes)),
  ] as never)
}

export function encodeGetStorageRanges(
  reqId: bigint,
  rootHash: Uint8Array,
  accountHashes: Uint8Array[],
  origin: Uint8Array,
  limit: Uint8Array,
  responseBytes: number,
): Uint8Array {
  return RLP.encode([
    bigIntToUnpaddedBytes(reqId),
    setLengthLeft(rootHash, 32),
    accountHashes.map((h) => setLengthLeft(h, 32)),
    setLengthLeft(origin, 32),
    setLengthLeft(limit, 32),
    bigIntToUnpaddedBytes(BigInt(responseBytes)),
  ] as never)
}

export async function ingestStorageRangesReply(
  storageRoot: Uint8Array,
  replyPayload: Uint8Array,
  origin: Uint8Array,
  putBatch: (slots: Array<{ slotHash: Uint8Array; value: Uint8Array }>) => void,
): Promise<{ ok: boolean; hasRight: boolean; lastKey?: Uint8Array; reason?: string }> {
  const result = await verifyStorageRangeJob({
    storageRoot,
    replyPayload,
    origin,
  })
  if (result.ok && result.slots !== undefined && result.slots.length > 0) {
    putBatch(result.slots)
  }
  return result
}

function bytesToHexShort(hash: Uint8Array): string {
  return `0x${Array.from(hash.slice(0, 4))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')}…`
}
