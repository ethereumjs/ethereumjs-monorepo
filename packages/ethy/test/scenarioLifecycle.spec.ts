import { hexToBigInt } from '@ethereumjs/util'
import { assert, afterEach, describe, it } from 'vitest'

import {
  type ScenarioNode,
  ScenarioWorld,
  assertNodeHonesty,
  waitFor,
} from './helpers/scenarioWorld.ts'

describe('[Ethy/Scenario]: Real-world node lifecycle matrix', () => {
  const worlds: ScenarioWorld[] = []

  async function createWorld(
    opts?: Parameters<typeof ScenarioWorld.create>[0],
  ): Promise<ScenarioWorld> {
    const w = await ScenarioWorld.create(opts)
    worlds.push(w)
    return w
  }

  afterEach(async () => {
    while (worlds.length > 0) {
      const w = worlds.pop()!
      await w.close()
    }
  })

  function custodyAllDone(node: ScenarioNode): boolean {
    const buckets = node.spine.custodyBuckets ?? []
    const closed = node.spine.closedBucketsMask ?? 0
    return (
      buckets.length > 0 &&
      buckets.every(
        (b) => node.spine.snapBuckets[b]?.status === 'done' && (closed & (1 << b)) !== 0,
      ) &&
      node.spine.machine?.servingEthy === 'serving'
    )
  }

  it('1. cold solo custody onboarding: BAL window -> HEAD_FOLLOWING -> SNAP gap-fill -> unmount snap1 -> Full peer', async () => {
    const world = await createWorld({ initialHead: 10_600_200n, historyBlocks: 180 })
    world.addPeer({ personality: 'geth-snap' })

    const node = await world.bootNode({
      onboardingBalWindowBlocks: 16n,
      custodyEthyGraceMs: 80,
    })

    // First reach HEAD_FOLLOWING via BAL onboarding
    await waitFor(
      () =>
        node.spine.phase === 'HEAD_FOLLOWING' &&
        node.spine.lastVerifiedBlockNumber === world.chainHead(),
      { timeoutMs: 3_500, label: 'HEAD_FOLLOWING at chain head', node },
    )

    // Then wait for custody SNAP gap-fill to close both buckets and unmount snap1
    await waitFor(() => custodyAllDone(node) && !node.activeCapabilities().includes('snap1'), {
      timeoutMs: 3_500,
      label: 'custody SNAP gap-fill completion and snap1 unmount',
      node,
    })

    assert.equal(node.spine.phase, 'HEAD_FOLLOWING')
    assert.equal(node.spine.lastVerifiedBlockNumber, world.chainHead())
    assert.isAtLeast(node.spine.custodyBuckets?.length ?? 0, 2)
    assert.isTrue(
      node.profileHistory().some((p) => p.capabilities.includes('snap1')),
      'expected snap1 to be temporarily mounted during solo custody gap-fill',
    )
    assert.isFalse(
      node.activeCapabilities().includes('snap1'),
      'expected snap1 to be unmounted after custody completion',
    )
    assert.isAbove(node.wireCounts().snapSent, 0)
    assert.include(
      node.cockpitText(),
      'Full peer',
      `\nCockpit was:\n${node.cockpitText()}\nDebug: ${node.debugSummary()}`,
    )
    await assertNodeHonesty(node)
  })

  it('2. Geth 128-block SNAP retention window: steps stale anchor pivot forward and closes custody', async () => {
    // Anchor at head - 145 (outside Geth's 128-block SNAP retention window!)
    const world = await createWorld({
      initialHead: 10_600_300n,
      historyBlocks: 220,
      snapRootRetentionBlocks: 128n,
    })
    world.addPeer({ personality: 'geth-snap' })

    const node = await world.bootNode({
      onboardingBalWindowBlocks: 145n,
      custodyEthyGraceMs: 80,
    })

    await waitFor(
      () =>
        node.spine.phase === 'HEAD_FOLLOWING' &&
        node.spine.lastVerifiedBlockNumber === world.chainHead(),
      { timeoutMs: 3_500, label: '145-block BAL catch-up to HEAD_FOLLOWING', node },
    )

    // Advance chain further mid-gap-fill to ensure pivot keeps stepping inside 128-block window
    await world.advanceChain(12)

    await waitFor(
      () =>
        custodyAllDone(node) &&
        node.spine.lastVerifiedBlockNumber === world.chainHead() &&
        !node.activeCapabilities().includes('snap1'),
      {
        timeoutMs: 3_500,
        label: 'pivot stepping past 128-block retention and custody closure',
        node,
      },
    )

    assert.isDefined(node.spine.pivotBlockNumber)
    assert.isAtLeast(
      Number(node.spine.pivotBlockNumber!),
      Number(world.chainHead() - 128n),
      'expected custody SNAP pivot to step inside the 128-block retention window',
    )
    assert.include(node.cockpitText(), 'Full peer')
    await assertNodeHonesty(node)
  })

  it('3. restart matrix — immediate restart (+2 blocks, incomplete custody): never deadlocks in SNAP_SYNCING', async () => {
    const world = await createWorld({ initialHead: 10_600_200n, historyBlocks: 180 })
    const ethOnly = world.addPeer({ personality: 'eth-only' })

    const run1 = await world.bootNode({
      onboardingBalWindowBlocks: 12n,
      custodyEthyGraceMs: 80,
    })
    await waitFor(
      () =>
        run1.spine.phase === 'HEAD_FOLLOWING' &&
        run1.spine.lastVerifiedBlockNumber === world.chainHead(),
      { timeoutMs: 10_000, label: 'run1 HEAD_FOLLOWING' },
    )
    assert.isFalse(custodyAllDone(run1), 'custody must remain incomplete with eth-only peer')

    // Stop, advance +2 blocks, swap to a Geth SNAP peer, and restart on the same dataDir
    await run1.stop()
    world.removePeer(ethOnly.id)
    await world.advanceChain(2)
    world.addPeer({ personality: 'geth-snap' })

    const run2 = await run1.restart()
    await waitFor(
      () =>
        run2.spine.phase === 'HEAD_FOLLOWING' &&
        run2.spine.lastVerifiedBlockNumber === world.chainHead() &&
        custodyAllDone(run2),
      { timeoutMs: 3_500, label: 'run2 immediate restart resume + custody closure', node: run2 },
    )

    assert.notEqual(run2.spine.phase, 'SNAP_SYNCING')
    assert.include(run2.cockpitText(), 'Full peer')
    await assertNodeHonesty(run2)
  })

  it('4. restart matrix — short downtime (+20 blocks, incomplete custody): catches up BALs then closes custody', async () => {
    const world = await createWorld({ initialHead: 10_600_200n, historyBlocks: 180 })
    const ethOnly = world.addPeer({ personality: 'eth-only' })

    const run1 = await world.bootNode({
      onboardingBalWindowBlocks: 12n,
      custodyEthyGraceMs: 80,
    })
    await waitFor(
      () =>
        run1.spine.phase === 'HEAD_FOLLOWING' &&
        run1.spine.lastVerifiedBlockNumber === world.chainHead(),
      { timeoutMs: 10_000, label: 'run1 HEAD_FOLLOWING' },
    )
    const savedTip = run1.spine.lastVerifiedBlockNumber!
    await run1.stop()

    world.removePeer(ethOnly.id)
    await world.advanceChain(20)
    world.addPeer({ personality: 'geth-snap' })

    const run2 = await run1.restart()
    await waitFor(
      () =>
        run2.spine.phase === 'HEAD_FOLLOWING' &&
        run2.spine.lastVerifiedBlockNumber === world.chainHead() &&
        custodyAllDone(run2),
      { timeoutMs: 12_000, label: 'run2 short downtime catch-up + custody closure' },
    )

    assert.equal(run2.spine.lastVerifiedBlockNumber, savedTip + 20n)
    assert.include(run2.cockpitText(), 'Full peer')
    await assertNodeHonesty(run2)
  })

  it('5. restart matrix — medium downtime (within custodyStaleGapBlocks, incomplete custody): preserves disk state', async () => {
    const world = await createWorld({ initialHead: 10_600_200n, historyBlocks: 180 })
    const ethOnly = world.addPeer({ personality: 'eth-only' })

    const run1 = await world.bootNode({
      onboardingBalWindowBlocks: 12n,
      custodyStaleGapBlocks: 60n,
      custodyEthyGraceMs: 80,
    })
    await waitFor(
      () =>
        run1.spine.phase === 'HEAD_FOLLOWING' &&
        run1.spine.lastVerifiedBlockNumber === world.chainHead(),
      { timeoutMs: 10_000, label: 'run1 HEAD_FOLLOWING' },
    )
    const run1Pivot = run1.spine.pivotBlockNumber!
    await run1.stop()

    world.removePeer(ethOnly.id)
    await world.advanceChain(45)
    world.addPeer({ personality: 'geth-snap' })

    const run2 = await run1.restart()
    // Ensure we resumed from saved state (45-block BAL catch-up, no stale-reset diagnostic)
    await waitFor(
      () =>
        run2.spine.phase === 'HEAD_FOLLOWING' &&
        run2.spine.lastVerifiedBlockNumber === world.chainHead() &&
        custodyAllDone(run2),
      { timeoutMs: 12_000, label: 'run2 medium downtime catch-up + custody closure' },
    )

    const staleResetDiag = run2.spine.diagnosticRingBuffer.find((d) =>
      d.message.includes('Saved pivot is stale'),
    )
    assert.isUndefined(
      staleResetDiag,
      'medium downtime inside custodyStaleGapBlocks must not discard saved pivot',
    )
    assert.isAtLeast(Number(run2.spine.pivotBlockNumber!), Number(run1Pivot))
    await assertNodeHonesty(run2)
  })

  it('6. restart matrix — multi-day stale reset (> custodyStaleGapBlocks): discards stale pivot and re-anchors onboarding window', async () => {
    const world = await createWorld({ initialHead: 10_600_200n, historyBlocks: 180 })
    const ethOnly = world.addPeer({ personality: 'eth-only' })

    const run1 = await world.bootNode({
      onboardingBalWindowBlocks: 16n,
      custodyStaleGapBlocks: 50n,
      custodyEthyGraceMs: 80,
    })
    await waitFor(
      () =>
        run1.spine.phase === 'HEAD_FOLLOWING' &&
        run1.spine.lastVerifiedBlockNumber === world.chainHead(),
      { timeoutMs: 10_000, label: 'run1 HEAD_FOLLOWING' },
    )
    const oldHead = world.chainHead()
    await run1.stop()

    // Jump 80 blocks (> custodyStaleGapBlocks = 50)
    world.removePeer(ethOnly.id)
    await world.advanceChain(80)
    world.addPeer({ personality: 'geth-snap' })

    const run2 = await run1.restart()
    await waitFor(
      () =>
        run2.spine.phase === 'HEAD_FOLLOWING' &&
        run2.spine.lastVerifiedBlockNumber === world.chainHead() &&
        custodyAllDone(run2),
      { timeoutMs: 12_000, label: 'run2 stale reset re-anchor -> BAL window -> custody closure' },
    )

    // Verify stale pivot was discarded and we streamed the fresh 16-block onboarding window (not 1 BAL!)
    assert.isAbove(
      Number(run2.spine.pivotBlockNumber!),
      Number(oldHead),
      'stale pivot must be abandoned and re-anchored near new head',
    )
    assert.isAtLeast(
      run2.spine.balWindow.length,
      16,
      'stale reset must stream the onboarding BAL window, never jump straight to Live with 1 BAL',
    )
    assert.include(run2.cockpitText(), 'Full peer')
    await assertNodeHonesty(run2)
  })

  it('7. restart matrix — completed full-peer custody restart (+12 blocks): returns to Full peer with snap1 OFF and persisted accounts readable', async () => {
    const world = await createWorld({ initialHead: 10_600_200n, historyBlocks: 180 })
    world.addPeer({ personality: 'geth-snap' })

    const run1 = await world.bootNode({
      onboardingBalWindowBlocks: 12n,
      custodyEthyGraceMs: 80,
    })
    await waitFor(
      () =>
        run1.spine.phase === 'HEAD_FOLLOWING' &&
        custodyAllDone(run1) &&
        !run1.activeCapabilities().includes('snap1'),
      { timeoutMs: 10_000, label: 'run1 full peer completion' },
    )

    // Pick a known non-ticker account in our first assigned custody bucket and confirm readable before stop
    const custodyBucket0 = run1.spine.custodyBuckets![0]!
    const custodyAcct = world
      .accountsInBucket(custodyBucket0)
      .find((a) => a.addressHex !== world.tickerAccount().addressHex)!
    const balBefore = await run1.rpc('eth_getBalance', [custodyAcct.addressHex, 'latest'])
    assert.equal(hexToBigInt(balBefore.result as `0x${string}`), custodyAcct.account.balance)

    await run1.stop()
    await world.advanceChain(12)

    const run2 = await run1.restart()
    await waitFor(
      () =>
        run2.spine.phase === 'HEAD_FOLLOWING' &&
        run2.spine.lastVerifiedBlockNumber === world.chainHead(),
      { timeoutMs: 3_500, label: 'run2 full-peer restart catch-up', node: run2 },
    )
    // Give telemetry a brief settle window to prove snap1 is NEVER mounted on a complete node
    await new Promise<void>((resolve) => setTimeout(resolve, 250))

    assert.isTrue(custodyAllDone(run2))
    assert.isFalse(
      run2.profileHistory().some((p) => p.capabilities.includes('snap1')),
      'completed custody restart must never re-mount snap1',
    )
    assert.equal(run2.wireCounts().snapSent, 0)
    assert.include(run2.cockpitText(), 'Full peer')

    // Persisted custody account must still be readable via eth_getBalance after restart!
    const balAfter = await run2.rpc('eth_getBalance', [custodyAcct.addressHex, 'latest'])
    assert.equal(hexToBigInt(balAfter.result as `0x${string}`), custodyAcct.account.balance)
    await assertNodeHonesty(run2)
  })

  it('8. --ethy-only solo honesty: reaches Live via BALs, never mounts snap1, never sends SNAP messages', async () => {
    const world = await createWorld({ initialHead: 10_600_200n, historyBlocks: 180 })
    world.addPeer({ personality: 'geth-snap' })

    const node = await world.bootNode({
      ethyOnly: true,
      onboardingBalWindowBlocks: 12n,
      custodyEthyGraceMs: 50,
    })

    await waitFor(
      () =>
        node.spine.phase === 'HEAD_FOLLOWING' &&
        node.spine.lastVerifiedBlockNumber === world.chainHead(),
      { timeoutMs: 10_000, label: 'ethy-only HEAD_FOLLOWING' },
    )
    // Wait well past grace period to prove SNAP gap-fill stays strictly disabled
    await new Promise<void>((resolve) => setTimeout(resolve, 300))

    assert.isFalse(
      node.profileHistory().some((p) => p.capabilities.includes('snap1')),
      '--ethy-only must never mount snap1',
    )
    assert.equal(node.wireCounts().snapSent, 0, '--ethy-only must send zero SNAP messages')
    assert.isFalse(custodyAllDone(node), 'custody must stay honestly incomplete without ETHY peers')
    assert.include(node.cockpitText(), 'ethy-only')
    assert.notInclude(node.cockpitText(), 'Full peer')
    await assertNodeHonesty(node)
  })

  it('9. laptop sleep / wake mid-session (+20 block jump in HEAD_FOLLOWING): catches up and updates RPC head', async () => {
    const world = await createWorld({ initialHead: 10_600_200n, historyBlocks: 180 })
    world.addPeer({ personality: 'geth-snap' })

    const node = await world.bootNode({
      onboardingBalWindowBlocks: 12n,
      custodyEthyGraceMs: 80,
    })
    await waitFor(
      () =>
        node.spine.phase === 'HEAD_FOLLOWING' &&
        custodyAllDone(node) &&
        node.spine.lastVerifiedBlockNumber === world.chainHead(),
      { timeoutMs: 10_000, label: 'initial Full peer before sleep' },
    )

    // Simulate laptop wake after 20 blocks (~4 minutes of sleep, >= LAPTOP_WAKE_BLOCK_GAP)
    const wakeHead = await world.advanceChain(20)

    await waitFor(
      () =>
        node.spine.phase === 'HEAD_FOLLOWING' && node.spine.lastVerifiedBlockNumber === wakeHead,
      { timeoutMs: 10_000, label: 'post-wake BAL catch-up back to HEAD_FOLLOWING' },
    )

    const ticker = world.tickerAccount()
    const balRes = await node.rpc('eth_getBalance', [ticker.addressHex, 'latest'])
    assert.equal(hexToBigInt(balRes.result as `0x${string}`), ticker.balanceAt(wakeHead))
    await assertNodeHonesty(node)
  })

  it('10. active peer drop failover mid-BAL-stream: seamlessly finishes catch-up via secondary peer', async () => {
    const world = await createWorld({ initialHead: 10_600_200n, historyBlocks: 180 })
    const flaky = world.addPeer({ personality: 'eth-only', dropAfterEthRequests: 4 })
    const backup = world.addPeer({ personality: 'geth-snap' })

    const node = await world.bootNode({
      onboardingBalWindowBlocks: 32n,
      custodyEthyGraceMs: 80,
    })

    await waitFor(
      () =>
        node.spine.phase === 'HEAD_FOLLOWING' &&
        node.spine.lastVerifiedBlockNumber === world.chainHead() &&
        custodyAllDone(node),
      { timeoutMs: 3_500, label: 'failover BAL catch-up + custody completion', node },
    )

    assert.isTrue(
      !flaky.online || backup.ethRequestsServed > 0,
      'backup peer must carry stream after flaky peer drops or participates',
    )
    assert.isAbove(backup.ethRequestsServed, 0)
    assert.include(node.cockpitText(), 'Full peer')
    await assertNodeHonesty(node)
  })

  it('11. zero-peer cold boot + unverified TCP-only peer churn -> late verified peer arrival', async () => {
    const world = await createWorld({ initialHead: 10_600_200n, historyBlocks: 180 })

    // Boot with ZERO peers
    const node = await world.bootNode({
      onboardingBalWindowBlocks: 12n,
      custodyEthyGraceMs: 80,
    })
    await new Promise<void>((resolve) => setTimeout(resolve, 180))

    assert.isTrue(node.spine.phase === 'BOOTING' || node.spine.phase === 'P2P_WARMUP')
    assert.isUndefined(node.spine.bestPeerHead)
    await assertNodeHonesty(node)

    // Add unverified TCP-only peers (no ETH STATUS) — must NEVER lie or claim Live
    const u1 = world.addPeer({ personality: 'unverified-tcp' })
    const u2 = world.addPeer({ personality: 'unverified-tcp' })
    await new Promise<void>((resolve) => setTimeout(resolve, 180))

    assert.isTrue(node.spine.phase === 'BOOTING' || node.spine.phase === 'P2P_WARMUP')
    assert.isUndefined(node.spine.bestPeerHead)
    await assertNodeHonesty(node)

    // Now drop unverified peers and bring a real verified Geth peer online
    world.removePeer(u1.id)
    world.removePeer(u2.id)
    world.addPeer({ personality: 'geth-snap' })

    await waitFor(
      () =>
        node.spine.phase === 'HEAD_FOLLOWING' &&
        node.spine.lastVerifiedBlockNumber === world.chainHead() &&
        custodyAllDone(node),
      { timeoutMs: 10_000, label: 'late verified peer onboarding + custody completion' },
    )

    assert.include(node.cockpitText(), 'Full peer')
    await assertNodeHonesty(node)
  })

  it('12. JSON-RPC truth & local custody state reads across full lifecycle', async () => {
    const world = await createWorld({ initialHead: 10_600_200n, historyBlocks: 180 })

    const node = await world.bootNode({
      onboardingBalWindowBlocks: 12n,
      custodyEthyGraceMs: 80,
    })

    // Cold boot: eth_syncing must NOT be false, eth_blockNumber must be 0x0
    const coldSync = await node.rpc('eth_syncing')
    assert.notEqual(coldSync.result, false)
    const coldNum = await node.rpc('eth_blockNumber')
    assert.equal(coldNum.result, '0x0')

    // Connect peer and let node complete onboarding + custody SNAP gap-fill
    world.addPeer({ personality: 'geth-snap' })
    await waitFor(
      () =>
        node.spine.phase === 'HEAD_FOLLOWING' &&
        node.spine.lastVerifiedBlockNumber === world.chainHead() &&
        custodyAllDone(node),
      { timeoutMs: 3_500, label: 'Full peer ready for RPC reads', node },
    )

    const head1 = world.chainHead()
    assert.equal((await node.rpc('eth_syncing')).result, false)
    assert.equal((await node.rpc('eth_blockNumber')).result, `0x${head1.toString(16)}`)

    // Verify BAL-updated ticker account balance via eth_getBalance
    const ticker = world.tickerAccount()
    const tickerBal1 = await node.rpc('eth_getBalance', [ticker.addressHex, 'latest'])
    assert.equal(hexToBigInt(tickerBal1.result as `0x${string}`), ticker.balanceAt(head1))

    // Verify SNAP-gap-filled accounts in BOTH assigned custody buckets via eth_getBalance
    for (const bucket of node.spine.custodyBuckets ?? []) {
      const sample = world.accountsInBucket(bucket).find((a) => a.addressHex !== ticker.addressHex)
      assert.isDefined(sample, `expected non-ticker account in custody bucket ${bucket}`)
      const balRes = await node.rpc('eth_getBalance', [sample!.addressHex, 'latest'])
      assert.equal(
        hexToBigInt(balRes.result as `0x${string}`),
        sample!.account.balance,
        `expected eth_getBalance for custody bucket 0x${bucket.toString(16)} account to match trie state`,
      )
    }

    // Advance chain +3 blocks and verify live BAL updates flow through to eth_getBalance
    const head2 = await world.advanceChain(3)
    await waitFor(() => node.spine.lastVerifiedBlockNumber === head2, {
      timeoutMs: 8_000,
      label: 'live +3 block BAL follow',
    })
    const tickerBal2 = await node.rpc('eth_getBalance', [ticker.addressHex, 'latest'])
    assert.equal(hexToBigInt(tickerBal2.result as `0x${string}`), ticker.balanceAt(head2))
    await assertNodeHonesty(node)
  })
})
