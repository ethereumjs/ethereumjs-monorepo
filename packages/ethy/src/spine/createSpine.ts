import { ETHY_CLIENT_NAME, getEthyClientVersion } from '../clientMeta.ts'

import { createSnapBuckets, formatSnapCapabilityLabel } from './buckets.ts'

import type { CapabilityReadiness, EthyPhase, EthySpine } from './types.ts'

function countBits16(mask: number): number {
  let n = 0
  for (let i = 0; i < 16; i++) {
    if ((mask & (1 << i)) !== 0) n++
  }
  return n
}

export type P2pCitizenshipKind =
  | 'offline'
  | 'onboarding'
  | 'syncing'
  | 'paused'
  | 'full'
  | 'connected'

export interface P2pCitizenship {
  kind: P2pCitizenshipKind
  capabilityStatus: CapabilityReadiness
  assignedBuckets: readonly number[]
  closedAssigned: number
  assignedMask: number
  closedMask: number
  trieReady: boolean
}

/**
 * Single source of truth for P2P community citizenship used by both
 * `deriveP2pCapability` (top-bar `○`/`◐`/`●`) and the P2P cockpit box.
 */
export function evaluateP2pCitizenship(spine: EthySpine): P2pCitizenship {
  const assignedBuckets = spine.custodyBuckets ?? []
  const assignedN = assignedBuckets.length
  let assignedMask = 0
  for (const b of assignedBuckets) {
    if (b >= 0 && b <= 15) assignedMask |= 1 << b
  }
  const closedMask = spine.closedBucketsMask ?? 0
  const closedAssigned = countBits16(assignedMask & closedMask)
  const trieReady =
    assignedMask !== 0 && ((spine.ethyTrieBucketsBitmask ?? 0) & assignedMask) === assignedMask
  const servingEthy = spine.machine?.servingEthy
  const servingPaused =
    servingEthy === 'paused-catching-up' ||
    servingEthy === 'paused-bal-gap' ||
    servingEthy === 'paused-stale' ||
    servingEthy === 'off'

  const base = { assignedBuckets, closedAssigned, assignedMask, closedMask, trieReady }

  // Ignore unverified TCP-only handshakes (e.g. peers about to disconnect with TOO_MANY_PEERS
  // before ETH STATUS) so the P2P cockpit does not flicker between Connecting and Onboarding.
  let verifiedPeerCount = 0
  for (const peer of spine.peers.values()) {
    if (
      peer.hasHead === true ||
      peer.ethySession === true ||
      peer.snapSession === true ||
      peer.ethyStatus !== undefined
    ) {
      verifiedPeerCount++
    }
  }
  if (verifiedPeerCount === 0) {
    return { ...base, kind: 'offline', capabilityStatus: 'locked' }
  }

  if (assignedN > 0) {
    if (
      spine.phase === 'BOOTING' ||
      spine.phase === 'P2P_WARMUP' ||
      spine.phase === 'BAL_CATCHUP' ||
      spine.custodyBalOnboarding === true
    ) {
      return { ...base, kind: 'onboarding', capabilityStatus: 'partial' }
    }
    if (closedAssigned < assignedN) {
      return { ...base, kind: 'syncing', capabilityStatus: 'partial' }
    }
    if (servingPaused) {
      return { ...base, kind: 'paused', capabilityStatus: 'partial' }
    }
    if (spine.phase === 'HEAD_FOLLOWING') {
      return { ...base, kind: 'full', capabilityStatus: 'ready' }
    }
    return { ...base, kind: 'syncing', capabilityStatus: 'partial' }
  }

  const nonCustodyStatus: CapabilityReadiness = spine.peers.size === 1 ? 'partial' : 'ready'
  if (spine.phase === 'HEAD_FOLLOWING') {
    if (servingPaused) {
      return { ...base, kind: 'paused', capabilityStatus: 'partial' }
    }
    if (servingEthy === 'serving' || countBits16(spine.ethyBucketsBitmask ?? 0) > 0) {
      return { ...base, kind: 'full', capabilityStatus: nonCustodyStatus }
    }
    return { ...base, kind: 'connected', capabilityStatus: nonCustodyStatus }
  }
  if (spine.phase === 'SNAP_SYNCING') {
    return { ...base, kind: 'syncing', capabilityStatus: nonCustodyStatus }
  }
  return { ...base, kind: 'onboarding', capabilityStatus: nonCustodyStatus }
}

function deriveStateCapability(spine: EthySpine): void {
  const { phase, totalAccountsSynced, pivotBlockNumber } = spine
  if (phase === 'BOOTING') {
    spine.capabilities.state = { status: 'locked', label: 'Starting' }
    return
  }
  if (phase === 'P2P_WARMUP') {
    if (
      totalAccountsSynced > 0 ||
      pivotBlockNumber !== undefined ||
      (spine.diskResumeKind !== undefined && spine.diskResumeKind !== 'cold')
    ) {
      spine.capabilities.state = { status: 'partial', label: 'Warming' }
    } else {
      spine.capabilities.state = { status: 'locked', label: 'Waiting' }
    }
    return
  }
  if (phase === 'SNAP_SYNCING' || phase === 'BAL_CATCHUP') {
    const label =
      phase === 'BAL_CATCHUP'
        ? 'BAL Catch-Up'
        : formatSnapCapabilityLabel(spine.snapBuckets, {
            peerCount: spine.peers.size,
            phase,
          })
    spine.capabilities.state = { status: 'partial', label }
    return
  }
  if (phase === 'HEAD_FOLLOWING') {
    if (spine.custodyBalOnboarding === true) {
      spine.capabilities.state = { status: 'partial', label: 'Rolling BALs' }
      return
    }
    const assigned = spine.custodyBuckets
    if (assigned !== undefined && assigned.length > 0) {
      const dial = spine.custodyDialCount ?? assigned.length
      const closed = countBits16(spine.closedBucketsMask ?? 0)
      const hop = spine.machine?.hopBuckets ?? closed
      const label =
        dial === 16 && closed === 16
          ? 'Full 16/16'
          : hop > 0
            ? `Live ${hop}/16`
            : `Custody ${closed}/${dial}`
      spine.capabilities.state = { status: 'ready', label }
      return
    }
    spine.capabilities.state = { status: 'ready', label: 'Following' }
    return
  }
  spine.capabilities.state = { status: 'locked', label: 'Starting' }
}

