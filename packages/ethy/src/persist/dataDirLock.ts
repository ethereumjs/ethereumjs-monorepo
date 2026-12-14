import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'

const STALE_CORRUPT_GRACE_MS = 2_000
const STEAL_RETRIES = 2

export type DataDirLockMode = 'tui' | 'headless' | 'dev' | 'genesis' | 'rendezvous'

export type DataDirLockPayload = {
  pid: number
  startedAt: string
  network: string
  mode: DataDirLockMode
  hostname: string
}

export class DataDirLockedError extends Error {
  readonly lockPath: string
  readonly pid?: number
  readonly network?: string
  readonly startedAt?: string

  constructor(
    message: string,
    info: { lockPath: string; pid?: number; network?: string; startedAt?: string },
  ) {
    super(message)
    this.name = 'DataDirLockedError'
    this.lockPath = info.lockPath
    this.pid = info.pid
    this.network = info.network
    this.startedAt = info.startedAt
  }
}

export type DataDirLockHandle = {
  readonly lockPath: string
  release(): void
}

function parseLockPayload(raw: string): DataDirLockPayload | undefined {
  try {
    const parsed = JSON.parse(raw) as DataDirLockPayload
    if (typeof parsed.pid !== 'number') return undefined
    return parsed
  } catch {
    return undefined
  }
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code === 'ESRCH') return false
    return true
  }
}

function lockMessage(dataDir: string, payload?: DataDirLockPayload): string {
  if (payload !== undefined) {
    return `Data directory ${dataDir} is already in use by Ethy (PID ${payload.pid}, network ${payload.network}). Stop that process or pass --datadir <other-path>.`
  }
  return `Data directory ${dataDir} is already in use by Ethy. Stop that process or pass --datadir <other-path>.`
}

function writeLockFile(lockPath: string, payload: DataDirLockPayload): DataDirLockHandle {
  let fd: number | undefined
  try {
    fd = fs.openSync(lockPath, 'wx', 0o600)
    const json = `${JSON.stringify(payload)}\n`
    fs.writeFileSync(fd, json)
    fs.fsyncSync(fd)
    fs.closeSync(fd)
    fd = undefined
    let released = false
    return {
      lockPath,
      release() {
        if (released) return
        released = true
        try {
          if (!fs.existsSync(lockPath)) return
          const raw = fs.readFileSync(lockPath, 'utf8')
          const onDisk = parseLockPayload(raw.trim())
          if (onDisk?.pid !== process.pid) return
          fs.unlinkSync(lockPath)
        } catch {
          // best effort
        }
      },
    }
  } catch (err) {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd)
      } catch {
        // ignore
      }
    }
    throw err
  }
}

function lockedError(
  dataDir: string,
  lockPath: string,
  payload?: DataDirLockPayload,
): DataDirLockedError {
  return new DataDirLockedError(lockMessage(dataDir, payload), {
    lockPath,
    pid: payload?.pid,
    network: payload?.network,
    startedAt: payload?.startedAt,
  })
}

function tryReclaimStale(lockPath: string, _dataDir: string): boolean {
  let raw: string | undefined
  let mtimeMs = 0
  try {
    mtimeMs = fs.statSync(lockPath).mtimeMs
    raw = fs.readFileSync(lockPath, 'utf8')
  } catch {
    try {
      mtimeMs = fs.statSync(lockPath).mtimeMs
    } catch {
      return false
    }
    if (Date.now() - mtimeMs < STALE_CORRUPT_GRACE_MS) return false
    try {
      fs.unlinkSync(lockPath)
      return true
    } catch {
      return false
    }
  }

  const parsed = parseLockPayload(raw.trim())
  if (parsed === undefined) {
    if (Date.now() - mtimeMs < STALE_CORRUPT_GRACE_MS) return false
    try {
      fs.unlinkSync(lockPath)
      return true
    } catch {
      return false
    }
  }

  if (isProcessAlive(parsed.pid)) return false
  try {
    fs.unlinkSync(lockPath)
    return true
  } catch {
    return false
  }
}

export function acquireDataDirLock(
  dataDir: string,
  opts: { network: string; mode: DataDirLockMode },
): DataDirLockHandle {
  fs.mkdirSync(dataDir, { recursive: true })
  const lockPath = path.join(dataDir, 'ethy.lock')
  const dataDirDisplay = dataDir
  const payload: DataDirLockPayload = {
    pid: process.pid,
    startedAt: new Date().toISOString(),
    network: opts.network,
    mode: opts.mode,
    hostname: os.hostname(),
  }

  for (let attempt = 0; attempt <= STEAL_RETRIES; attempt++) {
    try {
      return writeLockFile(lockPath, payload)
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
      let raw: string | undefined
      let parsed: DataDirLockPayload | undefined
      try {
        raw = fs.readFileSync(lockPath, 'utf8')
        parsed = parseLockPayload(raw.trim())
      } catch {
        parsed = undefined
      }
      if (parsed !== undefined && isProcessAlive(parsed.pid)) {
        throw lockedError(dataDirDisplay, lockPath, parsed)
      }
      if (parsed === undefined) {
        let mtimeMs = 0
        try {
          mtimeMs = fs.statSync(lockPath).mtimeMs
        } catch {
          // ignore
        }
        if (Date.now() - mtimeMs < STALE_CORRUPT_GRACE_MS) {
          throw lockedError(dataDirDisplay, lockPath)
        }
      }
      if (!tryReclaimStale(lockPath, dataDirDisplay) && attempt === STEAL_RETRIES) {
        throw lockedError(dataDirDisplay, lockPath, parsed)
      }
    }
  }

  throw lockedError(dataDirDisplay, lockPath)
}
