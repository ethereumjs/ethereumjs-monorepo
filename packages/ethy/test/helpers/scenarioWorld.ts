import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { createBlockHeader } from '@ethereumjs/block'
import { Common, Sepolia } from '@ethereumjs/common'
import {
  type Devp2pWorkerClient,
  EthMessageCodes,
  type NetworkProfile,
  type PeerInfo,
  SnapMessageCodes,
  type WorkerPeerSnapshot,
  type WorkerTelemetrySnapshot,
} from '@ethereumjs/devp2p'
import { MerklePatriciaTrie, createMerkleProof } from '@ethereumjs/mpt'
import { RLP } from '@ethereumjs/rlp'
import { FlatStateManager } from '@ethereumjs/statemanager'
import {
  type Account,
  type AccountBodyBytes,
  type Address,
  type BALJSONBlockAccessList,
  MapDB,
  type PrefixedHexString,
  accountBodyToRLP,
  accountBodyToSlim,
  bytesToBigInt,
  bytesToHex,
  bytesToUnprefixedHex,
  createAccount,
  createAddressFromString,
  createBlockLevelAccessListFromJSON,
  intToUnpaddedBytes,
  setLengthLeft,
} from '@ethereumjs/util'
import { EventEmitter } from 'eventemitter3'

import { FetchLlmTransport } from '../../src/ai/fixtureEngine.ts'
import { HybridIntentEngine } from '../../src/ai/hybridEngine.ts'
import { assertLlmBaseUrl, normalizeLlmBase } from '../../src/ai/llmClient.ts'
import { ethyKeccak256 } from '../../src/crypto/keccak.ts'
import { createCustodyMissDelegate, missHookOpts } from '../../src/custody/custodyMissDelegate.ts'
import { ETHEconomyDataManager } from '../../src/economy/economyDataManager.ts'
import { type EthySandbox, createEthySandbox } from '../../src/evm/sandbox.ts'
import { activeHardfork, chainConfigForNetwork } from '../../src/net/chainHardfork.ts'
import { networkGenesisHash } from '../../src/net/genesisStatus.ts'
import {
  type PeerCoordinatorHandle,
  type StartPeerCoordinatorOptions,
  startPeerCoordinator,
} from '../../src/net/peerCoordinator.ts'
import { DirtyOverlayStore } from '../../src/persist/dirtyOverlayStore.ts'
import { buildCustodyFlatStateHooks } from '../../src/persist/flatStateCustodyHooks.ts'
import { SnapPivotStore } from '../../src/persist/snapStore.ts'
import { RpcBlockWindowStore } from '../../src/rpc/blockWindowStore.ts'
import { headBlockNumber } from '../../src/rpc/executionContext.ts'
import { type RpcHandlerContext, dispatchRpcMethod } from '../../src/rpc/methods.ts'
import { isNodeAtChainHead } from '../../src/spine/chainHead.ts'
import { createSpine } from '../../src/spine/createSpine.ts'
import { compareBytes32 } from '../../src/sync/syntheticPeer.ts'
import { stripAnsi } from '../../src/tui/ansi.ts'
import { renderCockpit } from '../../src/tui/cockpit.ts'
import { renderLiveHeadPlazaUIComponent } from '../../src/tui/components/LiveHeadPlazaUIComponent.ts'
import { capabilityBarClockLabel } from '../../src/tui/headerClock.ts'
import { createInitialViewState } from '../../src/tui/prompt.ts'

import {
  type ScenarioSeederContext,
  buildScenarioSeederContext,
  serveScenarioEthyGet,
} from './scenarioEthyServe.ts'

import type { EthySpine } from '../../src/spine/types.ts'

export type ScenarioPeerPersonality = 'geth-snap' | 'eth-only' | 'ethy-seeder' | 'unverified-tcp'

type WorkerEthyPeerStatus = NonNullable<WorkerPeerSnapshot['ethyStatus']>
type WorkerEthyLocalStatus = Parameters<Devp2pWorkerClient['setEthyStatus']>[0]

interface ScenarioWorkerClientEvents {
  ready: [{ udpPort: number; tcpPort: number }]
  protocol: [
    {
      protocol: 'eth' | 'snap' | 'ethy'
      peerId: string
      code: number
      payload: Uint8Array
    },
  ]
  telemetry: [WorkerTelemetrySnapshot]
  error: [Error]
  stopped: []
}

export type ScenarioPeerSpec = {
  id?: string
  personality: ScenarioPeerPersonality
  clientId?: string
  ethVersion?: number
  /** Pin this peer's advertised head block; when omitted, tracks `world.chainHead() - lagBlocks`. */
  fixedHeadBlock?: bigint
  lagBlocks?: bigint
  ethyStatus?: WorkerEthyPeerStatus
  /** Drop this peer automatically after serving N inbound ETH requests (for failover tests). */
  dropAfterEthRequests?: number
  /** Drop this peer automatically after serving N inbound SNAP requests (mid-SNAP failover). */
  dropAfterSnapRequests?: number
  /** Reply to GET_BLOCK_HEADERS with an empty header list (simulates pruned/misbehaving peer). */
  emptyHeaderReplies?: boolean
  /** Silently ignore GET_BLOCK_HEADERS (simulates stalled pivot peer until timeout). */
  holdHeaderReplies?: boolean
  /** Reply to GET_BLOCK_ACCESS_LISTS with an empty list (simulates peer without BALs). */
  emptyBalReplies?: boolean
  /** When true, peer starts disconnected until `setPeerOnline(id, true)` is called. */
  offline?: boolean
  bucketsBitmask?: number
  emptySnapReplies?: boolean
  holdSnapReplies?: boolean
  /** Cap accounts returned per `GET_ACCOUNT_RANGE` reply (default 10). */
  snapMaxAccountsPerReply?: number
  ethyCorrupt?: 'chunk-proof' | 'witness-empty'
}

export type ScenarioPeerHandle = {
  readonly id: string
  readonly personality: ScenarioPeerPersonality
  readonly clientId: string
  ethVersion: number
  fixedHeadBlock?: bigint
  lagBlocks: bigint
  ethyStatus?: WorkerEthyPeerStatus
  online: boolean
  ethRequestsServed: number
  snapRequestsServed: number
  dropAfterEthRequests?: number
  dropAfterSnapRequests?: number
  emptyHeaderReplies: boolean
  holdHeaderReplies: boolean
  emptyBalReplies: boolean
  bucketsBitmask: number
  emptySnapReplies: boolean
  holdSnapReplies: boolean
  snapHoldBuckets: Set<number>
  snapMaxAccountsPerReply: number
  snapMaxRepliesPerBucket: Map<number, number>
  snapRepliesPerBucket: Map<number, number>
  snapBucketWaiters: Map<number, Array<() => void>>
  ethyCorrupt?: 'chunk-proof' | 'witness-empty'
}

export type SyntheticWorldAccount = {
  address: Address
  addressHex: PrefixedHexString
  accountHash: Uint8Array
  bucket: number
  account: Account
  slimRlp: Uint8Array
  code?: Uint8Array
  storageTrie?: MerklePatriciaTrie
  slotHash?: Uint8Array
  slotValRlp?: Uint8Array
}

export type SyntheticBlock = {
  number: bigint
  hash: Uint8Array
  hashHex: PrefixedHexString
  parentHash: Uint8Array
  stateRoot: Uint8Array
  stateRootHex: PrefixedHexString
  headerRlp: Uint8Array
  balRlp: Uint8Array
  balJson: BALJSONBlockAccessList
  /** Account snapshot at this block's stateRoot (sorted by accountHash). */
  accounts: SyntheticWorldAccount[]
  /** Monotonic fork generation for reorg testing. */
  forkNonce: number
}

