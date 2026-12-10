import { RLP } from '@ethereumjs/rlp'
import { createFlatStateManager } from '@ethereumjs/statemanager'
import { KECCAK256_NULL, KECCAK256_RLP } from '@ethereumjs/util'
import { assert, describe, it } from 'vitest'

import { parseEthyArgs } from '../src/cli/args.ts'
import { ethyKeccak256 } from '../src/crypto/keccak.ts'
import { activeHardfork, chainConfigForNetwork } from '../src/net/chainHardfork.ts'
import { createSnapBuckets } from '../src/spine/buckets.ts'
import { createSpine, setPhase } from '../src/spine/createSpine.ts'
import { SnapAccountSynchronizer } from '../src/sync/accountSync.ts'
import { BalChainStreamer } from '../src/sync/balSync.ts'
import { SnapCodeAndStorageSynchronizer } from '../src/sync/codeAndStorageSync.ts'
import {
  DEFAULT_SNAP_GAP_FILL,
  SNAP_GAP_FILL_PREEMPT_FRACTION,
  parseEthySnapPolicy,
  partitionCustodyBuckets,
  validateSnapPolicyFlags,
} from '../src/sync/custodyGapFill.ts'
import {
  buildMachineObservation,
  createMachineState,
  evaluateMachinePlan,
  snapDormancyReason,
  stepMachineOrchestrator,
} from '../src/sync/machineOrchestrator.ts'
import { shouldEnsureSnapSync } from '../src/sync/resumePolicy.ts'
import { SnapPeerFlightTracker } from '../src/sync/snapFlight.ts'
import { SnapVerifyPool } from '../src/sync/snapVerifyWorker.ts'
import { machineMicroscopeWidget } from '../src/tools/machineTools.ts'
import { stripAnsi } from '../src/tui/ansi.ts'
import { renderCockpit } from '../src/tui/cockpit.ts'
import { createInitialViewState } from '../src/tui/prompt.ts'

import type { SnapTransport } from '../src/sync/snapTransport.ts'

function mockSnapTransport(overrides: Partial<SnapTransport> = {}): SnapTransport {
  return {
    snapPeers: () => [],
    sendAccountRange: () => {},
    onAccountRange: () => () => {},
    sendStorageRanges: () => {},
    onStorageRanges: () => () => {},
    sendByteCodes: () => {},
    onByteCodes: () => () => {},
    ...overrides,
  }
}

