import {
  BeaconLightStore,
  BeaconLightTransport,
  LightClientRunner,
  UnsupportedConsensusForkError,
  WeakSubjectivityExpiredError,
  createBeaconLightClient,
  defaultLightClientPath,
  validateBeaconEndpoint,
} from '@ethereumjs/beacon-light'
import { Common } from '@ethereumjs/common'
import { bytesToHex, equalsBytes } from '@ethereumjs/util'

import { chainConfigForNetwork } from '../net/chainHardfork.ts'
import { raiseBestPeerHead } from '../spine/chainHead.ts'
import { recordDiagnostic } from '../spine/diagnostics.ts'

import { classifyClPrivacy, redactUrlCredentials } from './privacy.ts'

import type { NoticeBoard } from '../notify/board.ts'
import type { EthySpine } from '../spine/types.ts'

export type ConsensusTrackerOpts = {
  spine: EthySpine
  network: string
  chain?: import('@ethereumjs/common').ChainConfig
  dataDir?: string
  notices?: NoticeBoard
  fetchImpl?: typeof fetch
  disabled?: boolean
  pollIntervalMs?: number
  checkpointRootHex?: string
  beaconEndpoints?: string[]
  nowSlot?: () => number
  onOptimisticHead?: (blockNumber: bigint, slot: number) => void
  onClExecutionMismatch?: (blockNumber: bigint) => void
}

export type ConsensusTrackerHandle = {
  stop: () => void
  notePeerHeader: (blockNumber: bigint, blockHash: Uint8Array) => void
  setPollIntervalMs: (ms: number) => void
}

const WS_EXPIRED_NOTICE =
  'Persisted CL checkpoint expired (>14d). Pass --cl-checkpoint <root> or reconnect >=2 Beacon endpoints to re-bootstrap.'

function clStatusLocked(spine: EthySpine): boolean {
  return (
    spine.clStatus === 'mismatch' ||
    spine.clStatus === 'ws_expired' ||
    spine.clStatus === 'unsupported_fork'
  )
}

/** Maps fatal CL bootstrap / poll errors to spine + notices. Returns true when EL should keep running without CL. */
export function recordConsensusBootstrapFailure(
  spine: EthySpine,
  notices: NoticeBoard | undefined,
  error: unknown,
): boolean {
  if (error instanceof WeakSubjectivityExpiredError) {
    spine.clStatus = 'ws_expired'
    spine.clStatusReason = error.message
    recordDiagnostic(spine, {
      subsystem: 'cl',
      severity: 'warn',
      message: error.message,
    })
    notices?.post(
      {
        key: 'cl-ws-expired',
        level: 'warn',
        text: WS_EXPIRED_NOTICE,
        relevantForMs: 120_000,
      },
      Date.now(),
    )
    return true
  }
  if (error instanceof UnsupportedConsensusForkError) {
    spine.clStatus = 'unsupported_fork'
    spine.clStatusReason = error.message
    recordDiagnostic(spine, {
      subsystem: 'cl',
      severity: 'warn',
      message: error.message,
    })
    notices?.post(
      {
        key: 'cl-unsupported-fork',
        level: 'warn',
        text: `Consensus fork not supported by this Ethy build: ${error.message}`,
        relevantForMs: 120_000,
      },
      Date.now(),
    )
    return true
  }
  return false
}

