import { type PrefixedHexString, bytesToHex, hexToBigInt } from '@ethereumjs/util'
import { afterEach, assert, describe, it } from 'vitest'

import {
  type ScenarioNode,
  ScenarioWorld,
  type SyntheticWorldAccount,
  assertNodeHonesty,
  waitFor,
} from './helpers/scenarioWorld.ts'

const SLOT_ONE_KEY = '0x0000000000000000000000000000000000000000000000000000000000000001'
const SLOT_ONE_EXPECTED = '0x000000000000000000000000000000000000000000000000000000000000002a'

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

  it('1. 3-plane SNAP closure with contracts verifies balance, code & storage before and after restart', async () => {
    const world = await createWorld({
      initialHead: 10_601_000n,
      historyBlocks: 160,
      includeContractInAllBuckets: true,
    })
    world.addPeer({ personality: 'geth-snap' })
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
        eoa = world
          .accountsInBucket(b)
          .find((a) => a.code === undefined && a.addressHex !== world.tickerAccount().addressHex)
      }
    }
    assert.isDefined(contract, 'expected contract in custody bucket')
    assert.isDefined(eoa, 'expected non-ticker EOA in custody bucket')
    assert.notEqual(node.spine.closedBucketsMask! & (1 << contract!.bucket), 0)

    const expectedCodeHex = bytesToHex(contract!.code!)
    const expectedEoaBalHex = `0x${eoa!.account.balance.toString(16)}`
    const expectedContractBalHex = `0x${contract!.account.balance.toString(16)}`

    // Verify all 3 planes (accounts, code, storage) live before restart.
    assert.equal(
      (await node.rpc('eth_getBalance', [eoa!.addressHex, 'latest'])).result,
      expectedEoaBalHex,
    )
    assert.equal(
      (await node.rpc('eth_getBalance', [contract!.addressHex, 'latest'])).result,
      expectedContractBalHex,
    )
    assert.equal(
      (await node.rpc('eth_getCode', [contract!.addressHex, 'latest'])).result,
      expectedCodeHex,
    )
    assert.equal(
      (await node.rpc('eth_getStorageAt', [contract!.addressHex, SLOT_ONE_KEY, 'latest'])).result,
      SLOT_ONE_EXPECTED,
    )
    assert.isAbove(node.spine.codesSynced, 0)
    assert.isAbove(node.spine.storageSlotsSynced, 0)

    // Restart and verify all 3 planes survive via cold disk lookups without re-mounting snap1.
    const restarted = await node.restart()
    await reachHeadFollowing(restarted, world)
    await waitFor(() => custodyAllDone(restarted), {
      timeoutMs: 4_500,
      label: 'post-restart custody',
      node: restarted,
    })

    assert.isFalse(restarted.activeCapabilities().includes('snap1'))
    assert.equal(
      (await restarted.rpc('eth_getBalance', [eoa!.addressHex, 'latest'])).result,
      expectedEoaBalHex,
    )
    assert.equal(
      (await restarted.rpc('eth_getCode', [contract!.addressHex, 'latest'])).result,
      expectedCodeHex,
    )
    assert.equal(
      (await restarted.rpc('eth_getStorageAt', [contract!.addressHex, SLOT_ONE_KEY, 'latest']))
        .result,
      SLOT_ONE_EXPECTED,
    )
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
    for (const b of node.spine.custodyBuckets ?? []) {
      assert.equal(
        sources[b],
        'ethy',
        `expected bucket 0x${b.toString(16)} to yield to ethy, got ${JSON.stringify(sources)}`,
      )
    }
    assert.isAbove(node.wireCounts().ethySent, 0)
  })

  it('2b. ETHY seeder mid-flight (>=5% on one bucket, 0% on other) keeps >=5% on SNAP and yields <5% to ETHY', async () => {
    const world = await createWorld({
      initialHead: 10_601_200n,
      historyBlocks: 150,
      accountsPerBucket: 12,
    })
    // Serve 4 accounts per SNAP reply so 1 reply advances a 12-account bucket well past 5%
    // (~33% nibble fraction) while keeping it mid-flight (`status !== 'done'`).
    const geth = world.addPeer({
      personality: 'geth-snap',
      holdSnapReplies: true,
      snapMaxAccountsPerReply: 4,
    })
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
    const gapBuckets = [...node.spine.custodySnapGapFillBuckets!]
    const snapBucket = gapBuckets[0]!
    const ethyBucket = gapBuckets[1]!

    // Allow only 1 SNAP reply on `snapBucket` (moves cursor >> 5% while keeping it mid-flight),
    // and keep `ethyBucket` held at 0%.
    world.setSnapMaxRepliesForBucket(geth.id, snapBucket, 1)
    world.setSnapHoldBuckets(geth.id, [ethyBucket])

    await waitFor(
      () =>
        (node.spine.snapBuckets[snapBucket]?.accountsLoaded ?? 0) >= 4 &&
        node.spine.snapBuckets[snapBucket]?.status !== 'done',
      { timeoutMs: 4_500, label: 'snapBucket past 5% mid-flight while still syncing', node },
    )

    // Mid-flight seeder arrives covering ALL buckets:
    // - `snapBucket` is >= 5% in progress -> MUST stay on SNAP (`snap-gap-fill`)
    // - `ethyBucket` is at 0% (< 5%) -> MUST yield immediately to ETHY/0 (`ethy`)
    world.addPeer({ personality: 'ethy-seeder', bucketsBitmask: 0xffff })
    await waitFor(
      () =>
        node.spine.custodySnapGapFillBuckets?.includes(snapBucket) === true &&
        node.spine.custodySnapGapFillBuckets?.includes(ethyBucket) === false,
      { timeoutMs: 3_500, label: 'mid-flight 5% split between SNAP and ETHY', node },
    )

    // Release SNAP cap so `snapBucket` finishes on SNAP while `ethyBucket` finishes on ETHY/0.
    world.setSnapMaxRepliesForBucket(geth.id, snapBucket, undefined)
    world.setSnapHoldBuckets(geth.id, [])

    await waitFor(() => custodyAllDone(node) && !node.activeCapabilities().includes('snap1'), {
      timeoutMs: 6_000,
      label: 'both buckets complete with split provenance',
      node,
    })

    assert.equal(node.spine.custodyBucketSource?.[snapBucket], 'snap-gap-fill')
    assert.equal(node.spine.custodyBucketSource?.[ethyBucket], 'ethy')
  }, 15_000)

  it('3. ethy-only joiner syncs all 3 planes from ethy-seeder with zero SNAP before and after restart', async () => {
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
    assert.isAbove(node.spine.totalAccountsSynced, 0)
    assert.isAbove(node.spine.codesSynced, 0)
    assert.isAbove(node.spine.storageSlotsSynced, 0)

    const custody = node.spine.custodyBuckets ?? []
    let contract: SyntheticWorldAccount | undefined
    for (const b of custody) {
      contract = world.accountsInBucket(b).find((a) => a.code !== undefined)
      if (contract !== undefined) break
    }
    assert.isDefined(contract, 'expected contract in ethy-only custody bucket')

    const expectedBalHex = `0x${contract!.account.balance.toString(16)}`
    const expectedCodeHex = bytesToHex(contract!.code!)
    assert.equal(
      (await node.rpc('eth_getBalance', [contract!.addressHex, 'latest'])).result,
      expectedBalHex,
    )
    assert.equal(
      (await node.rpc('eth_getCode', [contract!.addressHex, 'latest'])).result,
      expectedCodeHex,
    )
    assert.equal(
      (await node.rpc('eth_getStorageAt', [contract!.addressHex, SLOT_ONE_KEY, 'latest'])).result,
      SLOT_ONE_EXPECTED,
    )
    await assertNodeHonesty(node)

    // Restart `--ethy-only` and verify cold reads still serve exact balance, code & storage with zero SNAP.
    const restarted = await node.restart({ ethyOnly: true })
    await reachHeadFollowing(restarted, world)
    await waitFor(() => custodyAllDone(restarted), {
      timeoutMs: 4_500,
      label: 'post-restart ethy-only full peer',
      node: restarted,
    })
    assert.equal(restarted.wireCounts().snapSent, 0)
    assert.equal(
      (await restarted.rpc('eth_getBalance', [contract!.addressHex, 'latest'])).result,
      expectedBalHex,
    )
    assert.equal(
      (await restarted.rpc('eth_getCode', [contract!.addressHex, 'latest'])).result,
      expectedCodeHex,
    )
    assert.equal(
      (await restarted.rpc('eth_getStorageAt', [contract!.addressHex, SLOT_ONE_KEY, 'latest']))
        .result,
      SLOT_ONE_EXPECTED,
    )
    await assertNodeHonesty(restarted)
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

  it('5. 1-hop cold miss resolves via ethy seeder and returns honest -32000 miss without coverage', async () => {
    const world = await createWorld({ initialHead: 10_601_500n, historyBlocks: 150 })
    world.addPeer({ personality: 'geth-snap' })
    const node = await world.bootNode({ onboardingBalWindowBlocks: 12n, custodyEthyGraceMs: 80 })

    await reachHeadFollowing(node, world)
    await waitFor(() => custodyAllDone(node) && !node.activeCapabilities().includes('snap1'), {
      timeoutMs: 4_500,
      label: 'full peer for cold miss',
      node,
    })

    const custodySet = new Set(node.spine.custodyBuckets ?? [])
    const tickerHex = world.tickerAccount().addressHex
    const remoteCandidates: SyntheticWorldAccount[] = []
    for (let b = 0; b < 16; b++) {
      if (custodySet.has(b)) continue
      const row = world.accountsInBucket(b).find((a) => a.addressHex !== tickerHex)
      if (row !== undefined) {
        remoteCandidates.push(row)
        if (remoteCandidates.length >= 2) break
      }
    }
    assert.isAtLeast(remoteCandidates.length, 2, 'expected two non-custody non-ticker accounts')
    const remoteCovered = remoteCandidates[0]!
    const remoteUncovered = remoteCandidates[1]!

    // 1. Before any seeder covers `remoteCovered.bucket`: MUST fail honestly with -32000 (never lie 0x0).
    const beforeSeeder = await node.rpc('eth_getBalance', [remoteCovered.addressHex, 'latest'])
    assert.isDefined(beforeSeeder.error, 'expected -32000 state miss before seeder arrives')
    assert.equal(beforeSeeder.error?.code, -32000)

    const snapBefore = node.wireCounts().snapSent

    // 2. Add an `ethy-seeder` covering ONLY `remoteCovered.bucket`: MUST resolve 1-hop via ETHY/0!
    world.addPeer({ personality: 'ethy-seeder', bucketsBitmask: 1 << remoteCovered.bucket })
    await waitFor(
      async () => {
        const hit = await node.rpc('eth_getBalance', [remoteCovered.addressHex, 'latest'])
        return hit.error === undefined && hit.result !== undefined
      },
      { timeoutMs: 6_000, label: 'cold-miss balance via ETHY', node },
    )

    const hit = await node.rpc('eth_getBalance', [remoteCovered.addressHex, 'latest'])
    assert.equal(hit.result, `0x${remoteCovered.account.balance.toString(16)}`)
    const resolved = node.spine.custodyResolve
    assert.isAbove((resolved?.ethyProof ?? 0) + (resolved?.ethyChunk ?? 0), 0)
    // Cold miss must NEVER re-mount or send `snap/1`.
    assert.equal(node.wireCounts().snapSent, snapBefore)

    // 3. Another non-custody bucket with NO covering seeder MUST STILL return honest -32000.
    const uncoveredMiss = await node.rpc('eth_getBalance', [remoteUncovered.addressHex, 'latest'])
    assert.isDefined(uncoveredMiss.error, 'expected -32000 for uncovered bucket')
    assert.equal(uncoveredMiss.error?.code, -32000)
  })
})
