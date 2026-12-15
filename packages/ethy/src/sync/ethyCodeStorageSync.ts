import {
  type Devp2pWorkerClient,
  EthyMessageCodes,
  type WorkerPeerSnapshot,
} from '@ethereumjs/devp2p'
import { RLP } from '@ethereumjs/rlp'
import {
  KECCAK256_NULL,
  KECCAK256_RLP,
  bigIntToUnpaddedBytes,
  bytesToBigInt,
  bytesToUnprefixedHex,
  equalsBytes,
  hexToBytes,
  intToUnpaddedBytes,
} from '@ethereumjs/util'

import { ethyKeccak256 } from '../crypto/keccak.ts'
import { pickEthyCustodianForBucket } from '../custody/custodyPeerPick.ts'
import {
  ethyWireKind,
  parseProvenCodePairs,
  parseProvenStorageKind2Entries,
  storageSlotsFromKindSlab,
} from '../custody/custodyStorageCodec.ts'
import { peerIdToBytes } from '../net/pivotHeader.ts'

import {
  ContractSpillFile,
  MAX_IN_MEMORY_CONTRACT_TASKS,
  custodyContractSpillPath,
  encodeContractSpillRow,
} from './contractSpillFile.ts'
import { primaryCustodyBucket } from './custodyActivation.ts'
import { verifyProvenStorageKind1Job, verifyProvenStorageKind2Slab } from './snapVerifyJob.ts'
import { incrementKey32 } from './syntheticPeer.ts'

import type { FlatStateManager } from '@ethereumjs/statemanager'
import type { SnapPivotStore } from '../persist/snapStore.ts'
import type { EthySpine } from '../spine/types.ts'
import type { IngestedAccountMeta } from './accountSync.ts'
import type { SnapVerifyPool } from './snapVerifyWorker.ts'

const MAX_CODE_BATCH = 64
const MAX_KIND2_PAIRS = 64
const MAX_FLIGHTS_PER_BUCKET = 4
const FLIGHT_TIMEOUT_MS = 15_000
const MAX_KIND1_RETRIES = 4

type StorageTask = { accountHash: Uint8Array; storageRoot: Uint8Array }

type PendingRow = {
  kind: 0 | 1 | 2
  bucketHint: number
  codeHashesHex?: string[]
  storageAccountKeys?: string[]
  storageRetryTasks?: StorageTask[]
  storageKind1AccountKey?: string
  storageKind1Task?: StorageKind1Task
}

type StorageKind1Task = StorageTask & { originSlotHash: Uint8Array }

/** Background ETHY/0 code + storage plane sync for custody buckets (WP-16d). */
export class EthyCodeStorageSynchronizer {
  private readonly spine: EthySpine
  private readonly client: Devp2pWorkerClient
  private readonly stateManager: FlatStateManager
  private readonly snapStore?: SnapPivotStore
  private readonly buckets: number[]
  private readonly getPeers: () => WorkerPeerSnapshot[]
  private readonly onCodePlaneComplete?: (bucketIndex: number) => void
  private readonly onStoragePlaneComplete?: (bucketIndex: number) => void
  private running = false
  private nextReqId = 2000n
  private readonly pending = new Map<string, PendingRow>()
  private readonly pendingTimeouts = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly codeQueueByBucket = new Map<number, Set<string>>()
  private readonly storageQueueByBucket = new Map<number, Map<string, StorageTask>>()
  private readonly codeFlights = new Map<number, number>()
  private readonly storageFlights = new Map<number, number>()
  private readonly storageKind1ByBucket = new Map<number, Map<string, StorageKind1Task>>()
  private readonly storageKind1Flights = new Map<number, number>()
  private readonly kind1Failures = new Map<string, number>()
  private readonly verifyPool?: SnapVerifyPool
  private readonly waitForAccountsFinish: boolean
  private readonly accountsFinished = new Set<number>()
  private readonly codePlaneCompleted = new Set<number>()
  private readonly storagePlaneCompleted = new Set<number>()
  private readonly maxInMemoryTasks: number
  private readonly spillByBucket = new Map<number, ContractSpillFile>()

