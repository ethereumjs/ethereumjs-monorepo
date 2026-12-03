import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { BINARY_ACCOUNT_SIZE } from '@ethereumjs/util'
import { assert, describe, it } from 'vitest'

import { DirtyOverlayStore } from '../src/persist/dirtyOverlayStore.ts'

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
})
