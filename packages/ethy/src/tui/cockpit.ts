import { economyCockpitPairs } from '../economy/cockpitPairs.ts'
import { reachabilityCockpitTag } from '../net/reachabilityFormat.ts'
import {
  computeAccountRangeFraction,
  computeSnapProgressPct,
  formatProgressBar,
  formatSnapBucketBar,
  snapBucketsDoneCount,
} from '../spine/buckets.ts'
import { localVerifiedBlock, resolveChainHeadClock } from '../spine/chainHead.ts'
import { type P2pCitizenship, evaluateP2pCitizenship } from '../spine/createSpine.ts'

import { BOLD, DIM, RESET } from './ansi.ts'
import { CAPABILITY_FG, capabilityMark } from './capabilityMark.ts'
import { economyForCockpitDisplay } from './economyCockpitBuffer.ts'
import {
  type TwoColumnPair,
  formatTwoColumnRows,
  maxLabelWidth,
  widthsFromWeights,
} from './layout.ts'
import { innerRowWidth, joinBoxColumns, renderBox } from './roundedBox.ts'

import type { CapabilityId, EthySpine, TuiViewState } from '../spine/types.ts'

const BOX_LABEL: Record<CapabilityId, string> = {
  state: 'State',
  economy: 'Economy',
  p2p: 'P2P',
}

/** Inner content rows per box (excluding top/bottom border and vertical padding). */
const COCKPIT_CONTENT_ROWS = 4

function triePostureTag(spine: EthySpine, trieReady: boolean): string {
  if (trieReady) return 'Trie ✓'
  const build = spine.custodyTrieBuild
  if (build !== undefined) {
    return `Trie #${build.bucket.toString(16)} ${Math.max(0, Math.min(99, Math.round(build.pct)))}%`
  }
  return 'Flat'
}

function formatBlockNum(n: bigint): string {
  return `#${n.toLocaleString('en-US')}`
}

function formatCompactCount(n: number): string {
  if (n >= 10_000_000) {
    const scaled = Math.round(n / 100_000) / 10
    return `${Number.isInteger(scaled) ? scaled : scaled.toFixed(1)}M`
  }
  if (n >= 1_000_000) {
    const scaled = Math.round(n / 10_000) / 100
    return `${Number.isInteger(scaled) ? scaled : scaled.toFixed(2).replace(/0$/, '')}M`
  }
  if (n >= 10_000) {
    const scaled = Math.round(n / 100) / 10
    return `${Number.isInteger(scaled) ? scaled : scaled.toFixed(1)}k`
  }
  return n.toLocaleString('en-US')
}

function estimateAccountSyncEtaMin(spine: EthySpine): number | undefined {
  if (spine.snapEtaMinutes !== undefined && spine.snapEtaMinutes > 0) {
    return spine.snapEtaMinutes
  }
  const frac = computeAccountRangeFraction(spine.snapBuckets)
  const perMin =
    spine.accountsPerMin !== undefined && spine.accountsPerMin > 0
      ? spine.accountsPerMin
      : spine.accountsPerSec * 60
  if (frac < 0.005 || frac >= 1 || perMin <= 0 || spine.totalAccountsSynced <= 0) {
    return undefined
  }
  const remainingAccounts = spine.totalAccountsSynced * ((1 - frac) / frac)
  return remainingAccounts / perMin
}

function snapTargetRow(spine: EthySpine): string {
  const pivot = spine.pivotBlockNumber
  if (pivot === undefined) {
    return spine.pivotStatusHint ?? 'Awaiting peer head…'
  }
  const bridging = spine.pivotBridging
  if (bridging !== undefined) {
    const remaining =
      bridging.targetBlock > bridging.currentBlock
        ? bridging.targetBlock - bridging.currentBlock
        : 0n
    return `${formatBlockNum(bridging.fromBlock)} → ${formatBlockNum(bridging.targetBlock)} (+${remaining.toLocaleString('en-US')} BALs)`
  }
  const rawTip = spine.bestPeerHead ?? spine.headBlockNumber ?? pivot
  const tip = rawTip > pivot ? rawTip : pivot
  if (spine.syncTransport === 'ethy') {
    return `${formatBlockNum(pivot)} → ${formatBlockNum(tip)} · ETHY/0 swarm`
  }
  const buffered = spine.bufferedBalCount ?? 0
  const steps = spine.pivotStepsCompleted ?? 0
  return `${formatBlockNum(pivot)} → ${formatBlockNum(tip)} · +${buffered} BALs · step ${steps}`
}

function formatStateProgressBar(pct: number, etaMinutes?: number): string {
  const plain = formatProgressBar(pct, etaMinutes)
  const spaceIdx = plain.indexOf(' ')
  if (spaceIdx <= 0) return plain
  const cells = plain.slice(0, spaceIdx)
  const tail = plain.slice(spaceIdx)
  const filledCount = cells.replace(/[^█]/g, '').length
  const emptyCount = cells.length - filledCount
  const filledPart =
    filledCount > 0 ? `${CAPABILITY_FG.state}${'█'.repeat(filledCount)}${RESET}` : ''
  const emptyPart = emptyCount > 0 ? `${DIM}${'░'.repeat(emptyCount)}${RESET}` : ''
  return `${filledPart}${emptyPart}${tail}`
}

