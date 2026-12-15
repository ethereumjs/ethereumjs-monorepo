import { assert, describe, it } from 'vitest'

import { createSpine, deriveCapabilities, setPhase } from '../src/spine/createSpine.ts'
import { ethyOverviewWidget } from '../src/tools/diagnose.ts'
import { machineMicroscopeWidget } from '../src/tools/machineTools.ts'
import { BOLD, FG, stripAnsi } from '../src/tui/ansi.ts'
import { renderCockpit } from '../src/tui/cockpit.ts'
import { renderDomainHelpUIComponent } from '../src/tui/components/DomainHelpUIComponent.ts'
import { createInitialViewState } from '../src/tui/prompt.ts'
import { renderFrame } from '../src/tui/renderFrame.ts'

describe('[Ethy/WP-16g]: Custody cockpit and /ethy + /machine microscopes', () => {
  it('renders custody progress bar, honest P2P citizenship dot, swarm map, and colored Full peer badge', () => {
    const spine = createSpine('sepolia', 11155111n)
    spine.custodyBuckets = [0x2, 0xa]
    spine.closedBucketsMask = 1 << 0xa
    spine.ethyBucketsBitmask = 1 << 0xa
    spine.custodyBucketSyncPct = { 0x2: 62 }
    spine.lastVerifiedBlockNumber = 8_000_000n
    spine.bestPeerHead = 8_000_000n
    spine.custodyResolve = { local: 94, tombstone: 0, ethyProof: 4, ethyChunk: 2, snap: 0 }
    spine.peers.set('peer-eth-1', {
      id: 'peer-eth-1',
      clientName: 'Nethermind/v2.1',
      caps: ['eth/71', 'ethy/0'],
      hasHead: true,
      ethySession: true,
      avgLatencyMs: 64,
      snapRequestsSent: 0,
      snapResponsesOk: 0,
      snapTimeouts: 0,
    })
    spine.peers.set('peer-eth-2', {
      id: 'peer-eth-2',
      clientName: 'Geth/v1.17',
      caps: ['eth/71'],
      hasHead: true,
      avgLatencyMs: 80,
      snapRequestsSent: 0,
      snapResponsesOk: 0,
      snapTimeouts: 0,
    })
    spine.serving = {
      blocksStored: 64,
      headersServed: 0,
      bodiesServed: 0,
      receiptsServed: 0,
      accessListsServed: 0,
      totalRequestsServed: 12,
      totalBytesServed: 4096,
      ethyChunksServed: 14,
      ethyBalBlocksServed: 1200,
      ethyBytesServed: 4096,
      ethyStorageServed: 0,
      ethyCodesServed: 88,
      ethyWitnessesServed: 42,
    }
    setPhase(spine, 'HEAD_FOLLOWING')
    spine.machine = {
      mode: 'custody-sync',
      modeReason: 'background custody sync',
      nextEventSummary: 'Live',
      planes: { eth: 'active', ethy: 'active', snap: 'off', discovery: 'active', cl: 'active' },
      servingEthy: 'serving',
      ethyDiscoveryTag: true,
      transitions: [],
      vipTarget: 8,
      discoveryMode: 'active',
      desiredEthyBucketsMask: 0x00ff,
      uncoveredBucketsMask: 0x0001,
      hopBuckets: 15,
      snapDormancyReason: 'default-off',
      subtreeApplyMs: 3,
    }
    deriveCapabilities(spine)

    // Still syncing 1/2 custody buckets -> P2P stays partial (◐), not solid ready (●)
    assert.equal(spine.capabilities.p2p.status, 'partial')

    const view = createInitialViewState()
    const syncFrame = stripAnsi(renderFrame(spine, view, 180, 36).join('\n'))
    assert.include(syncFrame, '★ Live · Custody 1/2 (#2 62%)')
    assert.include(syncFrame, '15/16 1-hop · 94% local · 0 snap')
    assert.include(syncFrame, '◐ P2P')
    assert.include(syncFrame, 'Syncing share · ethy/0')
    assert.include(syncFrame, '81% · 1/2 (#2)')
    assert.include(syncFrame, 'BALs 1,200 · ETHY 42 prf / 14 ch / 88 code')
    assert.notInclude(syncFrame, 'Planes')
    const servedLine = syncFrame.split('\n').find((l) => l.includes('Served')) ?? ''
    assert.notInclude(servedLine, '  ·')
    assert.notInclude(servedLine, '  (')

    // Transient pre-STATUS snap peer (HELLO only, no head/responses yet) must NOT flash Role green
    spine.custodySnapGapFillActive = true
    spine.peers.set('peer-snap-transient', {
      id: 'peer-snap-transient',
      clientName: 'Nethermind/v1.36.0',
      caps: ['eth/71', 'snap/1'],
      snapSession: true,
      hasHead: false,
      avgLatencyMs: 0,
      snapRequestsSent: 0,
      snapResponsesOk: 0,
      snapTimeouts: 0,
    })
    const transientGapFrame = stripAnsi(renderFrame(spine, view, 180, 36).join('\n'))
    assert.include(transientGapFrame, 'Waiting · 0 snap peers')
    assert.notInclude(transientGapFrame, 'Syncing share · snap→ethy')
    spine.peers.delete('peer-snap-transient')

    // Verified SNAP peer (hasHead=true) shows snap→ethy role
    spine.peers.get('peer-eth-2')!.snapSession = true
    const gapFrame = stripAnsi(renderFrame(spine, view, 180, 36).join('\n'))
    assert.include(gapFrame, 'Syncing share · snap→ethy')
    spine.custodySnapGapFillActive = false

    // Flip to custody-live-calm: graduates to Full peer (●) with 16-bucket swarm map
    spine.closedBucketsMask = (1 << 0x2) | (1 << 0xa)
    spine.ethyBucketsBitmask = spine.closedBucketsMask
    spine.machine.mode = 'custody-live-calm'
    spine.machine.hopBuckets = 16
    spine.machine.uncoveredBucketsMask = 0x0000
    deriveCapabilities(spine)
    assert.equal(spine.capabilities.p2p.status, 'ready')

    const flatRaw = renderFrame(spine, view, 180, 36).join('\n')
    assert.include(flatRaw, `${FG.green}${BOLD}★ Full peer`)
    // Strict domain color ownership: P2P rows use only P2P green + neutrals
    const rawCockpit = renderCockpit(spine, view, 180).join('\n')
    for (const label of ['Role', 'Custody', 'Peers', 'Served']) {
      const idx = rawCockpit.indexOf(label)
      assert.isAbove(idx, -1)
      const segmentEnd = rawCockpit.indexOf('│', idx)
      const segment = segmentEnd > idx ? rawCockpit.slice(idx, segmentEnd) : rawCockpit.slice(idx)
      assert.notInclude(segment, FG.yellow, `P2P row "${label}" must not use State yellow`)
      assert.notInclude(segment, FG.magenta, `P2P row "${label}" must not use Economy magenta`)
      assert.notInclude(segment, FG.cyan, `P2P row "${label}" must not use AI cyan`)
    }
    // Strict domain color ownership: State box uses State yellow for ★ Live, never P2P green / Economy magenta / AI cyan
    for (const label of ['Stage', 'Head', 'Refresh', 'Stored']) {
      const idx = rawCockpit.indexOf(label)
      if (idx === -1) continue
      const segmentEnd = rawCockpit.indexOf('│', idx)
      const segment = segmentEnd > idx ? rawCockpit.slice(idx, segmentEnd) : rawCockpit.slice(idx)
      assert.notInclude(segment, FG.green, `State row "${label}" must not use P2P green`)
      assert.notInclude(segment, FG.magenta, `State row "${label}" must not use Economy magenta`)
      assert.notInclude(segment, FG.cyan, `State row "${label}" must not use AI cyan`)
    }
    assert.include(rawCockpit, `${FG.yellow}${BOLD}★ Live`)
    // Strict domain color ownership in /help: each section uses its own CAPABILITY_FG
    const helpRaw = renderDomainHelpUIComponent(
      {
        kind: 'domain_help',
        domain: 'state',
        unified: true,
        sections: [
          {
            title: 'Economy',
            domain: 'economy',
            column: 'left',
            rows: [{ command: '/economy', detail: 'Economy summary' }],
          },
          {
            title: 'State',
            domain: 'state',
            column: 'left',
            rows: [{ command: '/state', detail: 'State summary' }],
          },
          {
            title: 'P2P',
            domain: 'p2p',
            column: 'right',
            rows: [{ command: '/peers', detail: 'Peer list' }],
          },
        ],
        aiExamples: ['Why is gas up?'],
      },
      100,
      24,
    ).join('\n')
    assert.include(helpRaw, `${FG.magenta}/economy`)
    assert.include(helpRaw, `${FG.yellow}/state`)
    assert.include(helpRaw, `${FG.green}/peers`)
    assert.include(helpRaw, `${FG.cyan}›`)
    const flatFrame = stripAnsi(flatRaw)
    assert.include(flatFrame, '● P2P')
    assert.include(flatFrame, '★ Full peer · serving #2,#a')
    assert.include(flatFrame, '▒▒█▒▒▒▒▒▒▒█▒▒▒▒▒ 16/16 · Flat')
    assert.include(flatFrame, '★ Live · Custody 2/16 (#2,#a · Flat)')

    spine.custodyTrieBuild = { bucket: 0xa, pct: 42 }
    const buildingFrame = stripAnsi(renderFrame(spine, view, 180, 36).join('\n'))
    assert.include(buildingFrame, '▒▒█▒▒▒▒▒▒▒█▒▒▒▒▒ 16/16 · Trie #a 42%')
    assert.include(buildingFrame, '★ Live · Custody 2/16 (#2,#a · Trie #a 42%)')
    spine.custodyTrieBuild = undefined

    spine.ethyTrieBucketsBitmask = spine.closedBucketsMask
    const trieFrame = stripAnsi(renderFrame(spine, view, 180, 36).join('\n'))
    assert.include(trieFrame, '▒▒█▒▒▒▒▒▒▒█▒▒▒▒▒ 16/16 · Trie ✓')
    assert.include(trieFrame, '★ Live · Custody 2/16 (#2,#a · Trie ✓)')

    // Paused serving drops P2P back to partial (◐) honestly
    spine.machine.servingEthy = 'paused-bal-gap'
    deriveCapabilities(spine)
    assert.equal(spine.capabilities.p2p.status, 'partial')
    const pausedFrame = stripAnsi(renderFrame(spine, view, 180, 36).join('\n'))
    assert.include(pausedFrame, '◐ P2P')
    assert.include(pausedFrame, 'Paused · BAL gap')
    assert.include(pausedFrame, '16/16 · stale')
    spine.machine.servingEthy = 'serving'

    // Full 16/16 (Private)
    spine.custodyBuckets = Array.from({ length: 16 }, (_, i) => i)
    spine.closedBucketsMask = 0xffff
    spine.ethyBucketsBitmask = 0xffff
    spine.ethyTrieBucketsBitmask = 0xffff
    deriveCapabilities(spine)
    const fullFrame = stripAnsi(renderFrame(spine, view, 180, 36).join('\n'))
    assert.include(fullFrame, '★ Full peer · full 16/16')
    assert.include(fullFrame, '████████████████ 16/16 · Trie ✓')
    assert.include(fullFrame, '★ Live · Full 16/16 (Private)')

    // Rolling BALs during custody-bal-warmup keeps P2P partial (◐) with rolling BALs label
    setPhase(spine, 'BAL_CATCHUP')
    spine.machine.mode = 'custody-bal-warmup'
    spine.balCatchUp = { fromBlock: 7_996_000n, applied: 3200, total: 4100 }
    deriveCapabilities(spine)
    assert.equal(spine.capabilities.p2p.status, 'partial')
    const warmupFrame = stripAnsi(renderFrame(spine, view, 180, 36).join('\n'))
    assert.include(warmupFrame, 'Rolling BALs 3,200/4,100')
    assert.include(warmupFrame, 'Onboarding · rolling BALs')

    // Before head is anchored (P2P_WARMUP with verified peer), Role shows Onboarding · awaiting head
    setPhase(spine, 'P2P_WARMUP')
    deriveCapabilities(spine)
    const awaitingHeadFrame = stripAnsi(renderFrame(spine, view, 180, 36).join('\n'))
    assert.include(awaitingHeadFrame, 'Onboarding · awaiting head')

    // Transient unverified TCP-only peer (before ETH STATUS / TOO_MANY_PEERS) does NOT flicker to Onboarding
    spine.peers.clear()
    spine.peers.set('peer-unverified', {
      id: 'peer-unverified',
      clientName: 'Nethermind/v2.2',
      caps: ['eth/72'],
      hasHead: false,
      avgLatencyMs: 0,
      snapRequestsSent: 0,
      snapResponsesOk: 0,
      snapTimeouts: 0,
    })
    deriveCapabilities(spine)
    assert.equal(spine.capabilities.p2p.status, 'locked')
    const unverifiedFrame = stripAnsi(renderFrame(spine, view, 180, 36).join('\n'))
    assert.include(unverifiedFrame, 'Connecting · awaiting peers')
    assert.notInclude(unverifiedFrame, 'Onboarding')
  })

  it('/ethy renders 16-bucket custody matrix, preface, and debug page', () => {
    const spine = createSpine('sepolia', 11155111n)
    spine.custodyBuckets = [0, 8]
    spine.closedBucketsMask = 1 << 0
    spine.ethyBucketsBitmask = 1 << 0
    spine.ethyCodeBucketsBitmask = 1 << 0
    spine.ethyStorageBucketsBitmask = 1 << 0
    spine.ethyTrieBucketsBitmask = 1 << 0
    spine.custodyBucketSyncPct = { 8: 62 }
    spine.custodyLastAssembly = { anchorBlock: '8000032', assembled: true, viaBootstrap: false }
    spine.custodyAssemblyLog = ['#8000032 assembled (16/16 h_b)']
    spine.custodyResolve = { local: 10, tombstone: 2, ethyProof: 3, ethyChunk: 1, snap: 0 }
    spine.peers.set('peer-trie', {
      id: 'peer-trie',
      clientName: 'ethy',
      caps: ['eth71', 'ethy0'],
      ethySession: true,
      ethyStatus: {
        basePivotBlock: '8000000',
        basePivotStateRoot: '0x00',
        bucketsBitmask: '256', // bucket 8
        balEarliestBlock: '7999000',
        balLatestBlock: '8000032',
        latestBlockHash: '0x00',
        storageBucketsBitmask: '256',
        codeBucketsBitmask: '256',
        trieBucketsBitmask: '256',
      },
      snapRequestsSent: 0,
      snapResponsesOk: 0,
      snapTimeouts: 0,
      avgLatencyMs: 20,
    })
    spine.peers.set('peer-flat', {
      id: 'peer-flat',
      clientName: 'ethy',
      caps: ['eth71', 'ethy0'],
      ethySession: true,
      ethyStatus: {
        basePivotBlock: '8000000',
        basePivotStateRoot: '0x00',
        bucketsBitmask: '256', // bucket 8
        balEarliestBlock: '7999000',
        balLatestBlock: '8000032',
        latestBlockHash: '0x00',
        trieBucketsBitmask: '0',
      },
      snapRequestsSent: 0,
      snapResponsesOk: 0,
      snapTimeouts: 0,
      avgLatencyMs: 25,
    })

    const widget = ethyOverviewWidget(spine)
    assert.equal(widget.kind, 'table')
    if (widget.kind !== 'table') return
    assert.equal(widget.title, 'ETHY/0 custody matrix')
    assert.equal(widget.rows.length, 16)
    assert.deepEqual(widget.rows[0], [
      '0x0',
      'Closed + Trie ✓',
      'Acc · Code · Stor',
      '0 peers',
      '🔒 Private',
    ])
    assert.deepEqual(widget.rows[8], [
      '0x8',
      'Syncing 62%',
      '— · — · —',
      '1 trie · 1 flat',
      '1-hop',
    ])
    assert.deepEqual(widget.rows[1], ['0x1', 'Open', '— · — · —', '0 peers', 'Uncovered'])
    assert.ok(
      widget.preface?.some(
        (p) => p.key === 'RootNode assembly' && p.value.includes('16/16 assembled'),
      ),
    )
    assert.ok(
      widget.preface?.some((p) => p.key === 'Resolve breakdown' && p.value.includes('tomb 2')),
    )
    assert.ok(widget.secondaryTable !== undefined)
    assert.ok(widget.debugPage?.some((s) => s.title === 'Connected ETHY/0 peers'))
    assert.ok(widget.debugPage?.some((s) => s.title === 'Root assembly log (recent)'))
  })

  it('/machine surfaces coverage masks, snap dormancy, subtree apply latency, and cl plane', () => {
    const spine = createSpine('sepolia', 11155111n)
    spine.machine = {
      mode: 'custody-live-calm',
      modeReason: 'custody live steady',
      nextEventSummary: 'Live',
      planes: { eth: 'active', ethy: 'active', snap: 'off', discovery: 'standby', cl: 'active' },
      servingEthy: 'serving',
      ethyDiscoveryTag: true,
      transitions: [],
      vipTarget: 6,
      discoveryMode: 'quiet',
      desiredEthyBucketsMask: 0x0004,
      uncoveredBucketsMask: 0x0000,
      hopBuckets: 16,
      snapDormancyReason: 'default-off',
      subtreeApplyMs: 4,
    }
    const widget = machineMicroscopeWidget(spine)
    assert.equal(widget.kind, 'table')
    if (widget.kind !== 'table') return
    const map = new Map(widget.rows.map((r) => [r[0], r[1]]))
    assert.include(map.get('Planes') ?? '', 'cl ●')
    assert.equal(map.get('Coverage'), 'desired 0x4 · uncovered 0x0 · hop 16/16')
    assert.equal(map.get('Snap dormancy'), 'default-off')
    assert.equal(map.get('Subtree apply'), '4 ms/block')
  })

  it('keeps State and P2P cards consistent during parallel 2-bucket custody SNAP account pass', () => {
    const spine = createSpine('sepolia', 11155111n)
    spine.phase = 'HEAD_FOLLOWING'
    spine.headBlockNumber = 10_664_180n
    spine.lastVerifiedBlockNumber = 10_664_180n
    spine.appliedBalCount = 505
    spine.totalAccountsSynced = 2_480_000
    spine.accountsPerSec = 65_000
    spine.codesSynced = 0
    spine.codesTotal = 220_900
    spine.storageAccountsSynced = 0
    spine.storageAccountsTotal = 203_100
    spine.custodyBuckets = [0xb, 0x3]
    spine.closedBucketsMask = 0
    spine.custodySnapGapFillActive = true
    spine.custodyBucketSyncPct = { 0xb: 2, 0x3: 10 }
    spine.machine = {
      mode: 'custody-sync',
      modeReason: 'custody snap gap-fill',
      nextEventSummary: 'Live',
      planes: { eth: 'active', ethy: 'active', snap: 'active', discovery: 'active', cl: 'active' },
      servingEthy: 'serving',
      ethyDiscoveryTag: true,
      transitions: [],
      vipTarget: 8,
      discoveryMode: 'active',
      desiredEthyBucketsMask: 0x0808,
      uncoveredBucketsMask: 0xffff,
      hopBuckets: 0,
      snapDormancyReason: undefined,
      subtreeApplyMs: 0,
    }
    deriveCapabilities(spine)
    const view = createInitialViewState()
    const frame = stripAnsi(renderFrame(spine, view, 180, 36).join('\n'))
    // Both unfinished buckets appear in State; P2P shows the combined 6% with both buckets (#b,#3)
    assert.include(frame, '★ Live · Custody 0/2 (#b 2% · #3 10%)')
    assert.include(frame, '6% · 0/2 (#b,#3)')
    // Stored stays on accounts/rate/BALs during account pass instead of showing 0/220.9k code
    assert.include(frame, '2.48M acc · 65k/s · 505 BALs')
    assert.notInclude(frame, 'code 0/220.9k')

    // During code+storage backfill (accountsPerSec=0, contractsPerSec>0), Stored shows 2-decimal
    // million counts + live rate and P2P Role surfaces the live contract rate instead of static 20.3M
    spine.accountsPerSec = 0
    spine.codesSynced = 1_193_114
    spine.codesTotal = 2_573_543
    spine.storageAccountsSynced = 1_084_727
    spine.storageAccountsTotal = 2_567_356
    spine.contractsPerSec = 960
    spine.peers.set('snap-live', {
      id: 'snap-live',
      clientName: 'Nethermind/v2.2.2',
      caps: ['eth/72', 'snap/1'],
      hasHead: true,
      snapSession: true,
      avgLatencyMs: 80,
      snapRequestsSent: 50,
      snapResponsesOk: 50,
      snapTimeouts: 0,
    })
    const contractFrame = stripAnsi(renderFrame(spine, view, 180, 36).join('\n'))
    assert.include(contractFrame, 'code 1.19M/2.57M · stor 1.08M/2.57M · 960/s')
    assert.include(contractFrame, 'Syncing share · snap 960/s')

    // Partial-minting Served row separates bytes and Minting tag cleanly with a middle dot
    spine.machine.servingEthy = 'partial-minting'
    spine.ethyBucketsBitmask = 1 << 0x3
    spine.serving = {
      blocksStored: 0,
      headersServed: 0,
      bodiesServed: 0,
      receiptsServed: 0,
      accessListsServed: 0,
      totalRequestsServed: 4,
      totalBytesServed: 2_662,
      ethyChunksServed: 0,
      ethyBalBlocksServed: 0,
      ethyBytesServed: 0,
      ethyStorageServed: 0,
      ethyCodesServed: 0,
      ethyWitnessesServed: 0,
    }
    const mintFrame = stripAnsi(renderFrame(spine, view, 180, 36).join('\n'))
    assert.include(mintFrame, '4 replies · 2.6 KB · Minting · 1/16')

    // When synced exceeds a stale underestimated total, Stored drops the chasing /total denominator
    spine.codesSynced = 2_800_000
    spine.codesTotal = 2_573_543
    spine.codesQueued = 25_000
    spine.storageAccountsSynced = 2_700_000
    spine.storageAccountsTotal = 2_567_356
    spine.storageQueued = 25_000
    const noChaseFrame = stripAnsi(renderFrame(spine, view, 180, 36).join('\n'))
    assert.include(noChaseFrame, 'code 2.8M · stor 2.7M · 960/s')
    assert.notInclude(noChaseFrame, 'code 2.8M/2.83M')
    assert.notInclude(noChaseFrame, 'stor 2.7M/2.73M')

    // Once all assigned custody buckets close, Stored exits backfill mode cleanly even if codesTotal > codesSynced
    spine.custodySnapGapFillActive = false
    spine.closedBucketsMask = (1 << 0xb) | (1 << 0x3)
    spine.ethyBucketsBitmask = spine.closedBucketsMask
    spine.codesSynced = 1_560_000
    spine.codesTotal = 2_573_543
    spine.codesQueued = 0
    spine.storageQueued = 0
    spine.contractsPerSec = 0
    spine.machine.mode = 'custody-live-calm'
    spine.machine.servingEthy = 'serving'
    deriveCapabilities(spine)
    const finishedFrame = stripAnsi(renderFrame(spine, view, 180, 36).join('\n'))
    assert.include(finishedFrame, '★ Live · Custody 2/16 (#b,#3 · Flat)')
    assert.include(finishedFrame, '★ Full peer')
    assert.include(finishedFrame, '2.48M acc · 1.56M code')
    assert.notInclude(finishedFrame, 'code 1.56M/2.57M')
  })
})