  constructor(opts: {
    spine: EthySpine
    client: Devp2pWorkerClient
    stateManager: FlatStateManager
    snapStore?: SnapPivotStore
    buckets: number[]
    getPeers: () => WorkerPeerSnapshot[]
    waitForAccountsFinish?: boolean
    onCodeBatchForBucket?: (bucketIndex: number) => void
    onStorageBatchForBucket?: (bucketIndex: number) => void
    verifyPool?: SnapVerifyPool
    maxInMemoryTasks?: number
  }) {
    this.spine = opts.spine
    this.client = opts.client
    this.stateManager = opts.stateManager
    this.snapStore = opts.snapStore
    this.buckets = opts.buckets
    this.getPeers = opts.getPeers
    this.waitForAccountsFinish = opts.waitForAccountsFinish === true
    this.verifyPool = opts.verifyPool
    this.maxInMemoryTasks = opts.maxInMemoryTasks ?? MAX_IN_MEMORY_CONTRACT_TASKS
    this.onCodePlaneComplete = opts.onCodeBatchForBucket
    this.onStoragePlaneComplete = opts.onStorageBatchForBucket
    for (const b of opts.buckets) {
      this.codeQueueByBucket.set(b, new Set())
      this.storageQueueByBucket.set(b, new Map())
    }
  }

  start(): void {
    this.running = true
    this.spine.custodyBackgroundActive = true
    if (this.snapStore !== undefined) {
      this.client.setSharedCodeDir(this.snapStore.sharedCodeDir())
      const storageChunksDir = this.snapStore.activePivotStorageChunksDir()
      if (storageChunksDir !== undefined) {
        this.client.setEthyStorageDir(storageChunksDir)
      }
    }
  }

  stop(): void {
    this.running = false
    this.spine.custodyBackgroundActive = false
    for (const t of this.pendingTimeouts.values()) clearTimeout(t)
    this.pendingTimeouts.clear()
    this.pending.clear()
    this.codeFlights.clear()
    this.storageFlights.clear()
    this.storageKind1ByBucket.clear()
    this.storageKind1Flights.clear()
    this.accountsFinished.clear()
    this.codePlaneCompleted.clear()
    this.storagePlaneCompleted.clear()
    for (const spill of this.spillByBucket.values()) spill.flush()
  }

  /** Signal that the accounts plane for `bucket` has finished downloading all chunks. */
  markAccountsFinished(bucket: number): void {
    if (!this.buckets.includes(bucket)) return
    this.accountsFinished.add(bucket)
    if (!this.running) return
    this.maybeCompleteCodePlane(bucket)
    this.maybeCompleteStoragePlane(bucket)
  }

  isRunning(): boolean {
    return this.running
  }

  noteAccounts(
    entries: IngestedAccountMeta[],
    opts?: { fromSpillRefill?: boolean; skipSchedule?: boolean },
  ): void {
    if (!this.running) return
    this.queueAccountEntries(entries, opts)
    if (opts?.skipSchedule !== true) this.schedule()
  }