function styleEconomyPairs(pairs: TwoColumnPair[]): TwoColumnPair[] {
  return pairs.map((pair) => {
    if (pair.value === '—') return { label: pair.label, value: `${DIM}—${RESET}` }
    if (pair.label === 'Fee (64b)') {
      const sep = pair.value.indexOf(' · ')
      if (sep > 0 && pair.value.slice(0, sep).includes('Gwei')) {
        return {
          label: pair.label,
          value: `${CAPABILITY_FG.economy}${pair.value.slice(0, sep)}${RESET}${pair.value.slice(sep)}`,
        }
      }
      return pair
    }
    if (pair.label === 'Top Venue') {
      const bracket = pair.value.indexOf(' [')
      if (bracket > 0) {
        return {
          label: pair.label,
          value: `${CAPABILITY_FG.economy}${pair.value.slice(0, bracket)}${RESET}${pair.value.slice(bracket)}`,
        }
      }
      return pair
    }
    return pair
  })
}

function nodePulsePairs(spine: EthySpine): TwoColumnPair[] {
  const phase = spine.phase
  const peerCount = spine.peers.size

  if (phase === 'BOOTING' || phase === 'P2P_WARMUP') {
    const resumeKind = spine.diskResumeKind
    const savedBlock = localVerifiedBlock(spine) ?? spine.diskResumeBlock ?? spine.pivotBlockNumber
    if (resumeKind !== undefined && resumeKind !== 'cold') {
      const hydrating = spine.diskHydrated === false
      const peerNote = peerCount === 0 ? 'awaiting head…' : `${peerCount} RLPx`
      if (hydrating) {
        const target =
          savedBlock !== undefined
            ? `Local ${formatBlockNum(savedBlock)} · loading…`
            : 'Restoring saved state…'
        return [
          { label: 'Stage', value: `${DIM}Loading Disk State${RESET}` },
          { label: 'Target', value: target },
          { label: 'Progress', value: 'Restoring local state…' },
          { label: 'Stored', value: `${DIM}Warming peer book${RESET}` },
        ]
      }
      if (resumeKind === 'base-complete') {
        const acc = formatCompactCount(spine.totalAccountsSynced)
        const codeCount = spine.codesSynced ?? 0
        const stateText =
          codeCount > 0
            ? `${acc} acc · ${formatCompactCount(codeCount)} code · saved`
            : `${acc} acc on disk · connecting`
        return [
          {
            label: 'Stage',
            value: `${CAPABILITY_FG.state}Connecting${RESET}${DIM} · Resuming${RESET}`,
          },
          {
            label: 'Target',
            value:
              savedBlock !== undefined
                ? `Local ${formatBlockNum(savedBlock)} · ${peerNote}`
                : peerNote,
          },
          {
            label: 'Progress',
            value: peerCount === 0 ? 'Awaiting network head…' : 'Checking network head…',
          },
          { label: 'Stored', value: stateText },
        ]
      }
      // partial-accounts or partial-contracts awaiting first peer head
      const pct = computeSnapProgressPct(spine)
      return [
        {
          label: 'Stage',
          value: `${CAPABILITY_FG.state}Connecting${RESET}${DIM} · Snap Resume${RESET}`,
        },
        {
          label: 'Target',
          value:
            savedBlock !== undefined
              ? `Saved ${formatBlockNum(savedBlock)} · ${peerNote}`
              : peerNote,
        },
        { label: 'Progress', value: `${formatStateProgressBar(pct)} (paused)` },
        {
          label: 'Stored',
          value: `${formatCompactCount(spine.totalAccountsSynced)} acc on disk · connecting`,
        },
      ]
    }
    const target = peerCount === 0 ? 'Awaiting peer head…' : `Peers: ${peerCount} RLPx`
    return [
      { label: 'Stage', value: `${DIM}Connecting P2P${RESET}` },
      { label: 'Target', value: target },
      { label: 'Progress', value: formatStateProgressBar(0) },
      { label: 'Stored', value: `${DIM}Warming peer book${RESET}` },
    ]
  }

  if (phase === 'SNAP_SYNCING') {
    if (spine.pivotBridging !== undefined) {
      const bridge = spine.pivotBridging
      const span =
        bridge.targetBlock > bridge.fromBlock ? bridge.targetBlock - bridge.fromBlock : 1n
      const done =
        bridge.currentBlock > bridge.fromBlock ? bridge.currentBlock - bridge.fromBlock : 0n
      const pct = span > 0n ? Number((done * 100n) / span) : 0
      const remainingBridge =
        bridge.targetBlock > bridge.currentBlock
          ? Number(bridge.targetBlock - bridge.currentBlock)
          : 0
      const bridgeRate = bridge.blocksPerSec
      const bridgeEta =
        bridgeRate !== undefined && bridgeRate > 0 && remainingBridge > 0
          ? remainingBridge / bridgeRate / 60
          : undefined
      const bridgeRateText =
        bridgeRate !== undefined && bridgeRate > 0 ? ` · ${Math.round(bridgeRate)}/s` : ''
      return [
        { label: 'Stage', value: `${CAPABILITY_FG.state}Snap Resume${RESET} · Bridging` },
        { label: 'Target', value: snapTargetRow(spine) },
        { label: 'Progress', value: formatStateProgressBar(pct, bridgeEta) },
        {
          label: 'Stored',
          value: `${formatCompactCount(spine.totalAccountsSynced)} acc kept · applying BALs${bridgeRateText}`,
        },
      ]
    }
    const allBucketsDone = snapBucketsDoneCount(spine.snapBuckets) === 16
    if (!allBucketsDone) {
      const rate = Math.round(spine.accountsPerSec).toLocaleString('en-US')
      const pct = computeSnapProgressPct(spine)
      const etaMin = estimateAccountSyncEtaMin(spine)
      const ethyTransport = spine.syncTransport === 'ethy'
      const seedBits = (spine.ethyBucketsBitmask ?? 0).toString(2).replace(/0/g, '').length
      const seedHint =
        !ethyTransport && seedBits > 0 ? ` · seed ${seedBits}/16` : ethyTransport ? ' (ETHY/0)' : ''
      return [
        {
          label: 'Stage',
          value: ethyTransport
            ? `${CAPABILITY_FG.state}Ethy Sync${RESET} · Accounts`
            : `${CAPABILITY_FG.state}Snap Sync${RESET} · Accounts`,
        },
        { label: 'Target', value: snapTargetRow(spine) },
        { label: 'Progress', value: formatStateProgressBar(pct, etaMin) },
        {
          label: 'Stored',
          value: `${formatCompactCount(spine.totalAccountsSynced)} acc · ${rate}/s${seedHint}`,
        },
      ]
    }
    const codeTotal = Math.max(spine.codesTotal ?? 0, spine.codesSynced + spine.codesQueued)
    const storSynced = spine.storageAccountsSynced ?? 0
    const storTotal = Math.max(spine.storageAccountsTotal ?? 0, storSynced + spine.storageQueued)
    const codeLabel =
      (spine.codesTotal ?? 0) > 0 &&
      spine.codesSynced + spine.codesQueued <= (spine.codesTotal ?? 0)
        ? `${formatCompactCount(spine.codesSynced)}/${formatCompactCount(spine.codesTotal ?? 0)}`
        : formatCompactCount(spine.codesSynced)
    const storLabel =
      (spine.storageAccountsTotal ?? 0) > 0 &&
      storSynced + spine.storageQueued <= (spine.storageAccountsTotal ?? 0)
        ? `${formatCompactCount(storSynced)}/${formatCompactCount(spine.storageAccountsTotal ?? 0)}`
        : formatCompactCount(storSynced)
    const bytecodePending = codeTotal > 0 && spine.codesSynced < codeTotal
    const stage = bytecodePending
      ? `${CAPABILITY_FG.state}Snap Sync${RESET} · Bytecode`
      : `${CAPABILITY_FG.state}Snap Sync${RESET} · Storage`
    const rate =
      (spine.contractsPerSec ?? 0) > 0 ? ` · ${Math.round(spine.contractsPerSec ?? 0)}/s` : ''
    return [
      { label: 'Stage', value: stage },
      { label: 'Target', value: snapTargetRow(spine) },
      {
        label: 'Progress',
        value: formatStateProgressBar(computeSnapProgressPct(spine), spine.storageEtaMinutes),
      },
      {
        label: 'Stored',
        value: `code ${codeLabel} · stor ${storLabel} (${formatCompactCount(spine.storageSlotsSynced)} slots)${rate}`,
      },
    ]
  }

  if (phase === 'BAL_CATCHUP') {
    const catchUp = spine.balCatchUp
    const from = catchUp?.fromBlock ?? (spine.lastVerifiedBlockNumber ?? 0n) + 1n
    const total = catchUp?.total ?? 0
    const applied = catchUp?.applied ?? 0
    const remaining = Math.max(0, total - applied)
    const fallbackCurrent = from > 0n ? from - 1n + BigInt(applied) : BigInt(applied)
    const current =
      spine.lastVerifiedBlockNumber !== undefined &&
      spine.lastVerifiedBlockNumber >= fallbackCurrent
        ? spine.lastVerifiedBlockNumber
        : fallbackCurrent
    const pct = total > 0 ? (remaining > 0 ? Math.min(99, (applied / total) * 100) : 100) : 0
    const rateStale =
      catchUp?.lastAppliedAtMs !== undefined && Date.now() - catchUp.lastAppliedAtMs > 10_000
    const noLivePeers = spine.discovery !== undefined && spine.peers.size === 0
    const rate = noLivePeers || rateStale ? undefined : catchUp?.blocksPerSec
    const etaMin =
      rate !== undefined && rate > 0 && remaining > 0 ? remaining / rate / 60 : undefined
    const rateText = rate !== undefined && rate > 0 ? ` · ${Math.round(rate)}/s` : ''
    const stateValue = noLivePeers
      ? `${applied.toLocaleString('en-US')} / ${total.toLocaleString('en-US')} BALs · no peers`
      : `${applied.toLocaleString('en-US')} / ${total.toLocaleString('en-US')} BALs applied${rateText}`
    const isCustodyWarmup =
      spine.machine?.mode === 'custody-bal-warmup' || spine.custodyBalOnboarding === true
    const balStage =
      isCustodyWarmup && total > 0
        ? `${CAPABILITY_FG.state}Rolling BALs${RESET} ${formatCompactCount(applied)}/${formatCompactCount(total)}`
        : isCustodyWarmup
          ? `${CAPABILITY_FG.state}Rolling BALs${RESET}`
          : `${CAPABILITY_FG.state}BAL Catch-Up${RESET}`
    return [
      { label: 'Stage', value: balStage },
      {
        label: 'Target',
        value: `${formatBlockNum(current)} → +${remaining.toLocaleString('en-US')} blk`,
      },
      { label: 'Progress', value: formatStateProgressBar(pct, etaMin) },
      {
        label: 'Applied',
        value: stateValue,
      },
    ]
  }

  if (phase === 'HEAD_FOLLOWING') {
    const head = localVerifiedBlock(spine)
    const chainHead = resolveChainHeadClock(spine)?.chainHeadBlock
    const lag =
      head !== undefined && chainHead !== undefined && chainHead > head ? chainHead - head : 0n
    const balCount = spine.appliedBalCount ?? spine.balWindow.length
    const acc = formatCompactCount(spine.totalAccountsSynced)
    const codeCount = spine.codesSynced ?? 0
    const codeTotal = Math.max(spine.codesTotal ?? 0, codeCount + spine.codesQueued)
    const storSynced = spine.storageAccountsSynced ?? 0
    const storTotal = Math.max(spine.storageAccountsTotal ?? 0, storSynced + spine.storageQueued)
    const contractBackfillPending =
      (codeTotal > 0 && codeCount < codeTotal) || (storTotal > 0 && storSynced < storTotal)
    const contractBackfillActive =
      (spine.contractsPerSec ?? 0) > 0 || spine.codesQueued > 0 || spine.storageQueued > 0
    const totalContracts = codeTotal + storTotal
    const doneContracts = Math.min(codeCount, codeTotal) + Math.min(storSynced, storTotal)
    const contractPct =
      totalContracts > 0 ? Math.min(99.9, (doneContracts / totalContracts) * 100) : 0
    const contractPctText = contractPct < 10 ? contractPct.toFixed(1) : `${Math.round(contractPct)}`
    const contractRateText =
      (spine.contractsPerSec ?? 0) > 0 ? ` · ${Math.round(spine.contractsPerSec ?? 0)}/s` : ''
    const clBadge =
      spine.clStatus === 'verified'
        ? 'CL verified'
        : spine.clStatus === 'p2p_only'
          ? 'p2p only'
          : spine.clStatus === 'ws_expired'
            ? 'CL expired'
            : spine.clStatus === 'unsupported_fork'
              ? 'CL upgrade'
              : undefined
    const headParts: string[] = []
    if (head !== undefined) headParts.push(formatBlockNum(head))
    if (lag >= 2n) headParts.push(`-${lag.toString()} blk`)
    else if (lag === 1n) headParts.push('-1 blk')
    if (clBadge !== undefined) headParts.push(clBadge)
    const headValue = headParts.length > 0 ? headParts.join(' · ') : `${DIM}—${RESET}`

    const ethyServe = spine.machine?.servingEthy
    const mode = spine.machine?.mode
    const shadowBlocked = spine.swarm?.shadowRefresh?.blockedReason
    const stateWarning =
      ethyServe === 'paused-catching-up'
        ? 'catching up'
        : ethyServe === 'paused-bal-gap'
          ? shadowBlocked === 'low-disk'
            ? 'BAL gap · low disk'
            : mode === 'shadow-ethy-refresh' || mode === 'shadow-snap-mint'
              ? 'BAL gap · refreshing'
              : 'BAL gap · refresh queued'
          : ethyServe === 'paused-stale'
            ? 'stale gen'
            : undefined
    const assignedBuckets = spine.custodyBuckets ?? []
    const assignedN = assignedBuckets.length
    const closedMask = spine.closedBucketsMask ?? 0
    const closedN = countBits16(closedMask)
    let assignedMask = 0
    for (const b of assignedBuckets) {
      if (b >= 0 && b <= 15) assignedMask |= 1 << b
    }
    const closedAssigned = countBits16(assignedMask & closedMask)
    const trieReady =
      assignedMask !== 0 && ((spine.ethyTrieBucketsBitmask ?? 0) & assignedMask) === assignedMask
    const custodyProgress = computeCustodySyncProgress(spine, assignedBuckets, closedMask)
    const activeSyncDetail = custodyProgress.stateDetail
    const hop = spine.machine?.hopBuckets ?? 0
    const resolve = spine.custodyResolve
    const localHits = resolve?.local ?? 0
    const totalResolve =
      localHits +
      (resolve?.tombstone ?? 0) +
      (resolve?.ethyProof ?? 0) +
      (resolve?.ethyChunk ?? 0) +
      (resolve?.snap ?? 0)
    const localPct =
      totalResolve > 0 ? `${Math.round((localHits / totalResolve) * 100)}% local` : undefined
    const liveLead = `${CAPABILITY_FG.state}${BOLD}★ Live${RESET}`
    const custodyStage =
      isCustodyMachineMode(mode) && assignedN > 0
        ? mode === 'full-backfill'
          ? `${liveLead} · Full Backfill ${closedN}/16 (${Math.round((closedN / 16) * 100)}%)`
          : mode === 'custody-sync'
            ? `${liveLead} · Custody ${closedAssigned}/${assignedN} (${activeSyncDetail})`
            : assignedN === 16 && closedN === 16
              ? `${liveLead} · Full 16/16 (Private)`
              : `${liveLead} · Custody ${assignedN}/16 (${formatBucketList(assignedBuckets)} · ${triePostureTag(spine, trieReady)})`
        : undefined
    const snapCount = snapSessionCount(spine)
    const workingSet =
      isCustodyMachineMode(mode) && hop > 0
        ? `${hop}/16 1-hop${localPct !== undefined ? ` · ${localPct}` : ''} · ${snapCount} snap`
        : undefined
    const snapRate =
      spine.custodySnapGapFillActive === true && spine.accountsPerSec > 0
        ? ` · ${formatCompactCount(Math.round(spine.accountsPerSec))}/s`
        : ''
    const custodyComplete =
      isCustodyMachineMode(mode) && assignedN > 0 && closedAssigned === assignedN
    const showContractBackfillStored =
      !custodyComplete &&
      contractBackfillPending &&
      !(
        spine.custodySnapGapFillActive === true &&
        codeCount === 0 &&
        storSynced === 0 &&
        (spine.contractsPerSec ?? 0) === 0
      )
    const storedCodeLabel =
      (spine.codesTotal ?? 0) > 0 && codeCount + spine.codesQueued <= (spine.codesTotal ?? 0)
        ? `${formatCompactCount(codeCount)}/${formatCompactCount(spine.codesTotal ?? 0)}`
        : formatCompactCount(codeCount)
    const storedStorLabel =
      (spine.storageAccountsTotal ?? 0) > 0 &&
      storSynced + spine.storageQueued <= (spine.storageAccountsTotal ?? 0)
        ? `${formatCompactCount(storSynced)}/${formatCompactCount(spine.storageAccountsTotal ?? 0)}`
        : formatCompactCount(storSynced)
    const storedValue = showContractBackfillStored
      ? `code ${storedCodeLabel} · stor ${storedStorLabel}${contractRateText}`
      : spine.totalAccountsSynced > 0
        ? codeCount > 0
          ? `${acc} acc${snapRate} · ${formatCompactCount(codeCount)} code${stateWarning !== undefined ? ` · ${stateWarning}` : ''}`
          : `${acc} acc${snapRate} · ${balCount.toLocaleString('en-US')} BALs${stateWarning !== undefined ? ` · ${stateWarning}` : ''}`
        : codeCount > 0
          ? `${formatCompactCount(codeCount)} code · BAL working set${stateWarning !== undefined ? ` · ${stateWarning}` : ''}`
          : balCount > 0
            ? `${balCount.toLocaleString('en-US')} BALs · working set`
            : `${DIM}Warming working set…${RESET}`
    const rawNextEvent = spine.machine?.nextEventSummary
    const hasActionableRefresh =
      rawNextEvent !== undefined &&
      rawNextEvent.length > 0 &&
      rawNextEvent !== 'Live' &&
      rawNextEvent !== 'Synced' &&
      rawNextEvent !== 'Catching up'
    const windowPosture = isCustodyMachineMode(mode) ? triePostureTag(spine, trieReady) : 'Synced'
    const thirdRow: TwoColumnPair = hasActionableRefresh
      ? { label: 'Refresh', value: rawNextEvent }
      : {
          label: 'Window',
          value:
            balCount > 0
              ? `${balCount.toLocaleString('en-US')} BALs · ${windowPosture}`
              : windowPosture,
        }
    const stage =
      custodyStage ??
      (mode === 'shadow-ethy-refresh' && spine.swarm?.shadowRefresh?.progressPct !== undefined
        ? `${liveLead} · Shadow ETHY ${Math.round(spine.swarm.shadowRefresh.progressPct)}%`
        : mode === 'shadow-snap-mint' && spine.swarm?.shadowRefresh?.mintBucket !== undefined
          ? `${liveLead} · SNAP Mint ${spine.swarm.shadowRefresh.mintBucket}/16`
          : contractBackfillPending
            ? contractBackfillActive
              ? `${liveLead} · Backfill ${contractPctText}%${contractRateText}`
              : `${liveLead} · Partial state ${contractPctText}%`
            : `${CAPABILITY_FG.state}${BOLD}★ Head Following${RESET}`)
    return [
      { label: 'Stage', value: stage },
      { label: 'Head', value: headValue },
      thirdRow,
      { label: 'Stored', value: workingSet ?? storedValue },
    ]
  }

  return [
    { label: 'Stage', value: `${DIM}—${RESET}` },
    { label: 'Target', value: `${DIM}—${RESET}` },
    { label: 'Progress', value: formatStateProgressBar(0) },
    { label: 'Stored', value: `${DIM}—${RESET}` },
  ]
}

