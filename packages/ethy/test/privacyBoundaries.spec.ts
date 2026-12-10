import { BeaconLightTransport } from '@ethereumjs/beacon-light'
import { Common } from '@ethereumjs/common'
import type { WorkerPeerSnapshot } from '@ethereumjs/devp2p'
import { createFlatStateManager } from '@ethereumjs/statemanager'
import { createLegacyTx } from '@ethereumjs/tx'
import {
  accountToBinaryAccount,
  bytesToHex,
  bytesToUnprefixedHex,
  createAccount,
  createAddressFromString,
  hexToBytes,
} from '@ethereumjs/util'
import { privateToAddress } from '@ethereumjs/util'
import { keccak_256 } from '@noble/hashes/sha3.js'
import { assert, describe, it } from 'vitest'

import { syncSpineFromClient } from '../src/cl/consensusTracker.ts'
import { classifyClPrivacy, redactUrlCredentials } from '../src/cl/privacy.ts'
import { parseEthyArgs } from '../src/cli/args.ts'
import { pickEthyCustodiansForBucket } from '../src/custody/custodyPeerPick.ts'
import { loadOrAssignCustody, selectCustodyBuckets } from '../src/custody/custodyPlan.ts'
import { activeHardfork, chainConfigForNetwork } from '../src/net/chainHardfork.ts'
import { createSpine } from '../src/spine/createSpine.ts'
import { ETH_NEW_POOLED, ETH_TX } from '../src/txpool/gossip.ts'
import { createEthyTxPool, fullTxRecipientCount } from '../src/txpool/pool.ts'

function mockEthyPeer(id: string, bucket: number, pivot: bigint): WorkerPeerSnapshot {
  const mask = (1 << bucket).toString(16)
  return {
    id,
    caps: ['eth/71'],
    ethySession: true,
    ethyStatus: {
      bucketsBitmask: `0x${mask}`,
      trieBucketsBitmask: `0x${mask}`,
      basePivotBlock: pivot.toString(),
      balEarliestBlock: '1',
      balLatestBlock: pivot.toString(),
    },
  } as WorkerPeerSnapshot
}

