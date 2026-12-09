import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { MessageChannel } from 'node:worker_threads'

import { createBlockHeader } from '@ethereumjs/block'
import { Common, Sepolia } from '@ethereumjs/common'
import { Devp2pWorkerClient, EthMessageCodes } from '@ethereumjs/devp2p'
import { RLP } from '@ethereumjs/rlp'
import { createFlatStateManager } from '@ethereumjs/statemanager'
import {
  accountToBinaryAccount,
  bytesToUnprefixedHex,
  createAccount,
  intToUnpaddedBytes,
} from '@ethereumjs/util'
import { assert, describe, it } from 'vitest'

import { createEthySandbox } from '../src/evm/sandbox.ts'
import { activeHardfork, chainConfigForNetwork } from '../src/net/chainHardfork.ts'
import { networkGenesisHash } from '../src/net/genesisStatus.ts'
import { encodeBlockHeadersReply, startPeerCoordinator } from '../src/net/peerCoordinator.ts'
import { SnapPivotStore } from '../src/persist/snapStore.ts'
import { RpcBlockWindowStore } from '../src/rpc/blockWindowStore.ts'
import { dispatchRpcMethod } from '../src/rpc/methods.ts'
import { createSnapBuckets } from '../src/spine/buckets.ts'
import { hasObservedNetworkHead, isNodeAtChainHead } from '../src/spine/chainHead.ts'
import { createSpine, deriveCapabilities, setPhase } from '../src/spine/createSpine.ts'
import {
  BalChainStreamer,
  LAPTOP_WAKE_BLOCK_GAP,
  growBalCatchUpTarget,
  seedBalCatchUp,
} from '../src/sync/balSync.ts'
import { MAX_BAL_BRIDGE_BLOCKS, SNAP_RESUME_MAX_GAP } from '../src/sync/resumePolicy.ts'
import {
  classifyHydratedDiskState,
  classifySavedDiskState,
  planNetworkHeadResume,
  planPostHydration,
  resolveLiveNetworkHead,
  shouldReenterBalCatchUp,
} from '../src/sync/startupStateMachine.ts'
import { stripAnsi } from '../src/tui/ansi.ts'
import { capabilityBarClockLabel, isRpcReady } from '../src/tui/headerClock.ts'
import { createInitialViewState } from '../src/tui/prompt.ts'
import { renderFrame } from '../src/tui/renderFrame.ts'

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ethy-startup-sm-'))
}

function seedSavedStore(opts: {
  dir: string
  pivotBlock: bigint
  baseSyncComplete: boolean
  lastVerified?: bigint
}): SnapPivotStore {
  const store = SnapPivotStore.open({
    dataDir: opts.dir,
    network: 'sepolia',
    chainId: 11155111n,
    genesisHash: networkGenesisHash('sepolia'),
    enabled: true,
  })
  const root = new Uint8Array(32)
  root[31] = 0x77
  store.activatePivot({
    blockNumber: opts.pivotBlock,
    blockHash: new Uint8Array(32).fill(0x11),
    stateRoot: root,
  })
  const hash = new Uint8Array(32)
  hash[0] = 0x01
  const binary = accountToBinaryAccount(createAccount({ nonce: 1n, balance: 10n }))
  const buckets = createSnapBuckets()
  for (const b of buckets) {
    if (opts.baseSyncComplete) {
      b.status = 'done'
      b.subRanges = []
      b.currentLastHash = new Uint8Array(b.limitHash)
    }
  }
  buckets[0]!.accountsLoaded = 1
  store.appendVerifiedRange(0, [{ accountHash: hash, binaryAccount: binary }], buckets)
  if (opts.baseSyncComplete) {
    store.persistEthyBucketsBitmask(0xffff)
    store.markBaseSyncComplete(opts.lastVerified ?? opts.pivotBlock)
    if (opts.lastVerified !== undefined) {
      store.noteVerifiedBlock(opts.lastVerified)
    }
  }
  return store
}