function avgLatencyMs(spine: EthySpine): number | undefined {
  const measured = [...spine.peers.values()].filter((p) => p.avgLatencyMs > 0)
  if (measured.length === 0) return undefined
  const sum = measured.reduce((a, p) => a + p.avgLatencyMs, 0)
  return Math.round(sum / measured.length)
}

function ethHeadPeerCount(spine: EthySpine): number {
  let n = 0
  for (const p of spine.peers.values()) {
    if (p.hasHead === true) n++
  }
  return n
}

function snapSessionCount(spine: EthySpine): number {
  let n = 0
  for (const p of spine.peers.values()) {
    if (p.snapSession === true && (p.hasHead === true || p.snapResponsesOk > 0)) n++
  }
  return n
}

function ethySessionCount(spine: EthySpine): number {
  let n = 0
  for (const p of spine.peers.values()) {
    if (p.ethySession === true) n++
  }
  return n
}

function formatServeBytes(bytes: number): string {
  if (bytes >= 1_048_576) return `${(bytes / 1_048_576).toFixed(1)} MB`
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${bytes} B`
}

function countBits16(mask: number): number {
  let n = 0
  for (let i = 0; i < 16; i++) {
    if ((mask >> i) & 1) n++
  }
  return n
}

function isCustodyMachineMode(mode: string | undefined): boolean {
  return mode === 'full-backfill' || mode?.startsWith('custody-') === true
}

function formatBucketList(buckets: readonly number[] | undefined): string {
  if (buckets === undefined || buckets.length === 0) return '—'
  return buckets.map((b) => `#${b.toString(16)}`).join(',')
}

