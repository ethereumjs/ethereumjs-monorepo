import { createRequire } from 'node:module'
import * as path from 'node:path'
import { pathToFileURL } from 'node:url'

/** Resolve caller module URL without emitting bare `import.meta` in CJS builds. */
export function readCallerModuleUrl(): string | undefined {
  try {
    // @ts-ignore TS1343
    const direct: string | undefined = import.meta?.url
    if (typeof direct === 'string' && direct.length > 0 && !direct.includes('[eval]')) {
      return direct
    }
  } catch {
    // fall through
  }
  try {
    const readUrl = Function(
      'return typeof import.meta !== "undefined" && import.meta.url ? import.meta.url : undefined',
    ) as () => string | undefined
    const url = readUrl()
    if (typeof url === 'string' && url.length > 0) return url
  } catch {
    // fall through
  }
  try {
    const readFile = Function(
      'return typeof __filename !== "undefined" ? __filename : undefined',
    ) as () => string | undefined
    const file = readFile()
    if (typeof file === 'string' && file.length > 0) {
      return pathToFileURL(file).href
    }
  } catch {
    // fall through
  }
  try {
    const require = createRequire(pathToFileURL(path.join(process.cwd(), 'package.json')))
    const pkgJson = require.resolve('@ethereumjs/ethy/package.json')
    return pathToFileURL(pkgJson).href
  } catch {
    return undefined
  }
}

/** Module URL for {@link resolveThreadedNetworkModuleUrl}. */
export function ethyCallerModuleUrl(): string {
  return readCallerModuleUrl() ?? ''
}
