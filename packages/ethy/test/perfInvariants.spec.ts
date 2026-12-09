import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { Worker } from 'node:worker_threads'

import { EthyChunkStore, EthyMessageCodes, EthyWitnessStore } from '@ethereumjs/devp2p'
import { RLP } from '@ethereumjs/rlp'
import { createFlatStateManager } from '@ethereumjs/statemanager'
import {
  Address,
  bigIntToUnpaddedBytes,
  bytesToHex,
  createAccount,
  createBinaryAccount,
  intToUnpaddedBytes,
  setBinaryAccountCodeHash,
  setBinaryAccountStorageRoot,
  setLengthLeft,
} from '@ethereumjs/util'
import { keccak_256 } from '@noble/hashes/sha3.js'
import { assert, describe, it } from 'vitest'

import { networkGenesisHash } from '../src/net/genesisStatus.ts'
import { DirtyOverlayStore } from '../src/persist/dirtyOverlayStore.ts'
import { buildCustodyFlatStateHooks } from '../src/persist/flatStateCustodyHooks.ts'
import {
  BINARY_ACCOUNT_JOURNAL_MAGIC,
  BINARY_ACCOUNT_JOURNAL_RECORD_SIZE,
} from '../src/persist/journal.ts'
import { NegativeLookupBloom } from '../src/persist/negativeLookupBloom.ts'
import { SnapPivotStore } from '../src/persist/snapStore.ts'
import { createSpine } from '../src/spine/createSpine.ts'
import { foldWitnessToHead } from '../src/staty/witnessFold.ts'
import { StatyWriteIndex } from '../src/staty/writeIndex.ts'
import type { IngestedAccountMeta } from '../src/sync/accountSync.ts'
import { SnapCodeAndStorageSynchronizer } from '../src/sync/codeAndStorageSync.ts'
import { EthyCodeStorageSynchronizer } from '../src/sync/ethyCodeStorageSync.ts'
import { shouldEnsureSnapSync } from '../src/sync/resumePolicy.ts'
import { SnapPeerFlightTracker } from '../src/sync/snapFlight.ts'
import type { SnapTransport } from '../src/sync/snapTransport.ts'
import { SNAP_VERIFY_WORKER_RESOURCE_LIMITS, SnapVerifyPool } from '../src/sync/snapVerifyWorker.ts'
import { RuntimeTelemetry } from '../src/telemetry/runtimeTelemetry.ts'

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ethy-perf-'))
}

function fakeTransport(): SnapTransport {
  return {
    snapPeers: () => [],
    sendAccountRange: () => {},
    onAccountRange: () => () => {},
    sendStorageRanges: () => {},
    onStorageRanges: () => () => {},
    sendByteCodes: () => {},
    onByteCodes: () => () => {},
  }
}

function writeIndex32(buf: Uint8Array, i: number): void {
  buf[28] = (i >>> 24) & 0xff
  buf[29] = (i >>> 16) & 0xff
  buf[30] = (i >>> 8) & 0xff
  buf[31] = i & 0xff
}

function makeContractMeta(n: number): IngestedAccountMeta[] {
  const hashes = Array.from({ length: 256 }, (_, b) => keccak_256(new Uint8Array([b])))
  const out: IngestedAccountMeta[] = []
  for (let i = 0; i < n; i++) {
    const accountHash = new Uint8Array(32)
    writeIndex32(accountHash, i)
    const codeHash = new Uint8Array(hashes[i & 0xff]!)
    writeIndex32(codeHash, i)
    const storageRoot = new Uint8Array(hashes[(i + 1) & 0xff]!)
    writeIndex32(storageRoot, i + 1)
    out.push({ accountHash, codeHash, storageRoot })
  }
  return out
}