function formatCompactCustodyBar(pct: number, cells = 10): string {
  const clamped = Math.min(100, Math.max(0, pct))
  const filled = clamped >= 100 ? cells : Math.min(cells - 1, Math.round((clamped / 100) * cells))
  const bar = `${CAPABILITY_FG.p2p}${'█'.repeat(filled)}${RESET}${DIM}${'░'.repeat(cells - filled)}${RESET}`
  const pctText = `${Math.round(clamped)}`.padStart(3, ' ')
  return `${bar} ${pctText}%`
}

function formatSwarmBucketMap(closedMask: number, uncoveredMask: number): string {
  let out = ''
  for (let i = 0; i < 16; i++) {
    const bit = 1 << i
    if ((closedMask & bit) !== 0) {
      out += `${CAPABILITY_FG.p2p}█${RESET}`
    } else if ((uncoveredMask & bit) === 0) {
      out += `${DIM}${CAPABILITY_FG.p2p}▒${RESET}`
    } else {
      out += `${DIM}░${RESET}`
    }
  }
  return out
}

function p2pRoleRow(spine: EthySpine, c: P2pCitizenship, ethy: number, snapN: number): string {
  const assignedN = c.assignedBuckets.length
  const ethyServe = spine.machine?.servingEthy
  const p2pFg = CAPABILITY_FG.p2p
  switch (c.kind) {
    case 'offline':
      return `${DIM}Connecting · awaiting peers${RESET}`
    case 'onboarding':
      if (assignedN > 0) {
        return spine.phase === 'BAL_CATCHUP'
          ? `${p2pFg}Onboarding${RESET}${DIM} · rolling BALs${RESET}`
          : `${p2pFg}Onboarding${RESET}${DIM} · awaiting head${RESET}`
      }
      return `${p2pFg}Connecting${RESET}${DIM} · warming up${RESET}`
    case 'syncing':
      if (assignedN > 0) {
        if (spine.custodySnapGapFillActive === true) {
          if (snapN > 0) {
            if (spine.accountsPerSec > 0) {
              return `${p2pFg}Syncing share${RESET}${DIM} · snap ${formatCompactCount(Math.round(spine.accountsPerSec))}/s${RESET}`
            }
            if ((spine.contractsPerSec ?? 0) > 0) {
              return `${p2pFg}Syncing share${RESET}${DIM} · snap ${formatCompactCount(Math.round(spine.contractsPerSec ?? 0))}/s${RESET}`
            }
            if (spine.totalAccountsSynced > 0) {
              return `${p2pFg}Syncing share${RESET}${DIM} · snap ${formatCompactCount(spine.totalAccountsSynced)}${RESET}`
            }
            return `${p2pFg}Syncing share${RESET}${DIM} · snap→ethy${RESET}`
          }
          return `${DIM}Waiting · 0 snap peers${RESET}`
        }
        if (ethy > 0) return `${p2pFg}Syncing share${RESET}${DIM} · ethy/0${RESET}`
        if (spine.ethyOnly === true) return `${DIM}Waiting · ethy-only${RESET}`
        return `${p2pFg}Syncing share${RESET}${DIM} · seeking peers${RESET}`
      }
      return `${p2pFg}Syncing${RESET}${DIM} · ${spine.syncTransport === 'ethy' ? 'ethy/0' : 'snap/1'}${RESET}`
    case 'paused':
      if (ethyServe === 'paused-bal-gap') return `${DIM}Paused · BAL gap${RESET}`
      if (ethyServe === 'paused-stale') return `${DIM}Paused · stale gen${RESET}`
      if (ethyServe === 'paused-catching-up') return `${DIM}Paused · catching up${RESET}`
      return `${DIM}Paused · not serving${RESET}`
    case 'full':
      if (assignedN === 16) {
        return `${p2pFg}${BOLD}★ Full peer${RESET} · full 16/16`
      }
      if (assignedN > 0) {
        return `${p2pFg}${BOLD}★ Full peer${RESET} · serving ${formatBucketList(c.assignedBuckets)}`
      }
      return `${p2pFg}${BOLD}★ Full peer${RESET} · serving ${countBits16(spine.ethyBucketsBitmask ?? 0)}/16`
    case 'connected':
      return `${p2pFg}Connected${RESET} · live head`
  }
}