  private queueAccountEntries(
    entries: IngestedAccountMeta[],
    opts?: { fromSpillRefill?: boolean },
  ): void {
    const fromSpill = opts?.fromSpillRefill === true
    for (const { accountHash, codeHash, storageRoot } of entries) {
      const bucket = accountHash[0]! >> 4
      if (!this.buckets.includes(bucket)) continue
      const needCode = !equalsBytes(codeHash, KECCAK256_NULL)
      const needStorage = !equalsBytes(storageRoot, KECCAK256_RLP)
      if (!needCode && !needStorage) continue

      const alreadyCode =
        !needCode ||
        this.snapStore?.hasPersistedCode(codeHash) === true ||
        this.stateManager.hasCodeInMemory(codeHash)
      const alreadyStorage =
        !needStorage || this.snapStore?.hasPersistedStorageAccount(accountHash) === true

      if (alreadyCode && alreadyStorage) continue

      if (!fromSpill && this.inMemoryTaskCount() >= this.maxInMemoryTasks) {
        const spill = this.spillForBucket(bucket)
        if (spill !== undefined) {
          spill.appendRow(
            encodeContractSpillRow(
              accountHash,
              needCode && !alreadyCode ? codeHash : KECCAK256_NULL,
              needStorage && !alreadyStorage ? storageRoot : KECCAK256_RLP,
            ),
          )
          continue
        }
        if (this.snapStore !== undefined) {
          this.snapStore.enableContractScan()
          continue
        }
      }

      if (needCode && !alreadyCode) {
        this.codeQueueByBucket.get(bucket)?.add(bytesToUnprefixedHex(codeHash))
      }
      if (needStorage && !alreadyStorage) {
        const acctKey = bytesToUnprefixedHex(accountHash)
        this.storageQueueByBucket.get(bucket)?.set(acctKey, {
          accountHash: new Uint8Array(accountHash),
          storageRoot: new Uint8Array(storageRoot),
        })
      }
    }
  }

  requestCode(peerId: string, reqId: bigint, codeHash: Uint8Array): void {
    if (!this.running) return
    const bucket = codeHash[0]! >> 4
    this.incFlight(this.codeFlights, bucket)
    const key = this.reqKey(peerId, reqId)
    this.pending.set(key, {
      kind: 0,
      bucketHint: bucket,
    })
    this.armFlightTimeout(key)
    this.client.sendEthyMessage(
      peerIdToBytes(peerId),
      EthyMessageCodes.GET_PROVEN_STORAGE_OR_CODE,
      RLP.encode([bigIntToUnpaddedBytes(reqId), intToUnpaddedBytes(0), [codeHash]] as never),
    )
  }

  handleEthyResponse(peerId: string, code: number, payload: Uint8Array): void {
    if (code !== EthyMessageCodes.PROVEN_STORAGE_OR_CODE) return
    let decoded: unknown[]
    try {
      decoded = RLP.decode(payload) as unknown[]
    } catch {
      return
    }
    const reqBytes = decoded[0]
    if (!(reqBytes instanceof Uint8Array)) return
    let reqId: bigint
    try {
      reqId = bytesToBigInt(reqBytes)
    } catch {
      return
    }
    const key = this.reqKey(peerId, reqId)
    const row = this.pending.get(key)
    if (row === undefined) return
    this.clearFlightTimeout(key)
    this.pending.delete(key)
    if (row.kind === 0) {
      void this.ingestCodeResponse(decoded, row.bucketHint, row.codeHashesHex).then(() => {
        this.decFlight(this.codeFlights, row.bucketHint)
        this.maybeCompleteCodePlane(row.bucketHint)
        this.schedule()
      })
      return
    }
    if (row.kind === 2) {
      void this.ingestStorageKind2(
        decoded,
        row.bucketHint,
        row.storageAccountKeys ?? [],
        row.storageRetryTasks,
      ).then(() => {
        this.decFlight(this.storageFlights, row.bucketHint)
        this.maybeCompleteStoragePlane(row.bucketHint)
        this.schedule()
      })
      return
    }
    void this.ingestStorageKind1(
      decoded,
      row.bucketHint,
      row.storageKind1AccountKey,
      row.storageKind1Task,
    ).then(() => {
      this.decFlight(this.storageKind1Flights, row.bucketHint)
      this.maybeCompleteStoragePlane(row.bucketHint)
      this.schedule()
    })
  }

