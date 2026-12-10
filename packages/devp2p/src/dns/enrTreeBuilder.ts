import type { Common } from '@ethereumjs/common'
import { RLP } from '@ethereumjs/rlp'
import { utf8ToBytes } from '@ethereumjs/util'
import { secp256k1 } from '@noble/curves/secp256k1.js'
import { base32, base64url } from '@scure/base'

import { extractDevp2pCrypto } from '../crypto.ts'
import { discv4ENRList } from '../dpt/discv4Enr.ts'
import { ENR } from './enr.ts'

const BRANCH_LIMIT = 255
const HASH_PREFIX = `${ENR.BRANCH_PREFIX}`

function hashSubdomain(entry: string): string {
  const { keccak256 } = extractDevp2pCrypto()
  const hash = keccak256(utf8ToBytes(entry))
  return base32.encode(hash.subarray(0, 16)).replace(/=/g, '').toUpperCase()
}

function splitBranch(children: string[]): string[] {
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
    txtRecords[hashSubdomain(enr)] = enr
    return hashSubdomain(enr)
  })

  const linkHashes = (opts.links ?? []).map((url) => {
    txtRecords[hashSubdomain(url)] = url
    return hashSubdomain(url)
  })
  if (linkHashes.length === 0) {
    const emptyBranch = `${HASH_PREFIX}`
    const hash = hashSubdomain(emptyBranch)
    txtRecords[hash] = emptyBranch
    linkHashes.push(hash)
  }

  const entryBranches = splitBranch(recordHashes)
  const entryRootHashes: string[] = []
  for (const branch of entryBranches) {
    const hash = hashSubdomain(branch)
    txtRecords[hash] = branch
    entryRootHashes.push(hash)
  }
  const eRoot =
    entryRootHashes.length === 1
      ? entryRootHashes[0]!
      : (() => {
          const parent = splitBranch(entryRootHashes)
          const root = hashSubdomain(parent[0]!)
          for (const p of parent) {
            const h = hashSubdomain(p)
            txtRecords[h] = p
          }
          return root
        })()

  const lRoot = linkHashes[0]!
  const prefix = `${ENR.ROOT_PREFIX}v1 e=${eRoot} l=${lRoot} seq=${opts.seq}`
  const rootRecord = signRoot(prefix, opts.privateKey, opts.common)
  txtRecords[opts.domain] = rootRecord

  const treeUrl = `${ENR.TREE_PREFIX}//${pubkeyB32}@${opts.domain}`
  return { treeUrl, rootRecord, txtRecords }
}

/** BIND-style zone export of TXT records. */
export function formatEnrTreeZone(domain: string, txtRecords: Record<string, string>): string {
  const lines: string[] = []
  for (const [sub, value] of Object.entries(txtRecords)) {
    lines.push(`${sub}.${domain}. IN TXT "${value.replace(/"/g, '\\"')}"`)
  }
  return `${lines.join('\n')}\n`
}