function computeCustodySyncProgress(
  spine: EthySpine,
  assigned: readonly number[],
  closedMask: number,
): { displayPct: number; p2pHint: string; stateDetail: string } {
  const assignedN = assigned.length
  if (assignedN === 0) return { displayPct: 0, p2pHint: '', stateDetail: '' }
  const pctMap = spine.custodyBucketSyncPct ?? {}
  let sum = 0
  const unfinished: Array<{ bucket: number; pct: number }> = []
  for (const b of assigned) {
    if ((closedMask & (1 << b)) !== 0) {
      sum += 100
      continue
    }
    const p = Math.min(99, Math.max(0, pctMap[b] ?? 0))
    sum += p
    unfinished.push({ bucket: b, pct: p })
  }
  const overallPct = Math.min(99, Math.floor(sum / assignedN))
  const displayPct = overallPct === 0 && spine.totalAccountsSynced > 0 ? 1 : overallPct
  const p2pHint =
    unfinished.length === 1 && assignedN <= 4
      ? `#${unfinished[0]!.bucket.toString(16)}`
      : unfinished.length === 2 && assignedN <= 4
        ? formatBucketList(unfinished.map((u) => u.bucket))
        : assignedN <= 2
          ? formatBucketList(assigned)
          : ''
  const stateDetail =
    unfinished.length === 1
      ? `#${unfinished[0]!.bucket.toString(16)} ${unfinished[0]!.pct}%`
      : unfinished.length === 2
        ? unfinished.some((u) => u.pct > 0)
          ? `${unfinished.map((u) => `#${u.bucket.toString(16)} ${u.pct}%`).join(' · ')}`
          : formatBucketList(unfinished.map((u) => u.bucket))
        : unfinished.length > 2
          ? `${displayPct}% · ${unfinished.length} buckets`
          : formatBucketList(assigned)
  return { displayPct, p2pHint, stateDetail }
}

