function normalizeIp(ip: string): string {
  const trimmed = ip.trim().toLowerCase()
  if (trimmed.startsWith('::ffff:')) {
    return trimmed.slice('::ffff:'.length)
  }
  return trimmed
}

export function isLoopbackNormalized(ip: string): boolean {
  if (ip === '::1' || ip === '127.0.0.1') return true
  if (ip.startsWith('127.')) return true
  return false
}

/** Expand a normalized IPv6 address to eight 16-bit hex groups (with or without ::). */
function expandIpv6Groups(ip: string): string[] | undefined {
  if (!ip.includes(':')) return undefined
  const doubleColonParts = ip.split('::')
  if (doubleColonParts.length > 2) return undefined
  let groups: string[]
  if (doubleColonParts.length === 1) {
    groups = ip.split(':')
    if (groups.length !== 8) return undefined
  } else {
    const head = doubleColonParts[0]!
    const tail = doubleColonParts[1]!
    const headParts = head === '' ? [] : head.split(':')
    const tailParts = tail === '' ? [] : tail.split(':')
    const missing = 8 - headParts.length - tailParts.length
    if (missing < 1) return undefined
    groups = [...headParts, ...Array.from({ length: missing }, () => '0'), ...tailParts]
  }
  const normalized: string[] = []
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/u.test(g)) return undefined
    const n = Number.parseInt(g, 16)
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
    // Also treat expanded IPv6 loopback (0:0:0:0:0:0:0:1) as loopback
    if (groups.slice(0, 7).every((g) => g === '0') && groups[7] === '1') {
      return undefined
    }
    return `v6:${groups[0]}:${groups[1]}`
  }

  const octets = normalized.split('.')
  if (octets.length !== 4) return undefined
  const nums: number[] = []
  for (const o of octets) {
    if (!/^\d{1,3}$/u.test(o)) return undefined
    const n = Number.parseInt(o, 10)
    if (n < 0 || n > 255) return undefined
    nums.push(n)
  }
  if (nums[0] === 127) return undefined
  return `v4:${nums[0]}.${nums[1]}`
}

/** True for globally routable literal IPs (no DNS); false for private/special-use ranges. */
export function isPublicRoutableIp(ip: string): boolean {
  const normalized = normalizeIp(ip)
  if (isLoopbackNormalized(normalized)) return false
  if (!normalized.includes(':')) {
    const octets = normalized.split('.')
    if (octets.length !== 4) return false
    const nums: number[] = []
    for (const o of octets) {
      if (!/^\d{1,3}$/u.test(o)) return false
      const n = Number.parseInt(o, 10)
      if (n < 0 || n > 255) return false
      nums.push(n)
    }
    const [a, b] = nums
    if (a === 0 || a === 10 || a === 127 || a >= 224) return false
    if (a === 100 && b >= 64 && b <= 127) return false
    if (a === 169 && b === 254) return false
    if (a === 172 && b >= 16 && b <= 31) return false
    if (a === 192 && b === 168) return false
    return true
  }
  const groups = expandIpv6Groups(normalized)
  if (groups === undefined) return false
  const allZeroPrefix7 = groups.slice(0, 7).every((g) => g === '0')
  if (allZeroPrefix7 && (groups[7] === '0' || groups[7] === '1')) return false
  // Handle hex-encoded IPv4-mapped IPv6 (::ffff:0:0/96)
  if (groups.slice(0, 5).every((g) => g === '0') && groups[5] === 'ffff') {
    const hi = Number.parseInt(groups[6]!, 16)
    const lo = Number.parseInt(groups[7]!, 16)
    const mapped = `${(hi >>> 8) & 0xff}.${hi & 0xff}.${(lo >>> 8) & 0xff}.${lo & 0xff}`
    return isPublicRoutableIp(mapped)
  }
  const g0 = Number.parseInt(groups[0]!, 16)
  if ((g0 & 0xfe00) === 0xfc00) return false
  if ((g0 & 0xffc0) === 0xfe80) return false
  if ((g0 & 0xff00) === 0xff00) return false
  return true
}
