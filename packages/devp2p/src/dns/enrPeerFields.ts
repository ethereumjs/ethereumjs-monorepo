import { RLP } from '@ethereumjs/rlp'
import { bytesToBigInt, bytesToHex, bytesToInt, bytesToUtf8 } from '@ethereumjs/util'

import { ipToString, pk2id } from '../util.ts'

import type { PeerInfo } from '../types.ts'

export type EthForkIdFromEnr = {
  forkHash: string
  nextFork: bigint
}

/** Decode EIP-868 `eth` ENR value (RLP nested or flat pair). */
function forkPairFromRlp(decoded: unknown): unknown {
  if (!Array.isArray(decoded)) return undefined
  if (decoded.length >= 2 && decoded[0] instanceof Uint8Array && decoded[1] instanceof Uint8Array) {
    return decoded
  }
  if (decoded.length === 1) {
    const first = decoded[0]
    if (first instanceof Uint8Array) {
      return forkPairFromRlp(RLP.decode(first))
    }
    if (Array.isArray(first)) {
      return forkPairFromRlp(first)
    }
  }
  return undefined
}

function ethForkIdFromPair(pair: unknown): EthForkIdFromEnr | undefined {
  if (!Array.isArray(pair) || pair.length < 2) return undefined
  const forkHashBytes = pair[0]
  const nextBytes = pair[1]
  if (!(forkHashBytes instanceof Uint8Array) || forkHashBytes.length !== 4) return undefined
  const nextFork =
    nextBytes instanceof Uint8Array && nextBytes.length > 0 ? bytesToBigInt(nextBytes) : 0n
  return { forkHash: bytesToHex(forkHashBytes), nextFork }
}

/**
 * EIP-868 `eth` value. DNS ENR RLP already expands list values, so this accepts
 * either the raw bytes or the decoded list.
 */
export function decodeEthForkIdFromEnrValue(ethValue: unknown): EthForkIdFromEnr | undefined {
  try {
    if (ethValue instanceof Uint8Array) {
      return ethForkIdFromPair(forkPairFromRlp(RLP.decode(ethValue)))
    }
    if (Array.isArray(ethValue)) {
      return ethForkIdFromPair(forkPairFromRlp(ethValue))
    }
    return undefined
  } catch {
    return undefined
  }
}

function portFromEnrBytes(bytes: Uint8Array | undefined): number | undefined {
  if (!(bytes instanceof Uint8Array) || bytes.length === 0 || bytes.length > 2) return undefined
  const port = bytesToInt(bytes)
  if (port < 1 || port > 65535) return undefined
  return port
}

/**
 * Map verified ENR key/value pairs to {@link PeerInfo} fields (no signature check).
 */
export function peerFieldsFromEnrPairs(obj: Record<string, unknown>): PeerInfo {
  const peerInfo: PeerInfo = {}

  const secp = obj.secp256k1
  if (secp instanceof Uint8Array && (secp.length === 33 || secp.length === 65)) {
    peerInfo.id = pk2id(secp)
  }

  const ip = obj.ip
  if (ip instanceof Uint8Array && ip.length === 4) {
    peerInfo.address = ipToString(ip)
  }

  const ip6 = obj.ip6
  if (ip6 instanceof Uint8Array && ip6.length === 16) {
    peerInfo.ipv6 = ipToString(ip6)
    if (peerInfo.address === undefined) {
      peerInfo.address = peerInfo.ipv6
    }
  }

  const tcp6 = obj.tcp6
  const tcp6Port = portFromEnrBytes(tcp6 instanceof Uint8Array ? tcp6 : undefined)
  if (tcp6Port !== undefined) peerInfo.tcp6Port = tcp6Port

  const udp6 = obj.udp6
  const udp6Port = portFromEnrBytes(udp6 instanceof Uint8Array ? udp6 : undefined)
  if (udp6Port !== undefined) peerInfo.udp6Port = udp6Port

  const tcp = obj.tcp
  const tcpPort = portFromEnrBytes(tcp instanceof Uint8Array ? tcp : undefined)
  if (tcpPort !== undefined) peerInfo.tcpPort = tcpPort

  const udp = obj.udp
  const udpPort = portFromEnrBytes(udp instanceof Uint8Array ? udp : undefined)
  if (udpPort !== undefined) peerInfo.udpPort = udpPort

  const ethForkId = decodeEthForkIdFromEnrValue(obj.eth)
  if (ethForkId !== undefined) peerInfo.ethForkId = ethForkId

  if (obj.ethy !== undefined) {
    peerInfo.ethyCapable = true
  }

  return peerInfo
}

/** Build ENR pair map from RLP `[seq, ...kvs]` tail (alternating utf8 keys). */
export function enrPairsFromKvs(kvs: unknown[]): Record<string, unknown> {
  const obj: Record<string, unknown> = {}
  for (let i = 0; i < kvs.length; i += 2) {
    const key = kvs[i]
    if (!(key instanceof Uint8Array)) continue
    obj[bytesToUtf8(key)] = kvs[i + 1]
  }
  return obj
}

/** True when discv4 ENR record lists an `ethy` key. */
export function ethyCapableFromDiscv4Record(record: unknown[]): boolean {
  for (let i = 2; i + 1 < record.length; i += 2) {
    const rawKey = record[i]
    if (!(rawKey instanceof Uint8Array)) continue
    const key = new TextDecoder().decode(rawKey)
    if (key === 'ethy') return true
  }
  return false
}

/** Read EIP-868 fork id from a discv4 ENRResponse RLP record list. */
export function ethForkIdFromDiscv4Record(record: unknown[]): EthForkIdFromEnr | undefined {
  for (let i = 2; i + 1 < record.length; i += 2) {
    const rawKey = record[i]
    if (!(rawKey instanceof Uint8Array)) continue
    const key = new TextDecoder().decode(rawKey)
    if (key === 'eth') {
      const val = record[i + 1]
      return decodeEthForkIdFromEnrValue(val)
    }
  }
  return undefined
}
