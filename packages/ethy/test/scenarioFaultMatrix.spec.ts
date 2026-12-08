import { assert, afterEach, describe, it } from 'vitest'

import {
  type ScenarioNode,
  ScenarioWorld,
  assertNodeHonesty,
  waitFor,
} from './helpers/scenarioWorld.ts'

function custodyAllDone(node: ScenarioNode): boolean {
  const buckets = node.spine.custodyBuckets ?? []
  if (buckets.length === 0) return false
  const mask = node.spine.closedBucketsMask ?? 0
  return buckets.every((b) => (mask & (1 << b)) !== 0)
}

describe('[Ethy/Scenario]: Stage-boundary fault injection matrix', () => {
  const worlds: ScenarioWorld[] = []

  afterEach(async () => {
    while (worlds.length > 0) {
      const w = worlds.pop()!
      await w.close()
    }
  })

  async function createWorld(opts?: Parameters<typeof ScenarioWorld.create>[0]) {
    const w = await ScenarioWorld.create(opts)
    worlds.push(w)
    return w
  }

  it('cold solo: burst of drop-after-status peers (TOO_MANY_PEERS after ETH STATUS) recovers on first healthy peer', async () => {
    const world = await createWorld({ initialHead: 10_600_200n, historyBlocks: 180 })
    // 3 peers that pass ETH STATUS and immediately disconnect on GET_BLOCK_HEADERS
    const badPeers = [
      world.addPeer({ personality: 'eth-only', dropAfterEthRequests: 1 }),
      world.addPeer({ personality: 'geth-snap', dropAfterEthRequests: 1 }),
      world.addPeer({ personality: 'eth-only', dropAfterEthRequests: 1 }),
    ]

    const node = await world.bootNode({
      onboardingBalWindowBlocks: 12n,
      custodyEthyGraceMs: 80,
    })

    // Wait for the hostile peers to consume initial pivot requests and disconnect
    await waitFor(() => badPeers.every((p) => !p.online), {
      timeoutMs: 4_000,
      label: 'drop-after-status burst exhausted',
    })
    assert.isUndefined(node.spine.pivotBlockNumber)
    await assertNodeHonesty(node)

    // Healthy peer arrives -> MUST anchor immediately and complete custody
    world.addPeer({ personality: 'geth-snap' })
    await waitFor(
      () =>
        node.spine.phase === 'HEAD_FOLLOWING' &&
        node.spine.lastVerifiedBlockNumber === world.chainHead() &&
        custodyAllDone(node),
      { timeoutMs: 10_000, label: 'recovery after drop-after-status burst' },
    )
    await assertNodeHonesty(node)
  }, 20_000)

  it('cold solo: empty BLOCK_HEADERS peers are bypassed and healthy peer completes onboarding', async () => {
    const world = await createWorld({ initialHead: 10_600_200n, historyBlocks: 180 })
    const bad1 = world.addPeer({ personality: 'eth-only', emptyHeaderReplies: true })
    const bad2 = world.addPeer({ personality: 'geth-snap', emptyHeaderReplies: true })

    const node = await world.bootNode({
      onboardingBalWindowBlocks: 12n,
      custodyEthyGraceMs: 80,
    })

    await waitFor(() => bad1.ethRequestsServed > 0 || bad2.ethRequestsServed > 0, {
      timeoutMs: 4_000,
      label: 'empty-header peers queried',
    })
    assert.isUndefined(node.spine.pivotBlockNumber)

    world.addPeer({ personality: 'geth-snap' })
    await waitFor(
      () =>
        node.spine.phase === 'HEAD_FOLLOWING' &&
        node.spine.lastVerifiedBlockNumber === world.chainHead() &&
        custodyAllDone(node),
      { timeoutMs: 10_000, label: 'recovery after empty BLOCK_HEADERS' },
    )
    await assertNodeHonesty(node)
  }, 20_000)

  it('cold solo: peer returning empty BALs fails over cleanly to healthy BAL + SNAP peer', async () => {
    const world = await createWorld({ initialHead: 10_600_200n, historyBlocks: 180 })
    const badBal = world.addPeer({ personality: 'eth-only', emptyBalReplies: true })

    const node = await world.bootNode({
      onboardingBalWindowBlocks: 10n,
      custodyEthyGraceMs: 80,
    })

    // Node anchors pivot from badBal, then tries to stream BALs and gets empty lists
    await waitFor(
      () => node.spine.pivotBlockNumber !== undefined && badBal.ethRequestsServed >= 2,
      { timeoutMs: 5_000, label: 'pivot anchored and empty BAL served' },
    )

    world.removePeer(badBal.id)
    world.addPeer({ personality: 'geth-snap' })

    await waitFor(
      () =>
        node.spine.phase === 'HEAD_FOLLOWING' &&
        node.spine.lastVerifiedBlockNumber === world.chainHead() &&
        custodyAllDone(node),
      { timeoutMs: 10_000, label: 'recovery after empty BAL peer failover' },
    )
    await assertNodeHonesty(node)
  }, 20_000)

  it('cold solo: mid-SNAP peer drop fails over seamlessly to backup SNAP peer', async () => {
    const world = await createWorld({
      initialHead: 10_600_200n,
      historyBlocks: 180,
      accountsPerBucket: 6,
    })
    const flaky = world.addPeer({
      personality: 'geth-snap',
      dropAfterSnapRequests: 1,
      snapMaxAccountsPerReply: 2,
    })

    const node = await world.bootNode({
      onboardingBalWindowBlocks: 8n,
      custodyEthyGraceMs: 80,
    })

    // Flaky peer answers pivot + BALs, then drops on the first SNAP request
    await waitFor(() => !flaky.online, {
      timeoutMs: 8_000,
      label: 'flaky peer drops mid-SNAP',
    })

    world.addPeer({ personality: 'geth-snap' })
    await waitFor(
      () =>
        node.spine.phase === 'HEAD_FOLLOWING' &&
        node.spine.lastVerifiedBlockNumber === world.chainHead() &&
        custodyAllDone(node),
      { timeoutMs: 10_000, label: 'mid-SNAP failover custody completion' },
    )
    await assertNodeHonesty(node)
  }, 20_000)

  it('--ethy-only solo: survives drop-after-status + empty-header peers and reaches HEAD_FOLLOWING with zero SNAP', async () => {
    const world = await createWorld({ initialHead: 10_600_200n, historyBlocks: 180 })
    world.addPeer({ personality: 'eth-only', dropAfterEthRequests: 1 })
    const badHeader = world.addPeer({ personality: 'eth-only', emptyHeaderReplies: true })

    const node = await world.bootNode({
      ethyOnly: true,
      onboardingBalWindowBlocks: 10n,
      custodyEthyGraceMs: 80,
    })

    await waitFor(() => badHeader.ethRequestsServed > 0, {
      timeoutMs: 4_000,
      label: 'ethy-only hostile header peers hit',
    })

    world.removePeer(badHeader.id)
    world.addPeer({ personality: 'eth-only' })

    await waitFor(
      () =>
        node.spine.phase === 'HEAD_FOLLOWING' &&
        node.spine.lastVerifiedBlockNumber === world.chainHead(),
      { timeoutMs: 10_000, label: 'ethy-only recovery to HEAD_FOLLOWING' },
    )
    assert.equal(node.wireCounts().snapSent, 0)
    await assertNodeHonesty(node)
  }, 20_000)

  it('restart partial custody: survives drop-after-status + empty-BAL peers on reboot and closes custody', async () => {
    const world = await createWorld({ initialHead: 10_600_200n, historyBlocks: 180 })
    const seedPeer = world.addPeer({ personality: 'eth-only' })

    const node1 = await world.bootNode({
      onboardingBalWindowBlocks: 10n,
      custodyEthyGraceMs: 60_000,
    })
    await waitFor(
      () =>
        node1.spine.phase === 'HEAD_FOLLOWING' &&
        node1.spine.lastVerifiedBlockNumber === world.chainHead(),
      { timeoutMs: 10_000, label: 'initial partial custody head reached' },
    )
    assert.isFalse(custodyAllDone(node1))

    // Advance chain +6 blocks while offline, then reboot into hostile peers first
    world.removePeer(seedPeer.id)
    await node1.stop()
    await world.advanceChain(6)
    world.addPeer({ personality: 'eth-only', dropAfterEthRequests: 1 })
    const emptyBal = world.addPeer({ personality: 'eth-only', emptyBalReplies: true })

    const node2 = await world.bootNode({
      dataDir: node1.dataDir,
      onboardingBalWindowBlocks: 10n,
      custodyEthyGraceMs: 80,
    })
    await new Promise<void>((r) => setTimeout(r, 250))
    world.removePeer(emptyBal.id)
    world.addPeer({ personality: 'geth-snap' })

    await waitFor(
      () =>
        node2.spine.phase === 'HEAD_FOLLOWING' &&
        node2.spine.lastVerifiedBlockNumber === world.chainHead() &&
        custodyAllDone(node2),
      { timeoutMs: 10_000, label: 'partial restart recovery after hostile peers' },
    )
    await assertNodeHonesty(node2)
  }, 20_000)
})