function p2pCustodyRow(spine: EthySpine, c: P2pCitizenship): string {
  const assigned = c.assignedBuckets
  const assignedN = assigned.length
  if (assignedN > 0) {
    if (c.closedAssigned < assignedN) {
      const { displayPct, p2pHint } = computeCustodySyncProgress(spine, assigned, c.closedMask)
      const bar = formatCompactCustodyBar(displayPct)
      return `${bar} · ${c.closedAssigned}/${assignedN}${p2pHint.length > 0 ? ` (${p2pHint})` : ''}`
    }

    const localMask = c.closedMask | (spine.ethyBucketsBitmask ?? 0)
    const rawUncovered = spine.machine?.uncoveredBucketsMask ?? 0xffff & ~localMask
    const effectiveUncovered = rawUncovered & ~localMask
    const reachable = Math.max(
      countBits16(localMask),
      spine.machine?.hopBuckets ?? countBits16(0xffff & ~effectiveUncovered),
    )
    const map = formatSwarmBucketMap(localMask, effectiveUncovered)
    const statusTag = c.kind === 'paused' ? 'stale' : triePostureTag(spine, c.trieReady)
    return `${map} ${reachable}/16 · ${statusTag}`
  }

  if (spine.phase === 'SNAP_SYNCING') {
    const done = snapBucketsDoneCount(spine.snapBuckets)
    return `${formatSnapBucketBar(spine.snapBuckets)} ${done}/16`
  }

  const localMask = spine.ethyBucketsBitmask ?? 0
  const rawUncovered = spine.machine?.uncoveredBucketsMask ?? 0xffff & ~localMask
  const effectiveUncovered = rawUncovered & ~localMask
  const reachable = Math.max(
    countBits16(localMask),
    spine.machine?.hopBuckets ?? countBits16(0xffff & ~effectiveUncovered),
  )
  return `${formatSwarmBucketMap(localMask, effectiveUncovered)} ${reachable}/16`
}

