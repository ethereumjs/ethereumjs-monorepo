function hostOf(url: string): string | undefined {
  try {
    return new URL(url).hostname.toLowerCase()
  } catch {
    return undefined
  }
}

function isLoopbackHost(host: string): boolean {
  return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]'
}

/** Strip embedded credentials from a beacon REST URL before storage or display. */
export function redactUrlCredentials(url: string): string {
  try {
    const u = new URL(url)
    if (u.username.length > 0 || u.password.length > 0) {
      u.username = ''
      u.password = ''
    }
    return u.toString()
  } catch {
    return url.replace(/\/\/[^/@]+@/u, '//')
  }
}

export type ClPrivacyClass = 'local' | 'public_rest' | 'p2p_only'

export function classifyClPrivacy(urls: readonly string[], connected: boolean): ClPrivacyClass {
  if (!connected || urls.length === 0) return 'p2p_only'
  for (const raw of urls) {
    const host = hostOf(redactUrlCredentials(raw))
    if (host === undefined || !isLoopbackHost(host)) return 'public_rest'
  }
  return 'local'
}
