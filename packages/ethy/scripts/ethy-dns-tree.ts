/**
 * Build a signed EIP-1459 ETHY DNS ENR tree (offline; no network I/O).
 *
 * Usage:
 *   tsx scripts/ethy-dns-tree.ts --domain ethy.example --seq 1 --key <hex> --input endpoints.json
 *   tsx scripts/ethy-dns-tree.ts --domain ethy.example --seq 1 --key <hex> --input records.json --format zone
 */
import * as fs from 'node:fs'

import { buildEip1459Tree, encodeEnrRecord, formatEnrTreeZone } from '@ethereumjs/devp2p'
import { hexToBytes } from '@ethereumjs/util'

type InputRow =
  | { privateKeyHex: string; enr: string }
  | {
      privateKeyHex: string
      endpoint: { address: string; udpPort: number; tcpPort: number }
      includeEthyTag?: boolean
    }

type EndpointDump = {
  address: string
  tcpPort: number
  udpPort: number
  bucketsBitmask: number
}

function parseArgs(argv: string[]): {
  domain: string
  seq: number
  keyHex?: string
  inputPath: string
  format: 'json' | 'zone'
} {
  let domain = ''
  let seq = 1
  let keyHex: string | undefined
  let inputPath = ''
  let format: 'json' | 'zone' = 'json'
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--domain') {
      domain = argv[++i] ?? ''
      continue
    }
    if (a === '--seq') {
      seq = Number.parseInt(argv[++i] ?? '1', 10)
      continue
    }
    if (a === '--key') {
      keyHex = (argv[++i] ?? '').replace(/^0x/i, '')
      continue
    }
    if (a === '--input') {
      inputPath = argv[++i] ?? ''
      continue
    }
    if (a === '--format') {
      const f = argv[++i]
      if (f !== 'json' && f !== 'zone') throw new Error('--format must be json or zone')
      format = f
      continue
    }
  }
  if (!domain) throw new Error('--domain is required')
  if (!inputPath) throw new Error('--input is required')
  return { domain, seq, keyHex, inputPath, format }
}

function isEndpointDump(value: unknown): value is EndpointDump[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    typeof value[0] === 'object' &&
    value[0] !== null &&
    'address' in value[0]!
  )
}

function main(): void {
  const { domain, seq, keyHex, inputPath, format } = parseArgs(process.argv)
  const raw = JSON.parse(fs.readFileSync(inputPath, 'utf8')) as unknown
  let records: string[] = []
  let signingKey: Uint8Array | undefined =
    keyHex !== undefined && /^[0-9a-f]{64}$/i.test(keyHex) ? hexToBytes(`0x${keyHex}`) : undefined

  if (isEndpointDump(raw)) {
    if (signingKey === undefined) {
      throw new Error('endpoint dump input requires --key <64-hex secp256k1 private key>')
    }
    records = raw.map((e) =>
      encodeEnrRecord(
        signingKey!,
        { address: e.address, udpPort: e.udpPort, tcpPort: e.tcpPort },
        { includeEthyTag: true },
      ),
    )
  } else if (Array.isArray(raw)) {
    for (const row of raw as InputRow[]) {
      if ('enr' in row && typeof row.enr === 'string') {
        records.push(row.enr)
        if (signingKey === undefined && row.privateKeyHex) {
          signingKey = hexToBytes(`0x${row.privateKeyHex.replace(/^0x/i, '')}`)
        }
        continue
      }
      if ('endpoint' in row) {
        const pk = hexToBytes(`0x${row.privateKeyHex.replace(/^0x/i, '')}`)
        if (signingKey === undefined) signingKey = pk
        records.push(
          encodeEnrRecord(pk, row.endpoint, { includeEthyTag: row.includeEthyTag ?? true }),
        )
      }
    }
  } else {
    throw new Error('input must be a JSON array of ENR rows or rendezvous endpoint dump')
  }

  if (signingKey === undefined) {
    throw new Error('could not resolve a signing private key (--key or per-row privateKeyHex)')
  }
  if (records.length === 0) throw new Error('no ENR records to publish')

  const tree = buildEip1459Tree({
    domain,
    privateKey: signingKey,
    records,
    seq,
  })

  if (format === 'zone') {
    process.stdout.write(`${formatEnrTreeZone(domain, tree.txtRecords)}\n`)
  } else {
    process.stdout.write(`${JSON.stringify(tree, null, 2)}\n`)
  }
}

main()