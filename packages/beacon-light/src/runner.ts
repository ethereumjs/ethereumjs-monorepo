import { EthereumJSErrorWithoutCode, hexToBytes } from '@ethereumjs/util'

import { wallClockSlot } from './clock.ts'
import { UnsupportedConsensusForkError } from './proofLayout.ts'
import {
  WeakSubjectivityExpiredError,
  type WeakSubjectivityStatus,
  checkWeakSubjectivity,
} from './weakSubjectivity.ts'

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

export type BootstrapProvenance = 'restored' | 'checkpoint' | 'quorum' | 'single_endpoint'

export type LightClientRunnerOpts = {
  common: Common
  /** Layer 1 verifier updated by each poll. */
  client: BeaconLightClient
  /** Layer 2 REST transport for light-client routes. */
  transport: BeaconLightTransport
  /** Optional on-disk snapshot ({@link BeaconLightStore.load} / `persist`). */
  store?: BeaconLightStore
  /** Overrides {@link DEFAULT_WEAK_SUBJECTIVITY_PERIOD_EPOCHS} when checking restored state. */
  weakSubjectivityPeriodEpochs?: number
  /** Library default: `strict`. Ethy passes `quorum_bootstrap` when >= 2 endpoints. */
  weakSubjectivityRecovery?: 'strict' | 'quorum_bootstrap'
  /** Wall-clock slot; defaults to chain genesis time + 12 s slots. */
  nowSlot?: () => number
}

/**
 * Live polling runner combining {@link BeaconLightClient}, {@link BeaconLightTransport}, and optional {@link BeaconLightStore}.
 *
 * @remarks Experimental: API and functionality are not yet stable and may change across releases.
 * Production usage should be evaluated with care depending on the use case.
 */
export class LightClientRunner {
  private readonly common: Common
  private readonly client: BeaconLightClient
  private readonly transport: BeaconLightTransport
  private readonly store?: BeaconLightStore
  private readonly weakSubjectivityPeriodEpochs?: number
  private readonly weakSubjectivityRecovery: 'strict' | 'quorum_bootstrap'
  private readonly nowSlot: () => number
  private finalityPollCounter = 0
  private lastWeakSubjectivity: WeakSubjectivityStatus = 'fresh'
  private expiredRestore?: { finalizedSlot: number; currentSlot: number }
  private provenance?: BootstrapProvenance

  constructor(opts: LightClientRunnerOpts) {
    this.common = opts.common
    this.client = opts.client
    this.transport = opts.transport
    this.store = opts.store
    this.weakSubjectivityPeriodEpochs = opts.weakSubjectivityPeriodEpochs
    this.weakSubjectivityRecovery = opts.weakSubjectivityRecovery ?? 'strict'
    this.nowSlot = opts.nowSlot ?? (() => wallClockSlot(this.common))
  }

  lastWeakSubjectivityStatus(): WeakSubjectivityStatus {
    return this.lastWeakSubjectivity
  }

  bootstrapProvenance(): BootstrapProvenance | undefined {
    return this.provenance
  }

  tryRestoreFromStore(opts?: { currentSlot?: number }): boolean {
    if (this.store === undefined) return false
    const snap = this.store.load()
    if (snap === undefined || !snap.bootstrapped) return false

    const currentSlot = opts?.currentSlot ?? this.nowSlot()
    const finalizedSlot = snap.finalizedHeader?.beacon?.slot ?? 0
    const check = checkWeakSubjectivity({
      finalizedSlot,
      currentSlot,
      common: this.common,
      weakSubjectivityPeriodEpochs: this.weakSubjectivityPeriodEpochs,
    })
    this.lastWeakSubjectivity = check.status

    if (check.status === 'expired') {
      this.expiredRestore = { finalizedSlot, currentSlot }
      return false
    }

    this.client.importState(snap)
    this.provenance = 'restored'
    return true
  }

  persist(): void {
    if (this.store === undefined || !this.client.isBootstrapped()) return
    this.store.save(this.client.exportState())
  }

  private async bootstrapFromRoot(root: string, provenance: BootstrapProvenance): Promise<void> {
    const bootstrap = await this.transport.fetchBootstrap(root)
    const expectedRoot = hexToBytes(root as `0x${string}`)
    this.client.bootstrap(bootstrap, expectedRoot)
    this.provenance = provenance
    this.persist()
  }