  private async ingestCodeResponse(
    decoded: unknown[],
    bucketHint: number,
    requestedHexKeys?: string[],
  ): Promise<void> {
    const pairs = parseProvenCodePairs(decoded)
    const queue = this.codeQueueByBucket.get(bucketHint)
    const verified = new Set<string>()
    for (const [hash, bytecode] of pairs) {
      if (bytecode.length === 0) continue
      if (!equalsBytes(ethyKeccak256(bytecode), hash)) continue
      this.stateManager.putCodeByHash(hash, bytecode, { clean: this.snapStore !== undefined })
      this.spine.codesSynced++
      this.snapStore?.appendCode(hash, bytecode)
      const hex = bytesToUnprefixedHex(hash)
      verified.add(hex)
      queue?.delete(hex)
    }
    if (verified.size > 0) {
      this.snapStore?.persistContractProgress(
        this.spine.codesTotal ?? 0,
        this.spine.codesSynced,
        this.spine.storageAccountsTotal ?? 0,
        this.spine.storageAccountsSynced ?? 0,
        this.spine.storageSlotsSynced,
      )
    }
    if (requestedHexKeys !== undefined && queue !== undefined) {
      for (const hex of requestedHexKeys) {
        if (!verified.has(hex)) {
          queue.add(hex)
        }
      }
    }
  }

  private async ingestStorageKind2(
    decoded: unknown[],
    bucketHint: number,
    requestedKeys: string[],
    inflightTasks?: StorageTask[],
  ): Promise<void> {
    const queue = this.storageQueueByBucket.get(bucketHint)
    const entries = parseProvenStorageKind2Entries(decoded)
    const verifiedKeys = new Set<string>()
    const expectedByAccount = new Map<string, Uint8Array>()
    if (inflightTasks !== undefined) {
      for (const task of inflightTasks) {
        expectedByAccount.set(bytesToUnprefixedHex(task.accountHash), task.storageRoot)
      }
    }
    for (const entry of entries) {
      const acctKey = bytesToUnprefixedHex(entry.accountHash)
      const expectedRoot = expectedByAccount.get(acctKey)
      if (expectedRoot === undefined || !equalsBytes(entry.storageRoot, expectedRoot)) {
        continue
      }
      if (entry.slotsSlab64B.length === 0) continue
      let verified: { ok: boolean }
      try {
        verified = this.verifyPool
          ? await this.verifyPool.verifyProvenStorageKind2({
              storageRoot: entry.storageRoot,
              slotsSlab64B: entry.slotsSlab64B,
            })
          : await verifyProvenStorageKind2Slab(entry.storageRoot, entry.slotsSlab64B)
      } catch {
        return
      }
      if (!verified.ok) continue
      const slots = storageSlotsFromKindSlab(entry.slotsSlab64B)
      if (slots.length > 0) {
        this.stateManager.putSnapStorageBatch(entry.accountHash, slots, {
          clean: this.snapStore !== undefined,
        })
        this.spine.storageSlotsSynced += slots.length
      }
      await this.snapStore?.appendStorageSlots(entry.accountHash, slots)
      this.snapStore?.appendProvenStorageComplete({
        accountHash: entry.accountHash,
        storageRoot: entry.storageRoot,
        chunkBlockNumber: this.spine.pivotBlockNumber ?? 0n,
        slotsSlab64B: entry.slotsSlab64B,
      })
      this.snapStore?.persistContractProgress(
        this.spine.codesTotal ?? 0,
        this.spine.codesSynced,
        this.spine.storageAccountsTotal ?? 0,
        this.spine.storageAccountsSynced ?? 0,
        this.spine.storageSlotsSynced,
      )
      verifiedKeys.add(acctKey)
      queue?.delete(acctKey)
    }
    for (const key of requestedKeys) {
      if (verifiedKeys.has(key)) continue
      const task =
        queue?.get(key) ?? inflightTasks?.find((t) => bytesToUnprefixedHex(t.accountHash) === key)
      if (task !== undefined) {
        queue?.delete(key)
        this.enqueueStorageKind1(bucketHint, key, task)
      }
    }
  }

  private enqueueStorageKind1(bucket: number, accountKey: string, task: StorageTask): void {
    let row = this.storageKind1ByBucket.get(bucket)
    if (row === undefined) {
      row = new Map()
      this.storageKind1ByBucket.set(bucket, row)
    }
    if (!row.has(accountKey)) {
      row.set(accountKey, {
        accountHash: task.accountHash,
        storageRoot: task.storageRoot,
        originSlotHash: new Uint8Array(32),
      })
    }
  }

