import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'

import { assert, describe, it } from 'vitest'

import {
  ETHY_DATA_FORMAT_VERSION,
  UnsupportedDataDirVersionError,
  ensureDataDirSchema,
} from '../src/persist/dataDirMeta.ts'
import { SnapPivotStore } from '../src/persist/snapStore.ts'
import { loadUserConfig, mergeUserConfig, userConfigFilePath } from '../src/persist/userConfig.ts'

describe('[Ethy/WP-23]: data directory meta & userConfig evolution', () => {
  it('creates formatVersion 3 on empty dir and SnapPivotStore preserves it', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ethy-meta-'))
    try {
      const result = ensureDataDirSchema(dir, { network: 'sepolia' })
      assert.equal(result.action, 'created')
      SnapPivotStore.open({
        dataDir: dir,
        network: 'sepolia',
        chainId: 11155111n,
        genesisHash: `0x${'00'.repeat(32)}`,
        enabled: true,
      })
      const meta = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8'))
      assert.equal(meta.schema, 2)
      assert.equal(meta.formatVersion, ETHY_DATA_FORMAT_VERSION)
      assert.equal(meta.subsystems.trieStore, 2)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('migrates legacy schema 2 without deleting peers.json or tries', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ethy-meta-'))
    try {
      fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ schema: 2 }))
      const netDir = path.join(dir, 'networks', 'sepolia')
      const peers = path.join(netDir, 'peers.json')
      const trieMarker = path.join(netDir, 'tries', 'keep.bin')
      fs.mkdirSync(path.dirname(trieMarker), { recursive: true })
      fs.writeFileSync(peers, '{}')
      fs.writeFileSync(trieMarker, 'ok')
      const result = ensureDataDirSchema(dir, { network: 'sepolia' })
      assert.equal(result.action, 'migrated_legacy')
      assert.deepEqual(result.rebuiltSubsystems, [])
      assert.equal(fs.readFileSync(peers, 'utf8'), '{}')
      assert.isTrue(fs.existsSync(trieMarker))
      const meta = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8'))
      assert.equal(meta.formatVersion, 3)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('throws on newer formatVersion without writing and allows --fresh override while preserving identity', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ethy-meta-'))
    try {
      const metaPath = path.join(dir, 'meta.json')
      const before = JSON.stringify({ schema: 3, formatVersion: 4 })
      fs.writeFileSync(metaPath, before)
      const netDir = path.join(dir, 'networks', 'sepolia')
      const nodeKey = path.join(dir, 'node-key.txt')
      const pivotFile = path.join(netDir, 'pivots', '0xabc', 'pivot.json')
      const triesFile = path.join(netDir, 'tries', 'seg.bin')
      const peersFile = path.join(netDir, 'peers.json')
      fs.mkdirSync(path.dirname(pivotFile), { recursive: true })
      fs.mkdirSync(path.dirname(triesFile), { recursive: true })
      fs.writeFileSync(nodeKey, 'secret-key')
      fs.writeFileSync(pivotFile, '{}')
      fs.writeFileSync(triesFile, 'seg')
      fs.writeFileSync(peersFile, '{}')

      let threw = false
      try {
        ensureDataDirSchema(dir, { network: 'sepolia' })
      } catch (e) {
        threw = e instanceof UnsupportedDataDirVersionError
      }
      assert.isTrue(threw)
      assert.equal(fs.readFileSync(metaPath, 'utf8'), before)
      assert.isFalse(fs.existsSync(`${metaPath}.tmp`))

      const freshRes = ensureDataDirSchema(dir, { network: 'sepolia', fresh: true })
      assert.equal(freshRes.action, 'fresh_override')
      assert.isFalse(fs.existsSync(pivotFile))
      assert.isFalse(fs.existsSync(triesFile))
      assert.isTrue(fs.existsSync(nodeKey))
      assert.isTrue(fs.existsSync(peersFile))
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('selectively rebuilds stale balTail under pivots/*/bal-tail without touching tries', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ethy-meta-'))
    try {
      fs.writeFileSync(
        path.join(dir, 'meta.json'),
        JSON.stringify({
          schema: 2,
          formatVersion: 3,
          subsystems: { snapStore: 2, trieStore: 2, balTail: 0, dirtyOverlay: 1 },
        }),
      )
      const netDir = path.join(dir, 'networks', 'sepolia')
      const balTailFile = path.join(netDir, 'pivots', '0xdead', 'bal-tail', 'manifest.bin')
      const trieFile = path.join(netDir, 'tries', 'keep.bin')
      fs.mkdirSync(path.dirname(balTailFile), { recursive: true })
      fs.mkdirSync(path.dirname(trieFile), { recursive: true })
      fs.writeFileSync(balTailFile, 'old')
      fs.writeFileSync(trieFile, 'keep')

      const res = ensureDataDirSchema(dir, { network: 'sepolia' })
      assert.equal(res.action, 'rebuilt')
      assert.deepEqual(res.rebuiltSubsystems, ['balTail'])
      assert.isFalse(fs.existsSync(balTailFile))
      assert.isTrue(fs.existsSync(trieFile))
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('userConfig protects newer schemaVersion and backs up legacy missing-schemaVersion files', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ethy-cfg-'))
    try {
      const cfgPath = userConfigFilePath(dir)
      fs.mkdirSync(path.dirname(cfgPath), { recursive: true })

      // Newer schemaVersion → read-only, never overwritten.
      const future = JSON.stringify({ schemaVersion: 2, custodyCount: 8 })
      fs.writeFileSync(cfgPath, future)
      const loadedFuture = loadUserConfig(dir)
      assert.strictEqual(loadedFuture.status, 'incompatible')
      assert.isTrue(loadedFuture.readOnly)
      assert.isDefined(loadedFuture.warning)
      const writeRes = mergeUserConfig(dir, { custodyCount: 4 })
      assert.isFalse(writeRes.written)
      assert.equal(fs.readFileSync(cfgPath, 'utf8'), future)

      // Legacy missing schemaVersion → migrates in memory and saves config.json.bak before upgrade.
      const legacy = JSON.stringify({ custodyCount: 6 })
      fs.writeFileSync(cfgPath, legacy)
      const loadedLegacy = loadUserConfig(dir)
      assert.strictEqual(loadedLegacy.status, 'legacy')
      assert.isTrue(loadedLegacy.migratedLegacy)
      assert.equal(loadedLegacy.config?.custodyCount, 6)
      const upgraded = mergeUserConfig(dir, { custodyCount: 8 })
      assert.isTrue(upgraded.written)
      assert.isTrue(fs.existsSync(`${cfgPath}.bak`))
      assert.equal(fs.readFileSync(`${cfgPath}.bak`, 'utf8'), legacy)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
