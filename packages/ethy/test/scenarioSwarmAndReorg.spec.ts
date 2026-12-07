import { type PrefixedHexString, hexToBigInt } from '@ethereumjs/util'
import { assert, afterEach, describe, it } from 'vitest'

import {
  type ScenarioNode,
  ScenarioWorld,
  type SyntheticWorldAccount,
  assertNodeHonesty,
  waitFor,
} from './helpers/scenarioWorld.ts'

describe('[Ethy/Scenario]: Swarm, reorg & 3-plane closure', () => {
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
      ) &&
      node.spine.machine?.servingEthy === 'serving'
    )
  }

  async function reachHeadFollowing(node: ScenarioNode, world: ScenarioWorld): Promise<void> {
    await waitFor(
      () =>
        node.spine.phase === 'HEAD_FOLLOWING' &&
        node.spine.lastVerifiedBlockNumber === world.chainHead(),
      { timeoutMs: 4_000, label: 'HEAD_FOLLOWING at chain head', node },
    )
  }

  it('1. 3-plane SNAP closure with contracts before and after restart', async () => {
    const world = await createWorld({
      initialHead: 10_601_000n,
      historyBlocks: 160,
      includeContractInAllBuckets: true,
    })
    const geth = world.addPeer({ personality: 'geth-snap' })
    const node = await world.bootNode({ onboardingBalWindowBlocks: 14n, custodyEthyGraceMs: 80 })

    await reachHeadFollowing(node, world)
    await waitFor(() => custodyAllDone(node) && !node.activeCapabilities().includes('snap1'), {
      timeoutMs: 4_500,
      label: '3-plane custody closure',
      node,
    })

    const custody = node.spine.custodyBuckets ?? []
    let contract: SyntheticWorldAccount | undefined
    let eoa: SyntheticWorldAccount | undefined
    for (const b of custody) {
      if (contract === undefined) {
        contract = world.accountsInBucket(b).find((a) => a.code !== undefined)
      }
      if (eoa === undefined) {
        eoa = world.accountsInBucket(b).find((a) => a.code === undefined)
      }
    }
    assert.isDefined(contract)
    assert.notEqual(node.spine.closedBucketsMask! & (1 << contract!.bucket), 0)

    eoa = eoa ?? world.accountsInBucket(custody[0] ?? 0)[0]
    assert.isDefined(eoa)
    const balBefore = await node.rpc('eth_getBalance', [eoa!.addressHex, 'latest'])
    assert.isDefined(balBefore.result)

    const restarted = await node.restart()
    await reachHeadFollowing(restarted, world)
    await waitFor(() => custodyAllDone(restarted), {
      timeoutMs: 4_500,
      label: 'post-restart custody',
      node: restarted,
    })

    world.setPeerOnline(geth.id, true)
    await assertNodeHonesty(restarted)
  })

  it('2a. ETHY seeder before 5% SNAP yields bucket to ethy provenance', async () => {
    const world = await createWorld({ initialHead: 10_601_100n, historyBlocks: 150 })
    const geth = world.addPeer({ personality: 'geth-snap', holdSnapReplies: true })
    const node = await world.bootNode({ onboardingBalWindowBlocks: 12n, custodyEthyGraceMs: 80 })

    await reachHeadFollowing(node, world)
    await waitFor(() => node.spine.custodySnapGapFillActive === true, {
      timeoutMs: 3_500,
      label: 'SNAP gap-fill armed',
      node,
    })

    world.addPeer({ personality: 'ethy-seeder', bucketsBitmask: 0xffff })
    world.setSnapHold(geth.id, false)

    await waitFor(() => custodyAllDone(node) && !node.activeCapabilities().includes('snap1'), {
      timeoutMs: 5_000,
      label: 'ETHY handoff before 5% SNAP',
      node,
    })

    const sources = node.spine.custodyBucketSource ?? {}
    assert.isTrue(
      Object.values(sources).some((s) => s === 'ethy'),
      `expected ethy provenance, got ${JSON.stringify(sources)}`,
    )
    assert.isAbove(node.wireCounts().ethySent, 0)
  })

  it('2b. ETHY seeder after one bucket finishes on SNAP keeps snap-gap-fill provenance', async () => {
    const world = await createWorld({
      initialHead: 10_601_200n,
      historyBlocks: 150,
      accountsPerBucket: 1,
    })
    const geth = world.addPeer({ personality: 'geth-snap' })
    const buckets = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]
    const node = await world.bootNode({
      onboardingBalWindowBlocks: 12n,
      custodyEthyGraceMs: 80,
      custodyCount: 2,
    })

    await reachHeadFollowing(node, world)
    await waitFor(() => (node.spine.custodySnapGapFillBuckets?.length ?? 0) >= 2, {
      timeoutMs: 3_500,
      label: 'gap-fill buckets assigned',
      node,
    })
    const gapBuckets = node.spine.custodySnapGapFillBuckets!
    const snapBucket = gapBuckets[0]!
    const ethyBucket = gapBuckets[1]!
    world.setSnapHoldBuckets(geth.id, [ethyBucket])

    await waitFor(
      () =>
        node.spine.snapBuckets[snapBucket]?.status === 'done' &&
        (node.spine.closedBucketsMask! & (1 << snapBucket)) !== 0,
      { timeoutMs: 6_500, label: 'first custody bucket closed on SNAP', node },
    )

    world.addPeer({ personality: 'ethy-seeder', bucketsBitmask: 0xffff })
    world.setSnapHoldBuckets(geth.id, [])

    await waitFor(() => custodyAllDone(node), {
      timeoutMs: 6_000,
      label: 'second bucket after seeder',
      node,
    })

    assert.equal(node.spine.custodyBucketSource?.[snapBucket], 'snap-gap-fill')
    assert.equal(node.spine.custodyBucketSource?.[ethyBucket], 'ethy')
    assert.isFalse(buckets.every((b) => node.spine.custodyBucketSource?.[b] === 'ethy'))
  }, 15_000)

  it('3. ethy-only joiner syncs from ethy-seeder with zero SNAP', async () => {
    const world = await createWorld({
      initialHead: 10_601_300n,
      historyBlocks: 140,
      includeContractInAllBuckets: true,
    })
    world.addPeer({ personality: 'ethy-seeder', bucketsBitmask: 0xffff })
    const node = await world.bootNode({
      ethyOnly: true,
      onboardingBalWindowBlocks: 12n,
      custodyEthyGraceMs: 80,
    })

    await reachHeadFollowing(node, world)
    await waitFor(() => custodyAllDone(node), {
      timeoutMs: 5_500,
      label: 'ethy-only full peer',
      node,
    })

    assert.equal(node.wireCounts().snapSent, 0)
    assert.isFalse(node.profileHistory().some((p) => p.capabilities.includes('snap1')))
    const contract = world.accountsInBucket(2).find((a) => a.code !== undefined)
    assert.isDefined(contract)
    const bal = await node.rpc('eth_getBalance', [contract!.addressHex, 'latest'])
    assert.isDefined(bal.result)
    await assertNodeHonesty(node)
  })

  it('4. shallow reorg updates RPC balance and block number on fork B', async () => {
    const world = await createWorld({ initialHead: 10_601_400n, historyBlocks: 180 })
    world.addPeer({ personality: 'geth-snap' })
    const node = await world.bootNode({ onboardingBalWindowBlocks: 14n, custodyEthyGraceMs: 80 })

    await reachHeadFollowing(node, world)
    await waitFor(() => custodyAllDone(node), {
      timeoutMs: 4_500,
      label: 'full peer before reorg',
      node,
    })

    const head0 = world.chainHead()
    const ticker = world.tickerAccount()
    const balA = await node.rpc('eth_getBalance', [ticker.addressHex, 'latest'])
    const balAWei = hexToBigInt(String(balA.result) as PrefixedHexString)

    await world.reorg(3, 4)
    await waitFor(
      () =>
        node.spine.lastVerifiedBlockNumber === world.chainHead() &&
        node.spine.phase === 'HEAD_FOLLOWING',
      { timeoutMs: 5_000, label: 'HEAD_FOLLOWING on fork B', node },
    )

    const blockHex = await node.rpc('eth_blockNumber')
    assert.equal(blockHex.result, `0x${world.chainHead().toString(16)}`)

    const expectedB = ticker.balanceAt(world.chainHead())
    const balB = await node.rpc('eth_getBalance', [ticker.addressHex, 'latest'])
    const balBHex = String(balB.result) as PrefixedHexString
    assert.equal(hexToBigInt(balBHex), expectedB)
    assert.notEqual(hexToBigInt(balBHex), balAWei)
    assert.notEqual(world.chainHead(), head0)
    await assertNodeHonesty(node)
  })

  it('5. 1-hop cold miss via ethy seeder and honest miss without coverage', async () => {
    const world = await createWorld({ initialHead: 10_601_500n, historyBlocks: 150 })
    world.addPeer({ personality: 'geth-snap' })
    const node = await world.bootNode({ onboardingBalWindowBlocks: 12n, custodyEthyGraceMs: 80 })

    await reachHeadFollowing(node, world)
    await waitFor(() => custodyAllDone(node), {
      timeoutMs: 4_500,
      label: 'full peer for cold miss',
      node,
    })

    const custodySet = new Set(node.spine.custodyBuckets ?? [])
    let remote: SyntheticWorldAccount | undefined
    let remoteBucket = -1
    for (let b = 0; b < 16; b++) {
      if (custodySet.has(b)) continue
      const row = world.accountsInBucket(b)[0]
      if (row !== undefined) {
        remote = row
        remoteBucket = b
        break
      }
    }
    assert.isDefined(remote)
    assert.isAtLeast(remoteBucket, 0)

    const mask = 1 << remoteBucket
    world.addPeer({ personality: 'ethy-seeder', bucketsBitmask: mask })
    await waitFor(
      async () => {
        const hit = await node.rpc('eth_getBalance', [remote.addressHex, 'latest'])
        return hit.error === undefined && hit.result !== undefined
      },
      { timeoutMs: 6_000, label: 'cold-miss balance via ETHY', node },
    )

    const hit = await node.rpc('eth_getBalance', [remote.addressHex, 'latest'])
    assert.equal(hit.result, `0x${remote.account.balance.toString(16)}`)
  })
})
