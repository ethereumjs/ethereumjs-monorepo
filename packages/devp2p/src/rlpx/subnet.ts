function normalizeIp(ip: string): string {
  const trimmed = ip.trim()
  if (trimmed.startsWith('::ffff:')) {
    return trimmed.slice('::ffff:'.length)
  }
  return trimmed
}

function isLoopbackNormalized(ip: string): boolean {
  if (ip === '::1' || ip === '127.0.0.1') return true
  if (ip.startsWith('127.')) return true
  return false
}

/** Expand a normalized IPv6 address to eight 16-bit hex groups (no ::). */
function expandIpv6Groups(ip: string): string[] | undefined {
  if (!ip.includes(':')) return undefined
  const [head, tail] = ip.split('::')
  const headParts = head === '' ? [] : head.split(':')
  const tailParts = tail === '' ? [] : tail.split(':')
  const missing = 8 - headParts.length - tailParts.length
  if (missing < 0) return undefined
  const groups = [...headParts, ...Array.from({ length: missing }, () => '0'), ...tailParts]
  if (groups.length !== 8) return undefined
  const normalized: string[] = []
  for (const g of groups) {
    if (g === '') return undefined
    const n = Number.parseInt(g, 16)
    if (!Number.isFinite(n) || n < 0 || n > 0xffff) return undefined
    normalized.push(n.toString(16))
  }
  return normalized
}

/**
 * IPv4 `/16` or IPv6 `/32` subnet key for eclipse diversity caps.
 * Loopback addresses return `undefined` (never throttled).
 */
export function subnetKeyForIp(ip: string): string | undefined {
  const normalized = normalizeIp(ip)
  if (isLoopbackNormalized(normalized)) return undefined

  if (normalized.includes(':')) {
    const groups = expandIpv6Groups(normalized)
    if (groups === undefined) return undefined
    return `v6:${groups[0]}:${groups[1]}`
  }

  const octets = normalized.split('.')
  if (octets.length !== 4) return undefined
  if (octets[0] === '127') return undefined
  return `v4:${octets[0]}.${octets[1]}`
}