export function syncSpineFromClient(
  spine: EthySpine,
  common: Common,
  client: ReturnType<typeof createBeaconLightClient>,
  endpoint?: string,
  onOptimisticHead?: (blockNumber: bigint, slot: number) => void,
): void {
  if (clStatusLocked(spine)) return
  const head = client.getHeadExecution()
  const fin = client.getFinalizedExecution()
  if (head === undefined) {
    spine.clStatus = spine.clStatus === 'mismatch' ? 'mismatch' : 'syncing'
    return
  }
  spine.clStatus = spine.clStatus === 'mismatch' ? 'mismatch' : 'verified'
  spine.clOptimisticSlot = head.slot
  spine.currentSlot = head.slot
  if (head.blockNumber > 0) {
    const bn = BigInt(head.blockNumber)
    const prevBest = spine.bestPeerHead ?? 0n
    spine.clOptimisticBlockNumber = bn
    if (bn > prevBest) {
      raiseBestPeerHead(spine, bn)
      onOptimisticHead?.(bn, head.slot)
    }
  }
  if (fin !== undefined) {
    spine.clFinalizedSlot = fin.slot
    spine.clFinalizedBlockHash = new Uint8Array(fin.blockHash)
    if (fin.blockNumber > 0) {
      spine.clFinalizedBlockNumber = BigInt(fin.blockNumber)
    }
  }
  if (head.participantCount > 0) {
    spine.clParticipationPct = Math.round((head.participantCount / 512) * 1000) / 10
  }
  spine.clPeriod = common.syncCommitteePeriodAtSlot(head.slot)
  spine.clHeadBlockHash = new Uint8Array(head.blockHash)
  spine.clEndpoint = endpoint !== undefined ? redactUrlCredentials(endpoint) : spine.clEndpoint
}

export function witnessPeerExecutionHeader(
  spine: EthySpine,
  blockNumber: bigint,
  blockHash: Uint8Array,
  notices?: NoticeBoard,
  onClExecutionMismatch?: (blockNumber: bigint) => void,
): void {
  if (
    spine.clFinalizedBlockHash !== undefined &&
    equalsBytes(blockHash, spine.clFinalizedBlockHash)
  ) {
    spine.clFinalizedBlockNumber = blockNumber
  }
  const clHash = spine.clHeadBlockHash
  if (clHash === undefined) return
  if (equalsBytes(blockHash, clHash)) {
    if (!clStatusLocked(spine)) {
      spine.clOptimisticBlockNumber = blockNumber
      spine.clStatus = 'verified'
    }
    notices?.post(
      {
        key: 'cl-verify-ok',
        level: 'info',
        text: `CL verified head #${blockNumber.toString()} (${spine.clParticipationPct ?? '?'}% BLS)`,
        relevantForMs: 12_000,
      },
      Date.now(),
    )
    return
  }
  const clNum = spine.clOptimisticBlockNumber ?? spine.clFinalizedBlockNumber
  if (clNum === undefined || clNum === 0n || blockNumber !== clNum) return
  const expectedHash =
    blockNumber === spine.clOptimisticBlockNumber ? clHash : (spine.clFinalizedBlockHash ?? clHash)
  if (equalsBytes(blockHash, expectedHash)) return
  spine.clStatus = 'mismatch'
  recordDiagnostic(spine, {
    subsystem: 'cl',
    severity: 'error',
    message: `P2P block hash mismatch at #${blockNumber.toString()}: peer ${bytesToHex(blockHash)} vs CL ${bytesToHex(expectedHash)}`,
  })
  onClExecutionMismatch?.(blockNumber)
}

