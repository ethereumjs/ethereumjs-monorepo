import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'

import { assert, describe, it } from 'vitest'

import {
  ETHY_DATA_FORMAT_VERSION,
  UnsupportedDataDirVersionError,
  ensureDataDirSchema,
} from '../src/persist/dataDirMeta.ts'

describe('[Ethy/WP-23]: data directory meta', () => {
  it('creates formatVersion 3 on empty dir', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ethy-meta-'))
    const result = ensureDataDirSchema(dir, { network: 'sepolia' })
    assert.equal(result.action, 'created')
    const meta = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8'))
    assert.equal(meta.schema, 2)
    assert.equal(meta.formatVersion, ETHY_DATA_FORMAT_VERSION)
  })

  it('migrates legacy schema 2 without deleting peers.json', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ethy-meta-'))
    fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ schema: 2 }))
    const peers = path.join(dir, 'networks', 'sepolia', 'peers.json')
    fs.mkdirSync(path.dirname(peers), { recursive: true })
    fs.writeFileSync(peers, '{}')
    const result = ensureDataDirSchema(dir, { network: 'sepolia' })
    assert.equal(result.action, 'migrated_legacy')
    assert.equal(fs.readFileSync(peers, 'utf8'), '{}')
    const meta = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8'))
    assert.equal(meta.formatVersion, 3)
  })

  it('throws on newer formatVersion without writing', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ethy-meta-'))
    const metaPath = path.join(dir, 'meta.json')
    const before = JSON.stringify({ schema: 2, formatVersion: 4 })
    fs.writeFileSync(metaPath, before)
    let threw = false
    try {
      ensureDataDirSchema(dir, { network: 'sepolia' })
    } catch (e) {
      threw = e instanceof UnsupportedDataDirVersionError
    }
    assert.isTrue(threw)
    assert.equal(fs.readFileSync(metaPath, 'utf8'), before)
    assert.isFalse(fs.existsSync(`${metaPath}.tmp`))
  })
})
