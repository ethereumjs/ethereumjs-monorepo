import { readFileSync } from 'node:fs'
import { createGenesisBlockHeader } from '@ethereumjs/block'
import {
  type ChainConfig,
  ChainGenesis,
  Common,
  type GenesisState,
  Hardfork,
  findPresetChainConfig,
  parseGethGenesis,
  parseGethGenesisState,
} from '@ethereumjs/common'
import { parseEnodeUrl } from '@ethereumjs/devp2p'
import { genesisMPTStateRoot } from '@ethereumjs/mpt'
import { EthereumJSErrorWithoutCode, bytesToHex } from '@ethereumjs/util'

import { activeHardfork } from './chainHardfork.ts'

import type { PeerInfo } from '@ethereumjs/devp2p'

export type CustodyReason =
  | 'explicit_full'
  | 'explicit_custody'
  | 'saved_config'
  | 'dev_default'
  | 'genesis_default'
  | 'default'

export type ResolvedEthyNetwork = {
  slug: string
  chain: ChainConfig
  chainId: bigint
  hardfork: string
  genesisHash: string
  genesisStateRoot: Uint8Array
  genesisHeaderRlp: Uint8Array
  genesisAlloc: GenesisState | undefined
  amsterdamAtGenesis: boolean
  amsterdamActivateAt: bigint | undefined
  bootnodes: PeerInfo[]
  source: 'preset' | 'genesis' | 'dev'
}

const MAX_GENESIS_FILE_BYTES = 32 * 1024 * 1024

export function slugFromGenesis(
  name: string | undefined,
  chainId: number,
  genesisHash: string,
): string {
  const raw =
    name !== undefined && name.trim().length > 0
      ? name.trim().toLowerCase()
      : `custom-${chainId}-${genesisHash.slice(2, 10)}`
  const sanitized = raw
    .replace(/[^a-z0-9-]+/gu, '-')
    .replace(/^-+|-+$/gu, '')
    .slice(0, 32)
  if (sanitized.length === 0) {
    throw EthereumJSErrorWithoutCode('Invalid network slug after sanitization')
  }
  return sanitized
}

export function isAmsterdamActiveAtGenesis(chain: ChainConfig): boolean {
  const common = new Common({ chain, hardfork: Hardfork.Chainstart })
  const ts = genesisTimestampBigInt(common)
  common.setHardforkBy({ blockNumber: 0n, timestamp: ts })
  return common.isActivatedEIP(7928)
}

function genesisTimestampBigInt(common: Common): bigint {
  const raw = common.genesis().timestamp
  if (raw === undefined) return 0n
  if (typeof raw === 'string') return BigInt(raw)
  return BigInt(raw)
}

export function amsterdamActivateAtForChain(chain: ChainConfig): bigint | undefined {
  const common = new Common({ chain, hardfork: Hardfork.Chainstart })
  const row = common.hardforks().find((r) => r.name === Hardfork.Amsterdam)
  if (row?.timestamp === undefined || row.timestamp === null) return undefined
  return typeof row.timestamp === 'bigint' ? row.timestamp : BigInt(row.timestamp)
}

function forkHashesOntoChain(chain: ChainConfig, common: Common): void {
  for (const hf of chain.hardforks) {
    const row = common.hardforks().find((r) => r.name === hf.name)
    if (row?.forkHash !== undefined && row.forkHash !== null && row.forkHash.length > 0) {
      hf.forkHash = row.forkHash
    }
  }
}

export function resolvePresetNetwork(name: string): ResolvedEthyNetwork {
  const chain = findPresetChainConfig(name)
  if (chain === undefined) {
    throw EthereumJSErrorWithoutCode(`Unsupported network for P2P: ${name}`)
  }
  const slug = name.trim().toLowerCase()
  const chainId = BigInt(chain.chainId)
  const genesisEntry = ChainGenesis[Number(chainId) as keyof typeof ChainGenesis]
  const genesisStateRoot = genesisEntry?.stateRoot ?? new Uint8Array(32)
  const common = new Common({ chain, hardfork: Hardfork.Chainstart })
  const header = createGenesisBlockHeader(common, genesisStateRoot)
  const genesisHash = bytesToHex(header.hash())
  return {
    slug,
    chain,
    chainId,
    hardfork: activeHardfork(chain),
    genesisHash,
    genesisStateRoot,
    genesisHeaderRlp: header.serialize(),
    genesisAlloc: undefined,
    amsterdamAtGenesis: isAmsterdamActiveAtGenesis(chain),
    amsterdamActivateAt: amsterdamActivateAtForChain(chain),
    bootnodes: [],
    source: 'preset',
  }
}