function servedMetric(spine: EthySpine, c: P2pCitizenship): string {
  const s = spine.serving
  const ethBlocks = s?.blocksStored ?? 0
  const ethyBuckets = countBits16(spine.ethyBucketsBitmask ?? 0)
  const ethyServe = spine.machine?.servingEthy
  const prf = s?.ethyWitnessesServed ?? 0
  const ch = s?.ethyChunksServed ?? 0
  const code = s?.ethyCodesServed ?? 0
  const balBlocks = s?.ethyBalBlocksServed ?? 0
  const giveParts: string[] = []
  if (balBlocks > 0) giveParts.push(`BALs ${formatCompactCount(balBlocks)}`)
  if (prf + ch + code > 0) giveParts.push(`ETHY ${prf} prf / ${ch} ch / ${code} code`)
  const pausedTag =
    ethyServe === 'paused-catching-up'
      ? 'Paused · catching up'
      : ethyServe === 'paused-bal-gap'
        ? 'Paused · BAL gap'
        : ethyServe === 'paused-stale'
          ? 'Paused · stale gen'
          : ethyServe === 'partial-minting'
            ? `Minting · ${ethyBuckets}/16`
            : undefined
  if (pausedTag === undefined && giveParts.length > 0) {
    return giveParts.join(' · ')
  }
  if (pausedTag !== undefined && (s === undefined || s.totalRequestsServed === 0)) {
    return pausedTag
  }
  if (
    c.assignedBuckets.length > 0 &&
    c.closedAssigned === 0 &&
    (s === undefined || s.totalRequestsServed === 0)
  ) {
    return ethBlocks > 0 ? `Awaiting custody · eth ${ethBlocks}b` : 'Awaiting custody'
  }
  if (c.kind === 'full' && (s === undefined || s.totalRequestsServed === 0)) {
    return `Ready · 0 replies (${ethyBuckets}/16)`
  }
  const engineTag = pausedTag ?? `(eth ${ethBlocks}b · ethy ${ethyBuckets}/16)`
  const tagSep = pausedTag !== undefined ? ' · ' : ' '
  if (s === undefined) return `0 replies${tagSep}${engineTag}`
  if (s.totalRequestsServed > 0) {
    return `${s.totalRequestsServed} replies · ${formatServeBytes(s.totalBytesServed)}${tagSep}${engineTag}`
  }
  if (ethBlocks > 0 || ethyBuckets > 0) {
    return `0 replies ${engineTag}`
  }
  return '0 replies'
}

