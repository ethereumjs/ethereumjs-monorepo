import { EthereumJSErrorWithoutCode, hexToBytes } from '@ethereumjs/util'

import { wallClockSlot } from './clock.ts'

import type { Common } from '@ethereumjs/common'
import type { BeaconLightClient } from './client.ts'
import type { BeaconLightStore } from './store.ts'
import type { BeaconLightTransport } from './transport.ts'

export type LightClientPollResult = {
  optimisticApplied: boolean
  finalityApplied: boolean
  updatesApplied: number
  participantCount: number
  error?: string
}

export type LightClientRunnerOpts = {
  common: Common
  client: BeaconLightClient
  transport: BeaconLightTransport
  store?: BeaconLightStore
}

export class LightClientRunner {
  private readonly common: Common
  private readonly client: BeaconLightClient
  private readonly transport: BeaconLightTransport
  private readonly store?: BeaconLightStore
  private finalityPollCounter = 0

  constructor(opts: LightClientRunnerOpts) {
    this.common = opts.common
    this.client = opts.client
    this.transport = opts.transport
    this.store = opts.store
  }

  tryRestoreFromStore(): boolean {
    if (this.store === undefined) return false
    const snap = this.store.load()
    if (snap === undefined || !snap.bootstrapped) return false
    this.client.importState(snap)
    return true
  }

  persist(): void {
    if (this.store === undefined || !this.client.isBootstrapped()) return
    this.store.save(this.client.exportState())
  }

  async ensureBootstrapped(checkpointRootHex?: string): Promise<void> {
    if (this.client.isBootstrapped()) return
    if (this.tryRestoreFromStore()) return

    const root =
      checkpointRootHex ??
      this.common.beaconLightClient()?.defaultCheckpointRoot ??
      (await this.transport.discoverBootstrapBlockRoot())
    const bootstrap = await this.transport.fetchBootstrap(root)
    const expectedRoot = hexToBytes(root as `0x${string}`)
    this.client.bootstrap(bootstrap, expectedRoot)
    this.persist()
  }

  async catchUpUpdates(maxCount = 4): Promise<number> {
    if (!this.client.isBootstrapped()) return 0
    const head = this.client.getFinalizedExecution()
    const slot = head?.slot ?? 0
    const period = this.common.syncCommitteePeriodAtSlot(slot)
    const currentSlot = wallClockSlot(this.common)
    let applied = 0
    try {
      const updates = await this.transport.fetchUpdates(period, maxCount)
      for (const update of updates) {
        try {
          this.client.applyUpdate(update, { currentSlot })
          applied++
        } catch {
          // skip invalid update entries from untrusted REST
        }
      }
    } catch {
      // updates are optional on resume
    }
    if (applied > 0) this.persist()
    return applied
  }

  async pollOnce(): Promise<LightClientPollResult> {
    if (!this.client.isBootstrapped()) {
      throw EthereumJSErrorWithoutCode('light client not bootstrapped')
    }
    let optimisticApplied = false
    let finalityApplied = false
    let updatesApplied = 0
    let participantCount = 0
    let lastApplyError: string | undefined
    let opt
    try {
      opt = await this.transport.fetchOptimisticUpdate()
    } catch (e) {
      return {
        optimisticApplied: false,
        finalityApplied: false,
        updatesApplied: 0,
        participantCount: 0,
        error: (e as Error).message,
      }
    }

    const currentSlot = wallClockSlot(this.common)
    try {
      const optResult = this.client.applyOptimisticUpdate(opt, { currentSlot })
      optimisticApplied = optResult.optimisticUpdated
    } catch (firstErr) {
      // Stored snapshot may be 1+ sync-committee periods behind live head — catch up updates only.
      updatesApplied += await this.catchUpUpdates(4)
      try {
        const retryResult = this.client.applyOptimisticUpdate(opt, { currentSlot })
        optimisticApplied = retryResult.optimisticUpdated
      } catch (retryErr) {
        lastApplyError = (retryErr as Error).message ?? (firstErr as Error).message
      }
    }

    const pollFinality =
      this.finalityPollCounter === 0 ||
      this.finalityPollCounter >=
        Math.max(1, Math.floor((this.common.beaconLightClient()?.slotsPerEpoch ?? 32) / 4))
    this.finalityPollCounter++
    if (pollFinality) {
      this.finalityPollCounter = 1
      try {
        const fin = await this.transport.fetchFinalityUpdate()
        const finResult = this.client.applyFinalityUpdate(fin, { currentSlot })
        finalityApplied = finResult.finalizedUpdated || finResult.periodAdvanced
      } catch {
        // finality may lag; optimistic still counts
      }
    }

    const headBefore = this.client.getHeadExecution()
    const finBefore = this.client.getFinalizedExecution()
    const headPeriod =
      headBefore !== undefined ? this.common.syncCommitteePeriodAtSlot(headBefore.slot) : 0
    const finPeriod =
      finBefore !== undefined ? this.common.syncCommitteePeriodAtSlot(finBefore.slot) : 0
    if (!this.client.hasNextSyncCommittee() || headPeriod > finPeriod) {
      updatesApplied += await this.catchUpUpdates(2)
    }
    const head = this.client.getHeadExecution()
    if (head !== undefined) participantCount = head.participantCount
    this.persist()
    return {
      optimisticApplied,
      finalityApplied,
      updatesApplied,
      participantCount,
      ...(lastApplyError !== undefined ? { error: lastApplyError } : {}),
    }
  }
}
