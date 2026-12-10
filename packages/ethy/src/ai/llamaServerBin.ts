import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { EthereumJSErrorWithoutCode } from '@ethereumjs/util'

import { writeJSONAtomicDurable } from '../persist/atomicFile.ts'
import { resolveEthyDataDir } from '../persist/ethyDataRoot.ts'

import { downloadWithCurl, isCurlAvailable, sha256FileHexAsync } from './curlDownload.ts'
import {
  assertCustomDownloadDigestPolicy,
  resolveSha256OrAllowUnverified,
  validateDownloadUrl,
} from './downloadUrl.ts'

import type { ReadableStream as NodeWebReadableStream } from 'node:stream/web'
import type { ModelDownloadProgress } from './modelStore.ts'

export const LLAMA_CPP_RELEASE_TAG = 'b13098'

export type LlamaServerReleaseAsset = {
  tag: string
  filename: string
  url: string
  expectedBytes: number
  sha256: string
  archiveKind: 'tar.gz' | 'zip'
}

const RELEASE_ASSETS: Record<string, LlamaServerReleaseAsset> = {
  'darwin-arm64': {
    tag: LLAMA_CPP_RELEASE_TAG,
    filename: `llama-${LLAMA_CPP_RELEASE_TAG}-bin-macos-arm64.tar.gz`,
    url: `https://github.com/ggml-org/llama.cpp/releases/download/${LLAMA_CPP_RELEASE_TAG}/llama-${LLAMA_CPP_RELEASE_TAG}-bin-macos-arm64.tar.gz`,
    expectedBytes: 17_239_529,
    sha256: '2a67bba7a36e5be7a5ce371c7b78e6825ea11fc65e5c6d660bc57e7b8e4a087c',
    archiveKind: 'tar.gz',
  },
  'darwin-x64': {
    tag: LLAMA_CPP_RELEASE_TAG,
    filename: `llama-${LLAMA_CPP_RELEASE_TAG}-bin-macos-x64.tar.gz`,
    url: `https://github.com/ggml-org/llama.cpp/releases/download/${LLAMA_CPP_RELEASE_TAG}/llama-${LLAMA_CPP_RELEASE_TAG}-bin-macos-x64.tar.gz`,
    expectedBytes: 12_819_701,
    sha256: '4c7a54face5d5a35f72b16c0b99ecd2acc711cd92da7057f0969540b98c9cb04',
    archiveKind: 'tar.gz',
  },
  'linux-x64': {
    tag: LLAMA_CPP_RELEASE_TAG,
    filename: `llama-${LLAMA_CPP_RELEASE_TAG}-bin-ubuntu-x64.tar.gz`,
    url: `https://github.com/ggml-org/llama.cpp/releases/download/${LLAMA_CPP_RELEASE_TAG}/llama-${LLAMA_CPP_RELEASE_TAG}-bin-ubuntu-x64.tar.gz`,
    expectedBytes: 23_835_603,
    sha256: '6e9891c4d3af850a1f879aae301e2cc0c45f30d5da2efae9551788cfe2e627e8',
    archiveKind: 'tar.gz',
  },
  'win32-x64': {
    tag: LLAMA_CPP_RELEASE_TAG,
    filename: `llama-${LLAMA_CPP_RELEASE_TAG}-bin-win-cpu-x64.zip`,
    url: `https://github.com/ggml-org/llama.cpp/releases/download/${LLAMA_CPP_RELEASE_TAG}/llama-${LLAMA_CPP_RELEASE_TAG}-bin-win-cpu-x64.zip`,
    expectedBytes: 25_644_888,
    sha256: 'edb9bea2c1365f09508dbe6e1090e31c20ba4c3af64540494da4bef56b120283',
    archiveKind: 'zip',
  },
}

const PROGRESS_THROTTLE_MS = 300
const WRITE_HIGH_WATER_MARK = 4 * 1024 * 1024

