import { afterEach, assert, describe, it } from 'vitest'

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

function makeRng(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 0x100000000
  }
}

describe('[Ethy/Scenario]: Seeded chaos liveness fuzzing', () => {
  const worlds: ScenarioWorld[] = []

  afterEach(async () => {
    while (worlds.length > 0) {
      const w = worlds.pop()!
      await w.close()
    }
  })

  // 10 deterministic seeds exercising randomized hostile peer churn, head jumps,
  // and mid-flight restarts across solo custody and full-node setups.
  const SEEDS = [101, 202, 303, 404, 505, 606, 707, 808, 909, 1010]

  for (const seed of SEEDS) {
    it(`seed ${seed}: recovers to HEAD_FOLLOWING and closes custody after randomized fault storm`, async () => {
      const rand = makeRng(seed)
      const fullMode = seed % 5 === 0
      const world = await ScenarioWorld.create({
        initialHead: 10_600_200n,
        historyBlocks: 180,
        accountsPerBucket: 2,
      })
      worlds.push(world)

      let node = await world.bootNode({
        custodyCount: fullMode ? 16 : 2,
        extraCoordinatorOpts: fullMode ? { snapBootstrap: true } : undefined,
        onboardingBalWindowBlocks: 8n,
        custodyEthyGraceMs: 80,
      })

      const faultPeerIds: string[] = []
      const steps = 6

      for (let step = 0; step < steps; step++) {
        const roll = rand()
        if (roll < 0.22) {
          // Drop-after-status peer (simulates TOO_MANY_PEERS right after ETH STATUS ok)
          const p = world.addPeer({ personality: 'eth-only', dropAfterEthRequests: 1 })
          faultPeerIds.push(p.id)
        } else if (roll < 0.4) {
          // Empty BLOCK_HEADERS peer
          const p = world.addPeer({ personality: 'geth-snap', emptyHeaderReplies: true })
          faultPeerIds.push(p.id)
        } else if (roll < 0.56) {
          // Empty BAL peer
          const p = world.addPeer({ personality: 'eth-only', emptyBalReplies: true })
          faultPeerIds.push(p.id)
        } else if (roll < 0.72) {
          // Flaky SNAP peer that drops after 1 SNAP reply or sends empty SNAP
          const p = world.addPeer({
            personality: 'geth-snap',
            dropAfterSnapRequests: rand() < 0.5 ? 1 : undefined,
            emptySnapReplies: rand() >= 0.5,
          })
          faultPeerIds.push(p.id)
        } else if (roll < 0.84) {
          // Unverified TCP-only peer churn + block advance
          const p = world.addPeer({ personality: 'unverified-tcp' })
          faultPeerIds.push(p.id)
          await world.advanceChain(1 + Math.floor(rand() * 3))
        } else if (step >= 2 && step <= 4) {
          // Mid-chaos node restart (preserving dataDir)
          node = await node.restart()
        } else if (faultPeerIds.length > 0) {
          const dropId = faultPeerIds.shift()!
          world.removePeer(dropId)
        }

        await new Promise<void>((r) => setTimeout(r, 35))
      }

      // Remove hostile peers and connect 2 healthy geth-snap peers.
      for (const id of faultPeerIds) {
        world.removePeer(id)
      }
      world.addPeer({ personality: 'geth-snap' })
      world.addPeer({ personality: 'geth-snap' })

      // Universal liveness invariant: from ANY scrambled state, the node MUST reach
      // HEAD_FOLLOWING at world.chainHead(), close custody, and satisfy honesty checks.
      await waitFor(
        () =>
          node.spine.phase === 'HEAD_FOLLOWING' &&
          node.spine.lastVerifiedBlockNumber === world.chainHead() &&
          custodyAllDone(node),
        { timeoutMs: 12_000, label: `chaos seed ${seed} liveness recovery` },
      )

      await assertNodeHonesty(node)
      assert.equal(node.spine.lastVerifiedBlockNumber, world.chainHead())
    }, 20_000)
  }
})