export type ScenarioWorldOptions = {
  initialHead?: bigint
  historyBlocks?: number
  snapRootRetentionBlocks?: bigint
  accountsPerBucket?: number
  includeContractInAllBuckets?: boolean
}

export type ScenarioNodeOptions = {
  dataDir?: string
  persist?: boolean
  ethyOnly?: boolean
  custodyCount?: number
  fresh?: boolean
  custodyEthyGraceMs?: number
  onboardingBalWindowBlocks?: bigint
  custodyStaleGapBlocks?: bigint
  telemetryIntervalMs?: number
  withEconomy?: boolean
  llmUrl?: string
  extraCoordinatorOpts?: Partial<StartPeerCoordinatorOptions>
}

export type WireCounts = {
  ethSent: number
  snapSent: number
  ethySent: number
  staleSnapReplies: number
}

const DEFAULT_INITIAL_HEAD = 10_600_200n
const DEFAULT_HISTORY_BLOCKS = 200
const DEFAULT_SNAP_RETENTION = 128n
const BASE_TIMESTAMP = 2_000_000_000n

function toSlimRlp(account: Account): Uint8Array {
  const full = account.serialize()
  const slim = accountBodyToSlim(RLP.decode(full) as AccountBodyBytes) as AccountBodyBytes
  return accountBodyToRLP(slim, false)
}

function deterministicAddressForSeed(seed: number): Address {
  const bytes = new Uint8Array(20)
  let x = seed >>> 0
  for (let i = 19; i >= 0; i--) {
    bytes[i] = x & 0xff
    x = Math.floor(x / 256)
  }
  bytes[0] = 0xa0 | ((seed >>> 24) & 0x0f)
  bytes[1] = 0xee
  return createAddressFromString(bytesToHex(bytes))
}

function generateBucketAccounts(
  accountsPerBucket: number,
  includeContracts: boolean,
): {
  accounts: SyntheticWorldAccount[]
  ticker: SyntheticWorldAccount
} {
  const perBucket = new Map<number, SyntheticWorldAccount[]>()
  for (let b = 0; b < 16; b++) perBucket.set(b, [])

  let seed = 1
  const totalNeeded = 16 * accountsPerBucket
  let collected = 0
  while (collected < totalNeeded) {
    const address = deterministicAddressForSeed(seed++)
    const accountHash = ethyKeccak256(address.bytes)
    const bucket = accountHash[0]! >> 4
    const list = perBucket.get(bucket)!
    if (list.length >= accountsPerBucket) continue

    const isContract = includeContracts && list.length === 0
    const balance = 10_000_000_000_000_000n + BigInt(bucket * 100 + list.length + 1) * 1_000_000n
    const nonce = BigInt(list.length + 1)
    let code: Uint8Array | undefined
    let storageTrie: MerklePatriciaTrie | undefined
    let slotHash: Uint8Array | undefined
    let slotValRlp: Uint8Array | undefined

    let account = createAccount({ nonce, balance })
    if (isContract) {
      code = new Uint8Array([0x60, 0x01, 0x60, 0x00, 0x55, 0x00])
      const codeHash = ethyKeccak256(code)
      storageTrie = new MerklePatriciaTrie({
        useKeyHashing: false,
        useKeyHashingFunction: ethyKeccak256,
      })
      slotHash = ethyKeccak256(setLengthLeft(new Uint8Array([0x01]), 32))
      slotValRlp = RLP.encode(new Uint8Array([0x2a]))
      account = createAccount({ nonce, balance, codeHash })
    }

    list.push({
      address,
      addressHex: address.toString() as PrefixedHexString,
      accountHash,
      bucket,
      account,
      slimRlp: toSlimRlp(account),
      code,
      storageTrie,
      slotHash,
      slotValRlp,
    })
    collected++
  }

  const all: SyntheticWorldAccount[] = []
  for (let b = 0; b < 16; b++) {
    all.push(...perBucket.get(b)!)
  }
  all.sort((a, b) => compareBytes32(a.accountHash, b.accountHash))

  // Use the first EOA in bucket 0 (or account[0]) as the live BAL ticker account.
  const ticker = all.find((a) => a.code === undefined) ?? all[0]!
  return { accounts: all, ticker }
}

function tickerBalanceAt(blockNumber: bigint, forkNonce = 0): bigint {
  return 1_000_000_000_000_000_000n + blockNumber * 1_000_000n + BigInt(forkNonce) * 777n
}

export class ScenarioWorkerClient {
  public readonly events = new EventEmitter<ScenarioWorkerClientEvents>()
  private readonly world: ScenarioWorld
  private readonly telemetryIntervalMs: number
  private timer: ReturnType<typeof setInterval> | undefined
  private stopped = false
  private _activeProfile: NetworkProfile = {
    capabilities: ['eth72', 'eth71', 'eth70', 'eth69', 'ethy0'],
    maxPeers: 32,
    minEthyPeers: 4,
    discoveryMode: 'active',
    ethyDiscoveryTag: true,
  }
  private readonly _profileHistory: NetworkProfile[] = []
  private readonly _wireCounts: WireCounts = {
    ethSent: 0,
    snapSent: 0,
    ethySent: 0,
    staleSnapReplies: 0,
  }
  public lastEthyLocalStatus: WorkerEthyLocalStatus | undefined

  constructor(world: ScenarioWorld, telemetryIntervalMs = 40) {
    this.world = world
    this.telemetryIntervalMs = telemetryIntervalMs
  }

  get activeProfile(): NetworkProfile {
    return this._activeProfile
  }

  get profileHistory(): NetworkProfile[] {
    return this._profileHistory
  }

  get wireCounts(): WireCounts {
    return { ...this._wireCounts }
  }

  init(): void {}

  async start(): Promise<void> {
    this.stopped = false
    queueMicrotask(() => {
      if (this.stopped) return
      this.events.emit('ready', { udpPort: 30303, tcpPort: 30303 })
      this.emitTelemetryNow()
    })
    this.timer = setInterval(() => {
      if (!this.stopped) this.emitTelemetryNow()
    }, this.telemetryIntervalMs)
    this.timer.unref()
  }

  stop(): void {
    if (this.stopped) return
    this.stopped = true
    if (this.timer !== undefined) {
      clearInterval(this.timer)
      this.timer = undefined
    }
    this.events.emit('stopped')
  }

  emitTelemetryNow(): void {
    if (this.stopped) return
    const snapshot = this.world.buildTelemetrySnapshot(this._activeProfile)
    this.events.emit('telemetry', snapshot)
  }

  connectPeer(_peer: PeerInfo): void {}

  disconnectPeer(peerId: Uint8Array, _reason?: number): void {
    const idHex = bytesToUnprefixedHex(peerId).toLowerCase()
    this.world.setPeerOnline(idHex, false)
  }

  setNetworkProfile(profile: NetworkProfile): void {
    this._activeProfile = {
      ...profile,
      capabilities: [...profile.capabilities],
    }
    this._profileHistory.push(this._activeProfile)
    queueMicrotask(() => this.emitTelemetryNow())
  }

  sendEthMessage(peerId: Uint8Array, code: number, rlpPayload: Uint8Array): void {
    if (this.stopped) return
    this._wireCounts.ethSent++
    const peerIdHex = bytesToUnprefixedHex(peerId).toLowerCase()
    const payloadCopy = new Uint8Array(rlpPayload)
    setImmediate(() => {
      if (this.stopped) return
      const reply = this.world.handleEthMessage(peerIdHex, code, payloadCopy)
      if (reply?.peerDropped) {
        this.emitTelemetryNow()
        return
      }
      if (reply !== undefined) {
        this.events.emit('protocol', {
          protocol: 'eth',
          peerId: peerIdHex,
          code: reply.code,
          payload: reply.payload,
        })
      }
    })
  }

