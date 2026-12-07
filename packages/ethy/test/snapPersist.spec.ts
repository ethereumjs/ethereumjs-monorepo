import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'

import { createFlatStateManager } from '@ethereumjs/statemanager'
import { balSimpleJSON } from '@ethereumjs/testdata'
import {
  type BALJSONBlockAccessList,
  accountToBinaryAccount,
  bytesToHex,
  bytesToUnprefixedHex,
  createAccount,
  createAddressFromString,
  createBlockLevelAccessListFromJSON,
  hexToBigInt,
} from '@ethereumjs/util'
import { assert, describe, it } from 'vitest'

import { networkGenesisHash } from '../src/net/genesisStatus.ts'
import {
  countAccountJournalRecords,
  encodeAccountJournalRecord,
  readAccountJournalFile,
} from '../src/persist/journal.ts'
import {
  STORAGE_BATCH_MAGIC,
  SnapPivotStore,
  snapBucketsUnfinished,
} from '../src/persist/snapStore.ts'
import {
  STORAGE_ETY2_INDEX_RECORD_BYTES,
  storageShardIndexPath,
} from '../src/persist/storageShardEty2.ts'
import { createSnapBuckets, syncBucketCursorFields } from '../src/spine/buckets.ts'
import { createSpine } from '../src/spine/createSpine.ts'

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ethy-snap-'))
}

function segmentJournalKey(origin: Uint8Array): string {
  return bytesToUnprefixedHex(origin).slice(0, 16)
}

function encodeSlabRow(accountHash: Uint8Array, binaryAccount: Uint8Array): Uint8Array {
  const row = new Uint8Array(136)
  row.set(accountHash, 0)
  row.set(binaryAccount, 32)
  return row
}

function openStore(dir: string, network = 'sepolia'): SnapPivotStore {
  return SnapPivotStore.open({
    dataDir: dir,
    network,
    chainId: 11155111n,
    genesisHash: networkGenesisHash(network),
    enabled: true,
  })
}

