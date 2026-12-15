import { createRequire } from 'node:module'
import * as path from 'node:path'
import { pathToFileURL } from 'node:url'

type V8CallSite = {
  getFileName(): string | null | undefined
}

/**
 * Resolve the calling file's `file://` URL under both CommonJS (`__filename`) and ESM / `tsx` / Vitest
 * without emitting bare `import.meta` tokens that fail CommonJS compilation or runtime parsing.
 *
 * Callers must pass `typeof __filename !== 'undefined' ? __filename : undefined` directly from their
 * own module so the CJS fast path and stack frame `1` both identify that exact module file.
 */
export function resolveCurrentModuleUrl(cjsFilename?: string): string {
  if (typeof cjsFilename === 'string' && cjsFilename.length > 0) {
    return pathToFileURL(cjsFilename).href
  }
  const errCtor = Error as ErrorConstructor & {
    prepareStackTrace?: (err: Error, stack: V8CallSite[]) => unknown
  }
  const previousPrepare = errCtor.prepareStackTrace
  try {
    errCtor.prepareStackTrace = (_err, stack) => stack
    const probe = {} as { stack?: V8CallSite[] }
    Error.captureStackTrace(probe, resolveCurrentModuleUrl)
    const callerFile = probe.stack?.[0]?.getFileName()
    if (typeof callerFile === 'string' && callerFile.length > 0) {
      return callerFile.startsWith('file://') ? callerFile : pathToFileURL(callerFile).href
    }
  } catch {
    // fall through to empty string
  } finally {
    errCtor.prepareStackTrace = previousPrepare
  }
  return ''
}

const ETHY_NET_MODULE_URL = resolveCurrentModuleUrl(
  typeof __filename !== 'undefined' ? __filename : undefined,
)

/** Resolve this package's module URL for devp2p worker bootstrap (`createRequire` anchor). */
export function readCallerModuleUrl(): string | undefined {
  if (ETHY_NET_MODULE_URL.length > 0) return ETHY_NET_MODULE_URL
  try {
    const require = createRequire(pathToFileURL(path.join(process.cwd(), 'package.json')))
    const pkgJSON = require.resolve('@ethereumjs/ethy/package.json')
    return pathToFileURL(pkgJSON).href
  } catch {
    return undefined
  }
}

/** Module URL for {@link resolveThreadedNetworkModuleUrl}. */
export function ethyCallerModuleUrl(): string {
  return readCallerModuleUrl() ?? ''
}