  sendSnapMessage(peerId: Uint8Array, code: number, rlpPayload: Uint8Array): void {
    if (this.stopped) return
    this._wireCounts.snapSent++
    const peerIdHex = bytesToUnprefixedHex(peerId).toLowerCase()
    const payloadCopy = new Uint8Array(rlpPayload)
    setImmediate(() => {
      if (this.stopped) return
      void this.world
        .handleSnapMessage(peerIdHex, code, payloadCopy, this._activeProfile)
        .then((reply) => {
          if (this.stopped || reply === undefined) return
          if (reply.peerDropped) {
            this.emitTelemetryNow()
            return
          }
          if (reply.stale) {
            this._wireCounts.staleSnapReplies++
          }
          this.events.emit('protocol', {
            protocol: 'snap',
            peerId: peerIdHex,
            code: reply.code,
            payload: reply.payload,
          })
        })
    })
  }

  sendEthyMessage(peerId: Uint8Array, code: number, rlpPayload: Uint8Array): void {
    if (this.stopped) return
    this._wireCounts.ethySent++
    const peerIdHex = bytesToUnprefixedHex(peerId).toLowerCase()
    const payloadCopy = new Uint8Array(rlpPayload)
    setImmediate(() => {
      if (this.stopped) return
      void this.world.handleEthyMessage(peerIdHex, code, payloadCopy).then((reply) => {
        if (this.stopped || reply === undefined) return
        this.events.emit('protocol', {
          protocol: 'ethy',
          peerId: peerIdHex,
          code: reply.code,
          payload: reply.payload,
        })
      })
    })
  }

  setEthyStatus(status: WorkerEthyLocalStatus): void {
    this.lastEthyLocalStatus = status
  }

  setEthyWitnessDir(_dir: string | undefined): void {}
  setEthyLiveProofMode(_enabled: boolean): void {}
  setSharedCodeDir(_dir: string | undefined): void {}
  setEthyStorageDir(_dir: string | undefined): void {}
  putEthyWitness(_witness: unknown): void {}
  putEthySubtreeRoots(_anchorBlock: bigint, _entries: unknown[]): void {}
  putSharedCode(_codeHash: Uint8Array, _code: Uint8Array): void {}
  putEthyStorageEntry(_entry: unknown): void {}
  setEthyPivotAccountsDir(_dir: string | undefined): void {}
  putEthyAccountChunk(_chunk: unknown): void {}
  setBlockRange(_earliest: Uint8Array, _latest: Uint8Array, _latestHash: Uint8Array): void {}
  setAdvertiseBlockRange(_enabled: boolean): void {}
  notePooledTx(_hashHex: string, _raw: Uint8Array): void {}
  dropPooledTx(_hashHex: string): void {}
  truncateServableBlocksAbove(_blockNumber: bigint): void {}
  setEthyPeerQos(_peerIdHex: string, _demoted: boolean): void {}
  putServableBlock(_block: unknown): void {}

  peerIdHex(peerId: Uint8Array): string {
    return bytesToUnprefixedHex(peerId)
  }
}

export class ScenarioNode {
  public readonly world: ScenarioWorld
  public readonly spine: EthySpine
  public readonly stateManager: FlatStateManager
  public readonly blockWindow: RpcBlockWindowStore
  public readonly sandbox: EthySandbox
  public readonly rpcCtx: RpcHandlerContext
  public readonly client: ScenarioWorkerClient
  public readonly coordinator: PeerCoordinatorHandle
  public readonly dataDir: string
  public readonly hybridEngine?: HybridIntentEngine
  private readonly dirtyOverlay?: DirtyOverlayStore
  private readonly nodeOpts: ScenarioNodeOptions
  private stopped = false

  constructor(params: {
    world: ScenarioWorld
    spine: EthySpine
    stateManager: FlatStateManager
    blockWindow: RpcBlockWindowStore
    sandbox: EthySandbox
    rpcCtx: RpcHandlerContext
    client: ScenarioWorkerClient
    coordinator: PeerCoordinatorHandle
    dataDir: string
    hybridEngine?: HybridIntentEngine
    dirtyOverlay?: DirtyOverlayStore
    nodeOpts: ScenarioNodeOptions
  }) {
    this.world = params.world
    this.spine = params.spine
    this.stateManager = params.stateManager
    this.blockWindow = params.blockWindow
    this.sandbox = params.sandbox
    this.rpcCtx = params.rpcCtx
    this.client = params.client
    this.coordinator = params.coordinator
    this.dataDir = params.dataDir
    this.hybridEngine = params.hybridEngine
    this.dirtyOverlay = params.dirtyOverlay
    this.nodeOpts = params.nodeOpts
  }

  async rpc(
    method: string,
    params: unknown[] = [],
  ): Promise<{ result?: unknown; error?: { code: number; message: string } }> {
    return dispatchRpcMethod(this.rpcCtx, method, params)
  }

  async executeIntent(text: string): Promise<import('../../src/ai/intentEngine.ts').IntentResult> {
    if (this.hybridEngine === undefined) {
      throw new Error('ScenarioNode booted without hybridEngine')
    }
    return this.hybridEngine.handle({
      text,
      spine: this.spine,
      lastQuerySlot: this.spine.currentSlot,
    })
  }

  cockpitLines(width = 120): string[] {
    return renderCockpit(this.spine, createInitialViewState(), width)
  }

  cockpitText(width = 120): string {
    return this.cockpitLines(width)
      .map((line) => stripAnsi(line))
      .join('\n')
  }

  clockLabel(): string {
    return capabilityBarClockLabel(this.spine)
  }

  renderPlaza(width = 120): string[] {
    return renderLiveHeadPlazaUIComponent(this.spine, width, Math.max(40, width - 8), 0, undefined)
  }

  plazaText(width = 120): string {
    return this.renderPlaza(width)
      .map((line) => stripAnsi(line))
      .join('\n')
  }

  activeCapabilities(): string[] {
    return [...this.client.activeProfile.capabilities]
  }

  profileHistory(): NetworkProfile[] {
    return [...this.client.profileHistory]
  }

  wireCounts(): WireCounts {
    return this.client.wireCounts
  }

  debugSummary(): string {
    const s = this.spine
    const custody = (s.custodyBuckets ?? []).map(
      (b) => `0x${b.toString(16)}:${s.snapBuckets[b]?.status ?? '?'}`,
    )
    const diags = s.diagnosticRingBuffer
      .slice(-10)
      .map((d) => `[${d.subsystem}/${d.severity}] ${d.message}`)
    let activeMeta: unknown = null
    try {
      const p = path.join(this.dataDir, 'networks', 'sepolia', 'active.json')
      if (fs.existsSync(p)) activeMeta = JSON.parse(fs.readFileSync(p, 'utf8'))
    } catch {
      // ignore
    }
    return JSON.stringify({
      phase: s.phase,
      bestPeerHead: s.bestPeerHead?.toString(),
      pivotBlockNumber: s.pivotBlockNumber?.toString(),
      lastVerifiedBlockNumber: s.lastVerifiedBlockNumber?.toString(),
      closedBucketsMask: `0x${(s.closedBucketsMask ?? 0).toString(16)}`,
      custodySnapGapFillActive: s.custodySnapGapFillActive,
      custodySnapGapFillBuckets: s.custodySnapGapFillBuckets,
      machineMode: s.machine?.mode,
      custody,
      activeCaps: this.activeCapabilities(),
      wire: this.wireCounts(),
      activeMeta,
      recentDiags: diags,
    })
  }

  async stop(): Promise<void> {
    if (this.stopped) return
    this.stopped = true
    this.world.unregisterClient(this.client)
    await this.coordinator.stop()
    await this.coordinator.flushSubtreeWrites()
    this.dirtyOverlay?.flushJournal()
  }