describe('[Ethy/Persist]: snap pivot store', () => {
  it('resume reopens a done bucket whose cursor is still below the limit', () => {
    const dir = tempDir()
    const root = new Uint8Array(32)
    root[31] = 0xcd
    const store = openStore(dir)
    store.activatePivot({
      blockNumber: 100n,
      blockHash: new Uint8Array(32),
      stateRoot: root,
    })
    const buckets = createSnapBuckets()
    buckets[3]!.status = 'done'
    buckets[4]!.status = 'done'
    buckets[4]!.subRanges = []
    buckets[4]!.currentLastHash = new Uint8Array(buckets[4]!.limitHash)
    store.flushBuckets(buckets)

    const spine = createSpine('sepolia', 11155111n)
    openStore(dir).loadInto(spine, createFlatStateManager())
    assert.equal(spine.snapBuckets[3]!.status, 'pending')
    assert.equal(spine.snapBuckets[4]!.status, 'done')
  })

  it('resume restores accounts and bucket cursor', () => {
    const dir = tempDir()
    const root = new Uint8Array(32)
    root[31] = 0xab
    const store = openStore(dir)
    store.activatePivot({
      blockNumber: 100n,
      blockHash: new Uint8Array(32),
      stateRoot: root,
    })
    const hash = new Uint8Array(32)
    hash[0] = 0x01
    const binary = accountToBinaryAccount(createAccount({ nonce: 1n, balance: 2n }))
    const record = { accountHash: hash, binaryAccount: binary }
    const buckets = createSnapBuckets()
    buckets[0]!.accountsLoaded = 1
    buckets[0]!.status = 'pending'
    store.appendVerifiedRange(0, [record], buckets)

    const spine = createSpine('sepolia', 11155111n)
    const sm = createFlatStateManager()
    const restored = openStore(dir).loadInto(spine, sm)
    assert.equal(restored, 1)
    assert.equal(sm.accountCount(), 1)
    assert.equal(spine.snapBuckets[0]!.accountsLoaded, 1)
    assert.notEqual(spine.snapBuckets[0]!.currentLastHash[0], 0)
    const stored = sm.getBinaryAccountByHash(hash)
    assert.isDefined(stored)
    assert.equal(stored!.length, 104)
  })

  it('drops a torn tail record on read', () => {
    const hash = new Uint8Array(32)
    hash[0] = 0x02
    const rlp = new Uint8Array([0xc0])
    const good = encodeAccountJournalRecord({ accountHash: hash, accountRlp: rlp })
    const torn = new Uint8Array(good.length + 5)
    torn.set(good)
    const { records } = readAccountJournalFile(torn)
    assert.equal(records.length, 1)
    assert.equal(countAccountJournalRecords(torn), 1)
  })

  it('resume notes account journals left on the previous pivot', () => {
    const dir = tempDir()
    const store = openStore(dir)
    const rootA = new Uint8Array(32)
    rootA[31] = 1
    const rootB = new Uint8Array(32)
    rootB[31] = 2
    store.activatePivot({ blockNumber: 10n, blockHash: new Uint8Array(32), stateRoot: rootA })
    const hash = new Uint8Array(32)
    hash[0] = 0x01
    const binary = accountToBinaryAccount(createAccount({ nonce: 1n, balance: 2n }))
    const buckets = createSnapBuckets()
    buckets[0]!.accountsLoaded = 1
    store.appendVerifiedRange(0, [{ accountHash: hash, binaryAccount: binary }], buckets)
    store.activatePivot({ blockNumber: 80n, blockHash: new Uint8Array(32), stateRoot: rootB })

    const spine = createSpine('sepolia', 11155111n)
    const restored = openStore(dir).loadInto(spine, createFlatStateManager())
    assert.equal(restored, 0)
    assert.equal(spine.pivotBlockNumber, 80n)
    assert.deepEqual(spine.pivotCarry, { kind: 'previous', accounts: 1 })
  })

  it('resume ignores a saved count when the previous journal file is missing', () => {
    const dir = tempDir()
    const store = openStore(dir)
    const rootA = new Uint8Array(32)
    rootA[31] = 3
    const rootB = new Uint8Array(32)
    rootB[31] = 4
    store.activatePivot({ blockNumber: 10n, blockHash: new Uint8Array(32), stateRoot: rootA })
    const buckets = createSnapBuckets()
    buckets[0]!.accountsLoaded = 3_000_000
    store.flushBuckets(buckets)
    store.activatePivot({ blockNumber: 80n, blockHash: new Uint8Array(32), stateRoot: rootB })

    const spine = createSpine('sepolia', 11155111n)
    openStore(dir).loadInto(spine, createFlatStateManager())
    assert.isUndefined(spine.pivotCarry)
  })

  it('resume counts a previous journal when the saved count is zero', () => {
    const dir = tempDir()
    const store = openStore(dir)
    const rootA = new Uint8Array(32)
    rootA[31] = 5
    const rootB = new Uint8Array(32)
    rootB[31] = 6
    store.activatePivot({ blockNumber: 10n, blockHash: new Uint8Array(32), stateRoot: rootA })
    const hash = new Uint8Array(32)
    hash[0] = 0x04
    const binary = accountToBinaryAccount(createAccount({ nonce: 1n, balance: 2n }))
    const buckets = createSnapBuckets()
    store.appendVerifiedRange(0, [{ accountHash: hash, binaryAccount: binary }], buckets)
    store.activatePivot({ blockNumber: 80n, blockHash: new Uint8Array(32), stateRoot: rootB })

    const spine = createSpine('sepolia', 11155111n)
    openStore(dir).loadInto(spine, createFlatStateManager())
    assert.deepEqual(spine.pivotCarry, { kind: 'previous', accounts: 1 })
  })

  it('refuses a genesis mismatch without deleting files', () => {
    const dir = tempDir()
    openStore(dir)
    assert.throws(() =>
      SnapPivotStore.open({
        dataDir: dir,
        network: 'sepolia',
        chainId: 11155111n,
        genesisHash: '0xdead',
        enabled: true,
      }),
    )
    assert.isTrue(fs.existsSync(path.join(dir, 'networks', 'sepolia', 'chain.json')))
  })

  it('prune keeps active and previous pivot only', () => {
    const dir = tempDir()
    const store = openStore(dir)
    const mkRoot = (n: number) => {
      const r = new Uint8Array(32)
      r[31] = n
      return r
    }
    store.activatePivot({ blockNumber: 1n, blockHash: new Uint8Array(32), stateRoot: mkRoot(1) })
    store.activatePivot({ blockNumber: 2n, blockHash: new Uint8Array(32), stateRoot: mkRoot(2) })
    store.activatePivot({ blockNumber: 3n, blockHash: new Uint8Array(32), stateRoot: mkRoot(3) })
    const pivotsDir = path.join(dir, 'networks', 'sepolia', 'pivots')
    const names = fs.readdirSync(pivotsDir).sort()
    assert.deepEqual(names, [
      bytesToHex(mkRoot(2)).slice(2).toLowerCase(),
      bytesToHex(mkRoot(3)).slice(2).toLowerCase(),
    ])
  })

  it('snapBucketsUnfinished() reflects open buckets', () => {
    const buckets = createSnapBuckets()
    assert.isTrue(snapBucketsUnfinished(buckets))
    for (const b of buckets) b.status = 'done'
    assert.isFalse(snapBucketsUnfinished(buckets))
  })

  it('sepolia data does not load under mainnet', () => {
    const dir = tempDir()
    const root = new Uint8Array(32)
    root[31] = 0x55
    openStore(dir).activatePivot({
      blockNumber: 1n,
      blockHash: new Uint8Array(32),
      stateRoot: root,
    })
    const mainnetSpine = createSpine('mainnet', 1n)
    const restored = SnapPivotStore.open({
      dataDir: dir,
      network: 'mainnet',
      chainId: 1n,
      genesisHash: networkGenesisHash('mainnet'),
      enabled: true,
    }).loadInto(mainnetSpine, createFlatStateManager())
    assert.equal(restored, 0)
    assert.isUndefined(mainnetSpine.pivotStateRoot)
  })

  it('replayPersistedHealBalJournal applies heal journal on disk', async () => {
    const bal = createBlockLevelAccessListFromJSON(
      balSimpleJSON.filter(
        (entry) =>
          entry.balanceChanges.length > 0 ||
          entry.storageChanges.length > 0 ||
          entry.nonceChanges.length > 0,
      ) as BALJSONBlockAccessList,
    )
    const dir = tempDir()
    const root = new Uint8Array(32)
    root[31] = 0xcd
    const store = openStore(dir)
    store.activatePivot({
      blockNumber: 100n,
      blockHash: new Uint8Array(32),
      stateRoot: root,
    })
    store.appendHealBal(101n, bal.serialize())
    const sm = createFlatStateManager()
    const replayed = await openStore(dir).replayPersistedHealBalJournal(sm)
    assert.equal(replayed, 1)
    const balanceAddr = createAddressFromString('0x2adc25665018aa1fe0e6bc666dac8fc2697ff9ba')
    const account = await sm.getAccount(balanceAddr)
    assert.equal(account?.balance, hexToBigInt('0x01ec30'))
  })

  it('lookup and resume restore multi-cursor segment journals in one nibble', async () => {
    const dir = tempDir()
    const root = new Uint8Array(32)
    root[31] = 0x42
    const store = openStore(dir)
    store.activatePivot({
      blockNumber: 50n,
      blockHash: new Uint8Array(32),
      stateRoot: root,
    })
    const hashA = new Uint8Array(32)
    hashA[0] = 0x01
    const hashB = new Uint8Array(32)
    hashB[0] = 0x0f
    hashB[1] = 0xff
    const binary = accountToBinaryAccount(createAccount({ nonce: 1n, balance: 1n }))
    const buckets = createSnapBuckets()
    await store.appendVerifiedSlabAsync(0, encodeSlabRow(hashA, binary), buckets, 'prefix')
    const segJournal = segmentJournalKey(hashB)
    await store.appendVerifiedSlabAsync(0, encodeSlabRow(hashB, binary), buckets, segJournal)
    buckets[0]!.subRanges = [
      {
        id: 0,
        bucketIndex: 0,
        origin: new Uint8Array(buckets[0]!.startHash),
        limit: hashB,
        journal: 'prefix',
      },
      {
        id: 1,
        bucketIndex: 0,
        origin: hashB,
        limit: new Uint8Array(buckets[0]!.limitHash),
        journal: segJournal,
      },
    ]
    syncBucketCursorFields(buckets[0]!)
    store.flushBuckets(buckets)
    store.maybeFlushMetadata(true)
    await store.drainPendingFlushes()

    const lookupStore = openStore(dir)
    assert.isDefined(lookupStore.lookupBinaryAccountByHash(hashA))
    assert.isDefined(lookupStore.lookupBinaryAccountByHash(hashB))

    const spine = createSpine('sepolia', 11155111n)
    const sm = createFlatStateManager()
    lookupStore.loadInto(spine, sm)
    assert.equal(spine.snapBuckets[0]!.subRanges?.length, 2)
    assert.equal(spine.snapBuckets[0]!.accountsLoaded, 2)

    // Appending after resume must NOT write a duplicate 4-byte magic prefix into `.seg`
    const hashC = new Uint8Array(32)
    hashC[0] = 0x0f
    hashC[1] = 0xff
    hashC[2] = 0x01
    await lookupStore.appendVerifiedSlabAsync(
      0,
      encodeSlabRow(hashC, binary),
      spine.snapBuckets,
      segJournal,
    )
    await lookupStore.drainPendingFlushes()
    assert.isDefined(lookupStore.lookupBinaryAccountByHash(hashC))
  })

  it('lookupCodeByHash reads bytecode from on-disk code shards', async () => {
    const dir = tempDir()
    const store = openStore(dir)
    const root = new Uint8Array(32)
    root[31] = 0xcc
    store.activatePivot({ blockNumber: 1n, blockHash: new Uint8Array(32), stateRoot: root })
    const codeHash = new Uint8Array(32)
    codeHash[0] = 0x0a
    codeHash[31] = 0x01
    const code = new Uint8Array([0x60, 0x00, 0x60, 0x00, 0xfd])
    store.appendCode(codeHash, code)
    await store.drainPendingFlushes()
    const lookup = openStore(dir)
    assert.deepEqual(lookup.lookupCodeByHash(codeHash), code)
  })

  it('sampleAccountsFromDisk fills rows when RAM sample is sparse', async () => {
    const dir = tempDir()
    const root = new Uint8Array(32)
    root[31] = 0xdd
    const store = openStore(dir)
    store.activatePivot({ blockNumber: 2n, blockHash: new Uint8Array(32), stateRoot: root })
    const hash = new Uint8Array(32)
    hash[0] = 0x05
    const binary = accountToBinaryAccount(
      createAccount({ nonce: 2n, balance: 3_000_000_000_000_000_000n }),
    )
    const buckets = createSnapBuckets()
    buckets[5]!.accountsLoaded = 1
    store.appendVerifiedRange(5, [{ accountHash: hash, binaryAccount: binary }], buckets)
    await store.drainPendingFlushes()
    const lookup = openStore(dir)
    const rows = lookup.sampleAccountsFromDisk({ limit: 5, sortByBalanceDesc: true })
    assert.isAtLeast(rows.length, 1)
    assert.equal(bytesToHex(rows[0]!.accountHash), bytesToHex(hash))

    // Also verify prefix browse starts at the beginning of the sorted bucket journal, not the tail
    const hashEarly = new Uint8Array(32)
    hashEarly[0] = 0x50
    hashEarly[1] = 0x10
    const hashLate = new Uint8Array(32)
    hashLate[0] = 0x5f
    hashLate[1] = 0xff
    const dir2 = tempDir()
    const store2 = openStore(dir2)
    store2.activatePivot({ blockNumber: 3n, blockHash: new Uint8Array(32), stateRoot: root })
    store2.appendVerifiedRange(
      5,
      [
        { accountHash: hashEarly, binaryAccount: binary },
        { accountHash: hashLate, binaryAccount: binary },
      ],
      createSnapBuckets(),
    )
    await store2.drainPendingFlushes()
    const lookup2 = openStore(dir2)
    const prefixRows = lookup2.sampleAccountsFromDisk({
      prefixHex: '0x5010',
      limit: 1,
      sortByBalanceDesc: false,
    })
    assert.equal(prefixRows.length, 1)
    assert.equal(bytesToHex(prefixRows[0]!.accountHash), bytesToHex(hashEarly))
  })

  it('lookupStorageByHash reads ETY2-framed storage shards', async () => {
    const dir = tempDir()
    const root = new Uint8Array(32)
    root[0] = 0x01
    const store = openStore(dir)
    store.activatePivot({
      blockNumber: 1n,
      blockHash: new Uint8Array(32),
      stateRoot: root,
    })
    const accountHash = new Uint8Array(32)
    accountHash[0] = 0x0a
    const slotHash = new Uint8Array(32)
    slotHash[31] = 0x01
    const value = new Uint8Array([0xab, 0xcd])
    await store.appendStorageSlots(accountHash, [{ slotHash, value }])
    await store.flushStorageWrites()
    const got = openStore(dir).lookupStorageByHash(accountHash, slotHash)
    assert.isDefined(got)
    assert.deepEqual(got, value)
    const miss = openStore(dir).lookupStorageByHash(accountHash, new Uint8Array(32))
    assert.isUndefined(miss)
  })

  it('loadIntoAsync skips scanning shards when contract-scan.json is done and indexes async when incomplete', async () => {
    const dir = tempDir()
    const root = new Uint8Array(32)
    root[0] = 0x42
    const store = openStore(dir)
    store.activatePivot({
      blockNumber: 10n,
      blockHash: new Uint8Array(32),
      stateRoot: root,
    })
    const accountHash = new Uint8Array(32)
    accountHash[0] = 0x0b
    const slotHash = new Uint8Array(32)
    slotHash[31] = 0x09
    const value = new Uint8Array([0x12, 0x34])
    await store.appendStorageSlots(accountHash, [{ slotHash, value }])
    await store.flushStorageWrites()

    // Incomplete scan: loadIntoAsync indexes storage shards asynchronously
    const storeIncomplete = openStore(dir)
    await storeIncomplete.loadIntoAsync(createSpine('sepolia', 11155111n), createFlatStateManager())
    assert.isTrue(storeIncomplete.hasPersistedStorageAccount(accountHash))
    assert.deepEqual(storeIncomplete.lookupStorageByHash(accountHash, slotHash), value)

    // Completed scan: fast path preserves contractProgress without scanning shards
    const pivotDir = path.dirname(store.activePivotAccountsDir()!)
    fs.writeFileSync(
      path.join(pivotDir, 'contract-scan.json'),
      JSON.stringify({
        done: true,
        codesTotal: 12,
        codesSynced: 12,
        storageAccountsTotal: 7,
        storageAccountsSynced: 7,
        storageSlotsSynced: 99,
      }),
    )
    const storeDone = openStore(dir)
    await storeDone.loadIntoAsync(createSpine('sepolia', 11155111n), createFlatStateManager())
    assert.isFalse(storeDone.contractScanRemaining())
    assert.equal(storeDone.takeContractProgress()?.storageSlotsSynced, 99)
    // Cold lookup still works on demand even without startup shard scan
    assert.deepEqual(storeDone.lookupStorageByHash(accountHash, slotHash), value)
  })

  it('estimateActivePivotBytes returns cached estimate without blocking and refreshes async', async () => {
    const dir = tempDir()
    const root = new Uint8Array(32)
    root[0] = 0x55
    const store = openStore(dir)
    store.activatePivot({
      blockNumber: 12n,
      blockHash: new Uint8Array(32),
      stateRoot: root,
    })
    const accountHash = new Uint8Array(32)
    accountHash[0] = 0x0c
    const slotHash = new Uint8Array(32)
    slotHash[31] = 0x03
    await store.appendStorageSlots(accountHash, [{ slotHash, value: new Uint8Array(64).fill(7) }])
    await store.flushStorageWrites()

    const t0 = Date.now()
    const first = store.estimateActivePivotBytes()
    assert.isBelow(Date.now() - t0, 100)
    assert.isAtLeast(Number(first), 0)
    // Wait briefly for the async background refresh to pick up storage/ bytes
    await new Promise((r) => setTimeout(r, 80))
    const refreshed = store.estimateActivePivotBytes()
    assert.isAbove(Number(refreshed), 64)
  })

  it('ETY2 index grows incrementally on second append, preserves trailing-zero values (1e18), and async/sync lookup agrees', async () => {
    const dir = tempDir()
    const root = new Uint8Array(32)
    root[0] = 0x02
    const store = openStore(dir)
    store.activatePivot({ blockNumber: 3n, blockHash: new Uint8Array(32), stateRoot: root })
    const accountHash = new Uint8Array(32)
    accountHash[0] = 0x0d
    const s1 = new Uint8Array(32)
    s1[31] = 0x01
    const s2 = new Uint8Array(32)
    s2[31] = 0x02
    // 1e18 wei = 0x0de0b6b3a7640000 (contains trailing zero bytes — must NOT be stripped).
    const oneEth = new Uint8Array([0x0d, 0xe0, 0xb6, 0xb3, 0xa7, 0x64, 0x00, 0x00])
    const val256 = new Uint8Array([0x01, 0x00])
    await store.appendStorageSlots(accountHash, [{ slotHash: s1, value: oneEth }])
    // Lookup before second append populates in-memory index, then second append updates it in place.
    assert.deepEqual(store.lookupStorageByHash(accountHash, s1), oneEth)
    await store.appendStorageSlots(accountHash, [{ slotHash: s2, value: val256 }])
    await store.flushStorageWrites()
    assert.deepEqual(store.lookupStorageByHash(accountHash, s2), val256)

    const shard = path.join(store.pivotDirForRoot(bytesToHex(root)), 'storage', 'shard-0d.bin')
    const idx = storageShardIndexPath(shard)
    assert.isTrue(fs.existsSync(idx))
    const idxSize = fs.statSync(idx).size
    assert.isAtLeast(idxSize, 2 * STORAGE_ETY2_INDEX_RECORD_BYTES)

    // Large batch (> 64 rows) exercises bounded binary-search row probes on disk.
    const bigSlots: Array<{ slotHash: Uint8Array; value: Uint8Array }> = []
    for (let i = 10; i < 270; i++) {
      const sh = new Uint8Array(32)
      sh[30] = (i >> 8) & 0xff
      sh[31] = i & 0xff
      bigSlots.push({ slotHash: sh, value: new Uint8Array([i & 0xff, 0x00]) })
    }
    await store.appendStorageSlots(accountHash, bigSlots)
    await store.flushStorageWrites()

    const fresh = openStore(dir)
    fresh.activatePivot({ blockNumber: 3n, blockHash: new Uint8Array(32), stateRoot: root })
    const sync1 = fresh.lookupStorageByHash(accountHash, s1)
    const async1 = await fresh.lookupStorageByHashAsync(accountHash, s1)
    assert.deepEqual(sync1, oneEth)
    assert.deepEqual(async1, oneEth)
    const targetBig = bigSlots[180]!
    assert.deepEqual(fresh.lookupStorageByHash(accountHash, targetBig.slotHash), targetBig.value)
    assert.deepEqual(
      await fresh.lookupStorageByHashAsync(accountHash, targetBig.slotHash),
      targetBig.value,
    )
  })

  it('rebuilds ETY2 index from bin without readFileSync on the shard', async () => {
    const dir = tempDir()
    const root = new Uint8Array(32)
    root[0] = 0x03
    const store = openStore(dir)
    store.activatePivot({ blockNumber: 4n, blockHash: new Uint8Array(32), stateRoot: root })
    const accountHash = new Uint8Array(32)
    accountHash[0] = 0x0e
    const slotHash = new Uint8Array(32)
    slotHash[31] = 0x05
    await store.appendStorageSlots(accountHash, [{ slotHash, value: new Uint8Array([0xee]) }])
    await store.flushStorageWrites()
    const shard = path.join(store.pivotDirForRoot(bytesToHex(root)), 'storage', 'shard-0e.bin')
    const idx = storageShardIndexPath(shard)
    fs.unlinkSync(idx)
    assert.isFalse(fs.existsSync(idx))
    const fresh = openStore(dir)
    fresh.activatePivot({ blockNumber: 4n, blockHash: new Uint8Array(32), stateRoot: root })
    assert.deepEqual(fresh.lookupStorageByHash(accountHash, slotHash), new Uint8Array([0xee]))
    assert.isTrue(fs.existsSync(idx))
    assert.isAtLeast(fs.statSync(idx).size, STORAGE_ETY2_INDEX_RECORD_BYTES)
  })

  it('lookupStorageByHash still serves legacy ETY1 storage batches', () => {
    const dir = tempDir()
    const root = new Uint8Array(32)
    root[0] = 0x04
    const store = openStore(dir)
    store.activatePivot({ blockNumber: 5n, blockHash: new Uint8Array(32), stateRoot: root })
    const accountHash = new Uint8Array(32)
    accountHash[0] = 0x0f
    const slotHash = new Uint8Array(32)
    slotHash[31] = 0x07
    const value = new Uint8Array([0x21])
    const batch = Buffer.alloc(8 + 32 + 36 + value.length)
    batch.set(STORAGE_BATCH_MAGIC, 0)
    batch.writeUInt32BE(1, 4)
    batch.set(accountHash, 8)
    batch.set(slotHash, 40)
    batch.writeUInt32BE(value.length, 72)
    batch.set(value, 76)
    const storageDir = path.join(store.pivotDirForRoot(bytesToHex(root)), 'storage')
    fs.mkdirSync(storageDir, { recursive: true })
    fs.writeFileSync(path.join(storageDir, 'shard-0f.bin'), batch)
    assert.deepEqual(store.lookupStorageByHash(accountHash, slotHash), value)
  })

  it('demo store does not touch disk', () => {
    const dir = tempDir()
    const store = SnapPivotStore.open({
      dataDir: dir,
      network: 'sepolia',
      chainId: 11155111n,
      genesisHash: networkGenesisHash('sepolia'),
      enabled: false,
    })
    const spine = createSpine('sepolia', 11155111n)
    assert.equal(store.loadInto(spine, createFlatStateManager()), 0)
    assert.isFalse(fs.existsSync(path.join(dir, 'meta.json')))
  })

  it('appendVerifiedSlabAsync never injects duplicate magic headers on resume and contract scan recovers from stray mid-file magic', async () => {
    const dir = tempDir()
    const root = new Uint8Array(32).fill(0x55)
    const store1 = openStore(dir)
    const spine1 = createSpine('sepolia', 11155111n)
    store1.activatePivot({ blockNumber: 10n, blockHash: new Uint8Array(32), stateRoot: root })

    const makeRow = (bucketByte: number, idByte: number, codeByte: number): Uint8Array => {
      const row = new Uint8Array(136)
      row[0] = bucketByte
      row[31] = idByte
      // codeHash at offset 32 + 72 = 104
      row[104] = codeByte
      row[135] = idByte
      return row
    }

    const row1 = makeRow(0x30, 0x01, 0xaa)
    await store1.appendVerifiedSlabAsync(3, row1, spine1.snapBuckets, '31542231ff47d454')

    // Reopen store via loadInto (simulating process restart) and append another slab to the SAME segment
    const store2 = openStore(dir)
    const spine2 = createSpine('sepolia', 11155111n)
    store2.loadInto(spine2, createFlatStateManager())
    const row2 = makeRow(0x30, 0x02, 0xbb)
    await store2.appendVerifiedSlabAsync(3, row2, spine2.snapBuckets, '31542231ff47d454')

    const segFile = path.join(
      store2.pivotDirForRoot(bytesToHex(root)),
      'accounts',
      '3.31542231ff47d454.seg',
    )
    const expectedSize = 4 + 2 * 136
    assert.equal(fs.statSync(segFile).size, expectedSize)

    // Now simulate a legacy pre-fix file with a stray 4-byte magic header (0xe34a0003) before row3
    const row3 = makeRow(0x30, 0x03, 0xcc)
    fs.appendFileSync(segFile, Buffer.concat([Buffer.from([0xe3, 0x4a, 0x00, 0x03]), row3]))

    store2.enableContractScan()
    const scanned = store2.nextContractScanBatch(10)
    assert.equal(scanned.length, 3)
    assert.equal(scanned[0]!.codeHash[0], 0xaa)
    assert.equal(scanned[1]!.codeHash[0], 0xbb)
    assert.equal(scanned[2]!.codeHash[0], 0xcc)
  })

  it('resume indexes both sharded networks/code/shard-*.idx and legacy per-file code dirs, and drops ephemeral refresh cursors', async () => {
    const dir = tempDir()
    const root = new Uint8Array(32).fill(0x66)
    const store1 = openStore(dir)
    const spine1 = createSpine('sepolia', 11155111n)
    store1.activatePivot({ blockNumber: 20n, blockHash: new Uint8Array(32), stateRoot: root })

    const codeHashSharded = new Uint8Array(32).fill(0x42)
    const codeSharded = new Uint8Array([0x60, 0x42, 0x00])
    const codeHashLegacy = new Uint8Array(32).fill(0x43)
    const codeLegacy = new Uint8Array([0x60, 0x43, 0x00])
    store1.appendCodeBatch([{ codeHash: codeHashSharded, code: codeSharded }])
    await store1.drainPendingFlushes()
    assert.equal(store1.pendingWriteBytesCount(), 0)

    // Also place a legacy per-file code entry + orphan .tmp file in networks/sepolia/code/43/
    const legacyHex = bytesToHex(codeHashLegacy).slice(2)
    const legacyDir = path.join(store1.sharedCodeDir(), legacyHex.slice(0, 2))
    fs.mkdirSync(legacyDir, { recursive: true })
    fs.writeFileSync(path.join(legacyDir, legacyHex.slice(2)), codeLegacy)
    fs.writeFileSync(path.join(legacyDir, `${legacyHex.slice(2)}.999.1.tmp`), codeLegacy)

    // Attach an ephemeral refresh cursor onto a done bucket and flush buckets.json
    spine1.snapBuckets[8]!.status = 'done'
    spine1.snapBuckets[8]!.subRanges = [
      {
        id: 999,
        bucketIndex: 8,
        origin: new Uint8Array(32).fill(0x81),
        limit: new Uint8Array(32).fill(0x81),
        journal: 'refresh-8181818181818181',
        refresh: true,
      },
    ]
    store1.flushBuckets(spine1.snapBuckets)

    // Reopen asynchronously and confirm both sharded and legacy codes are indexed in Bloom without re-download
    const store2 = openStore(dir)
    const spine2 = createSpine('sepolia', 11155111n)
    await store2.loadIntoAsync(spine2, createFlatStateManager())
    assert.isTrue(store2.hasPersistedCode(codeHashSharded))
    assert.isTrue(store2.hasPersistedCode(codeHashLegacy))
    assert.deepEqual(store2.lookupCodeByHash(codeHashSharded), codeSharded)
    assert.deepEqual(store2.lookupCodeByHash(codeHashLegacy), codeLegacy)
    // Ephemeral refresh cursor was dropped on serialize, so bucket 8 resumes cleanly as done
    assert.equal(spine2.snapBuckets[8]!.status, 'done')
    assert.equal(spine2.snapBuckets[8]!.subRanges?.length ?? 0, 0)
  })

  it('safe contract-scan watermark prevents contract-scan.json from outrunning unfinished tasks', async () => {
    const dir = tempDir()
    const root = new Uint8Array(32).fill(0x77)
    const store = openStore(dir)
    const spine = createSpine('sepolia', 11155111n)
    store.activatePivot({ blockNumber: 25n, blockHash: new Uint8Array(32), stateRoot: root })

    const row = new Uint8Array(136)
    row[0] = 0x80
    row[104] = 0xaa // non-empty codeHash
    await store.appendVerifiedSlabAsync(8, row, spine.snapBuckets)

    store.enableContractScan()
    const startCursor = store.snapshotContractScanCursor()
    assert.isDefined(startCursor)
    // Simulate pulling the last batch (advances read-head to completion) while tasks are still in-flight
    store.setSafeContractScanCursor(startCursor)
    const pulled = store.nextContractScanBatch(10)
    assert.equal(pulled.length, 1)

    const scanPath = path.join(store.pivotDirForRoot(bytesToHex(root)), 'contract-scan.json')
    const savedDuringFlight = JSON.parse(fs.readFileSync(scanPath, 'utf8')) as {
      done?: boolean
      bucket?: number
      byteOffset?: number
    }
    assert.isUndefined(
      savedDuringFlight.done,
      'must not mark scan done while safe watermark is active',
    )
    assert.equal(savedDuringFlight.bucket, startCursor!.bucket)
    assert.equal(savedDuringFlight.byteOffset, startCursor!.byteOffset)

    // Clearing the safe watermark once in-flight tasks finish allows done:true to persist
    store.setSafeContractScanCursor(undefined)
    store.persistContractProgress(1, 1, 0, 0, 0, { force: true })
    const savedAfterDone = JSON.parse(fs.readFileSync(scanPath, 'utf8')) as { done?: boolean }
    assert.isTrue(savedAfterDone.done)
  })

  it('appendStorageSlabBatch emits zero-duplication complete-ref index served by EthyStorageStore', async () => {
    const { EthyStorageStore } = await import('@ethereumjs/devp2p')
    const dir = tempDir()
    const root = new Uint8Array(32).fill(0x99)
    const store = openStore(dir)
    store.activatePivot({ blockNumber: 42n, blockHash: new Uint8Array(32), stateRoot: root })

    const acct = new Uint8Array(32).fill(0x8e)
    const storageRoot = new Uint8Array(32).fill(0x31)
    const slotHash = new Uint8Array(32).fill(0x05)
    const slab = new Uint8Array(64)
    slab.set(slotHash, 0)
    slab[63] = 0x7a

    await store.appendStorageSlabBatch([
      {
        accountHash: acct,
        sortedSlab64B: slab,
        completeMeta: { storageRoot, chunkBlockNumber: 42n },
      },
    ])
    // Immediate read-after-write hits the in-memory coalesce buffer before flush!
    assert.deepEqual(store.lookupStorageByHash(acct, slotHash), new Uint8Array([0x7a]))

    await store.flushStorageWrites()
    // After flush: storage/shard-8e.bin serves local RPC AND complete-ref-8e.idx serves EthyStorageStore
    assert.deepEqual(store.lookupStorageByHash(acct, slotHash), new Uint8Array([0x7a]))
    const chunksDir = store.activePivotStorageChunksDir()
    assert.isDefined(chunksDir)
    assert.isFalse(fs.existsSync(path.join(chunksDir!, 'complete-8e.bin')))
    const ethyStore = new EthyStorageStore()
    ethyStore.setStorageDir(chunksDir!)
    const served = ethyStore.entriesKind2([{ accountHash: acct, storageRoot }], 65_536)
    assert.equal(served.length, 1)
    assert.deepEqual(served[0]!.slotsSlab64B, slab)
  })
})
