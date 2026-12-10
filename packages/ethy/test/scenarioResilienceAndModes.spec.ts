import { afterEach, assert, describe, it } from 'vitest'

import {
  type ScenarioNode,
  ScenarioWorld,
  assertNodeHonesty,
  waitFor,
} from './helpers/scenarioWorld.ts'

describe('[Ethy/Scenario]: Resilience, modes & TUI honesty', () => {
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
      await worlds.pop()!.close()
    }
  })

  function custodyAllDone(node: ScenarioNode): boolean {
    const buckets = node.spine.custodyBuckets ?? []
    const closed = node.spine.closedBucketsMask ?? 0
    return (
      buckets.length > 0 &&
      buckets.every(
        (b) => node.spine.snapBuckets[b]?.status === 'done' && (closed & (1 << b)) !== 0,
      )
    )
  }

  it('1. --full with --fresh discards pivot and re-closes all buckets', async () => {
    const world = await createWorld({ initialHead: 10_601_600n, historyBlocks: 120 })
    world.addPeer({ personality: 'geth-snap' })

    const node = await world.bootNode({
      custodyCount: 16,
      onboardingBalWindowBlocks: 12n,
      custodyEthyGraceMs: 60,
    })

    await waitFor(
      () =>
        node.spine.phase === 'HEAD_FOLLOWING' &&
        node.spine.lastVerifiedBlockNumber === world.chainHead(),
      { timeoutMs: 4_000, label: 'HEAD_FOLLOWING', node },
    )
    await waitFor(() => custodyAllDone(node) && (node.spine.closedBucketsMask ?? 0) === 0xffff, {
      timeoutMs: 8_000,
      label: '16/16 full custody',
      node,
    })

    const re = await node.restart({ fresh: true, custodyCount: 16 })
    await waitFor(
      () =>
        re.spine.phase === 'HEAD_FOLLOWING' &&
        re.spine.lastVerifiedBlockNumber === world.chainHead(),
      { timeoutMs: 5_000, label: 'fresh restart HEAD_FOLLOWING', node: re },
    )
    await waitFor(() => custodyAllDone(re) && (re.spine.closedBucketsMask ?? 0) === 0xffff, {
      timeoutMs: 8_000,
      label: 'fresh re-sync 16/16',
      node: re,
    })
    await assertNodeHonesty(re)
  }, 15_000)

  it('2. empty SNAP replies quarantine bad peer; healthy peer completes custody', async () => {
    const world = await createWorld({ initialHead: 10_601_700n, historyBlocks: 130 })
    const badId = 'b'.repeat(64)
    const goodId = 'c'.repeat(64)
    world.addPeer({ id: badId, personality: 'geth-snap', emptySnapReplies: true })
    const good = world.addPeer({
      id: goodId,
      personality: 'geth-snap',
      offline: true,
    })
    const node = await world.bootNode({ onboardingBalWindowBlocks: 12n, custodyEthyGraceMs: 80 })

    await waitFor(
      () =>
        node.spine.phase === 'HEAD_FOLLOWING' &&
        node.spine.lastVerifiedBlockNumber === world.chainHead(),
      { timeoutMs: 4_000, label: 'HEAD_FOLLOWING', node },
    )
    // Wait until the bad peer actually triggers the empty-reply quarantine (snapTimeouts + lastStallReason).
    await waitFor(
      () =>
        (node.spine.peers.get(badId)?.snapTimeouts ?? 0) >= 1 &&
        (node.spine.custodyBuckets ?? []).some(
          (b) =>
            node.spine.snapBuckets[b]?.lastStallReason?.includes(
              'empty account range without proof',
            ) === true,
        ),
      { timeoutMs: 4_500, label: 'empty SNAP reply quarantine on bad peer', node },
    )
    assert.equal(node.spine.peers.get(badId)?.snapResponsesOk ?? 0, 0)

    // Bring healthy SNAP peer online -> completes custody cleanly.
    world.setPeerOnline(good.id, true)
    await waitFor(() => custodyAllDone(node) && !node.activeCapabilities().includes('snap1'), {
      timeoutMs: 5_000,
      label: 'healthy peer finishes after empty SNAP quarantine',
      node,
    })

    assert.isAbove(node.wireCounts().snapSent, 0)
    await assertNodeHonesty(node)
  })

  it('3. non-SNAP flood and disconnect bursts stay live until healthy snap peer arrives', async () => {
    const world = await createWorld({ initialHead: 10_601_800n, historyBlocks: 120 })
    for (let i = 0; i < 6; i++) {
      world.addPeer({
        id: `${i.toString(16).padStart(2, '0')}${'d'.repeat(62)}`,
        personality: 'eth-only',
      })
    }
    const node = await world.bootNode({ onboardingBalWindowBlocks: 12n, custodyEthyGraceMs: 80 })

    await waitFor(() => node.spine.phase === 'HEAD_FOLLOWING', {
      timeoutMs: 4_000,
      label: 'HEAD_FOLLOWING during flood',
      node,
    })

    const noisy = world.addPeer({
      id: 'e'.repeat(64),
      personality: 'eth-only',
    })
    world.pushDisconnect(noisy.id, 'TOO_MANY_PEERS')

    const snap = world.addPeer({ id: 'f'.repeat(64), personality: 'geth-snap', offline: true })
    world.setPeerOnline(snap.id, true)

    await waitFor(() => custodyAllDone(node), {
      timeoutMs: 5_500,
      label: 'custody after late snap peer',
      node,
    })
    assert.equal(node.spine.phase, 'HEAD_FOLLOWING')
    await assertNodeHonesty(node)
  })

  it('4. economy + plaza render with refused local LLM and zero unhandled rejections', async () => {
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason)
    }
    process.on('unhandledRejection', onUnhandled)

    try {
      const world = await createWorld({ initialHead: 10_601_900n, historyBlocks: 120 })
      world.addPeer({ personality: 'geth-snap' })
      const node = await world.bootNode({
        withEconomy: true,
        llmUrl: 'http://127.0.0.1:9',
        onboardingBalWindowBlocks: 12n,
        custodyEthyGraceMs: 80,
      })

      await waitFor(
        () =>
          node.spine.phase === 'HEAD_FOLLOWING' &&
          node.spine.lastVerifiedBlockNumber === world.chainHead(),
        { timeoutMs: 4_000, label: 'HEAD_FOLLOWING', node },
      )
      await waitFor(() => custodyAllDone(node), { timeoutMs: 4_500, label: 'full peer', node })

      // Exercise the real refused local-LLM path via HybridIntentEngine.
      const aiReply = await node.executeIntent('summarize current chain head')
      assert.isDefined(aiReply)

      // Exercise economy RPC & plaza rendering.
      const econRpc = await node.rpc('ethy_economy')
      assert.isUndefined(econRpc.error)
      assert.isDefined(econRpc.result)

      const plaza = node.plazaText(100)
      assert.isAbove(plaza.length, 20)
      assert.isFalse(plaza.includes('undefined'))
      await assertNodeHonesty(node)
      assert.equal(unhandled.length, 0, `unexpected unhandledRejection: ${String(unhandled[0])}`)
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
  })

  it('5. assertNodeHonesty across phase transitions', async () => {
    const world = await createWorld({ initialHead: 10_602_000n, historyBlocks: 130 })
    world.addPeer({ personality: 'geth-snap' })
    const node = await world.bootNode({ onboardingBalWindowBlocks: 12n, custodyEthyGraceMs: 80 })

    await waitFor(
      () => node.spine.phase === 'BAL_CATCHUP' || node.spine.phase === 'HEAD_FOLLOWING',
      { timeoutMs: 2_500, label: 'leaves boot', node },
    )
    await assertNodeHonesty(node)

    await waitFor(
      () =>
        node.spine.phase === 'HEAD_FOLLOWING' &&
        node.spine.lastVerifiedBlockNumber === world.chainHead(),
      { timeoutMs: 4_000, label: 'HEAD_FOLLOWING', node },
    )
    await assertNodeHonesty(node)

    await waitFor(() => custodyAllDone(node), { timeoutMs: 4_500, label: 'full peer', node })
    await assertNodeHonesty(node)

    await world.advanceChain(8)
    await waitFor(() => node.spine.lastVerifiedBlockNumber === world.chainHead(), {
      timeoutMs: 4_000,
      label: 'post-advance head',
      node,
    })
    await assertNodeHonesty(node)
  })
})