  async restart(overrideOpts: Partial<ScenarioNodeOptions> = {}): Promise<ScenarioNode> {
    await this.stop()
    return this.world.bootNode({
      ...this.nodeOpts,
      ...overrideOpts,
      dataDir: this.dataDir,
    })
  }
}

export class ScenarioWorld {
  private readonly db = new MapDB<string, Uint8Array>()
  private readonly trie: MerklePatriciaTrie
  private readonly chain = chainConfigForNetwork('sepolia')
  private readonly hardfork = activeHardfork(this.chain)
  private readonly common = new Common({ chain: Sepolia, hardfork: this.hardfork })
  private readonly blocksByNumber = new Map<bigint, SyntheticBlock>()
  private readonly blocksByHash = new Map<string, SyntheticBlock>()
  private readonly blocksByStateRoot = new Map<string, SyntheticBlock>()
  private readonly peers = new Map<string, ScenarioPeerHandle>()
  private readonly activeClients = new Set<ScenarioWorkerClient>()
  private readonly activeNodes = new Set<ScenarioNode>()
  private readonly tempDirs: string[] = []
  private readonly codeByHash = new Map<string, Uint8Array>()
  private readonly storageByAccountHash = new Map<string, SyntheticWorldAccount>()

  private currentAccounts: SyntheticWorldAccount[]
  private readonly _ticker: SyntheticWorldAccount
  private _head: bigint
  private _snapRootRetentionBlocks: bigint
  private _peerSeq = 1
  private _forkNonce = 0
  private readonly seederContexts = new Map<string, Promise<ScenarioSeederContext>>()
  private readonly pendingDiagnostics: Array<{ subsystem: string; message: string }> = []

  private constructor(params: {
    trie: MerklePatriciaTrie
    accounts: SyntheticWorldAccount[]
    ticker: SyntheticWorldAccount
    snapRootRetentionBlocks: bigint
    initialHead: bigint
  }) {
    this.trie = params.trie
    this.currentAccounts = params.accounts
    this._ticker = params.ticker
    this._snapRootRetentionBlocks = params.snapRootRetentionBlocks
    this._head = params.initialHead
    for (const acc of params.accounts) {
      if (acc.code !== undefined) {
        this.codeByHash.set(bytesToUnprefixedHex(acc.account.codeHash).toLowerCase(), acc.code)
      }
      if (acc.storageTrie !== undefined) {
        this.storageByAccountHash.set(bytesToUnprefixedHex(acc.accountHash).toLowerCase(), acc)
      }
    }
  }

  static async create(opts: ScenarioWorldOptions = {}): Promise<ScenarioWorld> {
    const initialHead = opts.initialHead ?? DEFAULT_INITIAL_HEAD
    const historyBlocks = Math.max(2, opts.historyBlocks ?? DEFAULT_HISTORY_BLOCKS)
    const snapRootRetentionBlocks = opts.snapRootRetentionBlocks ?? DEFAULT_SNAP_RETENTION
    const accountsPerBucket = Math.max(1, opts.accountsPerBucket ?? 3)
    const includeContracts = opts.includeContractInAllBuckets ?? false

    const { accounts, ticker } = generateBucketAccounts(accountsPerBucket, includeContracts)
    const worldDb = new MapDB<string, Uint8Array>()
    const trie = new MerklePatriciaTrie({
      db: worldDb,
      useKeyHashing: false,
      useKeyHashingFunction: ethyKeccak256,
    })

    for (const row of accounts) {
      if (
        row.storageTrie !== undefined &&
        row.slotHash !== undefined &&
        row.slotValRlp !== undefined
      ) {
        await row.storageTrie.put(row.slotHash, row.slotValRlp)
        row.account = createAccount({
          nonce: row.account.nonce,
          balance: row.account.balance,
          codeHash: row.account.codeHash,
          storageRoot: row.storageTrie.root(),
        })
        row.slimRlp = toSlimRlp(row.account)
      }
      await trie.put(row.accountHash, row.account.serialize())
    }

    const startBlock = initialHead - BigInt(historyBlocks) + 1n
    const world = new ScenarioWorld({
      trie,
      accounts,
      ticker,
      snapRootRetentionBlocks,
      initialHead: startBlock - 1n,
    })
    // Share the trie's backing DB so historical stateRoot views work without cloning.
    ;(world as unknown as { db: MapDB<string, Uint8Array> }).db = worldDb

    await world.buildRange(startBlock, historyBlocks, new Uint8Array(32))
    return world
  }

  private async buildRange(
    startBlock: bigint,
    count: number,
    initialParentHash: Uint8Array,
  ): Promise<void> {
    let parentHash = initialParentHash
    for (let i = 0; i < count; i++) {
      const n = startBlock + BigInt(i)
      const nextBalance = tickerBalanceAt(n, this._forkNonce)
      const updatedAccount = createAccount({
        nonce: this._ticker.account.nonce,
        balance: nextBalance,
        codeHash: this._ticker.account.codeHash,
        storageRoot: this._ticker.account.storageRoot,
      })
      const updatedSlim = toSlimRlp(updatedAccount)
      await this.trie.put(this._ticker.accountHash, updatedAccount.serialize())

      // Shallow-clone the accounts array replacing only the ticker entry so historical roots
      // keep exact balance snapshots for Merkle range proof serving.
      const snapshotAccounts = this.currentAccounts.map((entry) =>
        entry.addressHex === this._ticker.addressHex
          ? { ...entry, account: updatedAccount, slimRlp: updatedSlim }
          : entry,
      )
      this.currentAccounts = snapshotAccounts

      const stateRoot = this.trie.root()
      const balJson: BALJSONBlockAccessList = [
        {
          address: this._ticker.addressHex,
          storageChanges: [],
          storageReads: [],
          balanceChanges: [
            {
              blockAccessIndex: '0x1',
              postBalance: `0x${nextBalance.toString(16)}`,
            },
          ],
          nonceChanges: [],
          codeChanges: [],
        },
      ]
      const bal = createBlockLevelAccessListFromJSON(balJson)
      const balRlp = bal.serialize()
      const header = createBlockHeader(
        {
          number: n,
          timestamp: BASE_TIMESTAMP + n * 12n + BigInt(this._forkNonce),
          parentHash,
          stateRoot,
          blockAccessListHash: bal.hash(),
        },
        { common: this.common },
      )
      const hash = header.hash()
      const block: SyntheticBlock = {
        number: n,
        hash,
        hashHex: bytesToHex(hash),
        parentHash,
        stateRoot,
        stateRootHex: bytesToHex(stateRoot),
        headerRlp: header.serialize(),
        balRlp,
        balJson,
        accounts: snapshotAccounts,
        forkNonce: this._forkNonce,
      }
      this.blocksByNumber.set(n, block)
      this.blocksByHash.set(bytesToUnprefixedHex(hash).toLowerCase(), block)
      this.blocksByStateRoot.set(bytesToUnprefixedHex(stateRoot).toLowerCase(), block)
      parentHash = hash
      this._head = n
    }
  }

  chainHead(): bigint {
    return this._head
  }

  earliestBlockNumber(): bigint {
    let min: bigint | undefined
    for (const n of this.blocksByNumber.keys()) {
      if (min === undefined || n < min) min = n
    }
    return min ?? 0n
  }

  snapshotTrieDatabase(): MapDB<string, Uint8Array> {
    return this.db
  }

  private invalidateSeederContexts(): void {
    this.seederContexts.clear()
  }

  setSnapHold(peerId: string, held: boolean): void {
    const peer = this.peers.get(peerId.toLowerCase())
    if (peer !== undefined) {
      peer.holdSnapReplies = held
    }
  }

  setSnapHoldBuckets(peerId: string, buckets: number[]): void {
    const peer = this.peers.get(peerId.toLowerCase())
    if (peer !== undefined) {
      peer.snapHoldBuckets = new Set(buckets)
      peer.holdSnapReplies = false
    }
  }