  private async ingestStorageKind1(
    decoded: unknown[],
    bucketHint: number,
    accountKey: string | undefined,
    inflightTask?: StorageKind1Task,
  ): Promise<void> {
    if (accountKey === undefined || ethyWireKind(decoded[1]) !== 1) return
    const kind1Row = this.storageKind1ByBucket.get(bucketHint)?.get(accountKey)
    const queue = this.storageQueueByBucket.get(bucketHint)
    const task = kind1Row ?? queue?.get(accountKey) ?? inflightTask
    if (task === undefined) return
    const storageRoot = decoded[3]
    if (!(storageRoot instanceof Uint8Array) || !equalsBytes(storageRoot, task.storageRoot)) {
      return
    }
    const wireOrigin = decoded[5]
    const slab = (decoded[8] as Uint8Array) ?? new Uint8Array(0)
    const proofs = (decoded[9] as Uint8Array[]) ?? []
    if (!(wireOrigin instanceof Uint8Array)) return
    const origin =
      kind1Row !== undefined
        ? kind1Row.originSlotHash
        : inflightTask !== undefined
          ? inflightTask.originSlotHash
          : wireOrigin instanceof Uint8Array
            ? wireOrigin
            : new Uint8Array(32)
    const verifyArgs = {
      storageRoot: task.storageRoot,
      originSlotHash: origin,
      slotsSlab64B: slab,
      proofNodes: proofs,
      hasRightHint: false,
    }
    let verified: Awaited<ReturnType<typeof verifyProvenStorageKind1Job>>
    try {
      verified = this.verifyPool
        ? await this.verifyPool.verifyProvenStorageKind1(verifyArgs)
        : await verifyProvenStorageKind1Job(verifyArgs)
    } catch {
      return
    }
    if (!verified.ok) {
      const fails = (this.kind1Failures.get(accountKey) ?? 0) + 1
      this.kind1Failures.set(accountKey, fails)
      if (fails < MAX_KIND1_RETRIES) {
        let row = this.storageKind1ByBucket.get(bucketHint)
        if (row === undefined) {
          row = new Map()
          this.storageKind1ByBucket.set(bucketHint, row)
        }
        row.set(accountKey, {
          accountHash: task.accountHash,
          storageRoot: task.storageRoot,
          originSlotHash: origin,
        })
      }
      return
    }
    this.kind1Failures.delete(accountKey)
    const chunkBlockField = decoded[4]
    const chunkBlockNumber =
      chunkBlockField instanceof Uint8Array && chunkBlockField.length > 0
        ? bytesToBigInt(chunkBlockField)
        : (this.spine.pivotBlockNumber ?? 0n)
    if (slab.length > 0) {
      const slots = storageSlotsFromKindSlab(slab)
      if (slots.length > 0) {
        this.stateManager.putSnapStorageBatch(task.accountHash, slots, {
          clean: this.snapStore !== undefined,
        })
        this.spine.storageSlotsSynced += slots.length
      }
      await this.snapStore?.appendStorageSlots(task.accountHash, slots)
      this.snapStore?.persistContractProgress(
        this.spine.codesTotal ?? 0,
        this.spine.codesSynced,
        this.spine.storageAccountsTotal ?? 0,
        this.spine.storageAccountsSynced ?? 0,
        this.spine.storageSlotsSynced,
      )
    }
    const lastKey = verified.lastKey
    const hasRight = verified.hasRight
    if (lastKey !== undefined && lastKey.length === 32) {
      this.snapStore?.appendProvenStorageChunk({
        accountHash: task.accountHash,
        storageRoot: task.storageRoot,
        chunkBlockNumber,
        originSlotHash: origin,
        lastSlotHash: lastKey,
        hasRight: hasRight ? 1 : 0,
        slotsSlab64B: slab,
        proofNodes: proofs,
      })
    }
    if (hasRight && lastKey !== undefined) {
      const nextOrigin = incrementKey32(lastKey)
      let row = this.storageKind1ByBucket.get(bucketHint)
      if (row === undefined) {
        row = new Map()
        this.storageKind1ByBucket.set(bucketHint, row)
      }
      row.set(accountKey, {
        accountHash: task.accountHash,
        storageRoot: task.storageRoot,
        originSlotHash: nextOrigin,
      })
      return
    }
    queue?.delete(accountKey)
    this.storageKind1ByBucket.get(bucketHint)?.delete(accountKey)
  }

