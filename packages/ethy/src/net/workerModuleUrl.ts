import { createRequire } from 'node:module'
import * as path from 'node:path'
import { pathToFileURL } from 'node:url'

/**
 * Combine CJS `__filename` (per compiled file) with this file's ESM `import.meta.url`.
 * Each caller module must pass its own `cjsFilename` / `esmUrl` pair — do not call from a shared helper without those args.
 */
export function moduleUrlFromCjsFilenameOrEsmMeta(
  cjsFilename: string | undefined,
  esmUrl: string,
): string {
  if (typeof cjsFilename === 'string' && cjsFilename.length > 0) {
    return pathToFileURL(cjsFilename).href
  }
  if (typeof esmUrl === 'string' && esmUrl.length > 0) {
    return esmUrl
  }
  return ''
}

const workerModuleEsmUrl: string = import.meta.url

const ETHY_NET_MODULE_URL = moduleUrlFromCjsFilenameOrEsmMeta(
  typeof __filename !== 'undefined' ? __filename : undefined,
  workerModuleEsmUrl,
)

/** Resolve this package's module URL for devp2p worker bootstrap (`createRequire` anchor). */
export function readCallerModuleUrl(): string | undefined {
  if (ETHY_NET_MODULE_URL.length > 0) return ETHY_NET_MODULE_URL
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