describe('privacyBoundaries (WP-24 Track D)', () => {
  it('loadOrAssignCustody heals tampered buckets; --custody parses 2 and 16 only', () => {
    const nodeId = new Uint8Array(64).fill(0xcd)
    const derived = selectCustodyBuckets(nodeId, 2)
    const nodeIdHex = bytesToUnprefixedHex(nodeId)
    const healed = loadOrAssignCustody(
      { custodyNodeId: nodeIdHex, custodyCount: 2, custodyBuckets: [0, 1] },
      nodeId,
      2,
    )
    assert.deepEqual(healed.buckets, derived)
    const kept = loadOrAssignCustody(
      {
        custodyNodeId: nodeIdHex,
        custodyCount: 2,
        custodyBuckets: [...derived],
      },
      nodeId,
      2,
    )
    assert.deepEqual(kept.buckets, derived)
    assert.equal(parseEthyArgs(['node', 'ethy', '--custody', '2', 'sepolia']).custodyCount, 2)
    assert.equal(parseEthyArgs(['node', 'ethy', '--custody', '16', 'sepolia']).custodyCount, 16)
    for (const bad of ['0', '1.5', '0x2', '17']) {
      assert.throws(() => parseEthyArgs(['node', 'ethy', '--custody', bad, 'sepolia']))
    }
  })

  it('pickEthyCustodiansForBucket keeps peers inside the freshness band', () => {
    const peers = [
      mockEthyPeer('a', 3, 1000n),
      mockEthyPeer('b', 3, 980n),
      mockEthyPeer('c', 3, 900n),
    ]
    const list = pickEthyCustodiansForBucket(peers, 3, 'accounts', { freshnessBlocks: 32n })
    assert.equal(list.length, 2)
    assert.equal(list[0]!.id, 'a')
    assert.equal(list[1]!.id, 'b')
  })

  it('fullTxRecipientCount and sqrt fan-out split ETH_TX vs ETH_NEW_POOLED', async () => {
    assert.equal(fullTxRecipientCount(1), 1)
    assert.equal(fullTxRecipientCount(2), 2)
    assert.equal(fullTxRecipientCount(9), 3)
    assert.equal(fullTxRecipientCount(25), 4)
    assert.equal(fullTxRecipientCount(100), 4)
    const chain = chainConfigForNetwork('sepolia')
    const hardfork = activeHardfork(chain)
    const common = new Common({ chain, hardfork })
    const pk = hexToBytes('0x1212121212121212121212121212121212121212121212121212121212121212')
    const sender = createAddressFromString(bytesToHex(privateToAddress(pk)))
    const sm = createFlatStateManager({ common })
    sm.putSnapBinaryAccountsBatch([
      {
        accountHash: keccak_256(sender.bytes),
        binaryAccount: accountToBinaryAccount(
          createAccount({ balance: 10_000_000_000_000_000_000n, nonce: 0n }),
        ),
        address: sender,
      },
    ])
    const peers = Array.from({ length: 9 }, (_, i) => `p${i}`)
    const sent: Array<{ peerId: string; code: number }> = []
    const pool = createEthyTxPool({
      stateManager: sm,
      chain,
      hardfork,
      chainId: 11155111n,
      random: () => 0,
      maintenanceMs: 0,
      getEthPeerIds: () => peers,
      sendEth: (peerId, code) => {
        sent.push({ peerId, code })
      },
    })
    const raw = bytesToHex(
      createLegacyTx(
        {
          nonce: 0n,
          gasPrice: 1_000_000_000n,
          gasLimit: 21_000n,
          to: '0x4444444444444444444444444444444444444444',
          value: 1n,
        },
        { common },
      )
        .sign(pk)
        .serialize(),
    )
    await pool.submitRawTransactionHex(raw)
    const full = sent.filter((s) => s.code === ETH_TX)
    const ann = sent.filter((s) => s.code === ETH_NEW_POOLED)
    assert.equal(full.length, 3)
    assert.equal(ann.length, 6)
    const byPeer = new Map<string, Set<number>>()
    for (const row of sent) {
      const set = byPeer.get(row.peerId) ?? new Set()
      set.add(row.code)
      byPeer.set(row.peerId, set)
    }
    for (const set of byPeer.values()) {
      assert.equal(set.size, 1)
    }
  })

  it('RBF, inclusion cleanup, and maintenance TTL on the tx pool', async () => {
    const chain = chainConfigForNetwork('sepolia')
    const hardfork = activeHardfork(chain)
    const common = new Common({ chain, hardfork })
    const pk = hexToBytes('0x0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f')
    const sender = createAddressFromString(bytesToHex(privateToAddress(pk)))
    const sm = createFlatStateManager({ common })
    const accountHash = keccak_256(sender.bytes)
    sm.putSnapBinaryAccountsBatch([
      {
        accountHash,
        binaryAccount: accountToBinaryAccount(
          createAccount({ balance: 10_000_000_000_000_000_000n, nonce: 0n }),
        ),
        address: sender,
      },
    ])
    const sent: Array<{ code: number }> = []
    const pool = createEthyTxPool({
      stateManager: sm,
      chain,
      hardfork,
      chainId: 11155111n,
      maintenanceMs: 0,
      getEthPeerIds: () => ['p1'],
      sendEth: (_p, code) => {
        sent.push({ code })
      },
    })
    const mk = (gasPrice: bigint) =>
      bytesToHex(
        createLegacyTx(
          {
            nonce: 0n,
            gasPrice,
            gasLimit: 21_000n,
            to: '0x2222222222222222222222222222222222222222',
            value: 1n,
          },
          { common },
        )
          .sign(pk)
          .serialize(),
      )
    const first = await pool.submitRawTransactionHex(mk(2_000_000_000n))
    const hash1 = (first as { result: string }).result
    const under = await pool.submitRawTransactionHex(mk(2_100_000_000n))
    assert.equal(
      (under as { error: { message: string } }).error.message,
      'Replacement transaction underpriced',
    )
    const bump = await pool.submitRawTransactionHex(mk(2_200_000_000n))
    const hash2 = (bump as { result: string }).result
    assert.notEqual(hash2, hash1)
    pool.onBlockIncluded(1n, '0xblock', [hash2])
    assert.isUndefined(pool.getPendingTx(hash1))
    assert.isUndefined(pool.getPendingTx(hash2))
    await pool.submitRawTransactionHex(mk(3_000_000_000n))
    assert.equal(pool.pendingCount(), 1)
    const beforeRebroadcast = sent.length
    pool.runMaintenance(Date.now() + 5_000)
    assert.isAbove(sent.length, beforeRebroadcast)
    pool.runMaintenance(Date.now() + 16 * 60_000)
    assert.equal(pool.pendingCount(), 0)
  })

  it('redactUrlCredentials and classifyClPrivacy; syncSpineFromClient stores redacted endpoint', () => {
    const redacted = redactUrlCredentials('https://user:secret@beacon.example/eth/v1')
    assert.notInclude(redacted, 'user')
    assert.notInclude(redacted, 'secret')
    assert.equal(classifyClPrivacy(['http://127.0.0.1:5052'], true), 'local')
    assert.equal(classifyClPrivacy(['https://beacon.example'], true), 'public_rest')
    assert.equal(classifyClPrivacy([], false), 'p2p_only')
    const spine = createSpine('sepolia', 11155111n)
    syncSpineFromClient(
      spine,
      new Common({ chain: chainConfigForNetwork('sepolia') }),
      {
        getHeadExecution: () => ({
          slot: 1,
          blockNumber: 1,
          blockHash: new Uint8Array(32),
          participantCount: 1,
        }),
        getFinalizedExecution: () => undefined,
      } as never,
      'https://alice:bob@127.0.0.1:5052',
    )
    assert.notInclude(spine.clEndpoint ?? '', 'alice')
    assert.notInclude(spine.clEndpoint ?? '', 'bob')
  })

  it('BeaconLightTransport sends only Accept: application/json on fetch', async () => {
    const chain = chainConfigForNetwork('sepolia')
    const common = new Common({ chain })
    let seenHeaders: HeadersInit | undefined
    const transport = new BeaconLightTransport({
      common,
      endpoints: ['http://127.0.0.1:9'],
      fetchImpl: async (_url, init) => {
        seenHeaders = init?.headers
        return new Response('{}', { status: 404 })
      },
    })
    try {
      await transport.fetchBootstrap(`0x${'00'.repeat(32)}`)
    } catch {
      // expected against dummy server
    }
    assert.isDefined(seenHeaders)
    const h = seenHeaders as Record<string, string>
    const keys = Object.keys(h)
    assert.deepEqual(keys, ['Accept'])
    assert.equal(h.Accept, 'application/json')
  })
})