describe('[Ethy/Startup]: exhaustive startup & resume state machine', () => {
  it('classifySavedDiskState & classifyHydratedDiskState distinguish cold, partial-accounts, partial-contracts, and base-complete', () => {
    assert.equal(classifySavedDiskState(undefined, false), 'cold')
    assert.equal(
      classifySavedDiskState(
        { pivotBlockNumber: 100n, baseSyncComplete: true, bucketsDoneCount: 16 },
        true,
      ),
      'cold',
    )
    assert.equal(
      classifySavedDiskState(
        { pivotBlockNumber: 100n, baseSyncComplete: false, bucketsDoneCount: 7 },
        false,
      ),
      'partial-accounts',
    )
    // Critical regression: 16/16 buckets done with baseSyncComplete=false MUST NOT be base-complete!
    assert.equal(
      classifySavedDiskState(
        { pivotBlockNumber: 100n, baseSyncComplete: false, bucketsDoneCount: 16 },
        false,
      ),
      'partial-contracts',
    )
    assert.equal(
      classifySavedDiskState(
        { pivotBlockNumber: 100n, baseSyncComplete: true, bucketsDoneCount: 16 },
        false,
      ),
      'base-complete',
    )

    const allDoneBuckets = createSnapBuckets()
    for (const b of allDoneBuckets) b.status = 'done'
    assert.equal(
      classifyHydratedDiskState(
        { pivotBlockNumber: 100n, baseSyncComplete: false, bucketsDoneCount: 16 },
        allDoneBuckets,
      ),
      'partial-contracts',
    )
    assert.equal(
      classifyHydratedDiskState(
        { pivotBlockNumber: 100n, baseSyncComplete: true, bucketsDoneCount: 16 },
        allDoneBuckets,
      ),
      'base-complete',
    )
  })

  it('resolveLiveNetworkHead ignores 0n/undefined and picks highest strictly network-observed head', () => {
    assert.equal(
      resolveLiveNetworkHead({
        bestPeerHead: undefined,
        clOptimisticBlockNumber: 0n,
        pendingResumeHead: 0n,
        peerLatestBlocks: [undefined, 0n],
        ethyLatestBlocks: [undefined, 0n],
      }),
      undefined,
    )
    assert.equal(
      resolveLiveNetworkHead({
        bestPeerHead: 12_170_000n,
        clOptimisticBlockNumber: 12_174_007n,
        peerLatestBlocks: [12_173_500n],
        ethyLatestBlocks: [12_171_000n],
      }),
      12_174_007n,
    )
  })

  it('planPostHydration ALWAYS stays in P2P_WARMUP until a live network head is known', () => {
    for (const kind of [
      'cold',
      'partial-accounts',
      'partial-contracts',
      'base-complete',
    ] as const) {
      const noHead = planPostHydration({ kind, liveNetworkHead: undefined })
      assert.equal(noHead.phase, 'P2P_WARMUP')
      assert.equal(noHead.handoffCatchup, kind === 'base-complete')
      assert.equal(noHead.readyForHeadTransition, false)

      const withHead = planPostHydration({ kind, liveNetworkHead: 12_174_007n })
      assert.equal(withHead.phase, 'P2P_WARMUP')
      assert.equal(withHead.readyForHeadTransition, true)
    }
  })

  it('planNetworkHeadResume covers every disk-kind × head-gap combination', () => {
    // S0: cold
    assert.deepEqual(
      planNetworkHeadResume({
        kind: 'cold',
        localVerifiedBlock: undefined,
        pivotBlock: undefined,
        bucketsDoneCount: 0,
        liveHead: 12_174_007n,
        ethyBalTail: false,
      }),
      { action: 'anchor-fresh' },
    )

    // S8: base-complete at head (0-block gap) -> enter-head-following
    assert.deepEqual(
      planNetworkHeadResume({
        kind: 'base-complete',
        localVerifiedBlock: 12_168_598n,
        pivotBlock: 12_097_069n,
        bucketsDoneCount: 16,
        liveHead: 12_168_598n,
        ethyBalTail: false,
      }),
      { action: 'enter-head-following', targetHead: 12_168_598n },
    )

    // S9: base-complete 1-2 days behind (node1 screenshot case: 12,168,598 vs 12,174,007) -> enter-bal-catchup
    assert.deepEqual(
      planNetworkHeadResume({
        kind: 'base-complete',
        localVerifiedBlock: 12_168_598n,
        pivotBlock: 12_097_069n,
        bucketsDoneCount: 16,
        liveHead: 12_174_007n,
        ethyBalTail: false,
      }),
      {
        action: 'enter-bal-catchup',
        fromBlock: 12_168_599n,
        targetHead: 12_174_007n,
        gap: 5_409n,
      },
    )

    // S2: partial-accounts within 90 blocks -> resume-snap
    const s2 = planNetworkHeadResume({
      kind: 'partial-accounts',
      localVerifiedBlock: 12_000_000n,
      pivotBlock: 12_000_000n,
      bucketsDoneCount: 8,
      liveHead: 12_000_000n + SNAP_RESUME_MAX_GAP,
      ethyBalTail: false,
    })
    assert.equal(s2.action, 'resume-snap')

    // S3: partial-accounts 91..900 blocks -> bridge-pivot
    const s3 = planNetworkHeadResume({
      kind: 'partial-accounts',
      localVerifiedBlock: 12_000_000n,
      pivotBlock: 12_000_000n,
      bucketsDoneCount: 8,
      liveHead: 12_000_000n + SNAP_RESUME_MAX_GAP + 50n,
      ethyBalTail: false,
    })
    assert.equal(s3.action, 'bridge-pivot')

    // S4: partial-accounts > 900 blocks without ETHY tail -> reset-stale
    const s4 = planNetworkHeadResume({
      kind: 'partial-accounts',
      localVerifiedBlock: 12_000_000n,
      pivotBlock: 12_000_000n,
      bucketsDoneCount: 8,
      liveHead: 12_000_000n + MAX_BAL_BRIDGE_BLOCKS + 1n,
      ethyBalTail: false,
    })
    assert.equal(s4.action, 'reset-stale')

    // S4b: partial-accounts > 900 blocks WITH ETHY BAL tail -> bridge-pivot
    const s4b = planNetworkHeadResume({
      kind: 'partial-accounts',
      localVerifiedBlock: 12_000_000n,
      pivotBlock: 12_000_000n,
      bucketsDoneCount: 8,
      liveHead: 12_000_000n + 2_000n,
      ethyBalTail: true,
    })
    assert.equal(s4b.action, 'bridge-pivot')

    // S5: partial-contracts (16/16 buckets, baseSyncComplete=false) -> resume-snap to finish code/storage!
    const s5 = planNetworkHeadResume({
      kind: 'partial-contracts',
      localVerifiedBlock: 12_000_000n,
      pivotBlock: 12_000_000n,
      bucketsDoneCount: 16,
      liveHead: 12_000_020n,
      ethyBalTail: false,
    })
    assert.equal(s5.action, 'resume-snap')
    if (s5.action === 'resume-snap') {
      assert.isTrue(s5.drainContracts)
    }

    // S7: partial-contracts expired (> 900 blocks, no ETHY tail) -> reset-stale
    const s7 = planNetworkHeadResume({
      kind: 'partial-contracts',
      localVerifiedBlock: 12_000_000n,
      pivotBlock: 12_000_000n,
      bucketsDoneCount: 16,
      liveHead: 12_000_000n + MAX_BAL_BRIDGE_BLOCKS + 100n,
      ethyBalTail: false,
    })
    assert.equal(s7.action, 'reset-stale')

    // Custody fast-onboarding resume: partial-accounts MUST NEVER enter SNAP_SYNCING
    const custodyCatchup = planNetworkHeadResume({
      kind: 'partial-accounts',
      localVerifiedBlock: 12_264_608n,
      pivotBlock: 12_264_505n,
      bucketsDoneCount: 0,
      liveHead: 12_264_618n,
      ethyBalTail: false,
      custodyFastOnboard: true,
    })
    assert.deepEqual(custodyCatchup, {
      action: 'enter-bal-catchup',
      fromBlock: 12_264_609n,
      targetHead: 12_264_618n,
      gap: 10n,
    })

    const custodyAtHead = planNetworkHeadResume({
      kind: 'partial-accounts',
      localVerifiedBlock: 12_264_608n,
      pivotBlock: 12_264_505n,
      bucketsDoneCount: 0,
      liveHead: 12_264_608n,
      ethyBalTail: false,
      custodyFastOnboard: true,
    })
    assert.deepEqual(custodyAtHead, {
      action: 'enter-head-following',
      targetHead: 12_264_608n,
    })

    const custodyStale = planNetworkHeadResume({
      kind: 'partial-accounts',
      localVerifiedBlock: 12_200_000n,
      pivotBlock: 12_200_000n,
      bucketsDoneCount: 0,
      liveHead: 12_264_618n,
      ethyBalTail: false,
      custodyFastOnboard: true,
    })
    assert.equal(custodyStale.action, 'reset-stale')
  })

  it('shouldReenterBalCatchUp detects laptop wake and lagging first peer', () => {
    assert.isFalse(
      shouldReenterBalCatchUp({
        phase: 'HEAD_FOLLOWING',
        localVerifiedBlock: 1000n,
        liveHead: 1000n + LAPTOP_WAKE_BLOCK_GAP,
        wakeGapBlocks: LAPTOP_WAKE_BLOCK_GAP,
      }),
    )
    assert.isTrue(
      shouldReenterBalCatchUp({
        phase: 'HEAD_FOLLOWING',
        localVerifiedBlock: 1000n,
        liveHead: 1000n + LAPTOP_WAKE_BLOCK_GAP + 1n,
        wakeGapBlocks: LAPTOP_WAKE_BLOCK_GAP,
      }),
    )
    assert.isFalse(
      shouldReenterBalCatchUp({
        phase: 'P2P_WARMUP',
        localVerifiedBlock: 1000n,
        liveHead: 5000n,
        wakeGapBlocks: LAPTOP_WAKE_BLOCK_GAP,
      }),
    )
  })

  it('isNodeAtChainHead, isRpcReady, and eth_syncing refuse to claim synced without an observed network head', async () => {
    const spine = createSpine('sepolia', 11155111n)
    spine.diskResumeKind = 'base-complete'
    spine.diskHydrated = true
    spine.pivotBlockNumber = 12_097_069n
    spine.lastVerifiedBlockNumber = 12_168_598n
    spine.headBlockNumber = 12_168_598n
    spine.totalAccountsSynced = 161_610_793
    spine.codesSynced = 713_700
    spine.rpc = {
      enabled: true,
      listening: true,
      host: '127.0.0.1',
      port: 8545,
      url: 'http://127.0.0.1:8545',
      totalRequests: 0,
      totalErrors: 0,
      methodStats: {},
      recentCalls: [],
    }
    setPhase(spine, 'P2P_WARMUP')

    assert.isFalse(hasObservedNetworkHead(spine))
    assert.isFalse(isNodeAtChainHead(spine))
    assert.isFalse(isRpcReady(spine))
    assert.equal(spine.capabilities.state.status, 'partial')

    // Even if phase were forced to HEAD_FOLLOWING with no network head, isNodeAtChainHead MUST stay false
    setPhase(spine, 'HEAD_FOLLOWING')
    assert.isFalse(isNodeAtChainHead(spine))

    const chain = chainConfigForNetwork('sepolia')
    const hardfork = activeHardfork(chain)
    const sm = createFlatStateManager()
    const blockWindow = new RpcBlockWindowStore(chain, hardfork)
    const sandbox = createEthySandbox({
      spine,
      stateManager: sm,
      chain,
      hardfork,
      blockWindow,
    })
    const syncRes = await dispatchRpcMethod(
      {
        spine,
        stateManager: sm,
        chain,
        hardfork,
        demo: false,
        blockWindow,
        sandbox,
      },
      'eth_syncing',
      [],
    )
    assert.notEqual(syncRes.result, false)

    // Header bar must dim Block and JSON-RPC until network head is observed
    setPhase(spine, 'P2P_WARMUP')
    const header = capabilityBarClockLabel(spine)
    assert.include(header, '\x1b[2mBlock 12,168,598')
    assert.include(header, '\x1b[2mJSON-RPC')

    // seedBalCatchUp(spine, 0n) must be a no-op
    seedBalCatchUp(spine, 0n)
    assert.equal(spine.phase, 'P2P_WARMUP')

    // Once real network head arrives (+5,409 blocks), BAL_CATCHUP starts and grows monotonically
    spine.bestPeerHead = 12_174_007n
    seedBalCatchUp(spine, 12_174_007n)
    assert.equal(spine.phase, 'BAL_CATCHUP')
    assert.isFalse(isRpcReady(spine))
    assert.include(capabilityBarClockLabel(spine), '\x1b[2mJSON-RPC')
    assert.equal(spine.balCatchUp?.fromBlock, 12_168_599n)
    assert.equal(spine.balCatchUp?.total, 5_409)
    growBalCatchUpTarget(spine, 12_174_020n)
    assert.equal(spine.balCatchUp?.total, 5_422)
  })

  it('BalChainStreamer.restoreBuffered does not poison spine.bestPeerHead with disk blocks', () => {
    const spine = createSpine('sepolia', 11155111n)
    spine.pivotBlockNumber = 12_000_000n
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
    streamer.restoreBuffered([
      {
        blockNumber: 12_000_001n,
        blockHash: new Uint8Array(32),
        stateRoot: new Uint8Array(32),
        headerRlp: new Uint8Array([0x80]),
      },
    ])
    assert.isUndefined(spine.bestPeerHead)
    assert.equal(spine.bufferedBalCount, 1)
  })

  it('TUI cockpit renders honest non-live state across all P2P_WARMUP startup modes', () => {
    const view = createInitialViewState()

    // 1. Hydrating disk state
    const hydrating = createSpine('sepolia', 11155111n)
    hydrating.diskResumeKind = 'base-complete'
    hydrating.diskResumeBlock = 12_168_598n
    hydrating.diskHydrated = false
    setPhase(hydrating, 'P2P_WARMUP')
    const hydratingText = stripAnsi(renderFrame(hydrating, view, 160, 30).join('\n'))
    assert.include(hydratingText, 'Loading Disk State')
    assert.include(hydratingText, '#12,168,598')
    assert.notInclude(hydratingText, 'Head Following')
    assert.notInclude(hydratingText, '100% (synced)')

    // 2. Hydrated base-complete with 0 peers (exact node1 screenshot scenario)
    const resuming = createSpine('sepolia', 11155111n)
    resuming.diskResumeKind = 'base-complete'
    resuming.diskHydrated = true
    resuming.lastVerifiedBlockNumber = 12_168_598n
    resuming.headBlockNumber = 12_168_598n
    resuming.totalAccountsSynced = 161_610_793
    resuming.codesSynced = 713_700
    setPhase(resuming, 'P2P_WARMUP')
    const resumingText = stripAnsi(renderFrame(resuming, view, 160, 30).join('\n'))
    assert.include(resumingText, 'Connecting · Resuming')
    assert.include(resumingText, 'Local #12,168,598 · awaiting head…')
    assert.include(resumingText, 'Awaiting network head…')
    assert.include(resumingText, '161.6M acc · 713.7k code · saved')
    assert.notInclude(resumingText, 'Head Following')
    assert.notInclude(resumingText, '100% (synced)')
    assert.notInclude(resumingText, '● State')

    // 3. Hydrated partial snap awaiting peer head
    const partial = createSpine('sepolia', 11155111n)
    partial.diskResumeKind = 'partial-accounts'
    partial.diskHydrated = true
    partial.pivotBlockNumber = 12_097_069n
    partial.totalAccountsSynced = 50_000_000
    partial.snapBuckets[0]!.status = 'done'
    setPhase(partial, 'P2P_WARMUP')
    const partialText = stripAnsi(renderFrame(partial, view, 160, 30).join('\n'))
    assert.include(partialText, 'Connecting · Snap Resume')
    assert.include(partialText, 'Saved #12,097,069 · awaiting head…')
    assert.include(partialText, '(paused)')
    assert.notInclude(partialText, 'Head Following')

    // 4. Cold fresh start
    const cold = createSpine('sepolia', 11155111n)
    cold.diskResumeKind = 'cold'
    cold.diskHydrated = true
    setPhase(cold, 'P2P_WARMUP')
    deriveCapabilities(cold)
    const coldText = stripAnsi(renderFrame(cold, view, 160, 30).join('\n'))
    assert.include(coldText, 'Connecting P2P')
    assert.include(coldText, 'Awaiting peer head…')
    assert.include(coldText, 'Warming peer book')
  })

  it('startPeerCoordinator keeps stale base-complete disk state in P2P_WARMUP until a live network head arrives, then enters BAL_CATCHUP or HEAD_FOLLOWING honestly', async () => {
    // Case A: Saved at #12,168,598, live head is #12,174,007 (+5,409 blocks behind!)
    const dirA = tempDir()
    const storeA = seedSavedStore({
      dir: dirA,
      pivotBlock: 12_097_069n,
      baseSyncComplete: true,
      lastVerified: 12_168_598n,
    })
    const spineA = createSpine('sepolia', 11155111n)
    const handleA = await startPeerCoordinator({
      spine: spineA,
      stateManager: createFlatStateManager(),
      network: 'sepolia',
      inProcess: true,
      shouldFindNeighbours: false,
      snapStore: storeA,
      dataDir: dirA,
    })
    try {
      const deadline = Date.now() + 3_000
      while (spineA.diskHydrated !== true && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 10))
      }
      assert.isTrue(spineA.diskHydrated)
      assert.equal(spineA.diskResumeKind, 'base-complete')
      // MUST NOT claim HEAD_FOLLOWING with 0 peers and no network head!
      assert.equal(spineA.phase, 'P2P_WARMUP')
      assert.isUndefined(spineA.bestPeerHead)
      assert.isFalse(isNodeAtChainHead(spineA))
      assert.equal(spineA.capabilities.state.status, 'partial')

      // Live network head arrives 5,409 blocks ahead -> transitions cleanly into BAL_CATCHUP!
      handleA.noteChainHead(12_174_007n)
      assert.equal(spineA.phase, 'BAL_CATCHUP')
      assert.equal(spineA.bestPeerHead, 12_174_007n)
      assert.equal(spineA.balCatchUp?.fromBlock, 12_168_599n)
      assert.equal(spineA.balCatchUp?.total, 5_409)
      assert.isFalse(isNodeAtChainHead(spineA))
    } finally {
      handleA.stop()
    }

    // Case B: Saved at #12,168,598, live head is ALSO #12,168,598 (0 blocks behind) -> enters HEAD_FOLLOWING!
    const dirB = tempDir()
    const storeB = seedSavedStore({
      dir: dirB,
      pivotBlock: 12_097_069n,
      baseSyncComplete: true,
      lastVerified: 12_168_598n,
    })
    const spineB = createSpine('sepolia', 11155111n)
    const handleB = await startPeerCoordinator({
      spine: spineB,
      stateManager: createFlatStateManager(),
      network: 'sepolia',
      inProcess: true,
      shouldFindNeighbours: false,
      snapStore: storeB,
      dataDir: dirB,
    })
    try {
      const deadline = Date.now() + 3_000
      while (spineB.diskHydrated !== true && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 10))
      }
      assert.equal(spineB.phase, 'P2P_WARMUP')
      handleB.noteChainHead(12_168_598n)
      assert.equal(spineB.phase, 'HEAD_FOLLOWING')
      assert.isTrue(isNodeAtChainHead(spineB))
      assert.equal(spineB.capabilities.state.status, 'ready')
    } finally {
      handleB.stop()
    }
  })

  it('startPeerCoordinator resumes a custody node with incomplete buckets via BAL_CATCHUP / HEAD_FOLLOWING instead of deadlocking in SNAP_SYNCING', async () => {
    const dir = tempDir()
    const store = seedSavedStore({
      dir,
      pivotBlock: 12_264_505n,
      baseSyncComplete: false,
    })
    store.noteVerifiedBlock(12_264_608n)

    const spine = createSpine('sepolia', 11155111n)
    const handle = await startPeerCoordinator({
      spine,
      stateManager: createFlatStateManager(),
      network: 'sepolia',
      inProcess: true,
      shouldFindNeighbours: false,
      snapStore: store,
      dataDir: dir,
      custodyCount: 2,
    })
    try {
      const deadline = Date.now() + 3_000
      while (spine.diskHydrated !== true && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 10))
      }
      assert.isTrue(spine.diskHydrated)
      assert.equal(spine.phase, 'P2P_WARMUP')

      // Live head arrives +10 blocks ahead -> MUST enter BAL_CATCHUP (never legacy SNAP_SYNCING!)
      handle.noteChainHead(12_264_618n)
      assert.equal(spine.phase, 'BAL_CATCHUP')
      assert.equal(spine.balCatchUp?.fromBlock, 12_264_609n)
      assert.equal(spine.balCatchUp?.total, 10)
    } finally {
      handle.stop()
    }
  })

  it('custody onboarding recovers immediately when the first pivot peer disconnects or returns empty BLOCK_HEADERS', async () => {
    const dir = tempDir()
    const store = SnapPivotStore.open({
      dataDir: dir,
      network: 'sepolia',
      chainId: 11155111n,
      genesisHash: networkGenesisHash('sepolia'),
      enabled: true,
    })
    const { port1, port2 } = new MessageChannel()
    const client = new Devp2pWorkerClient(port1)
    const sentHeaderReqs: Array<{ peerId: string; payload: Uint8Array }> = []
    port2.on(
      'message',
      (cmd: { type?: string; code?: number; peerId?: Uint8Array; payload?: Uint8Array }) => {
        if (
          cmd.type === 'sendEthMessage' &&
          cmd.code === EthMessageCodes.GET_BLOCK_HEADERS &&
          cmd.peerId !== undefined &&
          cmd.payload !== undefined
        ) {
          sentHeaderReqs.push({
            peerId: bytesToUnprefixedHex(cmd.peerId).toLowerCase(),
            payload: cmd.payload,
          })
        }
      },
    )

    const peerA = 'aa'.repeat(64)
    const peerB = 'bb'.repeat(64)
    const peerC = 'cc'.repeat(64)
    const headBlock = 12_294_708n
    const expectedAnchor = headBlock - 4096n
    const fakeBestHash = '0x' + '11'.repeat(32)
    const sendTelemetry = (peers: Array<{ id: string; clientId: string }>) => {
      port2.postMessage({
        type: 'telemetry',
        snapshot: {
          timestamp: Date.now(),
          peerCount: peers.length,
          peers: peers.map((p) => ({
            id: p.id,
            clientId: p.clientId,
            caps: ['eth/71'],
            bestHash: fakeBestHash,
            latestBlock: headBlock.toString(),
          })),
          diagnostics: [],
        },
      })
    }
    const waitFor = async (cond: () => boolean, label: string) => {
      const deadline = Date.now() + 2_000
      while (!cond() && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 10))
      }
      assert.isTrue(cond(), `timed out waiting for ${label}`)
    }

    const spine = createSpine('sepolia', 11155111n)
    const handle = await startPeerCoordinator({
      spine,
      stateManager: createFlatStateManager(),
      network: 'sepolia',
      client,
      snapStore: store,
      dataDir: dir,
      custodyCount: 2,
    })
    try {
      // 1. Peer A connects -> coordinator requests custody BAL anchor (#head - 4096).
      sendTelemetry([{ id: peerA, clientId: 'reth/v2.7.0' }])
      await waitFor(() => sentHeaderReqs.length === 1, 'initial pivot request to peerA')
      assert.equal(sentHeaderReqs[0].peerId, peerA)

      // 2. Peer A drops immediately (simulating TOO_MANY_PEERS ~150ms after ETH STATUS ok).
      sendTelemetry([])
      await new Promise((r) => setTimeout(r, 30))

      // 3. Peer B connects -> MUST immediately request custody BAL anchor (no permanent deadlock!).
      sendTelemetry([{ id: peerB, clientId: 'Nethermind/v2.2.2' }])
      await waitFor(() => sentHeaderReqs.length === 2, 'retry pivot request to peerB')
      assert.equal(sentHeaderReqs[1].peerId, peerB)

      // 4. Peer B replies with empty BLOCK_HEADERS -> coordinator blocks Peer B and retries Peer C.
      port2.postMessage({
        type: 'protocol',
        protocol: 'eth',
        peerId: peerB,
        code: EthMessageCodes.BLOCK_HEADERS,
        payload: RLP.encode([intToUnpaddedBytes(1), []]),
      })
      await new Promise((r) => setTimeout(r, 30))
      sendTelemetry([
        { id: peerB, clientId: 'Nethermind/v2.2.2' },
        { id: peerC, clientId: 'Geth/v1.15.0' },
      ])
      await waitFor(() => sentHeaderReqs.length === 3, 'retry pivot request to peerC')
      assert.equal(sentHeaderReqs[2].peerId, peerC)

      // 5. Peer C returns a valid Sepolia header at expectedAnchor -> pivot anchors!
      const common = new Common({ chain: Sepolia, hardfork: 'paris' })
      const header = createBlockHeader(
        {
          number: expectedAnchor,
          parentHash: new Uint8Array(32),
          stateRoot: Uint8Array.from({ length: 32 }, (_, i) => (i + 7) & 0xff),
          gasLimit: 30_000_000n,
          timestamp: 1_650_000_000n,
          difficulty: 0n,
        },
        { common, skipConsensusFormatValidation: true },
      )
      port2.postMessage({
        type: 'protocol',
        protocol: 'eth',
        peerId: peerC,
        code: EthMessageCodes.BLOCK_HEADERS,
        payload: encodeBlockHeadersReply(71, header.serialize()),
      })
      await waitFor(() => spine.pivotBlockNumber === expectedAnchor, 'custody anchor commit')
      assert.equal(spine.pivotBlockNumber, expectedAnchor)

      // Network-scoped tries/ placement: under <dataDir>/networks/sepolia/tries, never <dataDir>/tries.
      assert.isFalse(fs.existsSync(path.join(dir, 'tries')))
      assert.isTrue(fs.existsSync(path.join(dir, 'networks', 'sepolia', 'tries')))

      // --fresh (`discardPivots`) wipes networks/<net>/tries alongside pivots/ and active.json.
      store.discardPivots()
      assert.isFalse(fs.existsSync(path.join(dir, 'networks', 'sepolia', 'tries')))
    } finally {
      handle.stop()
      port1.close()
      port2.close()
    }
  })
})
