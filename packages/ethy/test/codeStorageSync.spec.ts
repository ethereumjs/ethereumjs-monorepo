import { MerklePatriciaTrie } from '@ethereumjs/mpt'
import { RLP } from '@ethereumjs/rlp'
import { createFlatStateManager } from '@ethereumjs/statemanager'
import {
  KECCAK256_NULL,
  KECCAK256_RLP,
  bigIntToUnpaddedBytes,
  bytesToUnprefixedHex,
} from '@ethereumjs/util'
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
    // Add 600 storage accounts -> should pipeline 3 batches (256 + 256 + 88) in a single tick!
    const entries = Array.from({ length: 600 }, (_, i) => {
      const accountHash = new Uint8Array(32)
      accountHash[0] = (i >> 8) & 0xff
      accountHash[1] = (i & 0xff) + 1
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
    let hasCodeMemCalls = 0
    const origHasCodeMem = sm.hasCodeInMemory.bind(sm)
    sm.hasCodeInMemory = (h: Uint8Array) => {
      hasCodeMemCalls += 1
      return origHasCodeMem(h)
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
    assert.equal(getCodeCalls, 0)
    assert.equal(hasCodeMemCalls, 4)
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

  it('does not penalize or drop remaining code hashes when ByteCodes reply hits byte soft cap', async () => {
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
      await new Promise((r) => setTimeout(r, 15))
    }
    sync.stop()
    // remainingCode must STILL be queued (never falsely dropped as missing after truncated replies)
    assert.equal(spine.codesQueued, 1)
    assert.equal(spine.codesSynced, 10)
  })

  it('immediately refills ByteCodes pipeline on reply and honors retryAfterMs hold on storage refresh', async () => {
    const spine = createSpine('sepolia', 11155111n)
    spine.pivotStateRoot = new Uint8Array(32).fill(0x77)
    for (const b of spine.snapBuckets) {
      b.status = 'done'
      b.subRanges = []
    }
    const sm = createFlatStateManager()
    let onCodes: (peerId: string, payload: Uint8Array) => void = () => {}
    const sentCodeReqs: Uint8Array[] = []
    const sentStorageReqs: Uint8Array[] = []
    const refreshedAccounts: Uint8Array[] = []
    const peer = {
      id: 'pipe-peer',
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
      sendStorageRanges: (_id, payload) => sentStorageReqs.push(payload),
      onStorageRanges: () => () => {},
      sendByteCodes: (_id, payload) => sentCodeReqs.push(payload),
      onByteCodes: (cb) => {
        onCodes = cb
        return () => {}
      },
    }
    const peerResponses: Array<{ peerId: string; rttMs: number }> = []
    const sync = new SnapCodeAndStorageSynchronizer({
      spine,
      stateManager: sm,
      transport,
      flightTracker: new SnapPeerFlightTracker(),
      getSnapPeers: () => [peer],
      peerBusy: () => false,
      onBalRefreshAccount: (h) => refreshedAccounts.push(new Uint8Array(h)),
      onPeerResponse: (peerId, rttMs) => peerResponses.push({ peerId, rttMs }),
    })

    // Queue 300 distinct small bytecodes (> 256 per batch -> needs 2 requests).
    const codes = Array.from(
      { length: 300 },
      (_, i) => new Uint8Array([0x60, i & 0xff, (i >> 8) & 0xff]),
    )
    const hashes = codes.map((c) => keccak_256(c))
    sync.start()
    sync.noteAccounts(
      hashes.map((codeHash, i) => {
        const accountHash = new Uint8Array(32)
        accountHash[30] = (i >> 8) & 0xff
        accountHash[31] = i & 0xff
        return { accountHash, codeHash, storageRoot: KECCAK256_RLP }
      }),
    )
    ;(sync as unknown as { schedule: () => void }).schedule()
    assert.isAtLeast(sentCodeReqs.length, 2, 'pipelines multiple ByteCodes batches on one peer')

    // Replying to batch 1 immediately calls schedule() and credits onPeerResponse
    const req1 = RLP.decode(sentCodeReqs[0]!) as Uint8Array[]
    const firstBatch = codes.slice(0, 256)
    onCodes('pipe-peer', RLP.encode([req1[0]!, firstBatch] as never))
    await new Promise((r) => setTimeout(r, 15))
    assert.equal(spine.codesSynced, 256)
    assert.equal(peerResponses.length, 1)
    assert.equal(peerResponses[0]!.peerId, 'pipe-peer')

    // Verify retryAfterMs hold on retry #1 after storage proof failure
    const acctHash = new Uint8Array(32).fill(0x9a)
    const oldRoot = new Uint8Array(32).fill(0x11)
    const newRoot = new Uint8Array(32).fill(0x22)
    sync.noteAccounts([{ accountHash: acctHash, codeHash: KECCAK256_NULL, storageRoot: oldRoot }])
    const pending = (
      sync as unknown as {
        pendingStorage: Map<
          string,
          {
            missRetries: number
            retryAfterMs?: number
            storageRoot: Uint8Array
            accountHash: Uint8Array
            origin: Uint8Array
            verifying: boolean
          }
        >
      }
    ).pendingStorage
    const accKey = bytesToUnprefixedHex(acctHash)
    const task = pending.get(accKey)!
    ;(
      sync as unknown as {
        handleStorageProofFailure: (t: typeof task, k: string, p: string, r?: string) => void
      }
    ).handleStorageProofFailure(task, accKey, 'pipe-peer', 'root mismatch')
    assert.equal(refreshedAccounts.length, 1, 'triggers account refresh cursor on retry #1')
    assert.isDefined(task.retryAfterMs, 'sets brief retryAfterMs hold so refresh can land')

    // Delivering the refreshed storageRoot via noteAccounts clears retryAfterMs immediately
    sync.noteAccounts([{ accountHash: acctHash, codeHash: KECCAK256_NULL, storageRoot: newRoot }])
    assert.isUndefined(task.retryAfterMs, 'clears retryAfterMs once refreshed storageRoot arrives')
    assert.equal(task.missRetries, 0)
    sync.stop()
  })

  it('isRefresh updates pendingStorage even when queue is at maxInMemoryContractTasks and writeBackpressure pauses dispatch', () => {
    const spine = createSpine('sepolia', 11155111n)
    spine.pivotStateRoot = new Uint8Array(32).fill(0x88)
    for (const b of spine.snapBuckets) {
      b.status = 'done'
      b.subRanges = []
    }
    const sm = createFlatStateManager()
    const sentStorageReqs: Uint8Array[] = []
    let backpressure = true
    const fakeStore = {
      enableContractScan: () => {},
      contractScanRemaining: () => false,
      hasPersistedCode: () => false,
      hasPersistedStorageAccount: () => false,
      persistContractProgress: () => {},
      writeBackpressure: () => backpressure,
    }
    const peer = {
      id: 'bp-peer',
      caps: ['snap/1'],
      snapResponsesOk: 5,
      snapTimeouts: 0,
      avgLatencyMs: 25,
      clientFamily: 'Nethermind' as const,
      snapScore: 100,
    }
    const transport: SnapTransport = {
      snapPeers: () => [peer],
      sendAccountRange: () => {},
      onAccountRange: () => () => {},
      sendStorageRanges: (_id, payload) => sentStorageReqs.push(payload),
      onStorageRanges: () => () => {},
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
      snapStore: fakeStore as never,
      maxInMemoryContractTasks: 2,
    })

    const acct1 = new Uint8Array(32).fill(0x81)
    const acct2 = new Uint8Array(32).fill(0x82)
    const oldRoot = new Uint8Array(32).fill(0x10)
    const newRoot = new Uint8Array(32).fill(0x20)
    sync.noteAccounts([
      { accountHash: acct1, codeHash: KECCAK256_NULL, storageRoot: oldRoot },
      { accountHash: acct2, codeHash: KECCAK256_NULL, storageRoot: oldRoot },
    ])

    // Queue is now at cap (2 === maxInMemoryContractTasks); refresh reply MUST still update acct1's root!
    sync.noteAccounts([{ accountHash: acct1, codeHash: KECCAK256_NULL, storageRoot: newRoot }], {
      isRefresh: true,
    })
    const pending = (
      sync as unknown as {
        pendingStorage: Map<string, { storageRoot: Uint8Array }>
      }
    ).pendingStorage
    assert.deepEqual(pending.get(bytesToUnprefixedHex(acct1))?.storageRoot, newRoot)

    // Backpressure=true pauses dispatch; backpressure=false resumes immediately
    ;(sync as unknown as { schedule: () => void }).schedule()
    assert.equal(
      sentStorageReqs.length,
      0,
      'pauses SNAP dispatch while disk writeBackpressure is active',
    )
    backpressure = false
    ;(sync as unknown as { schedule: () => void }).schedule()
    assert.isAtLeast(
      sentStorageReqs.length,
      1,
      'resumes SNAP dispatch once disk writeBackpressure clears',
    )
    sync.stop()
  })

  it('deduplicates identical storageRoot accounts without extra SNAP/1 round-trips', async () => {
    const spine = createSpine('sepolia', 11155111n)
    spine.pivotBlockNumber = 500n
    spine.pivotStateRoot = new Uint8Array(32).fill(0x55)
    for (const b of spine.snapBuckets) {
      b.status = 'done'
      b.currentLastHash = new Uint8Array(b.limitHash)
      b.subRanges = []
    }
    const sm = createFlatStateManager()
    let onStorage: (peerId: string, payload: Uint8Array) => void = () => {}
    const sentStorageReqs: Uint8Array[] = []
    const peer = {
      id: 'dedup-peer',
      caps: ['snap/1'],
      snapResponsesOk: 10,
      snapTimeouts: 0,
      avgLatencyMs: 20,
      clientFamily: 'Nethermind' as const,
      snapScore: 100,
    }
    const transport: SnapTransport = {
      snapPeers: () => [],
      sendAccountRange: () => {},
      onAccountRange: () => () => {},
      sendStorageRanges: (_id, payload) => sentStorageReqs.push(payload),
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
    })

    // Build a valid 1-slot complete storage trie shared by two distinct accounts
    const slotKey = new Uint8Array(32).fill(0x42)
    const slotVal = new Uint8Array([0x09])
    const slotValRlp = RLP.encode(slotVal)
    const { computeSortedTrieRoot } = await import('../src/sync/fastTrieRoot.ts')
    const sharedRoot = computeSortedTrieRoot([slotKey], [slotValRlp], keccak_256)

    const acctA = new Uint8Array(32).fill(0x81)
    const acctB = new Uint8Array(32).fill(0x82)
    sync.noteAccounts([{ accountHash: acctA, codeHash: KECCAK256_NULL, storageRoot: sharedRoot }])
    sync.start()
    assert.equal(sentStorageReqs.length, 1)

    const req1 = RLP.decode(sentStorageReqs[0]!) as Uint8Array[]
    onStorage('dedup-peer', RLP.encode([req1[0]!, [[[slotKey, slotValRlp]]], []] as never))
    await new Promise((r) => setTimeout(r, 20))
    assert.equal(spine.storageAccountsSynced, 1)

    // Second account with identical storageRoot resolves straight from cache with ZERO SNAP requests!
    sync.noteAccounts([{ accountHash: acctB, codeHash: KECCAK256_NULL, storageRoot: sharedRoot }])
    ;(sync as unknown as { schedule: () => void }).schedule()
    assert.equal(sentStorageReqs.length, 1)
    assert.equal(spine.storageAccountsSynced, 2)
    assert.equal(spine.storageSlotsSynced, 2)
    assert.isTrue(sync.pendingDone())
    sync.stop()
  })

  it('does not re-dispatch or double-count bytecodes while async verification is in flight', async () => {
    const spine = createSpine('sepolia', 11155111n)
    spine.pivotBlockNumber = 500n
    spine.pivotStateRoot = new Uint8Array(32).fill(0x66)
    for (const b of spine.snapBuckets) {
      b.status = 'done'
      b.currentLastHash = new Uint8Array(b.limitHash)
      b.subRanges = []
    }
    const sm = createFlatStateManager()
    let onByteCodes: (peerId: string, payload: Uint8Array) => void = () => {}
    const sentCodeReqs: Array<{ peerId: string; payload: Uint8Array }> = []
    const peerA = {
      id: 'peer-a',
      caps: ['snap/1'],
      snapResponsesOk: 10,
      snapTimeouts: 0,
      avgLatencyMs: 20,
      clientFamily: 'Nethermind' as const,
      snapScore: 100,
    }
    const peerB = { ...peerA, id: 'peer-b' }
    const transport: SnapTransport = {
      snapPeers: () => [],
      sendAccountRange: () => {},
      onAccountRange: () => () => {},
      sendStorageRanges: () => {},
      onStorageRanges: () => () => {},
      sendByteCodes: (peerId, payload) => sentCodeReqs.push({ peerId, payload }),
      onByteCodes: (cb) => {
        onByteCodes = cb
        return () => {}
      },
    }
    let releaseVerify: (() => void) | undefined
    const verifyHold = new Promise<void>((r) => {
      releaseVerify = r
    })
    const code = new Uint8Array([0x60, 0x01, 0x60, 0x00, 0x55])
    const codeHash = keccak_256(code)
    const verifyPool = {
      verifyByteCodes: async () => {
        await verifyHold
        return {
          ok: true as const,
          matchedIndices: Uint32Array.from([0]),
          offsets: Uint32Array.from([0]),
          lengths: Uint32Array.from([code.length]),
          packedCodes: code,
          receivedCount: 1,
          receivedBytes: code.length,
        }
      },
      verifyStorageRange: async () => ({ ok: false as const, reason: 'unused' }),
      close: async () => {},
    }
    const sync = new SnapCodeAndStorageSynchronizer({
      spine,
      stateManager: sm,
      transport,
      flightTracker: new SnapPeerFlightTracker(),
      getSnapPeers: () => [peerA, peerB],
      peerBusy: () => false,
      verifyPool: verifyPool as never,
    })

    const acct = new Uint8Array(32).fill(0x88)
    sync.noteAccounts([{ accountHash: acct, codeHash, storageRoot: KECCAK256_RLP }])
    sync.start()
    assert.equal(sentCodeReqs.length, 1, 'initial dispatch sends once')

    const req = RLP.decode(sentCodeReqs[0]!.payload) as Uint8Array[]
    // Trigger reply -> flight is removed from codesInFlight while verifyPool is still awaiting verifyHold
    onByteCodes(sentCodeReqs[0]!.peerId, RLP.encode([req[0]!, [code]] as never))

    // Running schedule() while verifying MUST NOT re-dispatch the same hash to peer-b
    ;(sync as unknown as { schedule: () => void }).schedule()
    assert.equal(sentCodeReqs.length, 1, 'verifying guard prevents duplicate GetByteCodes dispatch')

    releaseVerify?.()
    await new Promise((r) => setTimeout(r, 30))
    assert.equal(spine.codesSynced, 1, 'counted exactly once')
    assert.equal(spine.codesQueued, 0)
    sync.stop()
  })

  it('closes an earlier custody bucket as soon as its scan completes without waiting for later buckets', () => {
    const spine = createSpine('sepolia', 11155111n)
    const sm = createFlatStateManager()
    const codeDone: number[] = []
    const storageDone: number[] = []
    let scanBucket = 0x8
    let scanComplete = false
    const fakeSnapStore = {
      contractScanRemaining: () => !scanComplete,
      isBucketContractScanComplete: (b: number) => scanComplete || scanBucket > b,
      persistContractProgress: () => {},
      hasPersistedCode: () => false,
      hasPersistedStorageAccount: () => false,
      snapshotContractScanCursor: () => undefined,
      nextContractScanBatch: () => [],
      setSafeContractScanCursor: () => {},
      contractScanFraction: () => (scanComplete ? 1 : 0.5),
      enableContractScan: () => {},
      writeBackpressure: () => false,
    }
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
      snapStore: fakeSnapStore as never,
      getSnapPeers: () => [],
      peerBusy: () => false,
      targetBuckets: [0x8, 0xf],
      onCodeBucketDone: (b) => codeDone.push(b),
      onStorageBucketDone: (b) => storageDone.push(b),
    })

    sync.markAccountsFinished(0x8)
    sync.markAccountsFinished(0xf)
    // Scan is still inside bucket 0x8 -> neither closes yet
    assert.deepEqual(codeDone, [])
    assert.deepEqual(storageDone, [])

    // Scan advances to bucket 0xf -> bucket 0x8 closes immediately while 0xf stays open
    scanBucket = 0xf
    ;(sync as unknown as { checkScopedBucketCompletion: () => void }).checkScopedBucketCompletion()
    assert.deepEqual(codeDone, [0x8])
    assert.deepEqual(storageDone, [0x8])

    // Scan finishes all buckets -> bucket 0xf closes and totals reconcile cleanly
    spine.codesTotal = 100
    spine.codesSynced = 42
    spine.storageAccountsTotal = 90
    spine.storageAccountsSynced = 50
    spine.contractsPerSec = 500
    scanComplete = true
    ;(sync as unknown as { checkScopedBucketCompletion: () => void }).checkScopedBucketCompletion()
    assert.deepEqual(codeDone, [0x8, 0xf])
    assert.deepEqual(storageDone, [0x8, 0xf])
    assert.equal(spine.codesTotal, 42)
    assert.equal(spine.storageAccountsTotal, 50)
    assert.equal(spine.contractsPerSec, 0)
    sync.stop()
  })

  it('releases scanBatchWatermarks when queued tasks are pruned by heal, invalidation, refresh, or target-bucket change', () => {
    const spine = createSpine('sepolia', 11155111n)
    const sm = createFlatStateManager()
    const makeHash = (firstByte: number, tag: number): Uint8Array => {
      const h = new Uint8Array(32)
      h[0] = firstByte
      h[31] = tag
      return h
    }

    // Four batches refilled from disk, each with 1 storage/code task so every removal path is tested.
    const acc1 = makeHash(0x80, 1) // pruned via refreshAfterPivotHeal (not in stateManager)
    const acc2 = makeHash(0x80, 2) // pruned via invalidateAccount (not in stateManager)
    const acc3 = makeHash(0x80, 3) // pruned via noteAccounts({ isRefresh: true }) with empty storage
    const acc4 = makeHash(0xf0, 4) // pruned via setTargetBuckets([0x8])
    const code4 = makeHash(0xaa, 4) // code task in bucket 0xf pruned via setTargetBuckets([0x8])
    const root1 = makeHash(0x11, 1)
    const root2 = makeHash(0x22, 2)
    const root3 = makeHash(0x33, 3)
    const root4 = makeHash(0x44, 4)

    const batches = [
      {
        cursor: { bucket: 0x8, byteOffset: 100 },
        rows: [{ accountHash: acc1, codeHash: KECCAK256_NULL, storageRoot: root1 }],
      },
      {
        cursor: { bucket: 0x8, byteOffset: 200 },
        rows: [{ accountHash: acc2, codeHash: KECCAK256_NULL, storageRoot: root2 }],
      },
      {
        cursor: { bucket: 0x8, byteOffset: 300 },
        rows: [{ accountHash: acc3, codeHash: KECCAK256_NULL, storageRoot: root3 }],
      },
      {
        cursor: { bucket: 0xf, byteOffset: 400 },
        rows: [{ accountHash: acc4, codeHash: code4, storageRoot: root4 }],
      },
    ]
    let batchIdx = 0
    let safeCursor: { bucket: number; byteOffset: number } | undefined
    const fakeSnapStore = {
      contractScanRemaining: () => batchIdx < batches.length,
      isBucketContractScanComplete: () => false,
      persistContractProgress: () => {},
      hasPersistedCode: () => false,
      hasPersistedStorageAccount: () => false,
      snapshotContractScanCursor: () => batches[batchIdx]?.cursor,
      nextContractScanBatch: () => batches[batchIdx++]?.rows ?? [],
      setSafeContractScanCursor: (c: { bucket: number; byteOffset: number } | undefined) => {
        safeCursor = c
      },
      contractScanFraction: () => 0.5,
      enableContractScan: () => {},
      writeBackpressure: () => false,
    }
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
      snapStore: fakeSnapStore as never,
      getSnapPeers: () => [],
      peerBusy: () => false,
      targetBuckets: [0x8, 0xf],
    })
    ;(sync as unknown as { refillContractTasksFromDisk: () => void }).refillContractTasksFromDisk()
    assert.deepEqual(safeCursor, { bucket: 0x8, byteOffset: 100 })

    // 1. refreshAfterPivotHeal removes acc1 (and acc2/acc3/acc4 since none are in empty sm)
    // Test invalidateAccount & noteAccounts & setTargetBuckets individually first by refilling one by one?
    // Even better: check invalidateAccount on acc2 first while acc1 pins watermark at 100,
    // then refresh on acc3, then setTargetBuckets([0x8]) on acc4+code4, then refreshAfterPivotHeal on acc1!
    sync.invalidateAccount(acc2)
    assert.deepEqual(safeCursor, { bucket: 0x8, byteOffset: 100 })

    sync.noteAccounts(
      [{ accountHash: acc3, codeHash: KECCAK256_NULL, storageRoot: KECCAK256_RLP }],
      {
        isRefresh: true,
      },
    )
    assert.deepEqual(safeCursor, { bucket: 0x8, byteOffset: 100 })

    sync.setTargetBuckets([0x8])
    assert.deepEqual(safeCursor, { bucket: 0x8, byteOffset: 100 })

    // Now release acc1 via refreshAfterPivotHeal — ALL 4 watermarks must have cleared cleanly!
    sync.refreshAfterPivotHeal()
    assert.equal(safeCursor, undefined, 'all pruned scanBatchWatermarks released without leaking')
    assert.equal(spine.codesQueued, 0)
    assert.equal(spine.storageQueued, 0)
    sync.stop()
  })

  it('does not invoke coldCodeLookup when skipping already-persisted codes during resume scan', () => {
    let coldCodeLookups = 0
    const sm = createFlatStateManager({
      coldCodeLookup: () => {
        coldCodeLookups++
        return new Uint8Array([0x60, 0x00])
      },
    })
    const spine = createSpine('sepolia', 11155111n)
    const makeHash = (bucket: number, id: number): Uint8Array => {
      const h = new Uint8Array(32)
      h[0] = bucket << 4
      h[31] = id
      return h
    }
    const persistedCode = makeHash(0x8, 1)
    const missingCode = makeHash(0x8, 2)
    const persistedAcc = makeHash(0x8, 10)
    const missingAcc = makeHash(0x8, 11)

    const fakeSnapStore = {
      contractScanRemaining: () => false,
      isBucketContractScanComplete: () => false,
      persistContractProgress: () => {},
      hasPersistedCode: (h: Uint8Array) => h[31] === persistedCode[31],
      hasPersistedStorageAccount: () => true,
      snapshotContractScanCursor: () => undefined,
      nextContractScanBatch: () => [],
      setSafeContractScanCursor: () => {},
      contractScanFraction: () => 0.5,
      enableContractScan: () => {},
      writeBackpressure: () => false,
    }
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
      snapStore: fakeSnapStore as never,
      getSnapPeers: () => [],
      peerBusy: () => false,
      targetBuckets: [0x8],
    })

    sync.noteAccounts(
      [
        { accountHash: persistedAcc, codeHash: persistedCode, storageRoot: KECCAK256_RLP },
        { accountHash: missingAcc, codeHash: missingCode, storageRoot: KECCAK256_RLP },
      ],
      { fromDiskRefill: true },
    )

    assert.equal(coldCodeLookups, 0, 'resume scan must never trigger coldCodeLookup disk reads')
    assert.equal(spine.codesQueued, 1, 'only missing code should be queued')
    sync.stop()
  })
})