export function llamaServerAssetForPlatform(
  platform: string = process.platform,
  arch: string = process.arch,
): LlamaServerReleaseAsset | undefined {
  const key = `${platform}-${arch}`
  const base = RELEASE_ASSETS[key]
  if (base === undefined) return undefined
  const overrideUrl = process.env.ETHY_LLAMA_SERVER_URL
  if (overrideUrl !== undefined && overrideUrl.length > 0) {
    return {
      ...base,
      url: overrideUrl,
      archiveKind: overrideUrl.endsWith('.zip') ? 'zip' : 'tar.gz',
    }
  }
  return base
}

/** Fixed operator hint when no verified managed binary exists for this OS/arch (WP-25). */
export function unsupportedLlamaPlatformHint(platform: string, arch: string): string {
  return (
    `No verified llama-server bundle for ${platform}-${arch} at llama.cpp tag ${LLAMA_CPP_RELEASE_TAG}. ` +
    'Set ETHY_LLAMA_SERVER_BIN to a local binary, use --ai local (Ollama / OpenAI-compatible loopback), or pass --ai off.'
  )
}

export function managedLlamaBinRoot(dataDir?: string): string {
  return path.join(resolveEthyDataDir(dataDir), 'bin', `llama-${LLAMA_CPP_RELEASE_TAG}`)
}

function binaryNamesForPlatform(platform: string = process.platform): string[] {
  return platform === 'win32' ? ['llama-server.exe'] : ['llama-server']
}

/** Locate `llama-server` recursively up to depth 3 inside an extracted release folder. */
export function findLlamaServerInDir(
  dir: string,
  platform: string = process.platform,
  depth = 0,
): string | undefined {
  if (depth > 3 || !fs.existsSync(dir)) return undefined
  const targets = new Set(binaryNamesForPlatform(platform))
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return undefined
  }
  for (const entry of entries) {
    if (entry.isFile() && targets.has(entry.name)) {
      return path.join(dir, entry.name)
    }
  }
  for (const entry of entries) {
    if (entry.isDirectory()) {
      const hit = findLlamaServerInDir(path.join(dir, entry.name), platform, depth + 1)
      if (hit !== undefined) return hit
    }
  }
  return undefined
}

