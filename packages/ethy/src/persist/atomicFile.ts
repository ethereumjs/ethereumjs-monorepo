import * as fs from 'node:fs'
import * as path from 'node:path'

let writeSeq = 0

function sleepMs(ms: number): void {
  const buf = new SharedArrayBuffer(4)
  Atomics.wait(new Int32Array(buf), 0, 0, ms)
}

function isWindowsRenameRetry(err: unknown): boolean {
  if (err === null || typeof err !== 'object') return false
  const code = (err as NodeJS.ErrnoException).code
  return code === 'EPERM' || code === 'EBUSY' || code === 'EACCES'
}

function renameWithRetry(tmp: string, target: string): void {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      fs.renameSync(tmp, target)
      return
    } catch (err) {
      if (!isWindowsRenameRetry(err) || attempt === 2) throw err
      sleepMs(20)
    }
  }
}

function fsyncParentDir(filePath: string): void {
  const parent = path.dirname(filePath)
  try {
    const fd = fs.openSync(parent, 'r')
    try {
      fs.fsyncSync(fd)
    } finally {
      fs.closeSync(fd)
    }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code === 'EINVAL' || code === 'EISDIR' || code === 'EPERM') return
    throw err
  }
}

/**
 * Atomic write with fsync before rename (crash-safe metadata).
 */
export function writeFileAtomicDurable(
  filePath: string,
  data: string | Uint8Array,
  opts?: { mode?: number; fsync?: boolean },
): void {
  const mode = opts?.mode ?? 0o666
  const doFsync = opts?.fsync !== false
  const dir = path.dirname(filePath)
  fs.mkdirSync(dir, { recursive: true })
  const tmp = `${filePath}.${process.pid}.${++writeSeq}.tmp`
  let fd: number | undefined
  try {
    fd = fs.openSync(tmp, 'wx', mode)
    const buf = typeof data === 'string' ? Buffer.from(data, 'utf8') : Buffer.from(data)
    fs.writeFileSync(fd, buf)
    if (doFsync) fs.fsyncSync(fd)
    fs.closeSync(fd)
    fd = undefined
    renameWithRetry(tmp, filePath)
    fsyncParentDir(filePath)
  } catch (err) {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd)
      } catch {
        // ignore
      }
    }
    try {
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp)
    } catch {
      // ignore
    }
    throw err
  }
}

export function writeJsonAtomicDurable(
  filePath: string,
  value: unknown,
  opts?: { mode?: number },
): void {
  writeFileAtomicDurable(filePath, `${JSON.stringify(value, null, 2)}\n`, opts)
}

function isUnderRoot(resolved: string, dataDir: string): boolean {
  const root = path.resolve(dataDir)
  const rel = path.relative(root, resolved)
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel)
}

function walkForTemp(
  root: string,
  maxAgeMs: number,
  now: number,
  modelParts: boolean,
  reclaimed: { bytes: number },
): void {
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(root, { withFileTypes: true })
  } catch {
    return
  }
  for (const ent of entries) {
    const full = path.join(root, ent.name)
    let resolved = full
    try {
      if (ent.isSymbolicLink()) {
        resolved = fs.realpathSync(full)
        if (!isUnderRoot(resolved, root)) continue
      }
    } catch {
      continue
    }
    if (ent.isDirectory()) {
      if (ent.name === 'bin') continue
      walkForTemp(resolved, maxAgeMs, now, modelParts, reclaimed)
      continue
    }
    if (!ent.isFile()) continue
    const name = ent.name
    const isTmp = name.endsWith('.tmp') || (modelParts && name.endsWith('.part'))
    if (!isTmp) continue
    let stat: fs.Stats
    try {
      stat = fs.statSync(resolved)
    } catch {
      continue
    }
    if (maxAgeMs > 0 && now - stat.mtimeMs < maxAgeMs) continue
    try {
      fs.unlinkSync(resolved)
      reclaimed.bytes += stat.size
    } catch {
      // ignore
    }
  }
}

/** Remove stale `*.tmp` / optional `models/*.part` under dataDir (not `bin/`). */
export function sweepStaleTempFiles(
  dataDir: string,
  opts: { maxAgeMs: number; modelParts: boolean },
): number {
  const reclaimed = { bytes: 0 }
  const now = Date.now()
  if (!fs.existsSync(dataDir)) return 0
  walkForTemp(path.resolve(dataDir), opts.maxAgeMs, now, opts.modelParts, reclaimed)
  return reclaimed.bytes
}
