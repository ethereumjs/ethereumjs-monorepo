import { RLP } from '@ethereumjs/rlp'
import { EthereumJSErrorWithoutCode, utf8ToBytes } from '@ethereumjs/util'
import { secp256k1 } from '@noble/curves/secp256k1.js'
import { base32, base64url } from '@scure/base'

import { extractDevp2pCrypto } from '../crypto.ts'
import { discv4ENRList } from '../dpt/discv4Enr.ts'

import { ENR } from './enr.ts'

import type { Common } from '@ethereumjs/common'

const BRANCH_LIMIT = 255
const HASH_PREFIX = `${ENR.BRANCH_PREFIX}`

function hashSubdomain(entry: string, common?: Common): string {
  const { keccak256 } = extractDevp2pCrypto(common)
  const hash = keccak256(utf8ToBytes(entry))
  return base32.encode(hash.subarray(0, 16)).replace(/=/g, '').toUpperCase()
}

function splitBranch(children: string[]): string[] {
  if (children.length === 0) return [HASH_PREFIX]
  const out: string[] = []
  let current = HASH_PREFIX
  for (const child of children) {
    const piece = current.length === HASH_PREFIX.length ? child : `,${child}`
    if (current.length + piece.length > BRANCH_LIMIT) {
      if (current.length > HASH_PREFIX.length) out.push(current)
      current = `${HASH_PREFIX}${child}`
    } else {
      current += piece
    }
  }
  if (current.length > HASH_PREFIX.length) out.push(current)
  return out
}

/**
 * Recursively pack leaf hashes into `<= 255`-char `enrtree-branch:` nodes until a single root hash remains.
 * Works for 0, 1, or thousands of leaves without orphaning intermediate branches.
 */
function buildBranchTree(
  leafHashes: string[],
  txtRecords: Record<string, string>,
  common?: Common,
): string {
  let level = splitBranch(leafHashes).map((branch) => {
    const hash = hashSubdomain(branch, common)
    txtRecords[hash] = branch
    return hash
  })
  while (level.length > 1) {
    level = splitBranch(level).map((branch) => {
      const hash = hashSubdomain(branch, common)
      txtRecords[hash] = branch
      return hash
    })
  }
  return level[0]!
}

function signRoot(rootRecord: string, privateKey: Uint8Array, common?: Common): string {
  const signedComponent = rootRecord.split(' sig')[0]!
  const { keccak256, ecsign } = extractDevp2pCrypto(common)
  const hash = keccak256(utf8ToBytes(signedComponent))
  const sigBytes = ecsign(hash, privateKey)
  const sig = base64url.encode(sigBytes).replace(/=/g, '')
  return `${signedComponent} sig=${sig}`
}

/** Build `enr:` canonical string from signing key and endpoint tuple. */
export function encodeEnrRecord(
  privateKey: Uint8Array,
  endpoint: { address: string; udpPort: number; tcpPort: number },
  opts?: {
    includeEthyTag?: boolean
    common?: Common
    seq?: bigint
    ipv6Endpoint?: { address: string; udpPort?: number; tcpPort?: number }
  },
): string {
  const list = discv4ENRList(privateKey, endpoint, {
    includeEthyTag: opts?.includeEthyTag,
    common: opts?.common,
    seq: opts?.seq ?? 1n,
    ipv6Endpoint: opts?.ipv6Endpoint,
  })
  const encoded = RLP.encode(list)
  return `${ENR.RECORD_PREFIX}${base64url.encode(encoded).replace(/=/g, '')}`
}

export type BuildEip1459TreeOpts = {
  domain: string
  privateKey: Uint8Array
  records: string[]
  seq: number
  links?: string[]
  common?: Common
}

/** Publish an EIP-1459 DNS ENR tree (TXT records keyed by base32 subdomain). */
export function buildEip1459Tree(opts: BuildEip1459TreeOpts): {
  treeUrl: string
  rootRecord: string
  txtRecords: Record<string, string>
} {
  const pubkey = secp256k1.getPublicKey(opts.privateKey, true)
  const pubkeyB32 = base32.encode(pubkey).replace(/=/g, '').toUpperCase()
  const txtRecords: Record<string, string> = {}

  const recordHashes = opts.records.map((enr) => {
    const h = hashSubdomain(enr, opts.common)
    txtRecords[h] = enr
    return h
  })

  const linkHashes = (opts.links ?? []).map((url) => {
    const h = hashSubdomain(url, opts.common)
    txtRecords[h] = url
    return h
  })

  const eRoot = buildBranchTree(recordHashes, txtRecords, opts.common)
  const lRoot = buildBranchTree(linkHashes, txtRecords, opts.common)

  const prefix = `${ENR.ROOT_PREFIX}v1 e=${eRoot} l=${lRoot} seq=${opts.seq}`
  const rootRecord = signRoot(prefix, opts.privateKey, opts.common)
  txtRecords[opts.domain] = rootRecord

  const treeUrl = `${ENR.TREE_PREFIX}//${pubkeyB32}@${opts.domain}`
  return { treeUrl, rootRecord, txtRecords }
}

/** One DNS character-string holds at most 255 bytes (RFC 1035 §3.3). */
const TXT_STRING_LIMIT = 255
/** Dot-separated labels of letters, digits, `-` and `_`. */
const ZONE_NAME = /^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)*$/
/** Printable ASCII only, so a value can never end its line or record early. */
const PRINTABLE_ASCII = /^[\x20-\x7e]*$/

/** Quote a TXT value for a zone file: escape `\` and `"`, split it into <= 255-char strings. */
function quoteTxtValue(value: string): string {
  const parts: string[] = []
  for (let i = 0; i < value.length; i += TXT_STRING_LIMIT) {
    parts.push(value.slice(i, i + TXT_STRING_LIMIT))
  }
  if (parts.length === 0) parts.push('')
  return parts.map((part) => `"${part.replace(/[\\"]/g, '\\$&')}"`).join(' ')
}

/**
 * BIND-style zone export of TXT records.
 *
 * Names must be plain hostnames and values printable ASCII, or this throws: a record value
 * can't add lines to the zone. `\` and `"` are escaped. A value over 255 characters is
 * written as several quoted strings, which resolvers join back together.
 */
export function formatEnrTreeZone(domain: string, txtRecords: Record<string, string>): string {
  if (!ZONE_NAME.test(domain)) {
    throw EthereumJSErrorWithoutCode(`Invalid zone domain: ${JSON.stringify(domain)}`)
  }
  const lines: string[] = []
  for (const [sub, value] of Object.entries(txtRecords)) {
    if (sub !== domain && !ZONE_NAME.test(sub)) {
      throw EthereumJSErrorWithoutCode(`Invalid TXT record name: ${JSON.stringify(sub)}`)
    }
    if (!PRINTABLE_ASCII.test(value)) {
      throw EthereumJSErrorWithoutCode(`TXT value for ${sub} must be printable ASCII`)
    }
    const fqdn = sub === domain ? `${domain}.` : `${sub}.${domain}.`
    lines.push(`${fqdn} IN TXT ${quoteTxtValue(value)}`)
  }
  return `${lines.join('\n')}\n`
}
