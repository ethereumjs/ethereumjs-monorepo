import { validateBeaconEndpoint } from '@ethereumjs/beacon-light'
import { findPresetChainConfig } from '@ethereumjs/common'
import { isPublicRoutableIp } from '@ethereumjs/devp2p'
import { EthereumJSErrorWithoutCode } from '@ethereumjs/util'

import { parseOllamaModelArg } from '../persist/userConfig.ts'
import {
  DEFAULT_SNAP_GAP_FILL,
  type EthySnapPolicy,
  parseEthySnapPolicy,
  validateSnapPolicyFlags,
} from '../sync/custodyGapFill.ts'

import type { NatConfig } from '@ethereumjs/devp2p'

export type EthySyncMode = 'auto' | 'ethy' | 'snap' | 'genesis-bal'

export type EthyAiMemory = 'ephemeral' | 'off'

export type EthyAiModeCli = 'default' | 'off' | 'local'

export const DEFAULT_CUSTODY_COUNT = 2

export interface EthyCliArgs {
  network: string
  demo: boolean
  headless: boolean
  fresh: boolean
  dataDir?: string
  listenPort?: number
  rpcEnabled: boolean
  rpcHost: string
  rpcPort?: number
  rpcPortExplicit: boolean
  rpcHosts?: string
  rpcCorsDomain?: string
  rpcAllowRemote: boolean
  rpcWsEnabled: boolean
  aiAllowUnverifiedDownload: boolean
  syncMode: EthySyncMode
  /** Custody dial 1..16 (default 2). WP-16d. */
  custodyCount: number
  /** True when `--custody` was passed (not default / config). */
  custodyExplicit: boolean
  /** `--full` → custody 16. */
  fullCustody: boolean
  /** Explicit opt-in to mount dial `snap/1` (WP-16d). */
  snapBootstrap: boolean
  /** Forbid transient `snap/1` gap-fill (WP-20). */
  ethyOnly: boolean
  /** Resolved snap mount policy (WP-20). */
  snapPolicy: EthySnapPolicy
  /** `enode://` URLs for direct dial after P2P start. */
  connectEnodeUrls: string[]
  llmUrl?: string
  llmModel?: string
  llmAllowRemote: boolean
  aiMemory: EthyAiMemory
  /** True when `--ai-memory` or `--no-ai-history` was explicitly passed on CLI. */
  aiMemoryExplicit?: boolean
  recordFixturePath?: string
  /** `--ai default|off|local` */
  aiMode?: EthyAiModeCli
  noAi?: boolean
  /** `--ollama [model]` — true when flag present without model name */
  ollama?: string | true
  aiSave?: boolean
  aiSetup?: boolean
  noSave?: boolean
  /** `--ai-share-prompts` — opt in to RAM-only prompt steering (WP-10c). */
  aiSharePrompts?: boolean
  /** Background shadow pivot refresh (WP-11b); off with `--no-shadow-refresh`. */
  shadowRefreshEnabled: boolean
  nat: NatConfig
  /** `--public` — operator asserts inbound reachability (VPS / manual port forward). */
  publicNode: boolean
  maxInbound?: number
  maxPeers?: number
  rendezvous: boolean
  exportEnrPath?: string
  ethyDnsUrls: string[]
  /** Trusted weak-subjectivity checkpoint root (`0x` + 64 hex). */
  clCheckpoint?: string
  /** Beacon REST overrides (repeatable or comma-separated). */
  beaconUrls: string[]
  genesisPath?: string
  bootnodeUrls: string[]
  networkName?: string
  dev: boolean
  devBlockTimeSec: number
  /** Minimum free disk (GiB) before write pause; `0` disables (WP-25). */
  minDiskGb: number
  /** Expose Prometheus metrics at `GET /metrics` (WP-25). */
  metrics: boolean
  /** Standalone health/metrics port when RPC is off (WP-25). */
  healthPort?: number
  healthPortExplicit: boolean
}