  private seedersForBucket(bucket: number): number {
    const peers = this.getPeers()
    let n = 0
    for (const p of peers) {
      const mask = p.ethyStatus?.bucketsBitmask
      if (mask === undefined) continue
      const m = Number.parseInt(mask, 16)
      if ((m & (1 << bucket)) !== 0) n++
    }
    return n
  }

  private schedule(): void {
    if (!this.running) return
    this.refillSpilledTasks()
    const peers = this.getPeers()
    const primary = primaryCustodyBucket(this.buckets, this.spine, (b) => this.seedersForBucket(b))
    const order =
      primary !== undefined
        ? [primary, ...this.buckets.filter((b) => b !== primary)]
        : [...this.buckets]
    for (const bucket of order) {
      while (this.flightCount(this.codeFlights, bucket) < MAX_FLIGHTS_PER_BUCKET) {
        const peer = pickEthyCustodianForBucket(peers, bucket, 'code')
        if (peer === undefined) break
        const drained = this.drainCodeBatch(bucket, true)
        if (drained.hashes.length === 0) break
        const reqId = this.allocReqId()
        this.incFlight(this.codeFlights, bucket)
        const key = this.reqKey(peer.id, reqId)
        this.pending.set(key, {
          kind: 0,
          bucketHint: bucket,
          codeHashesHex: drained.hexKeys,
        })
        this.armFlightTimeout(key)
        this.client.sendEthyMessage(
          peerIdToBytes(peer.id),
          EthyMessageCodes.GET_PROVEN_STORAGE_OR_CODE,
          RLP.encode([
            bigIntToUnpaddedBytes(reqId),
            intToUnpaddedBytes(0),
            drained.hashes,
          ] as never),
        )
      }
      while (this.flightCount(this.storageFlights, bucket) < MAX_FLIGHTS_PER_BUCKET) {
        const peer = pickEthyCustodianForBucket(peers, bucket, 'storage')
        if (peer === undefined) break
        const drainedPairs = this.drainStoragePairs(bucket, true)
        if (drainedPairs.pairs.length === 0) break
        const reqId = this.allocReqId()
        this.incFlight(this.storageFlights, bucket)
        const accountKeys = drainedPairs.pairs.map((p) => bytesToUnprefixedHex(p[0]))
        const key = this.reqKey(peer.id, reqId)
        this.pending.set(key, {
          kind: 2,
          bucketHint: bucket,
          storageAccountKeys: accountKeys,
          storageRetryTasks: drainedPairs.tasks,
        })
        this.armFlightTimeout(key)
        this.client.sendEthyMessage(
          peerIdToBytes(peer.id),
          EthyMessageCodes.GET_PROVEN_STORAGE_OR_CODE,
          RLP.encode([
            bigIntToUnpaddedBytes(reqId),
            intToUnpaddedBytes(2),
            drainedPairs.pairs.map((p) => [p[0], p[1]]),
          ] as never),
        )
      }
      while (this.flightCount(this.storageKind1Flights, bucket) < MAX_FLIGHTS_PER_BUCKET) {
        const peer = pickEthyCustodianForBucket(peers, bucket, 'storage')
        if (peer === undefined) break
        const crawl = this.drainStorageKind1(bucket, true)
        if (crawl === undefined) break
        const reqId = this.allocReqId()
        this.incFlight(this.storageKind1Flights, bucket)
        const acctKey = bytesToUnprefixedHex(crawl.accountHash)
        const key = this.reqKey(peer.id, reqId)
        this.pending.set(key, {
          kind: 1,
          bucketHint: bucket,
          storageKind1AccountKey: acctKey,
          storageKind1Task: crawl,
        })
        this.armFlightTimeout(key)
        this.client.sendEthyMessage(
          peerIdToBytes(peer.id),
          EthyMessageCodes.GET_PROVEN_STORAGE_OR_CODE,
          RLP.encode([
            bigIntToUnpaddedBytes(reqId),
            intToUnpaddedBytes(1),
            crawl.accountHash,
            crawl.storageRoot,
            crawl.originSlotHash,
          ] as never),
        )
      }
      this.maybeCompleteCodePlane(bucket)
      this.maybeCompleteStoragePlane(bucket)
    }
  }