  /** Cap SNAP account-range replies for a bucket (`undefined` removes the cap and resumes paused requests). */
  setSnapMaxRepliesForBucket(peerId: string, bucket: number, maxReplies: number | undefined): void {
    const peer = this.peers.get(peerId.toLowerCase())
    if (peer === undefined) return
    if (maxReplies === undefined) {
      peer.snapMaxRepliesPerBucket.delete(bucket)
      const waiters = peer.snapBucketWaiters.get(bucket)
      if (waiters !== undefined) {
        peer.snapBucketWaiters.delete(bucket)
        for (const w of waiters) w()
      }
    } else {
      peer.snapMaxRepliesPerBucket.set(bucket, maxReplies)
    }
  }

  pushDisconnect(peerId: string, message: string): void {
    const peer = this.peers.get(peerId.toLowerCase())
    if (peer !== undefined) {
      peer.online = false
    }
    this.pendingDiagnostics.push({ subsystem: 'rlpx', message: `${peerId}: ${message}` })
    this.broadcastTelemetry()
  }

  private peerIdBytes(peerIdHex: string): Uint8Array {
    const hex = peerIdHex.startsWith('0x') ? peerIdHex.slice(2) : peerIdHex
    const bytes = new Uint8Array(32)
    const clean = hex.padStart(64, '0').slice(-64)
    for (let i = 0; i < 32; i++) {
      bytes[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16)
    }
    return bytes
  }

  private ensureSeederContext(peer: ScenarioPeerHandle): Promise<ScenarioSeederContext> {
    const existing = this.seederContexts.get(peer.id)
    if (existing !== undefined) return existing
    const headNum =
      peer.fixedHeadBlock !== undefined
        ? peer.fixedHeadBlock
        : this._head > peer.lagBlocks
          ? this._head - peer.lagBlocks
          : this._head
    const headBlock = this.blocksByNumber.get(headNum) ?? this.blocksByNumber.get(this._head)!
    const built = buildScenarioSeederContext(
      this,
      headBlock.number,
      peer.bucketsBitmask,
      this.peerIdBytes(peer.id),
    )
    this.seederContexts.set(peer.id, built)
    return built
  }

  getBlock(blockNumber: bigint): SyntheticBlock | undefined {
    return this.blocksByNumber.get(blockNumber)
  }

  getBlockByHash(hashHex: string): SyntheticBlock | undefined {
    const clean = hashHex.startsWith('0x') ? hashHex.slice(2).toLowerCase() : hashHex.toLowerCase()
    return this.blocksByHash.get(clean)
  }

  accountsInBucket(bucket: number): SyntheticWorldAccount[] {
    return this.currentAccounts.filter((a) => a.bucket === bucket)
  }

  tickerAccount(): {
    address: Address
    addressHex: PrefixedHexString
    accountHash: Uint8Array
    bucket: number
    balanceAt: (blockNumber: bigint) => bigint
  } {
    return {
      address: this._ticker.address,
      addressHex: this._ticker.addressHex,
      accountHash: this._ticker.accountHash,
      bucket: this._ticker.bucket,
      balanceAt: (n: bigint) => tickerBalanceAt(n, this._forkNonce),
    }
  }

  setSnapRootRetentionBlocks(blocks: bigint): void {
    this._snapRootRetentionBlocks = blocks
  }

  async advanceChain(deltaBlocks: number): Promise<bigint> {
    if (deltaBlocks <= 0) return this._head
    const tip = this.blocksByNumber.get(this._head)
    if (tip === undefined) throw new Error('ScenarioWorld missing tip block')
    await this.buildRange(this._head + 1n, deltaBlocks, tip.hash)
    this.invalidateSeederContexts()
    this.broadcastTelemetry()
    return this._head
  }

  async reorg(depth: number, forkBlocks: number): Promise<bigint> {
    if (depth < 1 || forkBlocks < 1) {
      throw new Error('reorg requires depth >= 1 and forkBlocks >= 1')
    }
    const commonAncestorNum = this._head - BigInt(depth)
    const ancestor = this.blocksByNumber.get(commonAncestorNum)
    if (ancestor === undefined) {
      throw new Error(`reorg ancestor #${commonAncestorNum.toString()} not in world history`)
    }
    for (let n = commonAncestorNum + 1n; n <= this._head; n++) {
      this.blocksByNumber.delete(n)
    }
    this._forkNonce++
    this.trie.root(ancestor.stateRoot)
    this.currentAccounts = ancestor.accounts
    this._head = commonAncestorNum
    await this.buildRange(commonAncestorNum + 1n, forkBlocks, ancestor.hash)
    this.invalidateSeederContexts()
    this.broadcastTelemetry()
    return this._head
  }

  addPeer(spec: ScenarioPeerSpec): ScenarioPeerHandle {
    const seq = this._peerSeq++
    const id = (spec.id ?? seq.toString(16).padStart(64, '0')).toLowerCase()
    const defaultClientId =
      spec.personality === 'geth-snap'
        ? `Geth/v1.17.0-scenario-${seq}`
        : spec.personality === 'eth-only'
          ? `Besu/v26.4.0-eth-only-${seq}`
          : spec.personality === 'ethy-seeder'
            ? `ethy/v0.1.0-seeder-${seq}`
            : `Unknown/v0.0.0-unverified-${seq}`
    const handle: ScenarioPeerHandle = {
      id,
      personality: spec.personality,
      clientId: spec.clientId ?? defaultClientId,
      ethVersion: spec.ethVersion ?? 72,
      fixedHeadBlock: spec.fixedHeadBlock,
      lagBlocks: spec.lagBlocks ?? 0n,
      ethyStatus: spec.ethyStatus,
      online: !(spec.offline ?? false),
      ethRequestsServed: 0,
      snapRequestsServed: 0,
      dropAfterEthRequests: spec.dropAfterEthRequests,
      dropAfterSnapRequests: spec.dropAfterSnapRequests,
      emptyHeaderReplies: spec.emptyHeaderReplies ?? false,
      holdHeaderReplies: spec.holdHeaderReplies ?? false,
      emptyBalReplies: spec.emptyBalReplies ?? false,
      bucketsBitmask: spec.bucketsBitmask ?? 0xffff,
      emptySnapReplies: spec.emptySnapReplies ?? false,
      holdSnapReplies: spec.holdSnapReplies ?? false,
      snapHoldBuckets: new Set<number>(),
      snapMaxAccountsPerReply: Math.max(1, spec.snapMaxAccountsPerReply ?? 10),
      snapMaxRepliesPerBucket: new Map<number, number>(),
      snapRepliesPerBucket: new Map<number, number>(),
      snapBucketWaiters: new Map<number, Array<() => void>>(),
      ethyCorrupt: spec.ethyCorrupt,
    }
    this.peers.set(id, handle)
    if (handle.personality === 'ethy-seeder') {
      void this.ensureSeederContext(handle)
    }
    this.broadcastTelemetry()
    return handle
  }

  removePeer(peerId: string): void {
    this.peers.delete(peerId.toLowerCase())
    this.broadcastTelemetry()
  }

  setPeerOnline(peerId: string, online: boolean): void {
    const peer = this.peers.get(peerId.toLowerCase())
    if (peer !== undefined) {
      peer.online = online
      this.broadcastTelemetry()
    }
  }

  private broadcastTelemetry(): void {
    for (const client of this.activeClients) {
      client.emitTelemetryNow()
    }
  }

  unregisterClient(client: ScenarioWorkerClient): void {
    this.activeClients.delete(client)
  }

