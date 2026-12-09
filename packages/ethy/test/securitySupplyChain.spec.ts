import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'

import { assert, describe, it } from 'vitest'

import { validateDownloadUrl } from '../src/ai/downloadUrl.ts'
import { llamaServerAssetForPlatform, validateArchiveEntryPaths } from '../src/ai/llamaServerBin.ts'

describe('[Ethy/security]: supply chain helpers', () => {
  it('validateDownloadUrl() rejects remote http', () => {
    assert.throws(() => validateDownloadUrl('http://evil.example/file'), /https/)
    assert.ok(validateDownloadUrl('http://127.0.0.1:8080/x', { allowHttpLoopback: true }))
  })

  it('validateArchiveEntryPaths() rejects parent traversal', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ethy-archive-'))
    assert.throws(
      () => validateArchiveEntryPaths(['../escape.txt'], dir),
      /traverses parent|escapes destination/,
    )
  })

  it('llamaServerAssetForPlatform() pins 64-hex sha256 on darwin-arm64', () => {
    const asset = llamaServerAssetForPlatform('darwin', 'arm64')
    assert.ok(asset?.sha256)
    assert.match(asset!.sha256, /^[a-f0-9]{64}$/)
  })
})
