import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { assert, describe, it } from 'vitest'

import {
  assertCustomDownloadDigestPolicy,
  resolveSha256OrAllowUnverified,
  validateDownloadUrl,
} from '../src/ai/downloadUrl.ts'
import {
  LLAMA_CPP_RELEASE_TAG,
  assertManagedLlamaBinaryVerified,
  ensureLlamaServerBin,
  llamaServerAssetForPlatform,
  managedLlamaBinRoot,
  validateArchiveEntryPaths,
  validateTarVerboseLinks,
} from '../src/ai/llamaServerBin.ts'
import { DEFAULT_MANAGED_MODEL_SPEC } from '../src/ai/managedModel.ts'
import { ensureManagedModel } from '../src/ai/modelStore.ts'

describe('[Ethy/security]: supply chain hardening', () => {
  it('validateDownloadUrl() rejects remote http and credentialed URLs', () => {
    assert.throws(() => validateDownloadUrl('http://evil.example/file'), /https/)
    assert.throws(() => validateDownloadUrl('https://user:pass@evil.example/file'), /credentials/)
    assert.throws(() => validateDownloadUrl('ftp://evil.example/file'), /https/)
    assert.throws(() => validateDownloadUrl('http://127.0.0.1:8080/x'), /https/)
    assert.ok(validateDownloadUrl('http://127.0.0.1:8080/x', { allowHttpLoopback: true }))
  })

  it('validateArchiveEntryPaths() rejects parent traversal, absolute paths, drive letters, and NUL', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ethy-archive-'))
    try {
      assert.throws(
        () => validateArchiveEntryPaths(['../escape.txt'], dir),
        /traverses parent|escapes destination/,
      )
      assert.throws(() => validateArchiveEntryPaths(['/etc/passwd'], dir), /absolute path/)
      assert.throws(() => validateArchiveEntryPaths(['C:\\Windows\\win.ini'], dir), /drive path/)
      assert.throws(() => validateArchiveEntryPaths(['ok\0bad'], dir), /NUL/)
      validateArchiveEntryPaths(['llama-b13098/llama-server', 'llama-b13098/llama.dylib'], dir)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('validateTarVerboseLinks() allows internal sibling symlinks and rejects escaping symlinks and hard links', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ethy-links-'))
    const symlinkMode = `${'l'}rwx` + 'r-xr-x'
    try {
      validateTarVerboseLinks(
        [
          `${symlinkMode}  0 runner staff  0 Dec  9 07:31 llama-b13098/llama.0.dylib -> llama.dylib`,
        ],
        dir,
      )
      assert.throws(
        () =>
          validateTarVerboseLinks(
            [`${symlinkMode}  0 runner staff  0 Dec  9 07:31 llama-b13098/evil -> /etc/passwd`],
            dir,
          ),
        /absolute or invalid/,
      )
      assert.throws(
        () =>
          validateTarVerboseLinks(
            [
              `${symlinkMode}  0 runner staff  0 Dec  9 07:31 llama-b13098/evil -> ../../../etc/passwd`,
            ],
            dir,
          ),
        /escapes destination/,
      )
      assert.throws(
        () =>
          validateTarVerboseLinks(
            [
              `${symlinkMode}  0 runner staff  0 Dec  9 07:31 llama-b13098/evil.dll -> C:\\Windows\\system.ini`,
            ],
            dir,
          ),
        /absolute|escapes|invalid/,
      )
      assert.throws(
        () =>
          validateTarVerboseLinks(
            ['hrw-r--r--  0 runner staff  0 Dec  9 07:31 evil link to ../../outside'],
            dir,
          ),
        /escapes destination/,
      )
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('pins 64-hex SHA-256 digests on all 4 official llama.cpp release platforms and default GGUF model', () => {
    assert.equal(LLAMA_CPP_RELEASE_TAG, 'b13098')
    const platforms: Array<[string, string]> = [
      ['darwin', 'arm64'],
      ['darwin', 'x64'],
      ['linux', 'x64'],
      ['win32', 'x64'],
    ]
    for (const [platform, arch] of platforms) {
      const asset = llamaServerAssetForPlatform(platform, arch)
      assert.ok(asset !== undefined, `missing asset for ${platform}-${arch}`)
      assert.equal(asset!.tag, LLAMA_CPP_RELEASE_TAG)
      assert.match(asset!.sha256, /^[a-f0-9]{64}$/)
      assert.ok(asset!.expectedBytes > 1_000_000)
    }
    assert.ok(DEFAULT_MANAGED_MODEL_SPEC.sha256 !== undefined)
    assert.match(DEFAULT_MANAGED_MODEL_SPEC.sha256!, /^[a-f0-9]{64}$/)
  })

  it('custom download URL policy fails closed without SHA-256 or explicit opt-in', () => {
    assert.throws(
      () =>
        assertCustomDownloadDigestPolicy({
          isOfficialUrl: false,
          pinnedSha256: 'a'.repeat(64),
          allowUnverified: false,
          contextLabel: 'test download',
        }),
      /requires ETHY_\*_SHA256/,
    )
    assert.equal(
      assertCustomDownloadDigestPolicy({
        isOfficialUrl: false,
        pinnedSha256: 'a'.repeat(64),
        envSha256: 'b'.repeat(64),
        allowUnverified: false,
        contextLabel: 'test download',
      }),
      'b'.repeat(64),
    )
    assert.equal(
      assertCustomDownloadDigestPolicy({
        isOfficialUrl: false,
        pinnedSha256: 'a'.repeat(64),
        allowUnverified: true,
        contextLabel: 'test download',
      }),
      undefined,
    )
    assert.throws(
      () => resolveSha256OrAllowUnverified({ envSha: 'not-a-sha', contextLabel: 'test' }),
      /64 lowercase hex/,
    )
  })

  it('assertManagedLlamaBinaryVerified() rejects tampered or unverified managed binaries on disk', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ethy-verify-bin-'))
    const prevBinEnv = process.env.ETHY_LLAMA_SERVER_BIN
    const prevAllowEnv = process.env.ETHY_ALLOW_UNVERIFIED_AI_DOWNLOAD
    delete process.env.ETHY_LLAMA_SERVER_BIN
    delete process.env.ETHY_ALLOW_UNVERIFIED_AI_DOWNLOAD
    try {
      const root = managedLlamaBinRoot(dir)
      fs.mkdirSync(root, { recursive: true })
      const binName = process.platform === 'win32' ? 'llama-server.exe' : 'llama-server'
      const binPath = path.join(root, binName)
      fs.writeFileSync(binPath, 'original-binary')

      // Missing .verified.json fails closed unless explicitly opted in
      assert.throws(() => assertManagedLlamaBinaryVerified(dir), /missing a valid \.verified\.json/)
      assertManagedLlamaBinaryVerified(dir, { allowUnverifiedDownload: true })

      // Valid manifest with mismatched binary digest fails closed
      fs.writeFileSync(
        path.join(root, '.verified.json'),
        JSON.stringify({
          tag: LLAMA_CPP_RELEASE_TAG,
          archiveSha256: 'a'.repeat(64),
          binarySha256: 'f'.repeat(64),
          binaryRelPath: binName,
        }),
      )
      assert.throws(() => assertManagedLlamaBinaryVerified(dir), /SHA-256 mismatch/)
    } finally {
      if (prevBinEnv !== undefined) process.env.ETHY_LLAMA_SERVER_BIN = prevBinEnv
      if (prevAllowEnv !== undefined) process.env.ETHY_ALLOW_UNVERIFIED_AI_DOWNLOAD = prevAllowEnv
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('ensureLlamaServerBin() rejects tampered archive bytes before extraction', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ethy-tamper-arc-'))
    const prevBinEnv = process.env.ETHY_LLAMA_SERVER_BIN
    const prevUrlEnv = process.env.ETHY_LLAMA_SERVER_URL
    delete process.env.ETHY_LLAMA_SERVER_BIN
    delete process.env.ETHY_LLAMA_SERVER_URL
    try {
      const fakeFetch = async () => new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 })
      let threw = false
      try {
        await ensureLlamaServerBin({
          dataDir: dir,
          platform: 'darwin',
          arch: 'arm64',
          fetchImpl: fakeFetch as typeof fetch,
        })
      } catch (e) {
        threw = true
        assert.match((e as Error).message, /SHA-256 mismatch/)
      }
      assert.equal(threw, true)
    } finally {
      if (prevBinEnv !== undefined) process.env.ETHY_LLAMA_SERVER_BIN = prevBinEnv
      if (prevUrlEnv !== undefined) process.env.ETHY_LLAMA_SERVER_URL = prevUrlEnv
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('ensureManagedModel() enforces custom URL digest policy and HTTPS requirement', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ethy-model-policy-'))
    const prevUrl = process.env.ETHY_DEFAULT_MODEL_URL
    const prevSha = process.env.ETHY_DEFAULT_MODEL_SHA256
    delete process.env.ETHY_DEFAULT_MODEL_SHA256
    try {
      process.env.ETHY_DEFAULT_MODEL_URL = 'https://mirror.example/custom.gguf'
      let threw = false
      try {
        await ensureManagedModel(DEFAULT_MANAGED_MODEL_SPEC, {
          dataDir: dir,
          useCurl: false,
          fetchImpl: (async () => new Response('GGUF')) as unknown as typeof fetch,
        })
      } catch (e) {
        threw = true
        assert.match((e as Error).message, /requires ETHY_\*_SHA256/)
      }
      assert.equal(threw, true)

      process.env.ETHY_DEFAULT_MODEL_URL = 'http://evil.example/custom.gguf'
      let threwHttp = false
      try {
        await ensureManagedModel(DEFAULT_MANAGED_MODEL_SPEC, {
          dataDir: dir,
          allowUnverifiedDownload: true,
          useCurl: false,
          fetchImpl: (async () => new Response('GGUF')) as unknown as typeof fetch,
        })
      } catch (e) {
        threwHttp = true
        assert.match((e as Error).message, /https/)
      }
      assert.equal(threwHttp, true)
    } finally {
      if (prevUrl !== undefined) process.env.ETHY_DEFAULT_MODEL_URL = prevUrl
      else delete process.env.ETHY_DEFAULT_MODEL_URL
      if (prevSha !== undefined) process.env.ETHY_DEFAULT_MODEL_SHA256 = prevSha
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
