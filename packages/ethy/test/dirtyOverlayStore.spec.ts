import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { BINARY_ACCOUNT_SIZE } from '@ethereumjs/util'
import { assert, describe, it } from 'vitest'

import { networkGenesisHash } from '../src/net/genesisStatus.ts'
import { DirtyOverlayStore } from '../src/persist/dirtyOverlayStore.ts'
import { buildCustodyFlatStateHooks } from '../src/persist/flatStateCustodyHooks.ts'
import { SnapPivotStore } from '../src/persist/snapStore.ts'

describe('[Ethy/dirtyOverlayStore]', () => {
  it('reloads account and storage rows from jsonl journal', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ethy-dirty-'))
    const journal = path.join(dir, 'dirty-overlay.jsonl')
    const accHex = 'aa'.repeat(32)
    const binary = new Uint8Array(BINARY_ACCOUNT_SIZE).fill(7)
    const storeA = new DirtyOverlayStore(journal)
    storeA.putAccount(accHex, binary, 42)
    storeA.putStorage('bb:cc', new Uint8Array([1, 2, 3]), 43)
    storeA.flushJournal()

    const storeB = new DirtyOverlayStore(journal)
    const loaded = storeB.getAccount(accHex)
    assert.instanceOf(loaded, Uint8Array)
    assert.equal(loaded!.length, BINARY_ACCOUNT_SIZE)
    assert.equal(loaded![0], 7)
    const slot = storeB.getStorage('bb:cc')
    assert.deepEqual(slot, new Uint8Array([1, 2, 3]))
  })

  it('persists tombstones', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ethy-dirty-'))
    const journal = path.join(dir, 'dirty-overlay.jsonl')
    const storeA = new DirtyOverlayStore(journal)
    storeA.putAccount('ff'.repeat(32), undefined, 1)
    storeA.flushJournal()
    const storeB = new DirtyOverlayStore(journal)
    assert.equal(storeB.getAccount('ff'.repeat(32)), 'tombstone')
  })

  it('pruneAccountsBeforeEpoch drops stale rows and rewrites journal', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ethy-dirty-'))
    const journal = path.join(dir, 'dirty-overlay.jsonl')
    const store = new DirtyOverlayStore(journal)
    store.putAccount('11'.repeat(32), new Uint8Array(BINARY_ACCOUNT_SIZE).fill(1), 100)
    store.putAccount('22'.repeat(32), new Uint8Array(BINARY_ACCOUNT_SIZE).fill(2), 2000)
    store.flushJournal()
    store.pruneAccountsBeforeEpoch(1024)
    assert.equal(store.getAccount('11'.repeat(32)), undefined)
    assert.isDefined(store.getAccount('22'.repeat(32)))
    const reloaded = new DirtyOverlayStore(journal)
    assert.equal(reloaded.getAccount('11'.repeat(32)), undefined)
    assert.isDefined(reloaded.getAccount('22'.repeat(32)))
  })

  it('skips dirty overlay persistence for unclosed buckets via shouldPersistBucket', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ethy-dirty-filter-'))
    const snapStore = SnapPivotStore.open({
      dataDir: dir,
      network: 'sepolia',
      chainId: 11155111n,
      genesisHash: networkGenesisHash('sepolia'),
      enabled: true,
    })
    const journal = path.join(dir, 'dirty-overlay.jsonl')
    const overlay = new DirtyOverlayStore(journal)
    // Only bucket 0xb is closed
    const hooks = buildCustodyFlatStateHooks(snapStore, overlay, {
      shouldPersistBucket: (b) => b === 0xb,
    })
    const unclosedAcc = '3a'.padEnd(64, '0')
    const closedAcc = 'b1'.padEnd(64, '0')
    hooks.onEvictDirtyAccount!({
      accountHashHex: unclosedAcc,
      binary: new Uint8Array(BINARY_ACCOUNT_SIZE).fill(3),
      epoch: 100,
    })
    hooks.onEvictDirtyAccount!({
      accountHashHex: closedAcc,
      binary: new Uint8Array(BINARY_ACCOUNT_SIZE).fill(9),
      epoch: 100,
    })
    hooks.onEvictDirtyStorage!({
      storageKey: `${unclosedAcc}:${'01'.repeat(32)}`,
      value: new Uint8Array([1]),
      epoch: 100,
    })
    hooks.onEvictDirtyStorage!({
      storageKey: `${closedAcc}:${'01'.repeat(32)}`,
      value: new Uint8Array([2]),
      epoch: 100,
    })
    overlay.flushJournal()

    assert.equal(overlay.getAccount(unclosedAcc), undefined)
    assert.instanceOf(overlay.getAccount(closedAcc), Uint8Array)
    assert.equal(overlay.getStorage(`${unclosedAcc}:${'01'.repeat(32)}`), undefined)
    assert.deepEqual(overlay.getStorage(`${closedAcc}:${'01'.repeat(32)}`), new Uint8Array([2]))
  })
})