export function resolveLlamaServerBin(dataDir?: string): string | undefined {
  const fromEnv = process.env.ETHY_LLAMA_SERVER_BIN
  if (fromEnv !== undefined && fromEnv.length > 0) {
    if (fs.existsSync(fromEnv)) return fromEnv
  }
  const managedHit = findLlamaServerInDir(managedLlamaBinRoot(dataDir))
  if (managedHit !== undefined) return managedHit
  try {
    const cmd = process.platform === 'win32' ? 'where' : 'which'
    const out = execFileSync(cmd, ['llama-server'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
    const first = out.split(/\r?\n/u)[0]?.trim()
    if (first !== undefined && first.length > 0 && fs.existsSync(first)) return first
  } catch {
    // not on PATH
  }
  return undefined
}

export type EnsureLlamaServerBinOpts = {
  dataDir?: string
  signal?: AbortSignal
  onProgress?: (p: ModelDownloadProgress) => void
  fetchImpl?: typeof fetch
  platform?: string
  arch?: string
  allowUnverifiedDownload?: boolean
}

function sha256FileHexSync(filePath: string): string {
  const hash = createHash('sha256')
  hash.update(fs.readFileSync(filePath))
  return hash.digest('hex')
}

async function assertArchiveSha256(
  archivePath: string,
  expectedSha256: string | undefined,
): Promise<void> {
  if (expectedSha256 === undefined) return
  const actual = await sha256FileHexAsync(archivePath)
  if (actual !== expectedSha256.toLowerCase()) {
    try {
      fs.unlinkSync(archivePath)
    } catch {
      // ignore
    }
    throw EthereumJSErrorWithoutCode(
      `llama-server archive SHA-256 mismatch (expected ${expectedSha256}, got ${actual})`,
    )
  }
}

export function validateArchiveEntryPaths(entries: string[], destDir: string): void {
  const destRoot = path.resolve(destDir)
  for (const entry of entries) {
    if (entry.includes('\0')) {
      throw EthereumJSErrorWithoutCode('archive entry contains NUL byte')
    }
    if (entry.startsWith('/') || entry.startsWith('\\')) {
      throw EthereumJSErrorWithoutCode(`archive entry has absolute path: ${entry}`)
    }
    if (/^[a-zA-Z]:[\\/]/u.test(entry)) {
      throw EthereumJSErrorWithoutCode(`archive entry has drive path: ${entry}`)
    }
    const normalized = path.normalize(entry)
    if (normalized.split(path.sep).includes('..')) {
      throw EthereumJSErrorWithoutCode(`archive entry traverses parent: ${entry}`)
    }
    const resolved = path.resolve(destRoot, normalized)
    if (!resolved.startsWith(destRoot + path.sep) && resolved !== destRoot) {
      throw EthereumJSErrorWithoutCode(`archive entry escapes destination: ${entry}`)
    }
  }
}

/**
 * Validate verbose `tar` listing lines for symlink or hard-link targets that escape `destDir`.
 * Relative sibling symlinks inside the release bundle (e.g. `llama.0.dylib -> llama.dylib`)
 * are allowed only when their resolved target stays within `destDir`.
 */
export function validateTarVerboseLinks(verboseLines: string[], destDir: string): void {
  const destRoot = path.resolve(destDir)
  for (const rawLine of verboseLines) {
    const line = rawLine.trim()
    if (line.length === 0) continue
    const modeChar = line[0]
    if (modeChar !== 'l' && modeChar !== 'h') continue
    const arrowIdx = line.indexOf(' -> ')
    const linkIdx = arrowIdx === -1 ? line.indexOf(' link to ') : -1
    if (arrowIdx === -1 && linkIdx === -1) continue
    const sep = arrowIdx !== -1 ? ' -> ' : ' link to '
    const idx = arrowIdx !== -1 ? arrowIdx : linkIdx
    const before = line.slice(0, idx).trim()
    const target = line.slice(idx + sep.length).trim()
    const entryName = before.split(/\s+/u).pop() ?? ''
    if (
      target.startsWith('/') ||
      target.startsWith('\\') ||
      /^[a-zA-Z]:[\\/]/u.test(target) ||
      target.includes('\0')
    ) {
      throw EthereumJSErrorWithoutCode(
        `archive link target is absolute or invalid: ${entryName} -> ${target}`,
      )
    }
    const baseDir =
      modeChar === 'h' ? destRoot : path.dirname(path.resolve(destRoot, path.normalize(entryName)))
    const resolvedTarget = path.resolve(baseDir, target)
    if (!resolvedTarget.startsWith(destRoot + path.sep) && resolvedTarget !== destRoot) {
      throw EthereumJSErrorWithoutCode(
        `archive link escapes destination: ${entryName} -> ${target}`,
      )
    }
  }
}

function listArchiveEntries(archivePath: string, kind: 'tar.gz' | 'zip'): string[] {
  if (kind === 'tar.gz') {
    const out = execFileSync('tar', ['-tzf', archivePath], { encoding: 'utf8' })
    return out
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
  }
  if (process.platform === 'win32') {
    const out = execFileSync('tar', ['-tf', archivePath], { encoding: 'utf8' })
    return out
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
  }
  const out = execFileSync('unzip', ['-Z1', archivePath], { encoding: 'utf8' })
  return out
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
}

function extractArchive(archivePath: string, destDir: string, kind: 'tar.gz' | 'zip'): void {
  fs.mkdirSync(destDir, { recursive: true })
  const entries = listArchiveEntries(archivePath, kind)
  validateArchiveEntryPaths(entries, destDir)
  if (kind === 'tar.gz') {
    const verbose = execFileSync('tar', ['-t', '-z', '-v', '-f', archivePath], { encoding: 'utf8' })
    validateTarVerboseLinks(verbose.split(/\r?\n/u), destDir)
    execFileSync('tar', ['-xzf', archivePath, '-C', destDir], { stdio: 'ignore' })
    return
  }
  if (process.platform === 'win32') {
    const verbose = execFileSync('tar', ['-tvf', archivePath], { encoding: 'utf8' })
    validateTarVerboseLinks(verbose.split(/\r?\n/u), destDir)
    execFileSync('tar', ['-xf', archivePath, '-C', destDir], { stdio: 'ignore' })
    return
  }
  execFileSync('unzip', ['-o', archivePath, '-d', destDir], { stdio: 'ignore' })
}

type VerifiedLlamaManifest = {
  tag: string
  archiveSha256: string
  binarySha256: string
  binaryRelPath: string
}

function verifiedManifestPath(dataDir?: string): string {
  return path.join(managedLlamaBinRoot(dataDir), '.verified.json')
}

function readVerifiedManifest(dataDir?: string): VerifiedLlamaManifest | undefined {
  const file = verifiedManifestPath(dataDir)
  if (!fs.existsSync(file)) return undefined
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<VerifiedLlamaManifest>
    if (
      typeof parsed.tag !== 'string' ||
      typeof parsed.binarySha256 !== 'string' ||
      !/^[0-9a-f]{64}$/iu.test(parsed.binarySha256)
    ) {
      return undefined
    }
    return parsed as VerifiedLlamaManifest
  } catch {
    return undefined
  }
}

function writeVerifiedManifest(dataDir: string | undefined, manifest: VerifiedLlamaManifest): void {
  const file = verifiedManifestPath(dataDir)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  writeJSONAtomicDurable(file, manifest)
}

function verifyManagedLlamaBinary(
  binPath: string,
  dataDir?: string,
  opts?: { allowUnverifiedDownload?: boolean },
): void {
  const fromEnv = process.env.ETHY_LLAMA_SERVER_BIN
  if (fromEnv !== undefined && fromEnv.length > 0) return
  const root = path.resolve(managedLlamaBinRoot(dataDir))
  const resolvedBin = path.resolve(binPath)
  if (!resolvedBin.startsWith(root + path.sep) && resolvedBin !== root) return

  const manifest = readVerifiedManifest(dataDir)
  if (manifest === undefined) {
    const allowUnverified =
      opts?.allowUnverifiedDownload === true ||
      process.env.ETHY_ALLOW_UNVERIFIED_AI_DOWNLOAD === '1' ||
      process.env.ETHY_ALLOW_UNVERIFIED_AI_DOWNLOAD === 'true'
    if (allowUnverified) return
    throw EthereumJSErrorWithoutCode(
      `managed llama-server binary is missing a valid .verified.json manifest (delete ${root} to re-download or pass --ai-allow-unverified-download)`,
    )
  }
  const actual = sha256FileHexSync(resolvedBin)
  if (actual !== manifest.binarySha256.toLowerCase()) {
    throw EthereumJSErrorWithoutCode(`managed llama-server binary SHA-256 mismatch (${actual})`)
  }
}

export function assertManagedLlamaBinaryVerified(
  dataDir?: string,
  opts?: { allowUnverifiedDownload?: boolean },
): void {
  const bin = resolveLlamaServerBin(dataDir)
  if (bin === undefined) return
  verifyManagedLlamaBinary(bin, dataDir, opts)
}

/**
 * Resolve an existing `llama-server` or auto-bootstrap the official prebuilt
 * release binary (~13–26 MB) into `<dataDir>/bin/llama-<tag>/`.
 */
export async function ensureLlamaServerBin(
  opts: EnsureLlamaServerBinOpts = {},
): Promise<string | undefined> {
  const existing = resolveLlamaServerBin(opts.dataDir)
  if (existing !== undefined) {
    verifyManagedLlamaBinary(existing, opts.dataDir, {
      allowUnverifiedDownload: opts.allowUnverifiedDownload,
    })
    return existing
  }

  const platform = opts.platform ?? process.platform
  const arch = opts.arch ?? process.arch
  const asset = llamaServerAssetForPlatform(platform, arch)
  if (asset === undefined) {
    throw EthereumJSErrorWithoutCode(unsupportedLlamaPlatformHint(platform, arch))
  }

  const officialUrl = RELEASE_ASSETS[`${platform}-${arch}`]?.url ?? asset.url
  const isOfficialUrl = asset.url === officialUrl
  const digestPolicy = resolveSha256OrAllowUnverified({
    envSha: process.env.ETHY_LLAMA_SERVER_SHA256,
    allowUnverifiedFlag: opts.allowUnverifiedDownload,
    contextLabel: 'ETHY_LLAMA_SERVER_URL',
  })
  const expectedArchiveSha = assertCustomDownloadDigestPolicy({
    isOfficialUrl,
    pinnedSha256: asset.sha256,
    envSha256: digestPolicy.sha256,
    allowUnverified: digestPolicy.allowUnverified,
    contextLabel: 'llama-server download',
  })
  validateDownloadUrl(asset.url, { allowHttpLoopback: !isOfficialUrl })

  const binParent = path.dirname(managedLlamaBinRoot(opts.dataDir))
  const finalDir = managedLlamaBinRoot(opts.dataDir)
  const tmpDir = `${finalDir}.tmp-${Date.now()}`
  const archivePath = path.join(binParent, `${asset.filename}.part`)
  fs.mkdirSync(binParent, { recursive: true })

  const fetchFn = opts.fetchImpl ?? fetch
  let lastProgressMs = 0
  let totalBytes = asset.expectedBytes
  const transferStartMs = Date.now()

  const emitProgress = (downloaded: number, force = false) => {
    const now = Date.now()
    if (!force && now - lastProgressMs < PROGRESS_THROTTLE_MS) return
    lastProgressMs = now
    const elapsedSec = Math.max(0.1, (now - transferStartMs) / 1000)
    const bytesPerSec = downloaded > 0 ? Math.round(downloaded / elapsedSec) : undefined
    const pct = totalBytes > 0 ? Math.min(100, Math.round((downloaded / totalBytes) * 100)) : 0
    opts.onProgress?.({ downloadedBytes: downloaded, totalBytes, pct, bytesPerSec })
  }

  try {
    if (opts.fetchImpl === undefined && isCurlAvailable()) {
      await downloadWithCurl({
        url: asset.url,
        partPath: archivePath,
        expectedBytes: asset.expectedBytes,
        expectedSha256: expectedArchiveSha,
        allowHttpLoopback: !isOfficialUrl,
        resume: false,
        signal: opts.signal,
        onProgress: opts.onProgress,
        onAbortError: () => EthereumJSErrorWithoutCode('llama-server download aborted'),
      })
    } else {
      const res = await fetchFn(asset.url, { signal: opts.signal })
      if (!res.ok) {
        throw EthereumJSErrorWithoutCode(`llama-server download HTTP ${res.status}`)
      }
      const len = res.headers.get('content-length')
      if (len !== null) {
        const parsed = Number.parseInt(len, 10)
        if (parsed > 0) totalBytes = parsed
      }

      const outStream = fs.createWriteStream(archivePath, { highWaterMark: WRITE_HIGH_WATER_MARK })
      let downloaded = 0
      try {
        if (res.body === null) {
          const buf = new Uint8Array(await res.arrayBuffer())
          outStream.end(buf)
          await new Promise<void>((resolve, reject) => {
            outStream.once('error', reject)
            outStream.once('finish', () => resolve())
          })
          downloaded = buf.length
        } else {
          const src = Readable.fromWeb(res.body as unknown as NodeWebReadableStream, {
            highWaterMark: WRITE_HIGH_WATER_MARK,
          })
          src.on('data', (chunk: Buffer | Uint8Array) => {
            downloaded += chunk.length
            emitProgress(downloaded, false)
          })
          await pipeline(src, outStream, { signal: opts.signal })
        }
      } catch (e) {
        outStream.destroy()
        throw e
      }
      emitProgress(downloaded, true)
    }

    await assertArchiveSha256(archivePath, expectedArchiveSha)
    extractArchive(archivePath, tmpDir, asset.archiveKind)
    const extractedBin = findLlamaServerInDir(tmpDir, platform)
    if (extractedBin === undefined) {
      throw EthereumJSErrorWithoutCode('Extracted llama.cpp archive did not contain llama-server')
    }
    if (platform !== 'win32') {
      try {
        fs.chmodSync(extractedBin, 0o755)
      } catch {
        // ignore chmod failures on non-POSIX FS
      }
    }
    if (fs.existsSync(finalDir)) {
      fs.rmSync(finalDir, { recursive: true, force: true })
    }
    fs.renameSync(tmpDir, finalDir)
    const managedBin = findLlamaServerInDir(finalDir, platform)
    if (managedBin !== undefined && expectedArchiveSha !== undefined) {
      const rel = path.relative(finalDir, managedBin)
      writeVerifiedManifest(opts.dataDir, {
        tag: asset.tag,
        archiveSha256: expectedArchiveSha,
        binarySha256: await sha256FileHexAsync(managedBin),
        binaryRelPath: rel,
      })
    }
    return managedBin
  } finally {
    try {
      if (fs.existsSync(archivePath)) fs.unlinkSync(archivePath)
    } catch {
      // ignore cleanup error
    }
    try {
      if (fs.existsSync(tmpDir)) fs.rmSync(tmpDir, { recursive: true, force: true })
    } catch {
      // ignore cleanup error
    }
  }
}

export function spawnLlamaServerCommand(
  bin: string,
  modelPath: string,
  port: number,
  opts?: { reasoningBudgetZero?: boolean },
): { command: string; args: string[]; cwd: string; env: NodeJS.ProcessEnv } {
  const reasoningBudgetZero = opts?.reasoningBudgetZero !== false
  const normalized = path.resolve(bin)
  const resolvedModelPath = path.resolve(modelPath)
  const binDir = path.dirname(normalized)
  const env: NodeJS.ProcessEnv = { ...process.env }
  if (process.platform === 'darwin') {
    env.DYLD_LIBRARY_PATH = env.DYLD_LIBRARY_PATH ? `${binDir}:${env.DYLD_LIBRARY_PATH}` : binDir
  } else if (process.platform === 'linux') {
    env.LD_LIBRARY_PATH = env.LD_LIBRARY_PATH ? `${binDir}:${env.LD_LIBRARY_PATH}` : binDir
  }
  if (normalized.endsWith('.mjs') || normalized.endsWith('.js')) {
    return {
      command: process.execPath,
      args: [
        normalized,
        '-m',
        resolvedModelPath,
        '--host',
        '127.0.0.1',
        '--port',
        String(port),
        '--ctx-size',
        '4096',
        ...(reasoningBudgetZero ? (['--reasoning-budget', '0'] as const) : []),
      ],
      cwd: binDir,
      env,
    }
  }
  return {
    command: normalized,
    args: [
      '-m',
      resolvedModelPath,
      '--host',
      '127.0.0.1',
      '--port',
      String(port),
      '--ctx-size',
      '4096',
      ...(reasoningBudgetZero ? (['--reasoning-budget', '0'] as const) : []),
    ],
    cwd: binDir,
    env,
  }
}