function parseNatFlag(value: string): NatConfig {
  const lower = value.toLowerCase()
  if (lower === 'auto' || lower === 'none') return { mode: lower }
  if (lower === 'igd' || lower === 'upnp') return { mode: 'igd' }
  if (lower === 'pmp' || lower === 'nat-pmp') return { mode: 'pmp' }
  if (lower.startsWith('extip:')) {
    const ip = value.slice('extip:'.length)
    if (!isPublicRoutableIp(ip)) {
      throw EthereumJSErrorWithoutCode(
        `--nat extip requires a public routable IPv4/IPv6 address, got ${ip}`,
      )
    }
    return { mode: 'extip', ip }
  }
  throw EthereumJSErrorWithoutCode(`--nat must be auto|none|igd|pmp|extip:<ip>`)
}

export function parseEthyArgs(argv: string[]): EthyCliArgs {
  const args = argv.slice(2)
  let network = 'sepolia'
  let networkExplicit = false
  let demo = false
  let headless = false
  let fresh = false
  let dataDir: string | undefined
  let listenPort: number | undefined
  let syncMode: EthySyncMode = 'auto'
  let rpcEnabled = true
  let rpcHost = '127.0.0.1'
  let rpcPort: number | undefined
  let rpcPortExplicit = false
  let rpcForced = false
  let rpcHosts: string | undefined
  let rpcCorsDomain: string | undefined
  let rpcAllowRemote = false
  let rpcWsEnabled = true
  let aiAllowUnverifiedDownload = false
  const connectEnodeUrls: string[] = []
  let llmUrl: string | undefined
  let llmModel: string | undefined
  let llmAllowRemote = false
  let aiMemory: EthyAiMemory = 'ephemeral'
  let aiMemoryExplicit = false
  let recordFixturePath: string | undefined
  let aiMode: EthyAiModeCli | undefined
  let noAi = false
  let ollama: string | true | undefined
  let aiSave = false
  let aiSetup = false
  let noSave = false
  let aiSharePrompts: boolean | undefined
  let shadowRefreshEnabled = true
  let custodyCount = DEFAULT_CUSTODY_COUNT
  let fullCustody = false
  let snapBootstrap = false
  let ethyOnly = false
  let custodyExplicit = false
  let nat: NatConfig = { mode: 'auto' }
  let publicNode = false
  let maxInbound: number | undefined
  let maxPeers: number | undefined
  let rendezvous = false
  let exportEnrPath: string | undefined
  const ethyDnsUrls: string[] = []
  let clCheckpoint: string | undefined
  const beaconUrls: string[] = []
  let genesisPath: string | undefined
  const bootnodeUrls: string[] = []
  let networkName: string | undefined
  let dev = false
  let devBlockTimeSec = 4
  let minDiskGb = 2
  let metrics = false
  let healthPort: number | undefined
  let healthPortExplicit = false

  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (a === '--datadir' || a === '--data-dir') {
      const next = args[++i]
      if (next === undefined) throw EthereumJSErrorWithoutCode(`${a} requires a path`)
      dataDir = next
      continue
    }
    if (a === '--port') {
      const next = args[++i]
      if (next === undefined) throw EthereumJSErrorWithoutCode('--port requires a number')
      listenPort = Number.parseInt(next, 10)
      if (listenPort < 1 || listenPort > 65535)
        throw EthereumJSErrorWithoutCode('--port out of range')
      continue
    }
    if (a === '--connect') {
      const next = args[++i]
      if (next === undefined) throw EthereumJSErrorWithoutCode(`${a} requires an enode URL`)
      if (!next.startsWith('enode://')) {
        throw EthereumJSErrorWithoutCode(
          `${a} requires enode://<id>@host:port (RLPx needs the node id)`,
        )
      }
      connectEnodeUrls.push(next)
      continue
    }
    if (a === '--demo') {
      demo = true
      continue
    }
    if (a === '--min-disk-gb') {
      const next = args[++i]
      if (next === undefined) throw EthereumJSErrorWithoutCode(`${a} requires a number`)
      minDiskGb = Number(next)
      if (!Number.isFinite(minDiskGb) || minDiskGb < 0) {
        throw EthereumJSErrorWithoutCode(`${a} must be a finite number >= 0`)
      }
      continue
    }
    if (a === '--metrics') {
      metrics = true
      continue
    }
    if (a === '--health-port') {
      const next = args[++i]
      if (next === undefined) throw EthereumJSErrorWithoutCode(`${a} requires a port`)
      if (!/^\d+$/u.test(next)) {
        throw EthereumJSErrorWithoutCode(`${a} must be an integer port 0..65535`)
      }
      healthPort = Number.parseInt(next, 10)
      healthPortExplicit = true
      if (!Number.isInteger(healthPort) || healthPort < 0 || healthPort > 65535) {
        throw EthereumJSErrorWithoutCode(`${a} out of range`)
      }
      continue
    }
    if (a === '--no-rpc') {
      rpcEnabled = false
      continue
    }
    if (a === '--no-rpc-ws') {
      rpcWsEnabled = false
      continue
    }
    if (a === '--rpc') {
      rpcEnabled = true
      rpcForced = true
      continue
    }
    if (a === '--rpc-host') {
      const next = args[++i]
      if (next === undefined) throw EthereumJSErrorWithoutCode('--rpc-host requires a host')
      rpcHost = next
      continue
    }
    if (a === '--rpc-hosts') {
      const next = args[++i]
      if (next === undefined)
        throw EthereumJSErrorWithoutCode('--rpc-hosts requires a CSV list or *')
      rpcHosts = next
      continue
    }
    if (a === '--rpc-cors-domain') {
      const next = args[++i]
      if (next === undefined)
        throw EthereumJSErrorWithoutCode('--rpc-cors-domain requires a CSV list or *')
      rpcCorsDomain = next
      continue
    }
    if (a === '--rpc-allow-remote') {
      rpcAllowRemote = true
      continue
    }
    if (a === '--ai-allow-unverified-download') {
      aiAllowUnverifiedDownload = true
      continue
    }
    if (a === '--rpc-port') {
      const next = args[++i]
      if (next === undefined) throw EthereumJSErrorWithoutCode('--rpc-port requires a number')
      rpcPort = Number.parseInt(next, 10)
      if (rpcPort < 0 || rpcPort > 65535)
        throw EthereumJSErrorWithoutCode('--rpc-port out of range')
      rpcPortExplicit = true
      rpcForced = true
      continue
    }
    if (a === '--headless') {
      headless = true
      continue
    }
    if (a === '--fresh') {
      fresh = true
      continue
    }
    if (a === '--sync-mode') {
      const next = args[++i]
      if (next !== 'auto' && next !== 'ethy' && next !== 'snap' && next !== 'genesis-bal') {
        throw EthereumJSErrorWithoutCode('--sync-mode must be auto, ethy, snap, or genesis-bal')
      }
      syncMode = next
      continue
    }
    if (a === '--genesis') {
      const next = args[++i]
      if (next === undefined || next.trim().length === 0) {
        throw EthereumJSErrorWithoutCode('--genesis requires a file path')
      }
      genesisPath = next.trim()
      continue
    }
    if (a === '--bootnodes') {
      const next = args[++i]
      if (next === undefined || next.trim().length === 0) {
        throw EthereumJSErrorWithoutCode('--bootnodes requires enode:// URL(s)')
      }
      bootnodeUrls.push(next)
      continue
    }
    if (a === '--network-name') {
      const next = args[++i]
      if (next === undefined || next.trim().length === 0) {
        throw EthereumJSErrorWithoutCode('--network-name requires a slug')
      }
      networkName = next.trim()
      continue
    }
    if (a === '--dev') {
      dev = true
      continue
    }
    if (a === '--dev-block-time') {
      const next = args[++i]
      if (next === undefined) throw EthereumJSErrorWithoutCode('--dev-block-time requires seconds')
      const n = Number.parseInt(next, 10)
      if (Number.isNaN(n) || n < 0)
        throw EthereumJSErrorWithoutCode('--dev-block-time must be an integer >= 0')
      devBlockTimeSec = n
      continue
    }
    if (a === '--custody') {
      const next = args[++i]
      if (next === undefined) throw EthereumJSErrorWithoutCode('--custody requires a number 1..16')
      if (fullCustody) throw EthereumJSErrorWithoutCode('--custody cannot be combined with --full')
      if (!/^\d+$/.test(next)) {
        throw EthereumJSErrorWithoutCode(
          '--custody must be an integer between 1 and 16 (0 is not allowed)',
        )
      }
      custodyCount = Number.parseInt(next, 10)
      custodyExplicit = true
      if (Number.isNaN(custodyCount) || custodyCount < 1 || custodyCount > 16) {
        throw EthereumJSErrorWithoutCode('--custody must be between 1 and 16 (0 is not allowed)')
      }
      continue
    }
    if (a === '--full') {
      fullCustody = true
      custodyCount = 16
      continue
    }
    if (a === '--snap-bootstrap') {
      snapBootstrap = true
      continue
    }
    if (a === '--ethy-only') {
      ethyOnly = true
      continue
    }
    if (a === '--llm-url') {
      const next = args[++i]
      if (next === undefined) throw EthereumJSErrorWithoutCode('--llm-url requires a base URL')
      llmUrl = next
      continue
    }
    if (a === '--llm-model') {
      const next = args[++i]
      if (next === undefined) throw EthereumJSErrorWithoutCode('--llm-model requires a model id')
      llmModel = next
      continue
    }
    if (a === '--llm-allow-remote') {
      llmAllowRemote = true
      continue
    }
    if (a === '--ai-memory') {
      const next = args[++i]
      if (next !== 'ephemeral' && next !== 'off') {
        throw EthereumJSErrorWithoutCode('--ai-memory must be ephemeral or off')
      }
      aiMemory = next
      aiMemoryExplicit = true
      continue
    }
    if (a === '--no-ai-history') {
      aiMemory = 'off'
      aiMemoryExplicit = true
      continue
    }
    if (a === '--ai-share-prompts') {
      aiSharePrompts = true
      continue
    }
    if (a === '--no-ai') {
      noAi = true
      continue
    }
    if (a === '--ai') {
      const next = args[++i]
      if (next !== 'default' && next !== 'off' && next !== 'local') {
        throw EthereumJSErrorWithoutCode('--ai must be default, off, or local')
      }
      aiMode = next
      continue
    }
    if (a === '--ollama') {
      const model = parseOllamaModelArg(args, i + 1)
      if (typeof model === 'string') {
        ollama = model
        i += 1
      } else if (model === true) {
        ollama = true
      } else {
        ollama = true
      }
      continue
    }
    if (a === '--ai-save') {
      aiSave = true
      continue
    }
    if (a === '--ai-setup') {
      aiSetup = true
      continue
    }
    if (a === '--no-save') {
      noSave = true
      continue
    }
    if (a === '--no-shadow-refresh') {
      shadowRefreshEnabled = false
      continue
    }
    if (a === '--record-fixture') {
      const next = args[++i]
      if (next === undefined) throw EthereumJSErrorWithoutCode('--record-fixture requires a path')
      recordFixturePath = next
      continue
    }
    if (a === '--nat') {
      const next = args[++i]
      if (next === undefined) throw EthereumJSErrorWithoutCode('--nat requires a mode')
      nat = parseNatFlag(next)
      continue
    }
    if (a === '--public') {
      publicNode = true
      continue
    }
    if (a === '--max-inbound') {
      const next = args[++i]
      if (next === undefined || !/^\d+$/u.test(next)) {
        throw EthereumJSErrorWithoutCode('--max-inbound requires an integer between 1 and 256')
      }
      maxInbound = Number.parseInt(next, 10)
      if (maxInbound < 1 || maxInbound > 256) {
        throw EthereumJSErrorWithoutCode('--max-inbound must be between 1 and 256')
      }
      continue
    }
    if (a === '--max-peers') {
      const next = args[++i]
      if (next === undefined || !/^\d+$/u.test(next)) {
        throw EthereumJSErrorWithoutCode('--max-peers requires an integer between 4 and 512')
      }
      maxPeers = Number.parseInt(next, 10)
      if (maxPeers < 4 || maxPeers > 512) {
        throw EthereumJSErrorWithoutCode('--max-peers must be between 4 and 512')
      }
      continue
    }
    if (a === '--rendezvous') {
      rendezvous = true
      headless = true
      continue
    }
    if (a === '--export-enr') {
      const next = args[++i]
      if (next === undefined) throw EthereumJSErrorWithoutCode('--export-enr requires a path')
      exportEnrPath = next
      continue
    }
    if (a === '--ethy-dns') {
      const next = args[++i]
      if (next === undefined || !next.startsWith('enrtree://')) {
        throw EthereumJSErrorWithoutCode('--ethy-dns requires an enrtree:// URL')
      }
      ethyDnsUrls.push(next)
      continue
    }
    if (a === '--cl-checkpoint') {
      const next = args[++i]
      if (next === undefined || !/^0x[0-9a-fA-F]{64}$/.test(next)) {
        throw EthereumJSErrorWithoutCode(
          '--cl-checkpoint requires 0x followed by 64 hex characters',
        )
      }
      clCheckpoint = next
      continue
    }
    if (a === '--beacon-url' || a === '--cl-url') {
      const next = args[++i]
      if (next === undefined || next.trim().length === 0) {
        throw EthereumJSErrorWithoutCode('--beacon-url requires a URL')
      }
      for (const part of next.split(',')) {
        const trimmed = part.trim()
        if (trimmed.length === 0) continue
        beaconUrls.push(validateBeaconEndpoint(trimmed))
      }
      if (beaconUrls.length === 0) {
        throw EthereumJSErrorWithoutCode('--beacon-url requires a URL')
      }
      continue
    }
    if (a === '--help' || a === '-h') {
      throw EthereumJSErrorWithoutCode('HELP')
    }
    if (a.startsWith('-')) {
      throw EthereumJSErrorWithoutCode(`Unknown flag: ${a}`)
    }
    if (findPresetChainConfig(a) === undefined) {
      throw EthereumJSErrorWithoutCode(
        `Unknown network "${a}" (not a preset; use --genesis for custom chains)`,
      )
    }
    network = a
    networkExplicit = true
  }

  if (demo && !rpcForced) {
    rpcEnabled = false
  }
  if (syncMode === 'snap') {
    snapBootstrap = true
  }
  if (syncMode === 'ethy') {
    ethyOnly = true
  }
  if (genesisPath !== undefined && networkExplicit) {
    throw EthereumJSErrorWithoutCode(
      'Cannot combine --genesis with a preset network positional argument',
    )
  }
  if (dev && networkExplicit) {
    throw EthereumJSErrorWithoutCode(
      'Cannot combine --dev with a preset network positional argument',
    )
  }
  if (networkName !== undefined && genesisPath === undefined && !dev) {
    throw EthereumJSErrorWithoutCode('--network-name requires --genesis or --dev')
  }
  if (devBlockTimeSec !== 4 && !dev) {
    throw EthereumJSErrorWithoutCode('--dev-block-time requires --dev')
  }
  if (dev && (snapBootstrap || syncMode === 'snap')) {
    throw EthereumJSErrorWithoutCode(
      '--dev cannot be combined with --snap-bootstrap or --sync-mode snap',
    )
  }
  if (syncMode === 'genesis-bal' && snapBootstrap) {
    throw EthereumJSErrorWithoutCode(
      '--sync-mode genesis-bal cannot be combined with --snap-bootstrap',
    )
  }
  if (custodyExplicit && dev && custodyCount < 16) {
    throw EthereumJSErrorWithoutCode(
      '--dev requires full custody (16); omit --custody or use --full',
    )
  }
  validateSnapPolicyFlags(ethyOnly, snapBootstrap)
  if (fullCustody && custodyExplicit) {
    throw EthereumJSErrorWithoutCode('--full cannot be combined with --custody')
  }
  if (rendezvous && (demo || aiSetup)) {
    throw EthereumJSErrorWithoutCode('--rendezvous cannot be combined with --demo or --ai-setup')
  }
  const snapPolicy = parseEthySnapPolicy({
    ethyOnly,
    snapBootstrap,
    syncMode,
    defaultGapFill: DEFAULT_SNAP_GAP_FILL,
  })

  return {
    network,
    demo,
    headless,
    fresh,
    dataDir,
    listenPort,
    rpcEnabled,
    rpcHost,
    rpcPort,
    rpcPortExplicit,
    rpcHosts,
    rpcCorsDomain,
    rpcAllowRemote,
    rpcWsEnabled,
    aiAllowUnverifiedDownload,
    syncMode,
    connectEnodeUrls,
    llmUrl,
    llmModel,
    llmAllowRemote,
    aiMemory,
    aiMemoryExplicit,
    recordFixturePath,
    aiMode,
    noAi,
    ollama,
    aiSave,
    aiSetup,
    noSave,
    aiSharePrompts,
    shadowRefreshEnabled,
    custodyCount,
    custodyExplicit,
    fullCustody,
    snapBootstrap,
    ethyOnly,
    snapPolicy,
    nat,
    publicNode,
    maxInbound,
    maxPeers,
    rendezvous,
    exportEnrPath,
    ethyDnsUrls,
    clCheckpoint,
    beaconUrls,
    genesisPath,
    bootnodeUrls,
    networkName,
    dev,
    devBlockTimeSec,
    minDiskGb,
    metrics,
    healthPort,
    healthPortExplicit,
  }
}