  async ensureBootstrapped(checkpointRootHex?: string): Promise<void> {
    if (this.client.isBootstrapped()) return
    if (this.tryRestoreFromStore()) return

    if (this.expiredRestore !== undefined) {
      if (checkpointRootHex !== undefined) {
        await this.bootstrapFromRoot(checkpointRootHex, 'checkpoint')
        return
      }
      if (this.weakSubjectivityRecovery === 'quorum_bootstrap') {
        try {
          const quorum = await this.transport.discoverBootstrapWithQuorum({ requireQuorum: true })
          this.store?.clear()
          await this.bootstrapFromRoot(quorum.blockRoot, quorum.quorumMode)
          return
        } catch (e) {
          if (e instanceof UnsupportedConsensusForkError) {
            throw e
          }
          // fall through to strict error
        }
      }
      const check = checkWeakSubjectivity({
        finalizedSlot: this.expiredRestore.finalizedSlot,
        currentSlot: this.expiredRestore.currentSlot,
        common: this.common,
        weakSubjectivityPeriodEpochs: this.weakSubjectivityPeriodEpochs,
      })
      throw new WeakSubjectivityExpiredError({
        finalizedSlot: this.expiredRestore.finalizedSlot,
        currentSlot: this.expiredRestore.currentSlot,
        ageEpochs: check.ageEpochs,
        maxEpochs: check.maxEpochs,
      })
    }

    if (checkpointRootHex !== undefined) {
      await this.bootstrapFromRoot(checkpointRootHex, 'checkpoint')
      return
    }

    const defaultRoot = this.common.beaconLightClient()?.defaultCheckpointRoot
    if (defaultRoot !== undefined) {
      await this.bootstrapFromRoot(defaultRoot, 'checkpoint')
      return
    }

    const quorum = await this.transport.discoverBootstrapWithQuorum()
    await this.bootstrapFromRoot(quorum.blockRoot, quorum.quorumMode)
  }

  async catchUpUpdates(maxCount = 8): Promise<number> {
    if (!this.client.isBootstrapped()) return 0
    const clamped = Math.min(8, Math.max(1, maxCount))
    let totalApplied = 0
    let batches = 0
    const currentSlot = this.nowSlot()

    while (batches < 32) {
      const head = this.client.getFinalizedExecution()
      const slot = head?.slot ?? 0
      const period = this.common.syncCommitteePeriodAtSlot(slot)
      const livePeriod = this.common.syncCommitteePeriodAtSlot(currentSlot)

      let appliedThisBatch = 0
      try {
        const updates = await this.transport.fetchUpdates(period, clamped)
        for (const update of updates) {
          try {
            this.client.applyUpdate(update, { currentSlot })
            appliedThisBatch++
          } catch (e) {
            if (e instanceof UnsupportedConsensusForkError) throw e
            // skip invalid update entries from untrusted REST
          }
        }
      } catch (e) {
        if (e instanceof UnsupportedConsensusForkError) throw e
        break
      }

      if (appliedThisBatch > 0) {
        totalApplied += appliedThisBatch
        this.persist()
      }

      const headAfter = this.client.getFinalizedExecution()
      const periodAfter =
        headAfter !== undefined ? this.common.syncCommitteePeriodAtSlot(headAfter.slot) : period

      batches++
      if (appliedThisBatch === 0 || periodAfter === period || periodAfter >= livePeriod) {
        break
      }
    }

    return totalApplied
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
      if (e instanceof UnsupportedConsensusForkError) throw e
      return {
        optimisticApplied: false,
        finalityApplied: false,
        updatesApplied: 0,
        participantCount: 0,
        error: (e as Error).message,
      }
    }

    const currentSlot = this.nowSlot()
    try {
      const optResult = this.client.applyOptimisticUpdate(opt, { currentSlot })
      optimisticApplied = optResult.optimisticUpdated
    } catch (firstErr) {
      if (firstErr instanceof UnsupportedConsensusForkError) throw firstErr
      updatesApplied += await this.catchUpUpdates(8)
      try {
        const retryResult = this.client.applyOptimisticUpdate(opt, { currentSlot })
        optimisticApplied = retryResult.optimisticUpdated
      } catch (retryErr) {
        if (retryErr instanceof UnsupportedConsensusForkError) throw retryErr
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
      } catch (e) {
        if (e instanceof UnsupportedConsensusForkError) throw e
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
      updatesApplied += await this.catchUpUpdates(8)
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
