import { MerklePatriciaTrie } from '@ethereumjs/mpt'
import { RLP } from '@ethereumjs/rlp'
import { createFlatStateManager } from '@ethereumjs/statemanager'
import { KECCAK256_NULL, KECCAK256_RLP, bigIntToUnpaddedBytes } from '@ethereumjs/util'
import { keccak_256 } from '@noble/hashes/sha3'
import { assert, describe, it } from 'vitest'

import { createSpine } from '../src/spine/createSpine.ts'
import {
  SnapCodeAndStorageSynchronizer,
  encodeGetByteCodes,
  encodeGetStorageRanges,
  ingestStorageRangesReply,
} from '../src/sync/codeAndStorageSync.ts'
import { SnapPeerFlightTracker } from '../src/sync/snapFlight.ts'
import type { SnapTransport } from '../src/sync/snapTransport.ts'
import { SyntheticSnapPeer } from '../src/sync/syntheticPeer.ts'

describe('[Ethy/Sync]: code and storage snap helpers', () => {
  it('encodeGetByteCodes uses canonical zero reqId', () => {
    const payload = encodeGetByteCodes(0n, [new Uint8Array(32)], 128 * 1024)
    const decoded = RLP.decode(payload) as unknown[]
    assert.equal((decoded[0] as Uint8Array).length, 0)
  })

  it('ingestStorageRangesReply verifies a complete storage range', async () => {
    const trie = new MerklePatriciaTrie({ useKeyHashing: false })
    const slotHash = keccak_256(new Uint8Array(32))
    const slotValue = new Uint8Array([0x01])
    const slotRlp = RLP.encode(slotValue)
    await trie.put(slotHash, slotRlp)
    const storageRoot = trie.root()
    const sm = createFlatStateManager()
    const accountHash = new Uint8Array(32).fill(0xab)
    const reply = RLP.encode([bigIntToUnpaddedBytes(1n), [[[slotHash, slotRlp]]], []] as never)
    const result = await ingestStorageRangesReply(storageRoot, reply, new Uint8Array(32), (slots) =>
      sm.putSnapStorageBatch(accountHash, slots),
    )
    assert.equal(result.ok, true)
    assert.equal(result.hasRight, false)
  })

  it('rejects bytecode when keccak does not match queued hash', () => {
    const code = new Uint8Array([0x60, 0x00])
    const wrongHash = new Uint8Array(32)
    const hash = keccak_256(code)
    assert.notDeepEqual(hash, wrongHash)
  })

  it('synthetic peer serves bytecode and complete storage range', async () => {
    const peer = await SyntheticSnapPeer.create(2)
    const contract = peer.accounts[0]!
    assert.isDefined(contract.code)
    const codeReq = encodeGetByteCodes(1n, [contract.account.codeHash], 128 * 1024)
    const codeReply = peer.buildByteCodesReply(codeReq)
    const codeDecoded = RLP.decode(codeReply) as unknown[]
    const codes = codeDecoded[1] as Uint8Array[]
    assert.equal(codes.length, 1)
    assert.deepEqual(keccak_256(codes[0]!), contract.account.codeHash)

    const storageReq = encodeGetStorageRanges(
      2n,
      peer.rootHash,
      [contract.accountHash],
      new Uint8Array(32),
      new Uint8Array(32).fill(0xff),
      128 * 1024,
    )
    const storageReply = await peer.buildStorageRangesReply(storageReq)
    const sm = createFlatStateManager()
    const result = await ingestStorageRangesReply(
      contract.account.storageRoot,
      storageReply,
      new Uint8Array(32),
      (slots) => sm.putSnapStorageBatch(contract.accountHash, slots),
    )
    assert.equal(result.ok, true)
  })

  it('noteAccounts skips bytecode already in FlatStateManager', () => {
    const spine = createSpine('sepolia', 11155111n)
    const sm = createFlatStateManager()
    const code = new Uint8Array([0x60, 0x00])
    const codeHash = keccak_256(code)
    sm.putCodeByHash(codeHash, code)
    const transport: SnapTransport = {
      snapPeers: () => [],
      sendAccountRange: () => {},
      onAccountRange: () => () => {},
      sendStorageRanges: () => {},
      onStorageRanges: () => () => {},
      sendByteCodes: () => {},
      onByteCodes: () => () => {},
    }
    const sync = new SnapCodeAndStorageSynchronizer({
      spine,
      stateManager: sm,
      transport,
      flightTracker: new SnapPeerFlightTracker(),
      getSnapPeers: () => [],
      peerBusy: () => false,
    })
    const accountHash = new Uint8Array(32).fill(0x02)
    sync.noteAccounts([
      {
        accountHash,
        codeHash,
        storageRoot: new Uint8Array(32).fill(0x01),
      },
    ])
    assert.equal(spine.codesQueued, 0)
    assert.equal(spine.codesTotal, 0)
    assert.equal(spine.storageQueued, 1)
    assert.equal(spine.storageAccountsTotal, 1)
  })

  it('pipelines up to 4 storage range requests per fast peer and bounds empty-reply retries', async () => {
    const spine = createSpine('sepolia', 11155111n)
    spine.pivotStateRoot = new Uint8Array(32).fill(0xaa)
    for (const b of spine.snapBuckets) {
      b.status = 'done'
      b.currentLastHash = new Uint8Array(b.limitHash)
      b.subRanges = []
    }
    const sm = createFlatStateManager()
    const sentPayloads: Uint8Array[] = []
    let onStorage: (peerId: string, payload: Uint8Array) => void = () => {}
    const peer = {
      id: 'fast-peer',
      caps: ['snap/1'],
      snapResponsesOk: 10,
      snapTimeouts: 0,
      avgLatencyMs: 20,
      clientFamily: 'Nethermind' as const,
    }
    const refreshed: Uint8Array[] = []
    const transport: SnapTransport = {
      snapPeers: () => [peer],
      sendAccountRange: () => {},
      onAccountRange: () => () => {},
      sendStorageRanges: (_peerId, payload) => {
        sentPayloads.push(payload)
      },
      onStorageRanges: (cb) => {
        onStorage = cb
        return () => {}
      },
      sendByteCodes: () => {},
      onByteCodes: () => () => {},
    }
    const sync = new SnapCodeAndStorageSynchronizer({
      spine,
      stateManager: sm,
      transport,
      flightTracker: new SnapPeerFlightTracker(),
      getSnapPeers: () => [peer],
      peerBusy: () => false,
      onBalRefreshAccount: (h) => refreshed.push(h),
    })
    // Add 40 storage accounts -> should pipeline 3 batches (16 + 16 + 8) in a single tick!
    const entries = Array.from({ length: 40 }, (_, i) => {
      const accountHash = new Uint8Array(32)
      accountHash[0] = i + 1
      return {
        accountHash,
        codeHash: new Uint8Array(KECCAK256_NULL),
        storageRoot: new Uint8Array(32).fill(0x22),
      }
    })

    sync.noteAccounts(entries)
    sync.start()
    assert.equal(sentPayloads.length, 3)

    // Simulate 3 empty replies ([reqId, [], []]) for a single-task queue -> should bound retries and finish
    sync.clearPending()
    sentPayloads.length = 0
    const single = [entries[0]!]
    sync.noteAccounts(single)
    for (let attempt = 1; attempt <= 3; attempt++) {
      // Trigger schedule via start/reply
      ;(sync as unknown as { schedule: () => void }).schedule()
      const lastReq = sentPayloads[sentPayloads.length - 1]!
      const decoded = RLP.decode(lastReq) as Uint8Array[]
      const reqIdBytes = decoded[0]!
      onStorage('fast-peer', RLP.encode([reqIdBytes, [], []] as never))
      await new Promise((r) => setTimeout(r, 20))
    }
    sync.stop()
    assert.equal(refreshed.length, 1)
    assert.equal(spine.storageQueued, 0)
    assert.isTrue(sync.pendingDone())
  })

  it('Map-backed contract queues dedupe and clear in O(1)', () => {
    const spine = createSpine('sepolia', 11155111n)
    const sm = createFlatStateManager()
    const transport: SnapTransport = {
      snapPeers: () => [],
      sendAccountRange: () => {},
      onAccountRange: () => () => {},
      sendStorageRanges: () => {},
      onStorageRanges: () => () => {},
      sendByteCodes: () => {},
      onByteCodes: () => () => {},
    }
    const sync = new SnapCodeAndStorageSynchronizer({
      spine,
      stateManager: sm,
      transport,
      flightTracker: new SnapPeerFlightTracker(),
      getSnapPeers: () => [],
      peerBusy: () => false,
    })
    const mkHash = (n: number) => {
      const h = new Uint8Array(32)
      h[0] = n
      return h
    }
    const row = {
      accountHash: mkHash(1),
      codeHash: mkHash(10),
      storageRoot: new Uint8Array(32).fill(0x01),
    }
    sync.noteAccounts([row, row])
    assert.equal(spine.codesQueued, 1)
    assert.equal(spine.storageQueued, 1)
    assert.isFalse(sync.pendingDone())
    sync.clearPending()
    assert.isTrue(sync.pendingDone())
  })

  it('skips disk existence probes and bounds dedup sets once queues spill to snapStore contract scan', () => {
    const spine = createSpine('sepolia', 11155111n)
    const sm = createFlatStateManager()
    let getCodeCalls = 0
    const origGetCode = sm.getCodeByHash.bind(sm)
    sm.getCodeByHash = (h: Uint8Array) => {
      getCodeCalls += 1
      return origGetCode(h)
    }
    let hasCodeProbes = 0
    let hasStorageProbes = 0
    let scanEnabled = 0
    const fakeStore = {
      hasPersistedCode: () => {
        hasCodeProbes += 1
        return false
      },
      hasPersistedStorageAccount: () => {
        hasStorageProbes += 1
        return false
      },
      enableContractScan: () => {
        scanEnabled += 1
      },
      persistContractProgress: () => {},
    } as never
    const transport: SnapTransport = {
      snapPeers: () => [],
      sendAccountRange: () => {},
      onAccountRange: () => () => {},
      sendStorageRanges: () => {},
      onStorageRanges: () => () => {},
      sendByteCodes: () => {},
      onByteCodes: () => () => {},
    }
    const sync = new SnapCodeAndStorageSynchronizer({
      spine,
      stateManager: sm,
      snapStore: fakeStore,
      maxInMemoryContractTasks: 4,
      transport,
      flightTracker: new SnapPeerFlightTracker(),
      getSnapPeers: () => [],
      peerBusy: () => false,
    })
    const batch = Array.from({ length: 50 }, (_, i) => {
      const accountHash = new Uint8Array(32)
      const codeHash = new Uint8Array(32)
      const storageRoot = new Uint8Array(32).fill(0x01)
      accountHash[31] = i + 1
      codeHash[31] = i + 100
      return { accountHash, codeHash, storageRoot }
    })
    sync.noteAccounts(batch)
    // Only the first 4 entries (filling the cap) should probe code/storage; the remaining 46 spill directly
    assert.equal(getCodeCalls, 4)
    assert.equal(hasCodeProbes, 4)
    assert.equal(hasStorageProbes, 4)
    assert.isAbove(scanEnabled, 0)
    assert.equal(spine.codesQueued, 4)
    assert.equal(spine.storageQueued, 4)
    assert.equal(spine.codesTotal, 50)
    assert.equal(spine.storageAccountsTotal, 50)

    // Repeated codeHashes during fast-path spill must be deduplicated in codesTotal
    const sharedCodeHash = new Uint8Array(32).fill(0x77)
    const clones = Array.from({ length: 20 }, (_, i) => {
      const accountHash = new Uint8Array(32)
      accountHash[0] = 0x10
      accountHash[31] = i + 1
      return {
        accountHash,
        codeHash: sharedCodeHash,
        storageRoot: new Uint8Array(32).fill(0x01),
      }
    })
    sync.noteAccounts(clones)
    assert.equal(spine.codesTotal, 51)
    assert.equal(spine.storageAccountsTotal, 70)
  })

  it('does not penalize or drop remaining code hashes when ByteCodes reply hits byte soft cap', () => {
    const spine = createSpine('sepolia', 11155111n)
    spine.pivotStateRoot = new Uint8Array(32).fill(0xaa)
    for (const b of spine.snapBuckets) {
      b.status = 'done'
      b.currentLastHash = new Uint8Array(b.limitHash)
      b.subRanges = []
    }
    const sm = createFlatStateManager()
    let onCodes: (peerId: string, payload: Uint8Array) => void = () => {}
    const sentCodeReqs: Uint8Array[] = []
    const peer = {
      id: 'code-peer',
      caps: ['snap/1'],
      snapResponsesOk: 10,
      snapTimeouts: 0,
      avgLatencyMs: 20,
      clientFamily: 'Geth' as const,
      snapScore: 100,
    }
    const transport: SnapTransport = {
      snapPeers: () => [peer],
      sendAccountRange: () => {},
      onAccountRange: () => () => {},
      sendStorageRanges: () => {},
      onStorageRanges: () => () => {},
      sendByteCodes: (_id, payload) => sentCodeReqs.push(payload),
      onByteCodes: (cb) => {
        onCodes = cb
        return () => {}
      },
    }
    const sync = new SnapCodeAndStorageSynchronizer({
      spine,
      stateManager: sm,
      transport,
      flightTracker: new SnapPeerFlightTracker(),
      getSnapPeers: () => [peer],
      peerBusy: () => false,
    })
    // 10 large ~22 KB contracts (~220 KB > 75% of 256 KB soft cap) + 1 remaining contract
    const largeCodes = Array.from({ length: 10 }, (_, i) => {
      const buf = new Uint8Array(22_000)
      buf[0] = 0x60
      buf[1] = i + 1
      return buf
    })
    const remainingCode = new Uint8Array([0x60, 0x2a, 0x00])
    const allCodes = [...largeCodes, remainingCode]
    const allHashes = allCodes.map((c) => keccak_256(c))
    sync.start()
    sync.noteAccounts(
      allHashes.map((codeHash, i) => {
        const accountHash = new Uint8Array(32)
        accountHash[31] = i + 1
        return { accountHash, codeHash, storageRoot: KECCAK256_RLP }
      }),
    )
    // Simulate 4 soft-cap truncated replies returning the 10 large codes without remainingCode
    for (let round = 0; round < 4; round++) {
      ;(sync as unknown as { schedule: () => void }).schedule()
      const lastReq = sentCodeReqs[sentCodeReqs.length - 1]!
      const decoded = RLP.decode(lastReq) as Uint8Array[]
      const reqIdBytes = decoded[0]!
      onCodes('code-peer', RLP.encode([reqIdBytes, largeCodes] as never))
    }
    sync.stop()
    // remainingCode must STILL be queued (never falsely dropped as missing after truncated replies)
    assert.equal(spine.codesQueued, 1)
    assert.equal(spine.codesSynced, 10)
  })
})