  buildTelemetrySnapshot(profile: NetworkProfile): WorkerTelemetrySnapshot {
    const snapWanted = profile.capabilities.includes('snap1')
    const peerSnapshots: WorkerPeerSnapshot[] = []

    for (const peer of this.peers.values()) {
      if (!peer.online) continue

      if (peer.personality === 'unverified-tcp') {
        peerSnapshots.push({
          id: peer.id,
          clientId: peer.clientId,
          caps: [],
          snapSession: false,
          ethySession: false,
          rttMs: 12,
          address: '127.0.0.1',
          udpPort: 30303,
          tcpPort: 30303,
        })
        continue
      }

      const headNum =
        peer.fixedHeadBlock !== undefined
          ? peer.fixedHeadBlock
          : this._head > peer.lagBlocks
            ? this._head - peer.lagBlocks
            : this._head
      const headBlock = this.blocksByNumber.get(headNum) ?? this.blocksByNumber.get(this._head)!
      const ethCap = `eth/${peer.ethVersion}`
      const caps = [ethCap]
      let snapSession = false
      let ethySession = false

      if (peer.personality === 'geth-snap') {
        caps.push('snap/1')
        snapSession = snapWanted
      } else if (peer.personality === 'ethy-seeder') {
        caps.push('ethy/0')
        ethySession = true
      }

      let ethyStatus = peer.ethyStatus
      if (peer.personality === 'ethy-seeder') {
        const mask = peer.bucketsBitmask
        ethyStatus = ethyStatus ?? {
          basePivotBlock: headBlock.number.toString(),
          basePivotStateRoot: headBlock.stateRootHex,
          bucketsBitmask: `0x${mask.toString(16).padStart(4, '0')}`,
          codeBucketsBitmask: '0xffff',
          storageBucketsBitmask: '0xffff',
          balEarliestBlock: this.earliestBlockNumber().toString(),
          balLatestBlock: this._head.toString(),
          latestBlockHash: headBlock.hashHex,
        }
      }

      peerSnapshots.push({
        id: peer.id,
        clientId: peer.clientId,
        caps,
        snapSession,
        ethySession,
        ethyStatus,
        rttMs: 8,
        bestHash: headBlock.hashHex,
        latestBlock: headBlock.number.toString(),
        address: '127.0.0.1',
        udpPort: 30303,
        tcpPort: 30303,
      })
    }

    const diagnostics = this.pendingDiagnostics.map((d) => ({
      timestamp: Date.now(),
      severity: 'warn' as const,
      message: `${d.subsystem}: ${d.message}`,
    }))

    return {
      peers: peerSnapshots,
      diagnostics,
      discovery: {
        boundAddress: '127.0.0.1',
        boundUdpPort: 30303,
        boundTcpPort: 30303,
        tablePeers: peerSnapshots.length,
        discoveryMode: profile.discoveryMode,
        activeCapabilities: [...profile.capabilities],
        maxPeers: profile.maxPeers,
        minEthyPeers: profile.minEthyPeers,
        ethyDiscoveryTag: profile.ethyDiscoveryTag,
        bootstrap: { attempts: 1, ok: 1, fail: 0 },
        dns: { attempts: 1, peersAdded: peerSnapshots.length },
        rlpx: {
          dials: peerSnapshots.length,
          connected: peerSnapshots.length,
          statusOk: peerSnapshots.filter((p) => p.latestBlock !== undefined).length,
          disconnects: {},
        },
        dpt: { banSkips: 0, bansIssued: 0 },
      },
      serving: {
        blocksStored: 0,
        headersServed: 0,
        bodiesServed: 0,
        receiptsServed: 0,
        accessListsServed: 0,
        totalRequestsServed: 0,
        totalBytesServed: 0,
        ethyChunksServed: 0,
        ethyBalBlocksServed: 0,
        ethyBytesServed: 0,
        ethyStorageServed: 0,
        ethyCodesServed: 0,
        ethyWitnessesServed: 0,
      },
    }
  }

  handleEthMessage(
    peerIdHex: string,
    code: number,
    rlpPayload: Uint8Array,
  ): { code: number; payload: Uint8Array; peerDropped?: boolean } | undefined {
    const peer = this.peers.get(peerIdHex)
    if (peer === undefined || !peer.online || peer.personality === 'unverified-tcp') {
      return undefined
    }
    peer.ethRequestsServed++
    if (
      peer.dropAfterEthRequests !== undefined &&
      peer.ethRequestsServed >= peer.dropAfterEthRequests
    ) {
      peer.online = false
      return { code: 0, payload: new Uint8Array(), peerDropped: true }
    }

    const decoded = RLP.decode(rlpPayload) as unknown[]
    if (!Array.isArray(decoded) || decoded.length < 2) return undefined
    const reqId = decoded[0] as Uint8Array

    if (code === EthMessageCodes.GET_BLOCK_HEADERS) {
      if (peer.holdHeaderReplies) {
        return undefined
      }
      if (peer.emptyHeaderReplies) {
        return {
          code: EthMessageCodes.BLOCK_HEADERS,
          payload: RLP.encode([reqId, []] as never),
        }
      }
      const query = decoded[1] as unknown[]
      if (!Array.isArray(query) || query.length < 4) return undefined
      const originBytes = query[0] as Uint8Array
      const amount = Number(bytesToBigInt(query[1] as Uint8Array))
      const skip = Number(bytesToBigInt(query[2] as Uint8Array))
      const reverse = bytesToBigInt(query[3] as Uint8Array) !== 0n

      const headers: unknown[] = []
      if (originBytes.length === 32) {
        const blk = this.blocksByHash.get(bytesToUnprefixedHex(originBytes).toLowerCase())
        if (blk !== undefined) {
          let curNum = blk.number
          for (let i = 0; i < Math.max(1, amount); i++) {
            const b = this.blocksByNumber.get(curNum)
            if (b === undefined) break
            headers.push(RLP.decode(b.headerRlp))
            curNum = reverse ? curNum - BigInt(skip + 1) : curNum + BigInt(skip + 1)
          }
        }
      } else {
        let curNum = bytesToBigInt(originBytes)
        for (let i = 0; i < Math.max(1, amount); i++) {
          const b = this.blocksByNumber.get(curNum)
          if (b === undefined) break
          headers.push(RLP.decode(b.headerRlp))
          curNum = reverse ? curNum - BigInt(skip + 1) : curNum + BigInt(skip + 1)
        }
      }
      return {
        code: EthMessageCodes.BLOCK_HEADERS,
        payload: RLP.encode([reqId, headers] as never),
      }
    }

    if (code === EthMessageCodes.GET_BLOCK_BODIES) {
      const hashes = decoded[1] as Uint8Array[]
      const bodies = Array.isArray(hashes) ? hashes.map(() => [[], []]) : []
      return {
        code: EthMessageCodes.BLOCK_BODIES,
        payload: RLP.encode([reqId, bodies] as never),
      }
    }

    if (code === EthMessageCodes.GET_RECEIPTS) {
      const hashes =
        peer.ethVersion >= 70 && decoded.length >= 3
          ? (decoded[2] as Uint8Array[])
          : (decoded[1] as Uint8Array[])
      const lists = Array.isArray(hashes) ? hashes.map(() => []) : []
      const payload =
        peer.ethVersion >= 70
          ? RLP.encode([reqId, intToUnpaddedBytes(0), lists] as never)
          : RLP.encode([reqId, lists] as never)
      return {
        code: EthMessageCodes.RECEIPTS,
        payload,
      }
    }

    if (code === EthMessageCodes.GET_BLOCK_ACCESS_LISTS) {
      if (peer.emptyBalReplies) {
        return {
          code: EthMessageCodes.BLOCK_ACCESS_LISTS,
          payload: RLP.encode([reqId, []] as never),
        }
      }
      const hashes = decoded[1] as Uint8Array[]
      const balList: Uint8Array[] = []
      if (Array.isArray(hashes)) {
        for (const h of hashes) {
          const blk = this.blocksByHash.get(bytesToUnprefixedHex(h).toLowerCase())
          if (blk !== undefined) {
            balList.push(blk.balRlp)
          }
        }
      }
      return {
        code: EthMessageCodes.BLOCK_ACCESS_LISTS,
        payload: RLP.encode([reqId, balList] as never),
      }
    }

    return undefined
  }

