import * as fs from 'node:fs'
import * as path from 'node:path'

import { getEthyClientVersion } from '../clientMeta.ts'
import { networkPersistDir } from './peerBook.ts'

export const ETHY_DATA_FORMAT_VERSION = 3

export type DataDirSubsystemVersions = {
  snapStore: number
  trieStore: number
  balTail: number
  dirtyOverlay: number
  beaconLight: number
  userConfig: number
}

export type DataDirMeta = {
  schema: 2
  formatVersion: typeof ETHY_DATA_FORMAT_VERSION
  clientVersion: string
  network: string
  createdAt: string
  updatedAt: string
  subsystems: DataDirSubsystemVersions
}

const SUBSYSTEM_BASELINES: DataDirSubsystemVersions = {
  snapStore: 2,
  trieStore: 2,
  balTail: 1,
  dirtyOverlay: 1,
  beaconLight: 1,
  userConfig: 1,
}

export class UnsupportedDataDirVersionError extends Error {
  readonly found: number
  readonly supported: number

  constructor(found: number, supported: number) {
    super(
      `Unsupported data directory format version ${found} (this Ethy supports ${supported}). Upgrade Ethy or use --fresh with a new --datadir.`,
    )
    this.name = 'UnsupportedDataDirVersionError'
    this.found = found
    this.supported = supported
  }
}

export type EnsureDataDirResult = {
  action: 'created' | 'migrated_legacy' | 'unchanged' | 'rebuilt' | 'fresh_override'
  rebuiltSubsystems: Array<'tries' | 'balTail' | 'dirtyOverlay'>
}

function writeAtomicJson(filePath: string, value: unknown): void {
  const dir = path.dirname(filePath)
  fs.mkdirSync(dir, { recursive: true })
  const tmp = `${filePath}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2))
  fs.renameSync(tmp, filePath)
}

function readMeta(filePath: string): Record<string, unknown> | undefined {
  if (!fs.existsSync(filePath)) return undefined
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as unknown
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
  } catch {
    // treat as missing
  }
  return undefined
}

function rmDirIfExists(dir: string): void {
  if (fs.existsSync(dir)) {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

function rmFileIfExists(file: string): void {
  if (fs.existsSync(file)) {
    fs.unlinkSync(file)
  }
}

function freshDerivedCaches(dataDir: string, network: string): void {
  const netDir = networkPersistDir(dataDir, network)
  rmDirIfExists(path.join(netDir, 'tries'))
  const netRoot = path.join(dataDir, 'networks', network.toLowerCase())
  if (fs.existsSync(netRoot)) {
    for (const name of fs.readdirSync(netRoot)) {
      if (name.startsWith('bal-tail') || name === 'bal-tail') {
        rmDirIfExists(path.join(netRoot, name))
      }
    }
  }
  rmFileIfExists(path.join(netDir, 'dirty-overlay.jsonl'))
}

export function ensureDataDirSchema(
  dataDir: string,
  opts: { network: string; clientVersion?: string; fresh?: boolean; enabled?: boolean },
): EnsureDataDirResult {
  if (opts.enabled === false) {
    return { action: 'unchanged', rebuiltSubsystems: [] }
  }
  const metaPath = path.join(dataDir, 'meta.json')
  const now = new Date().toISOString()
  const clientVersion = opts.clientVersion ?? getEthyClientVersion()
  const network = opts.network.toLowerCase()
  const raw = readMeta(metaPath)

  const makeMeta = (partial?: Partial<DataDirMeta>): DataDirMeta => ({
    schema: 2,
    formatVersion: ETHY_DATA_FORMAT_VERSION,
    clientVersion,
    network,
    createdAt: partial?.createdAt ?? now,
    updatedAt: now,
    subsystems: { ...SUBSYSTEM_BASELINES },
  })

  if (raw === undefined) {
    writeAtomicJson(metaPath, makeMeta())
    return { action: 'created', rebuiltSubsystems: [] }
  }

  const formatVersion = typeof raw.formatVersion === 'number' ? raw.formatVersion : undefined
  const legacySchema = typeof raw.schema === 'number' ? raw.schema : undefined

  if (formatVersion === undefined && (legacySchema === 1 || legacySchema === 2)) {
    const createdAt = typeof raw.createdAt === 'string' ? raw.createdAt : now
    writeAtomicJson(metaPath, makeMeta({ createdAt }))
    return { action: 'migrated_legacy', rebuiltSubsystems: [] }
  }

  if (legacySchema !== undefined && legacySchema !== 1 && legacySchema !== 2) {
    throw new UnsupportedDataDirVersionError(legacySchema, ETHY_DATA_FORMAT_VERSION)
  }

  if (formatVersion !== undefined && formatVersion > ETHY_DATA_FORMAT_VERSION) {
    if (opts.fresh !== true) {
      throw new UnsupportedDataDirVersionError(formatVersion, ETHY_DATA_FORMAT_VERSION)
    }
    freshDerivedCaches(dataDir, network)
    writeAtomicJson(metaPath, makeMeta())
    return { action: 'fresh_override', rebuiltSubsystems: ['tries', 'balTail', 'dirtyOverlay'] }
  }

  if (formatVersion === ETHY_DATA_FORMAT_VERSION) {
    const sub = raw.subsystems as Partial<DataDirSubsystemVersions> | undefined
    const rebuilt: EnsureDataDirResult['rebuiltSubsystems'] = []
    const netDir = networkPersistDir(dataDir, network)
    if ((sub?.trieStore ?? 2) < SUBSYSTEM_BASELINES.trieStore) {
      rmDirIfExists(path.join(netDir, 'tries'))
      rebuilt.push('tries')
    }
    if ((sub?.dirtyOverlay ?? 1) < SUBSYSTEM_BASELINES.dirtyOverlay) {
      rmFileIfExists(path.join(netDir, 'dirty-overlay.jsonl'))
      rebuilt.push('dirtyOverlay')
    }
    if ((sub?.balTail ?? 1) < SUBSYSTEM_BASELINES.balTail) {
      const netRoot = path.join(dataDir, 'networks', network)
      if (fs.existsSync(netRoot)) {
        for (const name of fs.readdirSync(netRoot)) {
          if (name.includes('bal-tail')) {
            rmDirIfExists(path.join(netRoot, name))
          }
        }
      }
      rebuilt.push('balTail')
    }
    if (rebuilt.length > 0) {
      writeAtomicJson(
        metaPath,
        makeMeta({ createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : now }),
      )
      return { action: 'rebuilt', rebuiltSubsystems: rebuilt }
    }
    return { action: 'unchanged', rebuiltSubsystems: [] }
  }

  writeAtomicJson(metaPath, makeMeta())
  return { action: 'migrated_legacy', rebuiltSubsystems: [] }
}