function p2pMetricsPairs(spine: EthySpine): TwoColumnPair[] {
  const c = evaluateP2pCitizenship(spine)
  const rtt = avgLatencyMs(spine)
  const rttText = rtt !== undefined ? `${rtt}ms` : '—'
  const ethy = ethySessionCount(spine)
  const ethHead = ethHeadPeerCount(spine)
  const snapN = snapSessionCount(spine)
  const planes = spine.machine?.planes
  const showSnap = planes?.snap === 'active' || planes?.snap === 'prewarming' || snapN > 0
  const breakdown = showSnap
    ? `${spine.peers.size}c (${ethy} ethy · ${ethHead} eth · ${snapN} snap)`
    : `${spine.peers.size}c (${ethy} ethy · ${ethHead} eth)`
  const reachTag = reachabilityCockpitTag(spine.nat)
  return [
    { label: 'Role', value: p2pRoleRow(spine, c, ethy, snapN) },
    { label: 'Custody', value: p2pCustodyRow(spine, c) },
    { label: 'Peers', value: `${reachTag}${rttText} · ${breakdown}` },
    { label: 'Served', value: servedMetric(spine, c) },
  ]
}

export function cockpitBoxTitle(spine: EthySpine, view: TuiViewState, id: CapabilityId): string {
  void view
  const mark = capabilityMark(id, spine.capabilities[id].status)
  const label = BOX_LABEL[id]
  return `${mark} ${BOLD}${label}${RESET}`
}

/** Gap between the three cockpit columns, also used under the metrics box. */
export const COCKPIT_COLUMN_GAP = 2

/** Visible widths of the three cockpit boxes for one content row. */
export function cockpitColumnWidths(contentWidth: number): [number, number, number] {
  const [w0, w1, w2] = widthsFromWeights(contentWidth, [1, 1, 1], COCKPIT_COLUMN_GAP)
  return [w0 ?? 0, w1 ?? 0, w2 ?? 0]
}

/** Eight-line 3-box cockpit (padding row above/below four data rows). */
export function renderCockpit(
  spine: EthySpine,
  view: TuiViewState,
  contentWidth: number,
): string[] {
  const [w0, w1, w2] = cockpitColumnWidths(contentWidth)
  const econP = styleEconomyPairs(economyCockpitPairs(economyForCockpitDisplay(spine.economy)))
  const pulseP = nodePulsePairs(spine)
  const metP = p2pMetricsPairs(spine)

  const econLines = formatTwoColumnRows(econP, maxLabelWidth(econP), innerRowWidth(w0))
  const pulseLines = formatTwoColumnRows(pulseP, maxLabelWidth(pulseP), innerRowWidth(w1))
  const metLines = formatTwoColumnRows(metP, maxLabelWidth(metP), innerRowWidth(w2))

  while (econLines.length < COCKPIT_CONTENT_ROWS) econLines.push('')
  while (pulseLines.length < COCKPIT_CONTENT_ROWS) pulseLines.push('')
  while (metLines.length < COCKPIT_CONTENT_ROWS) metLines.push('')

  const economy = renderBox(
    w0,
    cockpitBoxTitle(spine, view, 'economy'),
    econLines.slice(0, COCKPIT_CONTENT_ROWS),
  )
  const state = renderBox(
    w1,
    cockpitBoxTitle(spine, view, 'state'),
    pulseLines.slice(0, COCKPIT_CONTENT_ROWS),
  )
  const p2p = renderBox(
    w2,
    cockpitBoxTitle(spine, view, 'p2p'),
    metLines.slice(0, COCKPIT_CONTENT_ROWS),
  )
  return joinBoxColumns([economy, state, p2p], contentWidth)
}