  private drainStorageKind1(bucket: number, remove: boolean): StorageKind1Task | undefined {
    const row = this.storageKind1ByBucket.get(bucket)
    if (row === undefined || row.size === 0) return undefined
    const firstKey = row.keys().next().value as string
    const first = row.get(firstKey)
    if (first === undefined) return undefined
    if (remove) row.delete(firstKey)
    return first
  }

  private drainCodeBatch(
    bucket: number,
    remove: boolean,
  ): { hashes: Uint8Array[]; hexKeys: string[] } {
    const queue = this.codeQueueByBucket.get(bucket)
    if (queue === undefined || queue.size === 0) return { hashes: [], hexKeys: [] }
    const hashes: Uint8Array[] = []
    const hexKeys: string[] = []
    for (const hex of queue) {
      if (hashes.length >= MAX_CODE_BATCH) break
      try {
        const hash = hexToBytes(`0x${hex}`)
        if (hash.length === 32) {
          hashes.push(hash)
          hexKeys.push(hex)
          if (remove) queue.delete(hex)
        }
      } catch {
        queue.delete(hex)
      }
    }
    return { hashes, hexKeys }
  }

  private drainStoragePairs(
    bucket: number,
    remove: boolean,
  ): { pairs: Array<[Uint8Array, Uint8Array]>; tasks: StorageTask[] } {
    const queue = this.storageQueueByBucket.get(bucket)
    if (queue === undefined || queue.size === 0) return { pairs: [], tasks: [] }
    const pairs: Array<[Uint8Array, Uint8Array]> = []
    const tasks: StorageTask[] = []
    for (const [key, task] of queue) {
      if (pairs.length >= MAX_KIND2_PAIRS) break
      pairs.push([task.accountHash, task.storageRoot])
      tasks.push(task)
      if (remove) queue.delete(key)
    }
    return { pairs, tasks }
  }

  private maybeCompleteCodePlane(bucket: number): void {
    if (this.codePlaneCompleted.has(bucket)) return
    if (this.waitForAccountsFinish && !this.accountsFinished.has(bucket)) return
    if ((this.spillByBucket.get(bucket)?.remainingRows() ?? 0) > 0) return
    const queue = this.codeQueueByBucket.get(bucket)
    if (queue === undefined || queue.size > 0) return
    if (this.flightCount(this.codeFlights, bucket) > 0) return
    if ([...this.pending.values()].some((p) => p.kind === 0 && p.bucketHint === bucket)) return
    this.codePlaneCompleted.add(bucket)
    this.onCodePlaneComplete?.(bucket)
  }

  private maybeCompleteStoragePlane(bucket: number): void {
    if (this.storagePlaneCompleted.has(bucket)) return
    if (this.waitForAccountsFinish && !this.accountsFinished.has(bucket)) return
    if ((this.spillByBucket.get(bucket)?.remainingRows() ?? 0) > 0) return
    const queue = this.storageQueueByBucket.get(bucket)
    const kind1 = this.storageKind1ByBucket.get(bucket)
    if (queue === undefined || queue.size > 0) return
    if (kind1 !== undefined && kind1.size > 0) return
    if (this.flightCount(this.storageFlights, bucket) > 0) return
    if (this.flightCount(this.storageKind1Flights, bucket) > 0) return
    if (
      [...this.pending.values()].some(
        (p) => (p.kind === 2 || p.kind === 1) && p.bucketHint === bucket,
      )
    ) {
      return
    }
    this.storagePlaneCompleted.add(bucket)
    this.onStoragePlaneComplete?.(bucket)
  }

