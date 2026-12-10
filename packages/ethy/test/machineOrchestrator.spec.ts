import { assert, describe, it } from 'vitest'

import { custodyBitmask } from '../src/custody/custodyCoverage.ts'
import { createSpine, setPhase } from '../src/spine/createSpine.ts'
import {
  DISCOVERY_PREWARM_BURST_MS,
  ETHY_PREWARM_LEAD_MS,
  SNAP_PREWARM_LEAD_MS,
  buildMachineObservation,
  createMachineState,
  evaluateMachinePlan,
  machinePlanesOff,
  snapDormancyReason,
  stepMachineOrchestrator,
} from '../src/sync/machineOrchestrator.ts'
import { SOFT_REFRESH_AGE_BLOCKS } from '../src/sync/swarmGenerationPolicy.ts'

import type { MachineObservation } from '../src/sync/machineOrchestrator.ts'

describe('[Ethy/sync]: machine inbound budget invariant', () => {
  it('evaluateMachinePlan() keeps maxInbound <= floor(maxPeers / 2) on non-public tiers', () => {
    const obs = calmHeadFollowingObs(Date.now())
    const plan = evaluateMachinePlan(obs)
    if (plan.profile.maxPeers === 48 && plan.profile.maxInboundPeers === 32) return
    assert.isTrue(plan.profile.maxInboundPeers! <= Math.floor(plan.profile.maxPeers / 2))
  })
})

function calmHeadFollowingObs(nowMs: number): MachineObservation {
  const spine = createSpine('sepolia', 11155111n)
  setPhase(spine, 'HEAD_FOLLOWING')
  spine.ethyBucketsBitmask = 0xffff
  spine.swarm = {
    generationAgeBlocks: 100n,
    balTailContiguous: true,
    shadowRefresh: { mode: 'idle', suppressionState: 'clear' },
  }
  spine.lastVerifiedBlockNumber = 12_000_000n
  return buildMachineObservation({
    spine,
    peerSnapshots: [],
    syncMode: 'auto',
    shadowRefreshEnabled: true,
    nowMs,
    snapDiscoveryHold: false,
    ethySwarmActive: false,
    degradedStall: false,
    hasUsableEthyGNew: false,
  })
}