  async handleSnapMessage(
    peerIdHex: string,
    code: number,
    rlpPayload: Uint8Array,
    profile: NetworkProfile,
  ): Promise<
    { code: number; payload: Uint8Array; stale?: boolean; peerDropped?: boolean } | undefined
  > {
    const peer = this.peers.get(peerIdHex)
    if (
      peer === undefined ||
      !peer.online ||
      peer.personality !== 'geth-snap' ||
      !profile.capabilities.includes('snap1')
    ) {
      return undefined
    }
    peer.snapRequestsServed++
    if (
      peer.dropAfterSnapRequests !== undefined &&
      peer.snapRequestsServed >= peer.dropAfterSnapRequests
    ) {
      peer.online = false
      return { code: 0, payload: new Uint8Array(), peerDropped: true }
    }

    const decoded = RLP.decode(rlpPayload) as unknown[]
    if (!Array.isArray(decoded) || decoded.length < 2) return undefined
    const reqId = decoded[0] as Uint8Array

    if (code === SnapMessageCodes.GET_ACCOUNT_RANGE) {
      const rootHash = decoded[1] as Uint8Array
      const origin = decoded[2] as Uint8Array
      const limit = decoded[3] as Uint8Array
      const bucket = origin[0]! >> 4
      if (peer.holdSnapReplies || peer.snapHoldBuckets.has(bucket)) {
        return undefined
      }
      const replyCap = peer.snapMaxRepliesPerBucket.get(bucket)
      const servedSoFar = peer.snapRepliesPerBucket.get(bucket) ?? 0
      if (replyCap !== undefined && servedSoFar >= replyCap) {
        await new Promise<void>((resolve) => {
          const list = peer.snapBucketWaiters.get(bucket) ?? []
          list.push(resolve)
          peer.snapBucketWaiters.set(bucket, list)
        })
        if (!peer.online) return undefined
      }
      if (peer.emptySnapReplies) {
        return {
          code: SnapMessageCodes.ACCOUNT_RANGE,
          payload: RLP.encode([reqId, [], []] as never),
        }
      }
      const rootHex = bytesToUnprefixedHex(rootHash).toLowerCase()
      const block = this.blocksByStateRoot.get(rootHex)

      // Enforce Geth / Nethermind SNAP state-root retention window!
      if (block === undefined || this._head - block.number > this._snapRootRetentionBlocks) {
        return {
          code: SnapMessageCodes.ACCOUNT_RANGE,
          payload: RLP.encode([reqId, [], []] as never),
          stale: true,
        }
      }

      const viewTrie = new MerklePatriciaTrie({
        db: this.db,
        root: block.stateRoot,
        useKeyHashing: false,
        useKeyHashingFunction: ethyKeccak256,
      })
      const maxPerReply = peer.snapMaxAccountsPerReply
      const fromOrigin = block.accounts.filter((a) => compareBytes32(a.accountHash, origin) >= 0)
      const withinLimit = fromOrigin.filter((a) => compareBytes32(a.accountHash, limit) <= 0)
      let slice = withinLimit.slice(0, maxPerReply)
      // Per snap/1 spec, include the first account past `limit` when available so the receiver
      // can cryptographically prove there are no remaining accounts between `lastInBucket` and `limit`.
      if (slice.length < maxPerReply) {
        const firstPastLimit = fromOrigin.find((a) => compareBytes32(a.accountHash, limit) > 0)
        if (firstPastLimit !== undefined) {
          slice = [...slice, firstPastLimit]
        }
      }
      peer.snapRepliesPerBucket.set(bucket, servedSoFar + 1)
      if (slice.length === 0) {
        const proof = await createMerkleProof(viewTrie, origin)
        return {
          code: SnapMessageCodes.ACCOUNT_RANGE,
          payload: RLP.encode([reqId, [], proof] as never),
        }
      }
      const last = slice[slice.length - 1]!.accountHash
      const proof = [
        ...(await createMerkleProof(viewTrie, origin)),
        ...(await createMerkleProof(viewTrie, last)),
      ]
      const accountsList = slice.map((a) => [a.accountHash, a.slimRlp])
      return {
        code: SnapMessageCodes.ACCOUNT_RANGE,
        payload: RLP.encode([reqId, accountsList, proof] as never),
      }
    }

    if (code === SnapMessageCodes.GET_BYTE_CODES) {
      const hashes = decoded[1] as Uint8Array[]
      const codes: Uint8Array[] = []
      if (Array.isArray(hashes)) {
        for (const h of hashes) {
          const c = this.codeByHash.get(bytesToUnprefixedHex(h).toLowerCase())
          if (c !== undefined) codes.push(c)
        }
      }
      return {
        code: SnapMessageCodes.BYTE_CODES,
        payload: RLP.encode([reqId, codes] as never),
      }
    }

    if (code === SnapMessageCodes.GET_STORAGE_RANGES) {
      const rootHash = decoded[1] as Uint8Array
      const accountHashes = decoded[2] as Uint8Array[]
      const origin = decoded[3] as Uint8Array
      const limit = decoded[4] as Uint8Array
      const rootHex = bytesToUnprefixedHex(rootHash).toLowerCase()
      const block = this.blocksByStateRoot.get(rootHex)
      if (block === undefined || this._head - block.number > this._snapRootRetentionBlocks) {
        return {
          code: SnapMessageCodes.STORAGE_RANGES,
          payload: RLP.encode([reqId, [], []] as never),
          stale: true,
        }
      }

      const ranges: Array<Array<[Uint8Array, Uint8Array]>> = []
      for (const accHash of accountHashes) {
        const row = this.storageByAccountHash.get(bytesToUnprefixedHex(accHash).toLowerCase())
        if (
          row === undefined ||
          row.storageTrie === undefined ||
          row.slotHash === undefined ||
          row.slotValRlp === undefined
        ) {
          ranges.push([])
          continue
        }
        if (compareBytes32(row.slotHash, origin) < 0 || compareBytes32(row.slotHash, limit) > 0) {
          ranges.push([])
          continue
        }
        const slots: Array<[Uint8Array, Uint8Array]> = [[row.slotHash, row.slotValRlp]]
        if (accountHashes.length === 1) {
          const proof = await createMerkleProof(row.storageTrie, row.slotHash)
          return {
            code: SnapMessageCodes.STORAGE_RANGES,
            payload: RLP.encode([reqId, [slots], proof] as never),
          }
        }
        ranges.push(slots)
      }
      return {
        code: SnapMessageCodes.STORAGE_RANGES,
        payload: RLP.encode([reqId, ranges, []] as never),
      }
    }

    return undefined
  }

  async handleEthyMessage(
    peerIdHex: string,
    code: number,
    rlpPayload: Uint8Array,
  ): Promise<{ code: number; payload: Uint8Array } | undefined> {
    const peer = this.peers.get(peerIdHex)
    if (peer === undefined || !peer.online || peer.personality !== 'ethy-seeder') {
      return undefined
    }
    const ctx = await this.ensureSeederContext(peer)
    return serveScenarioEthyGet(ctx, code, rlpPayload, peer.ethyCorrupt)
  }

