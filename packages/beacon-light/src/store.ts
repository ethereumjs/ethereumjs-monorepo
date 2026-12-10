import { EthereumJSErrorWithoutCode } from '@ethereumjs/util'

import { parseClientSnapshot, serializeClientSnapshot } from './stateSnapshot.ts'

import type { BeaconLightClientSnapshot } from './stateSnapshot.ts'

/**
 * Resolves Node builtins at call time rather than through static `node:*` imports, so importing
 * the package entry stays safe in browsers (Vite throws on accessing externalized `node:fs`
 * exports at module load). Only the file-backed store and its default path need Node.
 */
function nodeBuiltins() {
  const proc = globalThis.process
  if (typeof proc?.getBuiltinModule !== 'function') {
    throw EthereumJSErrorWithoutCode(
      'BeaconLightStore requires Node.js >= 22.3 (process.getBuiltinModule); it is not available in browsers',
    )
  }
  return {
    fs: proc.getBuiltinModule('node:fs'),
    os: proc.getBuiltinModule('node:os'),
    path: proc.getBuiltinModule('node:path'),
  }
}

/** Default on-disk path for Ethy-style network data dirs. Node.js only. */
export function defaultLightClientPath(network: string): string {
  const { os, path } = nodeBuiltins()
  return path.join(os.homedir(), '.ethy', 'networks', network, 'cl', 'light-client.json')
}

/** File-backed snapshot store (JSON, temp file + rename). Node.js only. */
export class BeaconLightStore {
  readonly filePath: string

  constructor(filePath: string) {
    this.filePath = filePath
  }

  load(): BeaconLightClientSnapshot | undefined {
    const { fs } = nodeBuiltins()
    try {
      const raw = fs.readFileSync(this.filePath, 'utf8')
      return parseClientSnapshot(raw)
    } catch (e: unknown) {
      const err = e as NodeJS.ErrnoException
      if (err.code === 'ENOENT') return undefined
      try {
        fs.unlinkSync(this.filePath)
      } catch {
        // ignore
      }
      return undefined
    }
  }

  save(snapshot: BeaconLightClientSnapshot): void {
    const { fs, path } = nodeBuiltins()
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true })
    const tmp = `${this.filePath}.tmp`
    fs.writeFileSync(tmp, serializeClientSnapshot(snapshot), 'utf8')
    fs.renameSync(tmp, this.filePath)
  }

  clear(): void {
    const { fs } = nodeBuiltins()
    try {
      fs.unlinkSync(this.filePath)
    } catch {
      // ignore missing
    }
  }
}
