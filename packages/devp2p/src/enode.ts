import { bytesToHex, hexToBytes } from '@ethereumjs/util'

/** Parsed fields from an `enode://` URL. */
export type ParsedEnode = {
  id: Uint8Array
  address: string
  tcpPort: number
  udpPort?: number
}

function parsePort(value: string, label: string): number {
  if (!/^\d{1,5}$/u.test(value)) throw new Error(`Invalid ${label} port`)
  const port = Number.parseInt(value, 10)
  if (port < 1 || port > 65_535) throw new Error(`Invalid ${label} port`)
  return port
}

/** Parse an IPv4, hostname, or bracketed-IPv6 `enode://` URL. */
export function parseEnodeUrl(url: string): ParsedEnode {
  let parsed: URL
  try {
    parsed = new URL(url.trim())
  } catch {
    throw new Error(`Invalid enode URL: ${url}`)
  }
  if (
    parsed.protocol !== 'enode:' ||
    parsed.username.length !== 128 ||
    !/^[0-9a-f]{128}$/iu.test(parsed.username) ||
    parsed.password !== '' ||
    parsed.hostname === '' ||
    parsed.port === '' ||
    (parsed.pathname !== '' && parsed.pathname !== '/') ||
    parsed.hash !== ''
  ) {
    throw new Error(`Invalid enode URL: ${url}`)
  }
  const tcpPort = parsePort(parsed.port, 'TCP')
  const discportValues = parsed.searchParams.getAll('discport')
  if (discportValues.length > 1) throw new Error('Invalid UDP discovery port')
  const udpPort =
    discportValues.length === 0 ? undefined : parsePort(discportValues[0]!, 'UDP discovery')
  const address = parsed.hostname.replace(/^\[|\]$/gu, '')
  return {
    id: hexToBytes(`0x${parsed.username}`),
    address,
    tcpPort,
    udpPort,
  }
}

/** Format parsed peer fields as a canonical `enode://` URL. */
export function formatEnodeUrl(peer: ParsedEnode): string {
  if (peer.id.length !== 64) throw new Error('enode node id must be 64 bytes')
  const tcpPort = parsePort(String(peer.tcpPort), 'TCP')
  const udpPort =
    peer.udpPort === undefined ? undefined : parsePort(String(peer.udpPort), 'UDP discovery')
  const cleanAddr = peer.address.trim().replace(/^\[|\]$/gu, '')
  if (cleanAddr === '' || /[\s/@?#]/u.test(cleanAddr)) {
    throw new Error('Invalid enode address')
  }
  const host = cleanAddr.includes(':') ? `[${cleanAddr}]` : cleanAddr
  const query = udpPort === undefined ? '' : `?discport=${udpPort}`
  return `enode://${bytesToHex(peer.id).slice(2)}@${host}:${tcpPort}${query}`
}