function deriveEconomyCapability(spine: EthySpine): void {
  const econ = spine.economy
  if (econ?.hasBlocks !== true) {
    spine.capabilities.economy = { status: 'locked', label: 'No blocks' }
    return
  }
  const recent = econ.recentBlocks.length
  if (econ.hasTxBody === true && recent >= 4) {
    spine.capabilities.economy = { status: 'ready', label: 'Live' }
    return
  }
  spine.capabilities.economy = { status: 'partial', label: 'Warming' }
}

function deriveP2pCapability(spine: EthySpine): void {
  const n = spine.peers.size
  const c = evaluateP2pCitizenship(spine)
  if (n === 0) {
    spine.capabilities.p2p = { status: 'locked', label: 'None' }
    return
  }
  if (c.assignedBuckets.length > 0) {
    const label =
      c.kind === 'full'
        ? `Full peer (${n})`
        : c.kind === 'paused'
          ? 'Paused'
          : `Custody ${c.closedAssigned}/${c.assignedBuckets.length}`
    spine.capabilities.p2p = { status: c.capabilityStatus, label }
    return
  }
  spine.capabilities.p2p = {
    status: c.capabilityStatus,
    label: n === 1 ? '1 Peer' : `${n} Peers`,
  }
}

function deriveAiCapability(spine: EthySpine): void {
  if (spine.aiMode === 'off') {
    spine.capabilities.ai = { status: 'locked', label: 'No AI' }
    return
  }
  if (spine.aiMode === 'default') {
    const m = spine.managedAi
    if (m === undefined) {
      spine.capabilities.ai = { status: 'partial', label: 'Default model' }
      return
    }
    switch (m.phase) {
      case 'downloading':
        spine.capabilities.ai = {
          status: 'partial',
          label: m.progressPct !== undefined ? `Downloading ${m.progressPct}%` : 'Downloading',
          progressPct: m.progressPct,
        }
        return
      case 'deferred':
        spine.capabilities.ai = {
          status: 'partial',
          label: 'Ready after sync',
        }
        return
      case 'warming':
      case 'probing':
        spine.capabilities.ai = {
          status: 'partial',
          label: m.phase === 'warming' ? 'Loading Qwen3.5-2B' : 'Default model',
        }
        return
      case 'ready':
        spine.capabilities.ai = { status: 'ready', label: 'Qwen3.5-2B' }
        return
      case 'ollama-bridge':
        spine.capabilities.ai = {
          status: 'partial',
          label: m.label ?? 'Ollama bridge',
        }
        return
      case 'needs-runner':
        spine.capabilities.ai = { status: 'partial', label: 'Install runner' }
        return
      default:
        spine.capabilities.ai = { status: 'partial', label: 'Default model' }
        return
    }
  }
  if (spine.llmPulseReady === true) {
    spine.capabilities.ai = { status: 'ready', label: 'Local LLM' }
  } else if (spine.aiMode === 'local') {
    spine.capabilities.ai = { status: 'partial', label: 'Local LLM' }
  } else {
    spine.capabilities.ai = { status: 'partial', label: 'Slash/Rule' }
  }
}

export function deriveCapabilities(spine: EthySpine): void {
  deriveStateCapability(spine)
  deriveEconomyCapability(spine)
  deriveP2pCapability(spine)
  deriveAiCapability(spine)
}

export function createSpine(network: string, chainId: bigint): EthySpine {
  const spine: EthySpine = {
    clientName: ETHY_CLIENT_NAME,
    clientVersion: getEthyClientVersion(),
    network,
    chainId,
    phase: 'BOOTING',
    syncTransport: 'unset',
    ethyBucketsBitmask: 0,
    currentSlot: 0,
    aiMode: 'off',
    capabilities: {
      state: { status: 'locked', label: 'Starting' },
      economy: { status: 'locked', label: 'No blocks' },
      p2p: { status: 'locked', label: 'None' },
      ai: { status: 'partial', label: 'Slash/Rule' },
    },
    peers: new Map(),
    snapBuckets: createSnapBuckets(),
    totalAccountsSynced: 0,
    accountsPerSec: 0,
    accountsPerMin: 0,
    codesSynced: 0,
    codesTotal: 0,
    codesQueued: 0,
    storageSlotsSynced: 0,
    storageAccountsSynced: 0,
    storageAccountsTotal: 0,
    storageQueued: 0,
    contractsPerSec: 0,
    balWindow: [],
    snapPaused: false,
    diagnosticRingBuffer: [],
  }
  deriveCapabilities(spine)
  return spine
}

export function setPhase(spine: EthySpine, phase: EthyPhase): void {
  const prev = spine.phase
  spine.phase = phase
  deriveCapabilities(spine)
  if (phase !== prev) spine.onPhaseChange?.(phase)
}
