const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1'])

export function isLoopbackDownloadHost(hostname: string): boolean {
  return LOOPBACK_HOSTS.has(hostname.toLowerCase())
}

export type DownloadUrlValidationOpts = {
  allowHttpLoopback?: boolean
}

/** Require HTTPS by default; allow HTTP only on loopback when opted in. */
export function validateDownloadUrl(raw: string, opts: DownloadUrlValidationOpts = {}): URL {
  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    throw new Error(`invalid download URL: ${raw}`)
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw new Error('download URL must not contain credentials')
  }
  if (parsed.protocol === 'https:') return parsed
  if (parsed.protocol === 'http:' && opts.allowHttpLoopback === true) {
    if (isLoopbackDownloadHost(parsed.hostname)) return parsed
  }
  throw new Error(
    `download URL must use https:// (or http:// on loopback with explicit opt-in): ${raw}`,
  )
}

export function resolveSha256OrAllowUnverified(opts: {
  envSha?: string | undefined
  allowUnverifiedFlag?: boolean
  contextLabel: string
}): { sha256?: string; allowUnverified: boolean } {
  const envAllow =
    process.env.ETHY_ALLOW_UNVERIFIED_AI_DOWNLOAD === '1' ||
    process.env.ETHY_ALLOW_UNVERIFIED_AI_DOWNLOAD === 'true'
  const allowUnverified = opts.allowUnverifiedFlag === true || envAllow
  const envSha = opts.envSha?.trim().toLowerCase()
  if (envSha !== undefined && envSha.length > 0) {
    if (!/^[a-f0-9]{64}$/.test(envSha)) {
      throw new Error(`${opts.contextLabel}: SHA-256 must be 64 lowercase hex characters`)
    }
    return { sha256: envSha, allowUnverified: false }
  }
  return { sha256: undefined, allowUnverified }
}

export function assertCustomDownloadDigestPolicy(opts: {
  isOfficialUrl: boolean
  pinnedSha256?: string
  envSha256?: string
  allowUnverified: boolean
  contextLabel: string
}): string | undefined {
  if (opts.isOfficialUrl) return opts.pinnedSha256
  if (opts.envSha256 !== undefined) return opts.envSha256
  if (opts.allowUnverified) return undefined
  throw new Error(
    `${opts.contextLabel}: custom download URL requires ETHY_*_SHA256 (64 hex) or --ai-allow-unverified-download / ETHY_ALLOW_UNVERIFIED_AI_DOWNLOAD=1`,
  )
}
