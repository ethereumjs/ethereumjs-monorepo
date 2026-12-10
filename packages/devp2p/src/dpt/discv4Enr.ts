import { type Input, RLP } from '@ethereumjs/rlp'
import { bigIntToUnpaddedBytes, concatBytes, hexToBytes, utf8ToBytes } from '@ethereumjs/util'
import { secp256k1 } from '@noble/curves/secp256k1.js'

import { extractDevp2pCrypto } from '../crypto.ts'
import { isLoopbackNormalized, isPublicRoutableIp } from '../rlpx/subnet.ts'
import { ipToBytes, pk2id } from '../util.ts'

import type { Common } from '@ethereumjs/common'

/** EIP-778 node record as an RLP list, for a discv4 ENRResponse (packet type 0x06). */
export function discv4ENRList(
  privateKey: Uint8Array,
  endpoint: { address: string; udpPort: number; tcpPort: number },
  opts?: {
    includeEthyTag?: boolean
    common?: Common
    seq?: bigint | number
    ipv6Endpoint?: { address: string; udpPort?: number; tcpPort?: number }
  },
): Input[] {
  const seqRaw = opts?.seq ?? 1n
  const seq = bigIntToUnpaddedBytes(typeof seqRaw === 'bigint' ? seqRaw : BigInt(seqRaw))
  const port = (value: number) => Uint8Array.from([(value >>> 8) & 0xff, value & 0xff])
  // EIP-778 requires ENR key/value pairs to be strictly sorted lexicographically by key:
  // eth < ethy < id < ip < secp256k1 < tcp < udp
  const entries: Array<[string, Input]> = []
  if (opts?.common !== undefined) {
    const forkHashBytes = hexToBytes(opts.common.forkHash())
    const nextFork = opts.common.nextHardforkBlockOrTimestamp()
    const nextForkBytes =
      nextFork !== null && nextFork > 0n ? bigIntToUnpaddedBytes(nextFork) : new Uint8Array(0)
    entries.push(['eth', [[forkHashBytes, nextForkBytes]]])
  }
  if (opts?.includeEthyTag === true) {
    entries.push(['ethy', new Uint8Array(0)])
  }
  entries.push(['id', utf8ToBytes('v4')], ['ip', ipToBytes(endpoint.address)])
  const v6 = opts?.ipv6Endpoint
  if (v6 !== undefined && (isPublicRoutableIp(v6.address) || isLoopbackNormalized(v6.address))) {
    entries.push(['ip6', ipToBytes(v6.address)])
    const tcp6 = v6.tcpPort ?? endpoint.tcpPort
    const udp6 = v6.udpPort ?? endpoint.udpPort
    entries.push(['tcp6', port(tcp6)], ['udp6', port(udp6)])
  }
  entries.push(
    ['secp256k1', secp256k1.getPublicKey(privateKey, true)],
    ['tcp', port(endpoint.tcpPort)],
    ['udp', port(endpoint.udpPort)],
  )
  entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  const pairs: Input[] = []
  for (const [k, v] of entries) {
    pairs.push(utf8ToBytes(k), v)
  }
  const { keccak256 } = extractDevp2pCrypto(opts?.common)
  const content = RLP.encode([seq, ...pairs])
  const sigBytes = secp256k1.sign(keccak256(content), privateKey, {
    format: 'recovered',
    prehash: false,
    lowS: true,
  })
  const signature = concatBytes(sigBytes.subarray(1), Uint8Array.from([sigBytes[0]!]))
  return [signature, seq, ...pairs]
}

/** Verify EIP-778 signature (64-byte canonical or 65-byte legacy) and optional secp256k1 pubkey ↔ discv4 peer id binding. */
export function verifyDiscv4EnrRecord(
  record: unknown[],
  expectedPeerId?: Uint8Array,
  common?: Common,
): boolean {
  if (!Array.isArray(record) || record.length < 3) return false
  const [signature, seq, ...pairs] = record
  if (!(signature instanceof Uint8Array)) return false
  if (signature.length !== 64 && signature.length !== 65) return false
  if (!(seq instanceof Uint8Array)) return false
  if (pairs.length % 2 !== 0) return false
  try {
    const { keccak256 } = extractDevp2pCrypto(common)
    const content = RLP.encode([seq, ...(pairs as Input[])])
    let pubkey: Uint8Array | undefined
    for (let i = 0; i + 1 < pairs.length; i += 2) {
      const rawKey = pairs[i]
      if (!(rawKey instanceof Uint8Array)) continue
      const key = new TextDecoder().decode(rawKey)
      if (key === 'secp256k1') {
        const val = pairs[i + 1]
        if (val instanceof Uint8Array && val.length === 33) pubkey = val
        break
      }
    }
    if (pubkey === undefined) return false
    const sigCompact = signature.length === 65 ? signature.subarray(0, 64) : signature
    const ok = secp256k1.verify(sigCompact, keccak256(content), pubkey, {
      lowS: false,
      prehash: false,
    })
    if (!ok) return false
    if (expectedPeerId !== undefined && !equalsPeerId(expectedPeerId, pk2id(pubkey))) {
      return false
    }
    return true
  } catch {
    return false
  }
}

function equalsPeerId(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false
  }
  return true
}

/** Read the advertised TCP port from a discv4 ENRResponse record list. */
export function tcpPortFromDiscv4Enr(record: unknown[]): number | undefined {
  for (let i = 2; i + 1 < record.length; i += 2) {
    const rawKey = record[i]
    if (!(rawKey instanceof Uint8Array)) continue
    const key = new TextDecoder().decode(rawKey)
    if (key === 'tcp') {
      const b = record[i + 1]
      if (b instanceof Uint8Array && b.length >= 2) {
        return (b[0]! << 8) | b[1]!
      }
      if (b instanceof Uint8Array && b.length === 1) {
        return b[0]!
      }
    }
  }
  return undefined
}