  async bootNode(opts: ScenarioNodeOptions = {}): Promise<ScenarioNode> {
    let dataDir = opts.dataDir
    if (dataDir === undefined) {
      dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ethy-scenario-'))
      this.tempDirs.push(dataDir)
    }

    const spine = createSpine('sepolia', 11155111n)
    if (opts.llmUrl !== undefined && opts.llmUrl.length > 0) {
      spine.aiMode = 'local'
    }
    const snapStore = SnapPivotStore.open({
      dataDir,
      network: 'sepolia',
      chainId: 11155111n,
      genesisHash: networkGenesisHash('sepolia'),
      enabled: opts.persist ?? true,
    })
    if (opts.fresh === true) {
      snapStore.discardPivots()
    }
    const dirtyOverlay = new DirtyOverlayStore(path.join(dataDir, 'dirty-overlay.jsonl'))
    const custodyFlatHooks = buildCustodyFlatStateHooks(snapStore, dirtyOverlay, {
      shouldPersistBucket: (bucket) => {
        const mask = spine.closedBucketsMask ?? snapStore.closedBucketsMaskFromPlanes()
        return (mask & (1 << bucket)) !== 0
      },
    })
    const custodyMiss = createCustodyMissDelegate()
    const stateManager = new FlatStateManager({
      closedBucketsMask: snapStore.closedBucketsMaskFromPlanes(),
      coldCodeLookup: (codeHash) => snapStore.lookupCodeByHash(codeHash),
      ...custodyFlatHooks,
      ...missHookOpts(custodyMiss.delegate),
    })
    const blockWindow = new RpcBlockWindowStore(this.chain, this.hardfork)
    const sandbox = createEthySandbox({
      spine,
      stateManager,
      chain: this.chain,
      hardfork: this.hardfork,
      blockWindow,
    })
    const economy =
      opts.withEconomy === true
        ? new ETHEconomyDataManager({
            spine,
            chain: this.chain,
            hardfork: this.hardfork,
            stateManager,
            sandbox,
          })
        : undefined
    let hybridEngine: HybridIntentEngine | undefined
    if (opts.llmUrl !== undefined && opts.llmUrl.length > 0) {
      const base = normalizeLlmBase(assertLlmBaseUrl(opts.llmUrl, false))
      const transport = new FetchLlmTransport(base, { provider: 'openai-compatible' })
      hybridEngine = new HybridIntentEngine({
        stateManager,
        snapStore,
        transport,
        llmBase: base,
        llmProvider: 'openai-compatible',
        memoryMode: 'ephemeral',
        economy,
        chain: this.chain,
        sandbox,
        dataDir,
      })
    }
    const rpcCtx: RpcHandlerContext = {
      spine,
      stateManager,
      chain: this.chain,
      hardfork: this.hardfork,
      demo: false,
      blockWindow,
      economy,
      sandbox,
    }
    const client = new ScenarioWorkerClient(this, opts.telemetryIntervalMs ?? 40)
    this.activeClients.add(client)

    const coordinator = await startPeerCoordinator({
      network: 'sepolia',
      spine,
      stateManager,
      snapStore,
      dirtyOverlay,
      dataDir,
      fresh: opts.fresh ?? false,
      snapPolicy: {
        gapFill: !(opts.ethyOnly ?? false),
        immediate: false,
      },
      custodyCount: opts.custodyCount,
      custodyEthyGraceMs: opts.custodyEthyGraceMs ?? 80,
      onboardingBalWindowBlocks: opts.onboardingBalWindowBlocks ?? 12n,
      custodyStaleGapBlocks: opts.custodyStaleGapBlocks,
      economy,
      custodyMissDelegate: custodyMiss.delegate,
      onRpcBundle: (bundle) => blockWindow.noteBundle(bundle),
      onRpcBlockWindowRewind: (keepThrough) => {
        blockWindow.truncateAbove(BigInt(keepThrough))
      },
      client: client as unknown as Devp2pWorkerClient,
      ...opts.extraCoordinatorOpts,
    })
    await client.start()

    const node = new ScenarioNode({
      world: this,
      spine,
      stateManager,
      blockWindow,
      sandbox,
      rpcCtx,
      client,
      coordinator,
      dataDir,
      hybridEngine,
      dirtyOverlay,
      nodeOpts: opts,
    })
    this.activeNodes.add(node)
    return node
  }

  async close(): Promise<void> {
    for (const peer of this.peers.values()) {
      peer.online = false
      for (const waiters of peer.snapBucketWaiters.values()) {
        for (const w of waiters) w()
      }
      peer.snapBucketWaiters.clear()
    }
    for (const node of [...this.activeNodes]) {
      await node.stop()
      this.activeNodes.delete(node)
    }
    await new Promise<void>((resolve) => setImmediate(resolve))
    await new Promise<void>((resolve) => setTimeout(resolve, 80))
    for (const dir of this.tempDirs) {
      try {
        fs.rmSync(dir, { recursive: true, force: true })
      } catch {
        // Ignore best-effort tmp cleanup errors.
      }
    }
    this.tempDirs.length = 0
  }
}

export async function waitFor(
  predicate: () => boolean | Promise<boolean>,
  opts: { timeoutMs?: number; intervalMs?: number; label?: string; node?: ScenarioNode } = {},
): Promise<void> {
  const timeoutMs = opts.timeoutMs ?? 4_000
  const intervalMs = opts.intervalMs ?? 20
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await predicate()) return
    await new Promise<void>((resolve) => setTimeout(resolve, intervalMs))
  }
  const label = opts.label ?? 'condition'
  const detail = opts.node !== undefined ? `\nNode state: ${opts.node.debugSummary()}` : ''
  throw new Error(`waitFor timed out after ${timeoutMs}ms waiting for: ${label}${detail}`)
}

export async function assertNodeHonesty(node: ScenarioNode): Promise<void> {
  const syncing = await node.rpc('eth_syncing')
  const atHead = isNodeAtChainHead(node.spine)
  if (atHead) {
    if (syncing.result !== false) {
      throw new Error(`Expected eth_syncing=false at head, got ${JSON.stringify(syncing.result)}`)
    }
  } else {
    if (syncing.result === false || typeof syncing.result !== 'object' || syncing.result === null) {
      throw new Error(
        `Expected eth_syncing progress object while phase=${node.spine.phase}, got ${JSON.stringify(syncing.result)}`,
      )
    }
  }

  const blockNumRes = await node.rpc('eth_blockNumber')
  const expectedBlockHex = `0x${headBlockNumber(node.spine).toString(16)}`
  if (blockNumRes.result !== expectedBlockHex) {
    throw new Error(
      `Expected eth_blockNumber=${expectedBlockHex}, got ${String(blockNumRes.result)}`,
    )
  }

  const lines = node.cockpitLines(120)
  if (lines.length !== 8) {
    throw new Error(`Expected 8-line cockpit, got ${lines.length} lines`)
  }
  const text = node.cockpitText(120)
  const clock = node.clockLabel()

  if (
    node.spine.phase === 'BOOTING' ||
    node.spine.phase === 'P2P_WARMUP' ||
    node.spine.phase === 'BAL_CATCHUP'
  ) {
    if (text.includes('★ Live') || text.includes('★ Full peer')) {
      throw new Error(`Cockpit lied (showed Live/Full peer) during phase=${node.spine.phase}`)
    }
  }
  if (node.spine.phase === 'HEAD_FOLLOWING') {
    const liveCue =
      text.includes('★ Live') ||
      text.includes('★ Full peer') ||
      text.includes('Live') ||
      text.includes('Head Following') ||
      text.includes('★ Head Following')
    if (!liveCue) {
      throw new Error(`Expected live head cockpit cue during HEAD_FOLLOWING, got:\n${text}`)
    }
    if (!clock.includes('Block')) {
      throw new Error(`Expected Block in header clock during HEAD_FOLLOWING, got ${clock}`)
    }
  }
  if (text.length === 0) {
    throw new Error('Empty cockpit render')
  }
}