export function printEthyUsage(): string {
  return `ethy — EthereumJS execution-free state node (unified ETHY/0 custody)

Usage:
  ethy [network] [--genesis <path>] [--bootnodes enode://...] [--dev] [--network-name <slug>]
        [--demo] [--headless] [--fresh] [--sync-mode auto|ethy|snap|genesis-bal]
        [--custody 1..16] [--full] [--ethy-only] [--snap-bootstrap]
        [--nat auto|none|igd|pmp|extip:<ip>] [--public] [--max-inbound N] [--max-peers N]
        [--rendezvous] [--export-enr PATH] [--ethy-dns URL]
        [--cl-checkpoint 0x…] [--beacon-url URL | --cl-url URL]
        [--no-rpc] [--rpc] [--no-rpc-ws] [--rpc-host HOST] [--rpc-port N]
        [--datadir PATH] [--min-disk-gb N] [--metrics] [--health-port N]
        [--port N] [--connect enode://...]
        [--no-ai] [--ai default|off|local] [--ollama [model]]
        [--llm-url URL] [--llm-model ID] [--llm-allow-remote]
        [--ai-memory ephemeral|off] [--no-ai-history] [--ai-share-prompts] [--no-shadow-refresh] [--ai-save] [--ai-setup] [--no-save]
        [--record-fixture PATH]

Networks: any @ethereumjs/common preset (default sepolia), or --genesis for a Geth file

Sync (WP-20): default custody uses ETHY/0 first; optional per-bucket snap/1 gap-fill
after a grace window (v0.1 on). --ethy-only / --sync-mode ethy forbid snap/1.
--snap-bootstrap / --sync-mode snap skip the grace window for gap-fill.

NAT (WP-22): --nat auto tries NAT-PMP/UPnP after bind (1.5s cap). --public marks a VPS
or manually forwarded node. --rendezvous runs a stateless ETHY/0 discovery seed (<30 MB RSS).
`
}
