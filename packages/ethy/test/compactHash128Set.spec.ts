import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'

import { createFlatStateManager } from '@ethereumjs/statemanager'
import { afterEach, describe, expect, it } from 'vitest'

import { networkGenesisHash } from '../src/net/genesisStatus.ts'
import { CompactHash128Set } from '../src/persist/compactHash128Set.ts'
import { SnapPivotStore } from '../src/persist/snapStore.ts'
import { createSpine } from '../src/spine/createSpine.ts'

describe('CompactHash128Set', () => {
  it('handles zero-prefix keys, high-bit words, hex/bytes interop, duplicates, growth, and clear', () => {
    const set = new CompactHash128Set(16)
    expect(set.size).toBe(0)

    const zero = new Uint8Array(32)
    expect(set.hasBytes(zero)).toBe(false)
    expect(set.addBytes(zero)).toBe(true)
    expect(set.addBytes(zero)).toBe(false)
    expect(set.hasBytes(zero)).toBe(true)
    expect(set.hasHex('00'.repeat(32))).toBe(true)
    expect(set.size).toBe(1)

    const hi = new Uint8Array(32)
    hi.fill(0xff)
    expect(set.addHex(`0x${'ff'.repeat(32)}`)).toBe(true)
    expect(set.hasBytes(hi)).toBe(true)
    expect(set.addBytes(hi)).toBe(false)

    // Force several table doublings across thousands of pseudo-random 32B hashes.
    const inserted: Uint8Array[] = []
    let state = 0x12345678
    const nextByte = () => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0
      return (state >>> 24) & 0xff
    }
    for (let i = 0; i < 5_000; i++) {
      const h = new Uint8Array(32)
      for (let j = 0; j < 32; j++) h[j] = nextByte()
      inserted.push(h)
      expect(set.addBytes(h)).toBe(true)
    }
    expect(set.size).toBe(5_002)

    for (const h of inserted) {
      expect(set.hasBytes(h)).toBe(true)
    }
    const absent = new Uint8Array(32)
    absent[0] = 0xde
    absent[1] = 0xad
    absent[15] = 0xef
    expect(set.hasBytes(absent)).toBe(false)

    set.clear()
    expect(set.size).toBe(0)
    expect(set.hasBytes(zero)).toBe(false)
    expect(set.hasBytes(hi)).toBe(false)
    expect(set.hasBytes(inserted[0]!)).toBe(false)
  })
})

describe('SnapPivotStore zero-thrash resume existence checks', () => {
  const dirs: string[] = []
  afterEach(() => {
    while (dirs.length > 0) {
      fs.rmSync(dirs.pop()!, { recursive: true, force: true })
    }
  })

  it('serves hasPersistedCode and hasPersistedStorageAccount across >64 shards with zero disk reads after loadIntoAsync', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ethy-hash128-'))
    dirs.push(dir)
    const root = new Uint8Array(32).fill(0xab)

    const openStore = () =>
      SnapPivotStore.open({
        dataDir: dir,
        network: 'sepolia',
        chainId: 11155111n,
        genesisHash: networkGenesisHash('sepolia'),
        enabled: true,
      })

    const writer = openStore()
    writer.activatePivot({
      blockNumber: 100n,
      blockHash: new Uint8Array(32),
      stateRoot: root,
    })

    const codeHashes: Uint8Array[] = []
    const accountHashes: Uint8Array[] = []
    const codeEntries: Array<{ codeHash: Uint8Array; code: Uint8Array }> = []
    const storageItems: Array<{
      accountHash: Uint8Array
      slots: Array<{ slotHash: Uint8Array; value: Uint8Array }>
    }> = []

    // Spread entries across 96 distinct shards (> MAX_CACHED_SHARED_CODE_SHARDS = 32).
    for (let shard = 0; shard < 96; shard++) {
      const ch = new Uint8Array(32)
      ch[0] = shard
      ch[1] = 0x55
      ch[15] = shard ^ 0xa5
      codeHashes.push(ch)
      codeEntries.push({ codeHash: ch, code: new Uint8Array([0x60, shard & 0xff]) })

      const ah = new Uint8Array(32)
      ah[0] = shard
      ah[1] = 0x77
      ah[15] = shard ^ 0x3c
      accountHashes.push(ah)
      const slotHash = new Uint8Array(32)
      slotHash[31] = 1
      storageItems.push({
        accountHash: ah,
        slots: [{ slotHash, value: new Uint8Array([shard + 1]) }],
      })
    }

    writer.appendCodeBatch(codeEntries)
    await writer.appendStorageSlotsBatch(storageItems)
    await writer.flushStorageWrites()

    const reader = openStore()
    const spine = createSpine('sepolia', 11155111n)
    const sm = createFlatStateManager()
    await reader.loadIntoAsync(spine, sm)

    // Remove the on-disk shards completely after loadIntoAsync: existence checks must
    // still succeed purely from the zero-GC CompactHash128Set with zero shard-index loads.
    fs.rmSync(path.join(dir, 'networks', 'sepolia', 'code'), { recursive: true, force: true })
    fs.rmSync(path.join(dir, 'networks', 'sepolia', 'pivots', 'ab'.repeat(32), 'storage'), {
      recursive: true,
      force: true,
    })

    for (const ch of codeHashes) {
      expect(reader.hasPersistedCode(ch)).toBe(true)
    }
    for (const ah of accountHashes) {
      expect(reader.hasPersistedStorageAccount(ah)).toBe(true)
    }

    const missing = new Uint8Array(32)
    missing[0] = 0xfe
    missing[1] = 0xed
    expect(reader.hasPersistedCode(missing)).toBe(false)
    expect(reader.hasPersistedStorageAccount(missing)).toBe(false)

    // Zero shard indexes were loaded into V8 Maps during any of the 194 checks.
    const internal = reader as unknown as {
      sharedCodeShardIndex: Map<string, unknown>
      storageEty2Index: Map<string, unknown>
    }
    expect(internal.sharedCodeShardIndex.size).toBe(0)
    expect(internal.storageEty2Index.size).toBe(0)
  })
})
