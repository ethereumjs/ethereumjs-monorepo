import * as fs from 'node:fs'

export type NatPmpGatewayOpts = {
  /** Injectable gateway IPv4 for tests. */
  gateway?: string
  envGateway?: string
  readProcRoute?: () => string | undefined
}

function defaultReadProcRoute(): string | undefined {
  try {
    const text = fs.readFileSync('/proc/net/route', 'utf8')
    const lines = text.trim().split('\n')
    for (let i = 1; i < lines.length; i++) {
      const parts = lines[i]!.trim().split(/\s+/)
      if (parts.length < 3) continue
      if (parts[1] === '00000000' && parts[2] !== '00000000') {
        const hex = parts[2]!
        if (hex.length !== 8) continue
        const b0 = Number.parseInt(hex.slice(6, 8), 16)
        const b1 = Number.parseInt(hex.slice(4, 6), 16)
        const b2 = Number.parseInt(hex.slice(2, 4), 16)
        const b3 = Number.parseInt(hex.slice(0, 2), 16)
        return `${b0}.${b1}.${b2}.${b3}`
      }
    }
  } catch {
    // not Linux or unreadable
  }
  return undefined
}

/** Resolve NAT-PMP gateway (no shell). Returns undefined when unknown. */
export function resolveNatPmpGateway(opts: NatPmpGatewayOpts = {}): string | undefined {
  if (opts.gateway !== undefined && opts.gateway.length > 0) return opts.gateway
  const fromEnv = opts.envGateway ?? globalThis.process?.env?.ETHY_NAT_PMP_GATEWAY
  if (fromEnv !== undefined && fromEnv.length > 0) return fromEnv
  const read = opts.readProcRoute ?? defaultReadProcRoute
  return read()
}