describe('custodyGapFill (WP-20)', () => {
  it('partitionCustodyBuckets respects grace, seeders, and 5% ETHY preemption', () => {
    const closed = 1 << 2
    const assigned = [2, 10, 14]
    const noGrace = partitionCustodyBuckets({
      assigned,
      closedMask: closed,
      seedersPerBucket: (b) => (b === 10 ? 1 : 0),
      gapFill: true,
      graceElapsed: false,
    })
    assert.deepEqual(noGrace.ethyCovered, [10])
    assert.deepEqual(noGrace.snapGapFill, [])

    const withGrace = partitionCustodyBuckets({
      assigned,
      closedMask: closed,
      seedersPerBucket: () => 0,
      gapFill: true,
      graceElapsed: true,
    })
    assert.deepEqual(withGrace.snapGapFill, [10, 14])

    // ETHY seeder connects while bucket 10 is < 5% (preempted!) and bucket 14 is >= 5% (protected!)
    const preempt = partitionCustodyBuckets({
      assigned,
      closedMask: closed,
      seedersPerBucket: () => 1,
      gapFill: true,
      graceElapsed: true,
      activeSnapBuckets: new Set([10, 14]),
      snapProgress: (b) => (b === 10 ? 0.02 : SNAP_GAP_FILL_PREEMPT_FRACTION + 0.1),
    })
    assert.deepEqual(preempt.ethyCovered, [10])
    assert.deepEqual(preempt.snapGapFill, [14])
  })

  it('parseEthySnapPolicy & parseEthyArgs unify --ethy-only, --snap-bootstrap, and --sync-mode aliases', () => {
    assert.deepEqual(
      parseEthySnapPolicy({ ethyOnly: true, snapBootstrap: false, syncMode: 'auto' }),
      { gapFill: false, immediate: false },
    )
    assert.deepEqual(
      parseEthySnapPolicy({ ethyOnly: false, snapBootstrap: true, syncMode: 'auto' }),
      { gapFill: true, immediate: true },
    )
    assert.throws(() => validateSnapPolicyFlags(true, true), /cannot be combined/)

    const defArgs = parseEthyArgs(['node', 'ethy', 'sepolia'])
    assert.equal(defArgs.ethyOnly, false)
    assert.equal(defArgs.snapPolicy.gapFill, DEFAULT_SNAP_GAP_FILL)
    assert.equal(defArgs.snapPolicy.immediate, false)

    const ethyOnlyArgs = parseEthyArgs(['node', 'ethy', 'sepolia', '--ethy-only'])
    assert.equal(ethyOnlyArgs.ethyOnly, true)
    assert.deepEqual(ethyOnlyArgs.snapPolicy, { gapFill: false, immediate: false })

    const legacyEthyArgs = parseEthyArgs(['node', 'ethy', 'sepolia', '--sync-mode', 'ethy'])
    assert.equal(legacyEthyArgs.ethyOnly, true)
    assert.deepEqual(legacyEthyArgs.snapPolicy, { gapFill: false, immediate: false })

    const legacySnapArgs = parseEthyArgs(['node', 'ethy', 'sepolia', '--sync-mode', 'snap'])
    assert.equal(legacySnapArgs.snapBootstrap, true)
    assert.deepEqual(legacySnapArgs.snapPolicy, { gapFill: true, immediate: true })

    assert.throws(() =>
      parseEthyArgs(['node', 'ethy', 'sepolia', '--ethy-only', '--snap-bootstrap']),
    )
    assert.throws(() =>
      parseEthyArgs(['node', 'ethy', 'sepolia', '--ethy-only', '--sync-mode', 'snap']),
    )
  })

  it('SnapAccountSynchronizer with targetBuckets requests only target buckets in bucket-first order', () => {
    const spine = createSpine('sepolia', 11155111n)
    spine.snapBuckets = createSnapBuckets()
    spine.pivotBlockNumber = 100n
    spine.pivotStateRoot = new Uint8Array(32).fill(0x11)
    const sentBuckets: number[] = []
    const transport = mockSnapTransport({
      sendAccountRange: (_peerId, payload) => {
        const decoded = RLP.decode(payload) as Uint8Array[]
        const origin = decoded[2]!
        sentBuckets.push(origin[0]! >> 4)
      },
    })
    const sync = new SnapAccountSynchronizer({
      spine,
      stateManager: createFlatStateManager(),
      transport,
      flightTracker: new SnapPeerFlightTracker(),
      getSnapPeers: () => [
        {
          id: 'peer-a',
          caps: ['eth/71', 'snap/1'],
          snapResponsesOk: 10,
          snapTimeouts: 0,
          avgLatencyMs: 50,
          latestBlock: 100n,
        },
      ],
      verifyPool: new SnapVerifyPool({ inProcess: true }),
      targetBuckets: [10, 2],
      backgroundMode: true,
    })
    sync.start()
    sync.stop()

    assert.isAbove(sentBuckets.length, 0)
    // Only target buckets [10, 2] were ever requested
    for (const b of sentBuckets) {
      assert.include([10, 2], b)
    }
    // Bucket-first ordering: bucket 10 dispatched before bucket 2
    assert.equal(sentBuckets[0], 10)
    // Non-target buckets remain pending (never falsely marked done)
    assert.notEqual(spine.snapBuckets[0]!.status, 'done')
    assert.equal(sync.bucketAccountFraction(10), 0)
  })

  it('SnapCodeAndStorageSynchronizer schedules scoped buckets while other 14 are unfinished and emits per-bucket done callbacks', async () => {
    const spine = createSpine('sepolia', 11155111n)
    spine.snapBuckets = createSnapBuckets()
    spine.pivotBlockNumber = 100n
    spine.pivotStateRoot = new Uint8Array(32).fill(0x22)
    // Mark ONLY target bucket 2 as account-done; the other 15 remain pending!
    spine.snapBuckets[2]!.status = 'done'

    const codeRequests: Uint8Array[] = []
    let onByteCodesCb: ((peerId: string, payload: Uint8Array) => void) | undefined
    const transport = mockSnapTransport({
      sendByteCodes: (_peerId, payload) => {
        codeRequests.push(payload)
      },
      onByteCodes: (cb) => {
        onByteCodesCb = cb
        return () => {}
      },
    })

    const codeDone: number[] = []
    const storageDone: number[] = []
    const sync = new SnapCodeAndStorageSynchronizer({
      spine,
      stateManager: createFlatStateManager(),
      transport,
      flightTracker: new SnapPeerFlightTracker(),
      getSnapPeers: () => [
        {
          id: 'peer-a',
          caps: ['eth/71', 'snap/1'],
          snapResponsesOk: 10,
          snapTimeouts: 0,
          avgLatencyMs: 50,
          latestBlock: 100n,
        },
      ],
      peerBusy: () => false,
      verifyPool: new SnapVerifyPool({ inProcess: true }),
      targetBuckets: [2, 10],
      onCodeBucketDone: (b) => codeDone.push(b),
      onStorageBucketDone: (b) => storageDone.push(b),
    })

    const bytecode = new Uint8Array([0x60, 0x00, 0x60, 0x00, 0xf3])
    const codeHash = ethyKeccak256(bytecode)
    const acctInTarget2 = new Uint8Array(32)
    acctInTarget2[0] = 0x20
    const acctOutsideScope = new Uint8Array(32)
    acctOutsideScope[0] = 0x50

    sync.noteAccounts([
      { accountHash: acctInTarget2, codeHash, storageRoot: KECCAK256_RLP },
      {
        accountHash: acctOutsideScope,
        codeHash: new Uint8Array(32).fill(0xaa),
        storageRoot: KECCAK256_RLP,
      },
    ])
    sync.setActiveBucket(2)
    sync.markAccountsFinished(2)

    // Bucket 2 has 0 storage tasks so storage closes immediately, while code waits for GetByteCodes
    assert.deepEqual(storageDone, [2])
    assert.deepEqual(codeDone, [])

    // Starting sync MUST schedule GetByteCodes even though 15 other buckets are unfinished!
    sync.start()
    assert.equal(codeRequests.length, 1)

    // Reply with valid bytecode -> bucket 2 code plane closes immediately!
    const reqDecoded = RLP.decode(codeRequests[0]!) as unknown[]
    const reqId = reqDecoded[0] as Uint8Array
    onByteCodesCb?.('peer-a', RLP.encode([reqId, [bytecode]] as never))
    await new Promise((r) => setTimeout(r, 15))
    assert.deepEqual(codeDone, [2])

    // Bucket 10 with zero contracts closes both code and storage immediately upon markAccountsFinished
    sync.noteAccounts([
      {
        accountHash: new Uint8Array([0xa0, ...new Array(31).fill(0)]),
        codeHash: KECCAK256_NULL,
        storageRoot: KECCAK256_RLP,
      },
    ])
    sync.markAccountsFinished(10)
    assert.deepEqual(codeDone, [2, 10])
    assert.deepEqual(storageDone, [2, 10])

    sync.stop()
  })

  it('machineOrchestrator immediately bypasses snap dwell on gap-fill completion and reports accurate snapDormancyReason', () => {
    const state = createMachineState()
    const spine = createSpine('sepolia', 11155111n)
    setPhase(spine, 'HEAD_FOLLOWING')
    spine.custodyBuckets = [2, 10]
    spine.closedBucketsMask = 0
    spine.custodyBalOnboarding = true
    spine.lastVerifiedBlockNumber = 12_000_000n

    const makeObs = (nowMs: number) => ({
      ...buildMachineObservation({
        spine,
        peerSnapshots: [],
        syncMode: 'auto',
        shadowRefreshEnabled: false,
        nowMs,
        snapDiscoveryHold: false,
        ethySwarmActive: false,
        degradedStall: false,
        hasUsableEthyGNew: false,
        snapBootstrap: false,
      }),
      healthyEthPeers: 2,
    })

    // Step 1: gap-fill activates snap/1 immediately
    spine.custodySnapGapFillActive = true
    spine.custodySnapGapFillBuckets = [2, 10]
    const s1 = stepMachineOrchestrator(state, makeObs(1_000))
    assert.equal(s1.plan.planes.snap, 'active')
    assert.include(s1.plan.profile.capabilities, 'snap1')
    assert.equal(s1.snapshot.snapDormancyReason, 'bootstrap-active')

    // Step 2: 500 ms later (well below MIN_PLANE_DWELL_SNAP_MS!), gap-fill closes -> snap/1 MUST unmount immediately!
    spine.closedBucketsMask = (1 << 2) | (1 << 10)
    spine.custodySnapGapFillActive = false
    spine.custodySnapGapFillBuckets = undefined
    spine.custodyBucketSource = { 2: 'snap-gap-fill', 10: 'snap-gap-fill' }
    const s2 = stepMachineOrchestrator(s1.nextState, makeObs(1_500))
    assert.equal(s2.plan.planes.snap, 'off')
    assert.notInclude(s2.plan.profile.capabilities, 'snap1')
    assert.equal(s2.snapshot.snapDormancyReason, 'custody-gap-fill-complete')

    // --ethy-only with syncMode: 'auto' reports 'ethy-only'
    spine.ethyOnly = true
    spine.closedBucketsMask = 0
    spine.custodyBucketSource = undefined
    const ethyOnlyObs = { ...makeObs(2_000), dwell: createMachineState().dwell }
    const ethyOnlyPlan = evaluateMachinePlan(ethyOnlyObs)
    assert.equal(snapDormancyReason(ethyOnlyPlan, ethyOnlyObs), 'ethy-only')

    // /machine microscope surfaces active gap-fill buckets
    spine.machine = s1.snapshot
    spine.custodySnapGapFillActive = true
    spine.custodySnapGapFillBuckets = [2, 10]
    const widget = machineMicroscopeWidget(spine)
    assert.equal(widget.kind, 'table')
    if (widget.kind === 'table') {
      const planesRow = widget.rows.find(([field]) => field === 'Planes')
      assert.include(planesRow?.[1] ?? '', '(gap-fill b2,b10)')
    }
  })

  it('shouldEnsureSnapSync permits custody SNAP gap-fill even while handoffCatchup is true', () => {
    const root = new Uint8Array(32).fill(0xaa)
    assert.isFalse(
      shouldEnsureSnapSync({
        pivotStateRoot: root,
        diskHydrated: true,
        handoffCatchup: true,
      }),
    )
    assert.isTrue(
      shouldEnsureSnapSync({
        pivotStateRoot: root,
        diskHydrated: true,
        handoffCatchup: true,
        custodyGapFillActive: true,
      }),
    )
    assert.isFalse(
      shouldEnsureSnapSync({
        pivotStateRoot: root,
        diskHydrated: false,
        handoffCatchup: true,
        custodyGapFillActive: true,
      }),
    )
  })

  it('BalChainStreamer.advancePivotForCustodySnap steps an aged onboarding pivot forward into Geth 128-block SNAP window', () => {
    const spine = createSpine('sepolia', 11155111n)
    setPhase(spine, 'HEAD_FOLLOWING')
    spine.pivotBlockNumber = 12_283_684n
    spine.pivotStateRoot = new Uint8Array(32).fill(0x11)
    spine.lastVerifiedBlockNumber = 12_287_780n
    spine.headBlockNumber = 12_287_780n
    spine.headStateRoot = new Uint8Array(32).fill(0x22)
    spine.custodySnapGapFillActive = true

    const chain = chainConfigForNetwork('sepolia')
    const streamer = new BalChainStreamer({
      spine,
      stateManager: createFlatStateManager(),
      chain,
      hardfork: activeHardfork(chain),
      getClient: () => {
        throw new Error('no network')
      },
      sendEthMessage: () => {},
      pickEthPeer: () => undefined,
      putServableBlock: () => {},
    })

    assert.isTrue(streamer.advancePivotForCustodySnap())
    assert.equal(spine.pivotBlockNumber, 12_287_780n)
    assert.equal(spine.pivotStateRoot?.[0], 0x22)
    assert.equal(spine.pivotStepsCompleted, 1)
    // Calling again while already fresh is a no-op
    assert.isFalse(streamer.advancePivotForCustodySnap())
  })

  it('renderCockpit surfaces live SNAP gap-fill rate and non-zero custody bar once accounts flow', () => {
    const spine = createSpine('sepolia', 11155111n)
    setPhase(spine, 'HEAD_FOLLOWING')
    spine.custodyBuckets = [11, 3]
    spine.closedBucketsMask = 0
    spine.custodySnapGapFillActive = true
    spine.custodySnapGapFillBuckets = [3, 11]
    spine.totalAccountsSynced = 25_000
    spine.accountsPerSec = 12_400
    spine.appliedBalCount = 29
    spine.lastVerifiedBlockNumber = 12_287_808n
    spine.bestPeerHead = 12_287_808n
    spine.peers.set('peer-snap', {
      id: 'peer-snap',
      clientName: 'Geth/v1.17.7',
      caps: ['eth/72', 'snap/1'],
      hasHead: true,
      snapSession: true,
      avgLatencyMs: 85,
      snapRequestsSent: 5,
      snapResponsesOk: 5,
      snapTimeouts: 0,
    })

    const out = stripAnsi(renderCockpit(spine, createInitialViewState(), 160).join('\n'))
    assert.include(out, 'Syncing share · snap 12.4k/s')
    assert.include(out, '25k acc · 12.4k/s')
    assert.include(out, '  1% · 0/2')
  })
})