  private allocReqId(): bigint {
    this.nextReqId += 1n
    return this.nextReqId
  }

  private reqKey(peerId: string, reqId: bigint): string {
    return `${peerId.toLowerCase()}:${reqId.toString(16)}`
  }

  private flightCount(map: Map<number, number>, bucket: number): number {
    return map.get(bucket) ?? 0
  }

  private incFlight(map: Map<number, number>, bucket: number): void {
    map.set(bucket, this.flightCount(map, bucket) + 1)
  }

  private decFlight(map: Map<number, number>, bucket: number): void {
    const n = this.flightCount(map, bucket)
    if (n <= 1) map.delete(bucket)
    else map.set(bucket, n - 1)
  }

  private armFlightTimeout(reqKey: string): void {
    const timer = setTimeout(() => {
      this.pendingTimeouts.delete(reqKey)
      const row = this.pending.get(reqKey)
      if (row === undefined) return
      this.pending.delete(reqKey)
      this.restorePendingRowToQueue(row)
      if (row.kind === 0) this.decFlight(this.codeFlights, row.bucketHint)
      else if (row.kind === 2) this.decFlight(this.storageFlights, row.bucketHint)
      else this.decFlight(this.storageKind1Flights, row.bucketHint)
      this.schedule()
    }, FLIGHT_TIMEOUT_MS)
    this.pendingTimeouts.set(reqKey, timer)
  }

  private clearFlightTimeout(reqKey: string): void {
    const timer = this.pendingTimeouts.get(reqKey)
    if (timer !== undefined) {
      clearTimeout(timer)
      this.pendingTimeouts.delete(reqKey)
    }
  }

  private inMemoryTaskCount(): number {
    let n = 0
    for (const queue of this.codeQueueByBucket.values()) n += queue.size
    for (const queue of this.storageQueueByBucket.values()) n += queue.size
    for (const row of this.storageKind1ByBucket.values()) n += row.size
    return n
  }

  private spillForBucket(bucket: number): ContractSpillFile | undefined {
    const root = this.snapStore?.activePivotRootDir()
    if (root === undefined) return undefined
    let spill = this.spillByBucket.get(bucket)
    if (spill === undefined) {
      spill = new ContractSpillFile(custodyContractSpillPath(root, bucket))
      this.spillByBucket.set(bucket, spill)
    }
    return spill
  }

  private refillSpilledTasks(): void {
    const target = Math.floor(this.maxInMemoryTasks / 2)
    for (const bucket of this.buckets) {
      const spill = this.spillForBucket(bucket)
      if (spill === undefined) continue
      while (this.inMemoryTaskCount() < target && spill.remainingRows() > 0) {
        const batch = spill.readBatch(256)
        if (batch.length === 0) break
        this.queueAccountEntries(batch, { fromSpillRefill: true })
      }
    }
  }

  private restorePendingRowToQueue(row: PendingRow): void {
    if (row.kind === 0 && row.codeHashesHex !== undefined) {
      const queue = this.codeQueueByBucket.get(row.bucketHint)
      for (const hex of row.codeHashesHex) queue?.add(hex)
      return
    }
    if (row.kind === 2 && row.storageRetryTasks !== undefined) {
      const queue = this.storageQueueByBucket.get(row.bucketHint)
      for (const task of row.storageRetryTasks) {
        const key = bytesToUnprefixedHex(task.accountHash)
        if (queue?.has(key) !== true) queue?.set(key, task)
      }
    }
    if (row.kind === 1 && row.storageKind1Task !== undefined) {
      const acctKey =
        row.storageKind1AccountKey ?? bytesToUnprefixedHex(row.storageKind1Task.accountHash)
      let bucketRow = this.storageKind1ByBucket.get(row.bucketHint)
      if (bucketRow === undefined) {
        bucketRow = new Map()
        this.storageKind1ByBucket.set(row.bucketHint, bucketRow)
      }
      if (!bucketRow.has(acctKey)) bucketRow.set(acctKey, row.storageKind1Task)
    }
  }
}