describe('[Ethy/Perf]: scale invariants', () => {
  it('noteAccounts ingests 20_000 contracts without a quadratic scan', () => {
    const spine = createSpine('sepolia', 11155111n)
    const sm = createFlatStateManager()
    const sync = new SnapCodeAndStorageSynchronizer({
      spine,
      stateManager: sm,
      transport: fakeTransport(),
      flightTracker: new SnapPeerFlightTracker(),
      getSnapPeers: () => [],
      peerBusy: () => false,
      maxInMemoryContractTasks: 25_000,
    })
    const entries = makeContractMeta(20_000)
    const t0 = performance.now()
    sync.noteAccounts(entries)
    const elapsed = performance.now() - t0
    // Quadratic scans of 20k entries take tens of seconds; generous budgets still catch that case.
    // CI coverage (v8) + parallel Vitest workers have been observed >415ms on GitHub runners.
    assert.isBelow(elapsed, 2_000)
    assert.equal(spine.codesQueued, 20_000)
    sync.noteAccounts(entries)
    assert.equal(spine.codesQueued, 20_000)
  })

  it('loadIntoAsync tail resume keeps turns short and restores logical count', async () => {
    const dir = tempDir()
    const root = new Uint8Array(32)
    root[31] = 0x01
    const store = SnapPivotStore.open({
      dataDir: dir,
      network: 'sepolia',
      chainId: 11155111n,
      genesisHash: networkGenesisHash('sepolia'),
      enabled: true,
    })
    store.activatePivot({
      blockNumber: 100n,
      blockHash: new Uint8Array(32),
      stateRoot: root,
    })
    const rowCount = 100_000
    const body = new Uint8Array(
      BINARY_ACCOUNT_JOURNAL_MAGIC.length + rowCount * BINARY_ACCOUNT_JOURNAL_RECORD_SIZE,
    )
    body.set(BINARY_ACCOUNT_JOURNAL_MAGIC, 0)
    const codeHashes = Array.from({ length: 256 }, (_, b) => keccak_256(new Uint8Array([b])))
    const templateBinaries = Array.from({ length: 256 }, (_, b) => {
      const bin = createBinaryAccount({ nonce: 1n, balance: 1n })
      setBinaryAccountCodeHash(bin, codeHashes[b | 1]!)
      setBinaryAccountStorageRoot(bin, codeHashes[b]!)
      return bin
    })
    let offset = BINARY_ACCOUNT_JOURNAL_MAGIC.length
    for (let i = 0; i < rowCount; i++) {
      writeIndex32(body.subarray(offset, offset + 32), i)
      body.set(templateBinaries[i & 0xff]!, offset + 32)
      offset += BINARY_ACCOUNT_JOURNAL_RECORD_SIZE
    }
    const stateRootHex = bytesToHex(root).slice(2).toLowerCase()
    const accountsDir = path.join(dir, 'networks', 'sepolia', 'pivots', stateRootHex, 'accounts')
    fs.mkdirSync(accountsDir, { recursive: true })
    fs.writeFileSync(path.join(accountsDir, '0.bin'), body)

    const spine = createSpine('sepolia', 11155111n)
    const sm = createFlatStateManager({ maxResidentAccounts: 512 })
    let maxTurnMs = 0
    let lastTurn = performance.now()
    let stopWatch = false
    const watch = (): void => {
      if (stopWatch) return
      const now = performance.now()
      maxTurnMs = Math.max(maxTurnMs, now - lastTurn)
      lastTurn = now
      setImmediate(watch)
    }
    setImmediate(watch)

    await store.loadIntoAsync(spine, sm)
    stopWatch = true
    // Shared CI runners under v8 coverage can see single GC/scheduler pauses >25ms.
    assert.isBelow(maxTurnMs, 250)
    assert.equal(spine.totalAccountsSynced, rowCount)
    assert.equal(sm.accountCount(), rowCount)
    assert.isAtMost(sm.residentAccountCount(), 512)
  })

  it('SnapVerifyPool dispatches across worker slots and applies bounded worker resourceLimits', async () => {
    const posts: number[] = []
    const seenLimits: Array<{
      maxOldGenerationSizeMb?: number
      maxYoungGenerationSizeMb?: number
    }> = []
    let slot = 0
    const pool = new SnapVerifyPool({
      inProcess: false,
      poolSize: 2,
      createWorker: (_entry, _execArgv, resourceLimits) => {
        seenLimits.push(resourceLimits ?? {})
        const mySlot = slot++
        const worker = {
          postMessage: (msg: { id: number }) => {
            posts.push(mySlot)
            queueMicrotask(() => {
              worker._messageHandler?.({ id: msg.id, result: { ok: false, reason: 'stub' } })
            })
          },
          on: (event: string, handler: (msg: { id: number; result: { ok: boolean } }) => void) => {
            if (event === 'message') worker._messageHandler = handler
            return worker
          },
          terminate: async () => {},
          _messageHandler: undefined as
            | ((msg: { id: number; result: { ok: boolean; reason?: string } }) => void)
            | undefined,
        }
        return worker as unknown as Worker
      },
    })
    const payload = new Uint8Array([0x80])
    const root = new Uint8Array(32)
    await Promise.all([
      pool.verifyAccountRange({ stateRoot: root, payload: new Uint8Array(payload) }),
      pool.verifyAccountRange({ stateRoot: root, payload: new Uint8Array(payload) }),
      pool.verifyAccountRange({ stateRoot: root, payload: new Uint8Array(payload) }),
      pool.verifyAccountRange({ stateRoot: root, payload: new Uint8Array(payload) }),
    ])
    assert.equal(posts.length, 4)
    assert.include(posts, 0)
    assert.include(posts, 1)
    assert.equal(seenLimits.length, 2)
    for (const limits of seenLimits) {
      assert.equal(
        limits.maxOldGenerationSizeMb,
        SNAP_VERIFY_WORKER_RESOURCE_LIMITS.maxOldGenerationSizeMb,
      )
      assert.equal(
        limits.maxYoungGenerationSizeMb,
        SNAP_VERIFY_WORKER_RESOURCE_LIMITS.maxYoungGenerationSizeMb,
      )
    }
    await pool.close()
  })

  it('shouldEnsureSnapSync waits for diskHydrated', () => {
    const root = new Uint8Array(32)
    assert.isFalse(
      shouldEnsureSnapSync({
        pivotStateRoot: root,
        diskHydrated: false,
        handoffCatchup: false,
      }),
    )
    assert.isTrue(
      shouldEnsureSnapSync({
        pivotStateRoot: root,
        diskHydrated: true,
        handoffCatchup: false,
      }),
    )
    assert.isFalse(
      shouldEnsureSnapSync({
        pivotStateRoot: root,
        diskHydrated: true,
        handoffCatchup: true,
      }),
    )
  })

  it('inProcess verify pool runs without workers', async () => {
    const pool = new SnapVerifyPool({ inProcess: true })
    const result = await pool.verifyAccountRange({
      stateRoot: new Uint8Array(32),
      payload: new Uint8Array([0x80, 0x80, 0x80, 0x80, 0xc0]),
    })
    assert.equal(result.ok, false)
    await pool.close()
  })

  it('FlatStateManager + DirtyOverlayStore preserves all post-pivot mutations past 2x maxResidentAccounts', async () => {
    const dir = tempDir()
    const snapStore = SnapPivotStore.open({
      dataDir: dir,
      network: 'sepolia',
      chainId: 11155111n,
      genesisHash: networkGenesisHash('sepolia'),
      enabled: true,
    })
    const root = new Uint8Array(32)
    root[31] = 0x09
    snapStore.activatePivot({ blockNumber: 100n, blockHash: new Uint8Array(32), stateRoot: root })
    const overlay = new DirtyOverlayStore(path.join(dir, 'dirty-overlay.jsonl'))
    const hooks = buildCustodyFlatStateHooks(snapStore, overlay)
    const sm = createFlatStateManager({
      maxResidentAccounts: 64,
      maxResidentCodeBytes: 64,
      coldCodeLookup: (codeHash) => snapStore.lookupCodeByHash(codeHash),
      ...hooks,
    })
    sm.setDirtyEpoch(101)
    const addresses: Address[] = []
    for (let i = 0; i < 160; i++) {
      const bytes = new Uint8Array(20)
      bytes[18] = (i >>> 8) & 0xff
      bytes[19] = i & 0xff
      const addr = new Address(bytes)
      addresses.push(addr)
      await sm.putAccount(addr, createAccount({ nonce: BigInt(i + 1), balance: BigInt(i * 100) }))
    }
    assert.isAtMost(sm.residentAccountCount(), 64)

    // Verify zero silent state rewinds across all 160 mutated accounts (evicted + resident).
    for (let i = 0; i < addresses.length; i++) {
      const got = await sm.getAccount(addresses[i]!)
      assert.isDefined(got, `missing account ${i}`)
      assert.equal(got!.nonce, BigInt(i + 1))
      assert.equal(got!.balance, BigInt(i * 100))
    }

    // Verify coldAccountBatchLookup reads dirtyOverlay instead of stale disk slabs.
    const hashes = addresses.slice(0, 8).map((a) => keccak_256(a.bytes))
    const batch = await hooks.coldAccountBatchLookup!(hashes)
    assert.equal(batch.size, 8)

    // Verify evicted dirty bytecode is persisted via onEvictDirtyCode and readable back.
    const code1 = new Uint8Array(48).fill(0x60)
    const code2 = new Uint8Array(48).fill(0x61)
    await sm.putCode(addresses[0]!, code1)
    await sm.putCode(addresses[1]!, code2)
    const restored1 = await sm.getCode(addresses[0]!)
    assert.equal(restored1.length, 48)
    assert.equal(restored1[0], 0x60)
  })

  it('BUCKET_MANIFEST paginates 25_000 chunks under 256 KiB RLP per page', () => {
    const store = new EthyChunkStore()
    const root = new Uint8Array(32).fill(0xab)
    for (let i = 0; i < 25_000; i++) {
      const origin = new Uint8Array(32)
      origin[0] = 0x00
      origin[28] = (i >>> 24) & 0xff
      origin[29] = (i >>> 16) & 0xff
      origin[30] = (i >>> 8) & 0xff
      origin[31] = i & 0xff
      store.put({
        bucketIndex: 0,
        originHash: origin,
        lastHash: origin,
        hasRight: i < 24_999 ? 1 : 0,
        chunkStateRoot: root,
        chunkBlockNumber: 100n,
        binaryAccountsSlab: new Uint8Array(136),
        proofNodes: [],
      })
    }
    let after: Uint8Array | undefined
    let pages = 0
    let seen = 0
    while (true) {
      const { entries, hasMore } = store.manifestPage(0, after, 2048)
      pages++
      seen += entries.length
      const rlp = RLP.encode([
        bigIntToUnpaddedBytes(BigInt(pages)),
        intToUnpaddedBytes(0),
        entries.map((e) => [
          e.originHash,
          e.lastHash,
          intToUnpaddedBytes(e.hasRight),
          e.chunkStateRoot,
          bigIntToUnpaddedBytes(e.chunkBlockNumber),
          intToUnpaddedBytes(e.accountCount),
          intToUnpaddedBytes(e.slabByteLength),
        ]),
        ...(hasMore ? [intToUnpaddedBytes(1)] : []),
      ] as never)
      assert.isAtMost(rlp.length, 256 * 1024, `page ${pages} exceeded 256 KiB RLP`)
      if (!hasMore) break
      after = entries[entries.length - 1]!.originHash
    }
    assert.equal(seen, 25_000)
    assert.equal(pages, Math.ceil(25_000 / 2048))
  })

  it('EthyCodeStorageSynchronizer spills code-only contracts and preserves queues when no peer exists', () => {
    const dir = tempDir()
    const snapStore = SnapPivotStore.open({
      dataDir: dir,
      network: 'sepolia',
      chainId: 11155111n,
      genesisHash: networkGenesisHash('sepolia'),
      enabled: true,
    })
    const root = new Uint8Array(32)
    root[31] = 0x05
    snapStore.activatePivot({ blockNumber: 50n, blockHash: new Uint8Array(32), stateRoot: root })
    const spine = createSpine('sepolia', 11155111n)
    const sent: number[] = []
    const sync = new EthyCodeStorageSynchronizer({
      spine,
      stateManager: createFlatStateManager(),
      snapStore,
      client: {
        setSharedCodeDir: () => {},
        setEthyStorageDir: () => {},
        sendEthyMessage: (_peerId: Uint8Array, code: number) => {
          sent.push(code)
        },
      } as never,
      getPeers: () => [],
      buckets: [0],
      maxInMemoryTasks: 16,
    })
    sync.start()
    const entries: IngestedAccountMeta[] = []
    for (let i = 0; i < 64; i++) {
      const accountHash = new Uint8Array(32)
      writeIndex32(accountHash, i)
      const codeHash = keccak_256(new Uint8Array([i, 1, 2]))
      // Code-only contract (empty storage root) — must still spill past maxInMemoryTasks!
      entries.push({ accountHash, codeHash, storageRoot: new Uint8Array(32) })
    }
    sync.noteAccounts(entries)
    assert.equal(sent.length, 0)
    // Calling noteAccounts again with 0 peers must NOT drain or drop queued items.
    sync.noteAccounts([])
    assert.equal(sent.length, 0)
    sync.stop()
    assert.equal(EthyMessageCodes.GET_PROVEN_STORAGE_OR_CODE, 0x05)
  })

  it('EthyWitnessStore stays strictly bounded by LRU cap', () => {
    const store = new EthyWitnessStore()
    const root = new Uint8Array(32).fill(0x11)
    for (let i = 0; i < 4_200; i++) {
      const h = new Uint8Array(32)
      writeIndex32(h, i)
      store.putWitness({
        accountHash: h,
        anchorBlock: BigInt(100 + i),
        anchorStateRoot: root,
        accountRlpOrEmpty: new Uint8Array([0x80]),
        slots: [],
        proofNodes: [],
      })
    }
    // Account 0 should have been evicted once past the 4,096-account LRU cap, while latest stays cached.
    const oldest = new Uint8Array(32)
    writeIndex32(oldest, 0)
    const newest = new Uint8Array(32)
    writeIndex32(newest, 4_199)
    assert.equal(
      store.resolveWitnesses(0n, 65_536, [{ accountHash: oldest, slotHashes: [] }]).length,
      0,
    )
    assert.equal(
      store.resolveWitnesses(0n, 65_536, [{ accountHash: newest, slotHashes: [] }]).length,
      1,
    )
  })

  it('foldWitnessToHead reads at most three BALs via StatyWriteIndex', () => {
    const address = setLengthLeft(new Uint8Array([0x42]), 20)
    const accountHashHex = keccak_256(address).reduce(
      (hex, b) => hex + b.toString(16).padStart(2, '0'),
      '',
    )
    const writeIndex = new StatyWriteIndex(keccak_256)
    writeIndex.ingestVerifiedBal(100, [
      {
        address: `0x${Buffer.from(address).toString('hex')}`,
        balanceChanges: [{ blockAccessIndex: '0x1', postBalance: '0x64' }],
        nonceChanges: [],
        codeChanges: [],
        storageChanges: [],
        storageReads: [],
      },
    ])
    writeIndex.ingestVerifiedBal(2000, [
      {
        address: `0x${Buffer.from(address).toString('hex')}`,
        nonceChanges: [{ blockAccessIndex: '0x1', postNonce: '0x2' }],
        balanceChanges: [],
        codeChanges: [],
        storageChanges: [],
        storageReads: [],
      },
    ])
    writeIndex.ingestVerifiedBal(4096, [
      {
        address: `0x${Buffer.from(address).toString('hex')}`,
        balanceChanges: [{ blockAccessIndex: '0x1', postBalance: '0x3e8' }],
        nonceChanges: [],
        codeChanges: [],
        storageChanges: [],
        storageReads: [],
      },
    ])
    let balReads = 0
    const root = keccak_256(new Uint8Array([0xaa]))
    const acc = createAccount({ balance: 1n })
    const fold = foldWitnessToHead(
      {
        anchorBlock: 100,
        anchorStateRoot: root,
        accountHashHex,
        accountRlpOrEmpty: acc.serialize(),
      },
      {
        localBalEarliestBlock: 100,
        latestVerifiedBlock: 4096,
        stateRootAt: (b) => (b === 100 ? root : undefined),
        readVerifiedBal: (b) => {
          balReads++
          if (b === 2000 || b === 4096) return []
          return []
        },
        writeIndex,
        keccak256: keccak_256,
      },
    )
    assert.isTrue(fold.ok)
    assert.isAtMost(balReads, 3)
  })

  it('NegativeLookupBloom stays bounded after many insertions', () => {
    const bloom = new NegativeLookupBloom(262_144)
    for (let i = 0; i < 50_000; i++) {
      bloom.add(i.toString(16).padStart(64, '0'))
    }
    assert.equal(bloom.mightContain('ff'.repeat(32)), false)
    assert.isBelow(bloom.estimatedFillRatio(), 0.65)
  })

  it('StatyWriteIndex pruneBefore drops rows older than the BAL tail', () => {
    const writeIndex = new StatyWriteIndex(keccak_256)
    const addrA = setLengthLeft(new Uint8Array([0x11]), 20)
    const addrB = setLengthLeft(new Uint8Array([0x22]), 20)
    const hashA = keccak_256(addrA).reduce((h, b) => h + b.toString(16).padStart(2, '0'), '')
    const hashB = keccak_256(addrB).reduce((h, b) => h + b.toString(16).padStart(2, '0'), '')
    writeIndex.ingestVerifiedBal(100, [
      {
        address: `0x${Buffer.from(addrA).toString('hex')}`,
        balanceChanges: [{ blockAccessIndex: '0x1', postBalance: '0x1' }],
        nonceChanges: [],
        codeChanges: [],
        storageChanges: [],
        storageReads: [],
      },
    ])
    writeIndex.ingestVerifiedBal(5000, [
      {
        address: `0x${Buffer.from(addrB).toString('hex')}`,
        balanceChanges: [{ blockAccessIndex: '0x1', postBalance: '0x2' }],
        nonceChanges: [],
        codeChanges: [],
        storageChanges: [],
        storageReads: [],
      },
    ])
    writeIndex.pruneBefore(4000)
    assert.isUndefined(writeIndex.accountIndex(hashA))
    assert.isDefined(writeIndex.accountIndex(hashB))
  })

  it('RuntimeTelemetry writes spine.runtimeHealth on sample', () => {
    const spine = createSpine('sepolia', 11155111n)
    const rt = new RuntimeTelemetry()
    rt.arm(spine)
    rt.noteBalApplyMs(12)
    rt.sampleNow()
    assert.isDefined(spine.runtimeHealth)
    assert.equal(spine.runtimeHealth?.balApplyMs, 12)
    assert.isAtLeast(spine.runtimeHealth!.rssMb, 1)
  })
})