export function startConsensusTracker(opts: ConsensusTrackerOpts): ConsensusTrackerHandle {
  if (opts.disabled === true) {
    return {
      stop: () => {},
      notePeerHeader: (blockNumber, blockHash) =>
        witnessPeerExecutionHeader(
          opts.spine,
          blockNumber,
          blockHash,
          opts.notices,
          opts.onClExecutionMismatch,
        ),
      setPollIntervalMs: () => {},
    }
  }

  const chain = opts.chain ?? chainConfigForNetwork(opts.network)
  if (chain.beaconLightClient === undefined) {
    opts.spine.clStatus = 'p2p_only'
    return {
      stop: () => {},
      notePeerHeader: () => {},
      setPollIntervalMs: () => {},
    }
  }

  const common = new Common({ chain })
  const client = createBeaconLightClient({ common })
  const beaconEndpoints =
    opts.beaconEndpoints !== undefined && opts.beaconEndpoints.length > 0
      ? opts.beaconEndpoints.map((u) => validateBeaconEndpoint(u))
      : undefined
  const transport = new BeaconLightTransport({
    common,
    fetchImpl: opts.fetchImpl,
    endpoints: beaconEndpoints,
  })
  opts.spine.clPrivacy = classifyClPrivacy(
    beaconEndpoints ?? [],
    beaconEndpoints !== undefined && beaconEndpoints.length > 0,
  )
  const storePath =
    opts.dataDir !== undefined
      ? `${opts.dataDir}/cl/light-client.json`
      : defaultLightClientPath(opts.network)
  const runner = new LightClientRunner({
    common,
    client,
    transport,
    store: new BeaconLightStore(storePath),
    weakSubjectivityRecovery:
      beaconEndpoints === undefined || beaconEndpoints.length >= 2 ? 'quorum_bootstrap' : 'strict',
    nowSlot: opts.nowSlot,
  })

  opts.spine.clStatus = 'syncing'
  let stopped = false
  const pollRef = {
    ms: opts.pollIntervalMs ?? (common.beaconLightClient()?.secondsPerSlot ?? 12) * 1000,
  }

  const notePeerHeader = (blockNumber: bigint, blockHash: Uint8Array) =>
    witnessPeerExecutionHeader(
      opts.spine,
      blockNumber,
      blockHash,
      opts.notices,
      opts.onClExecutionMismatch,
    )

  void (async () => {
    let liveVerified = false
    try {
      await runner.ensureBootstrapped(opts.checkpointRootHex)
      opts.spine.clBootstrapSource = runner.bootstrapProvenance()
      if (runner.lastWeakSubjectivityStatus() === 'expiring_soon') {
        opts.notices?.post(
          {
            key: 'cl-ws-expiring',
            level: 'info',
            text: 'Persisted CL checkpoint is aging; consider refreshing soon.',
            relevantForMs: 30_000,
          },
          Date.now(),
        )
      }
      if (transport.activeEndpoint !== undefined) {
        syncSpineFromClient(
          opts.spine,
          common,
          client,
          transport.activeEndpoint,
          opts.onOptimisticHead,
        )
        liveVerified = true
        opts.notices?.post(
          {
            key: 'cl-ready',
            level: 'info',
            text: 'Consensus light client bootstrapped',
            relevantForMs: 8_000,
          },
          Date.now(),
        )
      }
    } catch (e) {
      if (recordConsensusBootstrapFailure(opts.spine, opts.notices, e)) {
        return
      }
      opts.spine.clStatus = 'p2p_only'
      recordDiagnostic(opts.spine, {
        subsystem: 'cl',
        severity: 'warn',
        message: `Light client offline: ${(e as Error).message}`,
      })
      return
    }

    while (!stopped) {
      try {
        const res = await runner.pollOnce()
        if (res.error === undefined && transport.activeEndpoint !== undefined) {
          syncSpineFromClient(
            opts.spine,
            common,
            client,
            transport.activeEndpoint,
            opts.onOptimisticHead,
          )
          if (!liveVerified) {
            liveVerified = true
            opts.notices?.post(
              {
                key: 'cl-ready',
                level: 'info',
                text: 'Consensus light client synced to live slot',
                relevantForMs: 8_000,
              },
              Date.now(),
            )
          }
        } else if (!liveVerified) {
          opts.spine.clStatus = 'p2p_only'
        }
      } catch (e) {
        if (recordConsensusBootstrapFailure(opts.spine, opts.notices, e)) {
          stopped = true
          break
        }
        if (!liveVerified) {
          opts.spine.clStatus = 'p2p_only'
        }
      }
      await new Promise((r) => setTimeout(r, pollRef.ms))
    }
  })()

  return {
    stop: () => {
      stopped = true
      runner.persist()
    },
    notePeerHeader,
    setPollIntervalMs: (ms: number) => {
      pollRef.ms = ms
    },
  }
}