export async function resolveGenesisFile(opts: {
  filePath: string
  bootnodes?: string[]
  networkName?: string
  sourceOverride?: 'genesis' | 'dev'
  readFile?: (path: string) => Uint8Array
}): Promise<ResolvedEthyNetwork> {
  const readFile = opts.readFile ?? ((p: string) => readFileSync(p))
  const bytes = readFile(opts.filePath)
  if (bytes.byteLength > MAX_GENESIS_FILE_BYTES) {
    throw EthereumJSErrorWithoutCode(`Genesis file ${opts.filePath} exceeds 32 MiB limit`)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(new TextDecoder().decode(bytes))
  } catch {
    throw EthereumJSErrorWithoutCode(`Failed to parse genesis JSON at ${opts.filePath}`)
  }
  const geth = parsed as Parameters<typeof parseGethGenesis>[0]
  const chain = parseGethGenesis(geth, opts.networkName) as ChainConfig
  const alloc = parseGethGenesisState(geth)
  const genesisStateRoot = await genesisMPTStateRoot(alloc)
  const common = new Common({ chain, hardfork: Hardfork.Chainstart })
  const header = createGenesisBlockHeader(common, genesisStateRoot)
  common.setForkHashes(header.hash())
  forkHashesOntoChain(chain, common)
  const positioned = common.copy()
  positioned.setHardforkBy({
    blockNumber: 0n,
    timestamp: genesisTimestampBigInt(positioned),
  })
  const hardfork = positioned.hardfork()
  chain.defaultHardfork = hardfork
  const genesisHash = bytesToHex(header.hash())
  const chainId = BigInt(chain.chainId)
  const slug = slugFromGenesis(opts.networkName ?? geth.name, Number(chainId), genesisHash)

  const bootnodes: PeerInfo[] = []
  const seen = new Set<string>()
  for (const url of opts.bootnodes ?? []) {
    for (const part of url.split(',')) {
      const trimmed = part.trim()
      if (trimmed.length === 0) continue
      const enode = parseEnodeUrl(trimmed)
      const idHex = bytesToHex(enode.id)
      if (seen.has(idHex)) continue
      seen.add(idHex)
      bootnodes.push({ address: enode.address, tcpPort: enode.tcpPort, id: enode.id })
      chain.bootstrapNodes = chain.bootstrapNodes ?? []
      chain.bootstrapNodes.push({
        ip: enode.address,
        port: enode.tcpPort,
        id: idHex.slice(2),
        location: '',
        comment: '',
      })
    }
  }

  return {
    slug,
    chain,
    chainId,
    hardfork,
    genesisHash,
    genesisStateRoot,
    genesisHeaderRlp: header.serialize(),
    genesisAlloc: alloc,
    amsterdamAtGenesis: isAmsterdamActiveAtGenesis(chain),
    amsterdamActivateAt: amsterdamActivateAtForChain(chain),
    bootnodes,
    source: opts.sourceOverride ?? 'genesis',
  }
}

/** In-memory dev genesis (chain id 313370). */
export function devGethGenesisObject(): Record<string, unknown> {
  return {
    config: {
      chainId: 313370,
      homesteadBlock: 0,
      eip150Block: 0,
      eip155Block: 0,
      eip158Block: 0,
      byzantiumBlock: 0,
      constantinopleBlock: 0,
      petersburgBlock: 0,
      istanbulBlock: 0,
      berlinBlock: 0,
      londonBlock: 0,
      mergeNetsplitBlock: 0,
      terminalTotalDifficulty: 0,
      terminalTotalDifficultyPassed: true,
      shanghaiTime: 0,
      cancunTime: 0,
      pragueTime: 0,
      osakaTime: 0,
      amsterdamTime: 0,
    },
    nonce: '0x0000000000000000',
    timestamp: '0x0',
    extraData: '0x',
    gasLimit: '0x1c9c380',
    difficulty: '0x0',
    mixHash: `0x${'00'.repeat(32)}`,
    coinbase: '0x0000000000000000000000000000000000000000',
    alloc: {
      '0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266': {
        balance: '1000000000000000000000',
      },
      '0x70997970c51812dc3a010c7d01b50e0d17dc79c8': {
        balance: '1000000000000000000000',
      },
    },
    name: 'dev',
  }
}

export async function resolveDevNetwork(networkName?: string): Promise<ResolvedEthyNetwork> {
  const json = devGethGenesisObject()
  const chain = parseGethGenesis(json as never, networkName ?? 'dev') as ChainConfig
  const alloc = parseGethGenesisState(json as never)
  const genesisStateRoot = await genesisMPTStateRoot(alloc)
  const common = new Common({ chain, hardfork: Hardfork.Chainstart })
  const header = createGenesisBlockHeader(common, genesisStateRoot)
  common.setForkHashes(header.hash())
  forkHashesOntoChain(chain, common)
  const positioned = common.copy()
  positioned.setHardforkBy({ blockNumber: 0n, timestamp: 0n })
  chain.defaultHardfork = positioned.hardfork()
  const genesisHash = bytesToHex(header.hash())
  return {
    slug: networkName !== undefined ? slugFromGenesis(networkName, 313370, genesisHash) : 'dev',
    chain,
    chainId: 313370n,
    hardfork: positioned.hardfork(),
    genesisHash,
    genesisStateRoot,
    genesisHeaderRlp: header.serialize(),
    genesisAlloc: alloc,
    amsterdamAtGenesis: true,
    amsterdamActivateAt: 0n,
    bootnodes: [],
    source: 'dev',
  }
}

export function resolvedGenesisHash(resolved: ResolvedEthyNetwork): string {
  return resolved.genesisHash
}

export function presetGenesisHash(network: string): string {
  return resolvePresetNetwork(network).genesisHash
}