describe('machineOrchestrator', () => {
  it('cold boot-warmup omits snap1 unless --snap-bootstrap (ethy mode keeps snap off)', () => {
    const now = Date.now()
    const base: MachineObservation = {
      ...calmHeadFollowingObs(now),
      phase: 'P2P_WARMUP',
      healthyEthPeers: 0,
      bucketsMask: 0,
      snapBootstrap: false,
    }
    const autoPlan = evaluateMachinePlan(base)
    assert.equal(autoPlan.mode, 'boot-warmup')
    assert.equal(autoPlan.planes.snap, 'off')
    assert.notInclude(autoPlan.profile.capabilities, 'snap1')
    assert.equal(autoPlan.servingEthy, 'off')

    const bootstrapped = evaluateMachinePlan({ ...base, snapBootstrap: true })
    assert.notInclude(bootstrapped.profile.capabilities, 'snap1')

    const ethyOnlyPlan = evaluateMachinePlan({ ...base, syncMode: 'ethy' })
    assert.equal(ethyOnlyPlan.mode, 'boot-warmup')
    assert.equal(ethyOnlyPlan.planes.snap, 'off')
    assert.notInclude(ethyOnlyPlan.profile.capabilities, 'snap1')
  })

  it('live-calm keeps snap and discovery off when peers are healthy', () => {
    const now = Date.now()
    const obs: MachineObservation = {
      ...calmHeadFollowingObs(now),
      healthyEthPeers: 4,
      ethySessionPeers: 2,
    }
    const plan = evaluateMachinePlan(obs)
    assert.equal(plan.mode, 'live-calm')
    const off = machinePlanesOff(plan)
    assert.equal(off.snapOff, true)
    assert.equal(off.discoveryOff, true)
    assert.notInclude(plan.profile.capabilities, 'snap1')
  })

  it('prewarm-ethy opens discovery burst inside T-15m and caps burst after 5m', () => {
    const t0 = 1_000_000
    const leadBlocks = BigInt(Math.floor(ETHY_PREWARM_LEAD_MS / 12_000))
    const age = SOFT_REFRESH_AGE_BLOCKS - leadBlocks + 5n
    const base = {
      ...calmHeadFollowingObs(t0),
      generationAgeBlocks: age,
      healthyEthPeers: 4,
      ethySessionPeers: 1,
      hasUsableEthyGNew: false,
    }
    const step1 = stepMachineOrchestrator(createMachineState(), base)
    assert.equal(step1.plan.mode, 'prewarm-ethy')
    assert.equal(step1.plan.planes.discovery, 'prewarming')
    assert.equal(step1.plan.profile.discoveryMode, 'active')
    assert.equal(step1.nextState.discoveryBurstStartedMs, t0)

    const step2 = stepMachineOrchestrator(step1.nextState, {
      ...base,
      nowMs: t0 + DISCOVERY_PREWARM_BURST_MS + 1_000,
    })
    assert.equal(step2.plan.planes.discovery, 'standby')
    assert.equal(step2.plan.profile.discoveryMode, 'quiet')
    assert.isAbove(step2.nextState.transitions.length, 0)
  })

  it('paused-bal-gap when mask full but BAL tail gapped', () => {
    const now = Date.now()
    const obs: MachineObservation = {
      ...calmHeadFollowingObs(now),
      balTailContiguous: false,
      bucketsMask: 0xffff,
      healthyEthPeers: 3,
    }
    const plan = evaluateMachinePlan(obs)
    assert.equal(plan.servingEthy, 'paused-bal-gap')
    assert.equal(plan.profile.ethyDiscoveryTag, false)
  })

  it('prewarm-snap-mint inside T-3m of election deadline', () => {
    const now = Date.now()
    const obs: MachineObservation = {
      ...calmHeadFollowingObs(now),
      healthyEthPeers: 4,
      snapBootstrap: true,
      shadowMode: 'waiting-election',
      electionDeadlineMs: now + SNAP_PREWARM_LEAD_MS - 5_000,
      electionSuppressed: false,
    }
    const plan = evaluateMachinePlan(obs)
    assert.equal(plan.mode, 'prewarm-snap-mint')
    assert.equal(plan.planes.snap, 'prewarming')
    assert.include(plan.profile.capabilities, 'snap1')
  })

  it('degraded-recovery post-boot bypasses dwell on discovery', () => {
    const now = Date.now()
    const obs: MachineObservation = {
      ...calmHeadFollowingObs(now),
      healthyEthPeers: 0,
      dwell: { discovery: { status: 'off', sinceMs: now - 1_000 } },
    }
    const plan = evaluateMachinePlan(obs)
    assert.equal(plan.mode, 'degraded-recovery')
    assert.equal(plan.planes.discovery, 'active')
  })

  it('surfaces low-disk block instead of lying BAL gap — refresh queued', () => {
    const now = Date.now()
    const GiB = 1024n * 1024n * 1024n
    const obs: MachineObservation = {
      ...calmHeadFollowingObs(now),
      healthyEthPeers: 4,
      balTailContiguous: false,
      generationAgeBlocks: 100_000n,
      shadowMode: 'idle',
      shadowBlockedReason: 'low-disk',
      shadowFreeBytes: 15n * GiB,
      shadowRequiredFreeBytes: 24n * GiB,
    }
    const plan = evaluateMachinePlan(obs)
    assert.equal(plan.mode, 'live-calm')
    assert.equal(plan.nextEventSummary, 'BAL gap — low disk (15/24 GB)')
  })

  it('custody-live-calm omits snap1 and steers desiredEthyBucketsMask', () => {
    const now = Date.now()
    const spine = createSpine('sepolia', 11155111n)
    setPhase(spine, 'HEAD_FOLLOWING')
    spine.custodyBuckets = [0, 8]
    spine.closedBucketsMask = custodyBitmask([0, 8])
    spine.ethyBucketsBitmask = spine.closedBucketsMask
    const obs = buildMachineObservation({
      spine,
      peerSnapshots: [
        { id: 'a', clientId: 't', caps: ['eth71'], bestHash: '0x01', ethySession: false },
      ],
      syncMode: 'auto',
      shadowRefreshEnabled: true,
      nowMs: now,
      snapDiscoveryHold: false,
      ethySwarmActive: false,
      degradedStall: false,
      hasUsableEthyGNew: false,
    })
    const plan = evaluateMachinePlan(obs)
    assert.equal(plan.mode, 'custody-live-calm')
    assert.equal(plan.servingEthy, 'serving')
    assert.equal(plan.planes.ethy, 'active')
    assert.equal(plan.planes.snap, 'off')
    assert.equal(plan.planes.cl, 'active')
    assert.notInclude(plan.profile.capabilities, 'snap1')
    assert.equal(plan.profile.desiredEthyBucketsMask, obs.desiredEthyBucketsMask)
    assert.equal(snapDormancyReason(plan, obs), 'default-off')
  })

  it('full-backfill with snapBootstrap arms snap1 until 16/16 closed then drops snap1 permanently', () => {
    const now = Date.now()
    const spine = createSpine('sepolia', 11155111n)
    setPhase(spine, 'HEAD_FOLLOWING')
    spine.custodyBuckets = Array.from({ length: 16 }, (_, i) => i)
    spine.closedBucketsMask = 0x00ff
    spine.ethyBucketsBitmask = 0x00ff

    const obsBackfill = buildMachineObservation({
      spine,
      peerSnapshots: [
        { id: 'a', clientId: 't', caps: ['eth71'], bestHash: '0x01', ethySession: true },
      ],
      syncMode: 'auto',
      snapBootstrap: true,
      shadowRefreshEnabled: true,
      nowMs: now,
      snapDiscoveryHold: false,
      ethySwarmActive: true,
      degradedStall: false,
      hasUsableEthyGNew: false,
    })
    const planBackfill = evaluateMachinePlan(obsBackfill)
    assert.equal(planBackfill.mode, 'full-backfill')
    assert.include(planBackfill.profile.capabilities, 'snap1')
    assert.equal(planBackfill.planes.snap, 'active')
    assert.equal(planBackfill.planes.cl, 'active')
    assert.equal(snapDormancyReason(planBackfill, obsBackfill), 'bootstrap-active')

    spine.closedBucketsMask = 0xffff
    spine.ethyBucketsBitmask = 0xffff
    const obsClosed = buildMachineObservation({
      spine,
      peerSnapshots: [
        { id: 'a', clientId: 't', caps: ['eth71'], bestHash: '0x01', ethySession: true },
      ],
      syncMode: 'auto',
      snapBootstrap: true,
      shadowRefreshEnabled: true,
      nowMs: now + 1000,
      snapDiscoveryHold: false,
      ethySwarmActive: false,
      degradedStall: false,
      hasUsableEthyGNew: false,
    })
    const planClosed = evaluateMachinePlan(obsClosed)
    assert.equal(planClosed.mode, 'custody-live-calm')
    assert.notInclude(planClosed.profile.capabilities, 'snap1')
    assert.equal(planClosed.planes.snap, 'off')
    assert.equal(snapDormancyReason(planClosed, obsClosed), 'dropped-after-close')
  })

  it('shows SNAP Mint (starting) before bucket 0 initializes', () => {
    const now = Date.now()
    const obs: MachineObservation = {
      ...calmHeadFollowingObs(now),
      healthyEthPeers: 4,
      balTailContiguous: false,
      generationAgeBlocks: 100_000n,
      shadowMode: 'snap-mint',
      shadowMintBucket: undefined,
    }
    const plan = evaluateMachinePlan(obs)
    assert.equal(plan.mode, 'shadow-snap-mint')
    assert.equal(plan.nextEventSummary, 'SNAP Mint (starting)')
  })

  it('custody-sync bypasses snap dwell immediately when custodySnapGapFillActive arms', () => {
    const now = Date.now()
    const spine = createSpine('sepolia', 11155111n)
    setPhase(spine, 'HEAD_FOLLOWING')
    spine.custodyBuckets = [0x3, 0xb]
    spine.closedBucketsMask = 0
    spine.custodySnapGapFillActive = true
    const obs = buildMachineObservation({
      spine,
      peerSnapshots: [
        {
          id: 'a',
          clientId: 'reth/v2.11.0',
          caps: ['eth71'],
          bestHash: '0x01',
          ethySession: false,
        },
      ],
      syncMode: 'auto',
      shadowRefreshEnabled: false,
      nowMs: now,
      snapDiscoveryHold: false,
      ethySwarmActive: false,
      degradedStall: false,
      hasUsableEthyGNew: false,
    })
    // Simulate snap plane having just turned off 10s ago (< 60s MIN_PLANE_DWELL_SNAP_MS)
    obs.dwell = { snap: { status: 'off', sinceMs: now - 10_000 } }
    const plan = evaluateMachinePlan(obs)
    assert.equal(plan.mode, 'custody-sync')
    assert.equal(plan.planes.snap, 'active')
    assert.include(plan.profile.capabilities, 'snap1')
  })

  it('custody-bal-warmup prewarms snap1 on resumed partial SNAP custody but keeps snap1 off on cold start', () => {
    const now = Date.now()
    const coldSpine = createSpine('sepolia', 11155111n)
    setPhase(coldSpine, 'BAL_CATCHUP')
    coldSpine.custodyBuckets = [0x8, 0xf]
    coldSpine.closedBucketsMask = 0
    coldSpine.custodyBalOnboarding = true
    const coldObs = buildMachineObservation({
      spine: coldSpine,
      peerSnapshots: [
        { id: 'a', clientId: 'reth', caps: ['eth71'], bestHash: '0x01', ethySession: false },
      ],
      syncMode: 'auto',
      shadowRefreshEnabled: false,
      nowMs: now,
      snapDiscoveryHold: false,
      ethySwarmActive: false,
      degradedStall: false,
      hasUsableEthyGNew: false,
    })
    const coldPlan = evaluateMachinePlan(coldObs)
    assert.equal(coldPlan.mode, 'custody-bal-warmup')
    assert.equal(coldPlan.planes.snap, 'off')
    assert.notInclude(coldPlan.profile.capabilities, 'snap1')

    // Resumed custody with persisted accounts on disk prewarms snap1 immediately during BAL catch-up
    coldSpine.snapBuckets[0x8]!.accountsLoaded = 10_000_000
    const resumedObs = buildMachineObservation({
      spine: coldSpine,
      peerSnapshots: [
        { id: 'a', clientId: 'reth', caps: ['eth71'], bestHash: '0x01', ethySession: false },
      ],
      syncMode: 'auto',
      shadowRefreshEnabled: false,
      nowMs: now,
      snapDiscoveryHold: false,
      ethySwarmActive: false,
      degradedStall: false,
      hasUsableEthyGNew: false,
    })
    const resumedPlan = evaluateMachinePlan(resumedObs)
    assert.equal(resumedPlan.mode, 'custody-bal-warmup')
    assert.equal(resumedPlan.planes.snap, 'prewarming')
    assert.include(resumedPlan.profile.capabilities, 'snap1')
  })

  it('public custody-live-calm raises peer budget to 48/32; bal-catchup stays lean', () => {
    const now = Date.now()
    const spine = createSpine('sepolia', 11155111n)
    setPhase(spine, 'HEAD_FOLLOWING')
    spine.custodyBuckets = [0, 1]
    spine.closedBucketsMask = 0xffff
    spine.ethyBucketsBitmask = 0xffff
    spine.swarm = {
      generationAgeBlocks: 100n,
      balTailContiguous: true,
      shadowRefresh: { mode: 'idle', suppressionState: 'clear' },
    }
    const healthyPeer = {
      id: 'eth-1',
      clientId: 'reth',
      caps: ['eth71'],
      bestHash: '0x01',
    }
    const baseObs = buildMachineObservation({
      spine,
      peerSnapshots: [healthyPeer],
      syncMode: 'auto',
      shadowRefreshEnabled: true,
      nowMs: now,
      snapDiscoveryHold: false,
      ethySwarmActive: false,
      degradedStall: false,
      hasUsableEthyGNew: false,
    })
    const natPlan = evaluateMachinePlan(baseObs)
    assert.equal(natPlan.mode, 'custody-live-calm')
    assert.equal(natPlan.profile.maxPeers, 20)
    assert.equal(natPlan.profile.maxInboundPeers, 4)

    const pubPlan = evaluateMachinePlan({
      ...baseObs,
      isPublicReachable: true,
    })
    assert.equal(pubPlan.profile.maxPeers, 48)
    assert.equal(pubPlan.profile.maxInboundPeers, 32)
    assert.equal(pubPlan.profile.maxPeersPerSubnet, 2)

    const overridePlan = evaluateMachinePlan({
      ...baseObs,
      isPublicReachable: true,
      maxInboundOverride: 40,
    })
    assert.equal(overridePlan.profile.maxInboundPeers, 40)
    assert.isAtLeast(overridePlan.profile.maxPeers, 56)

    const balSpine = createSpine('sepolia', 11155111n)
    setPhase(balSpine, 'BAL_CATCHUP')
    balSpine.ethyBucketsBitmask = 0xffff
    const balObs = buildMachineObservation({
      spine: balSpine,
      peerSnapshots: [healthyPeer],
      syncMode: 'auto',
      shadowRefreshEnabled: true,
      nowMs: now,
      snapDiscoveryHold: false,
      ethySwarmActive: false,
      degradedStall: false,
      hasUsableEthyGNew: false,
      isPublicReachable: true,
    })
    const balPlan = evaluateMachinePlan(balObs)
    assert.equal(balPlan.mode, 'bal-catchup')
    assert.equal(balPlan.profile.maxInboundPeers, 2)
  })
})
