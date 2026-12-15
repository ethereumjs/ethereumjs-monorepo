import * as fs from 'node:fs'
import path from 'node:path'
import { type ChainConfig, Common } from '@ethereumjs/common'
import { createFlatStateManager } from '@ethereumjs/statemanager'

import { FetchLlmTransport, type LlmTransport, RecordingTransport } from '../ai/fixtureEngine.ts'
import { HybridIntentEngine as HybridIntentEngineClass } from '../ai/hybridEngine.ts'
import { InvestigationJournal, UserInterestRing } from '../ai/investigationJournal.ts'
import { assertLlmBaseUrl, normalizeLlmBase } from '../ai/llmClient.ts'
import { DEFAULT_OLLAMA_BASE } from '../ai/localProviders.ts'
import { ContractDossierStore } from '../contracts/contractDossierStore.ts'
import { ethyKeccak256 } from '../crypto/keccak.ts'
import {
  type CustodyMissDelegate,
  createCustodyMissDelegate,
  missHookOpts,
} from '../custody/custodyMissDelegate.ts'
import { ETHEconomyDataManager } from '../economy/economyDataManager.ts'
import { type EthySandbox, createEthySandbox } from '../evm/sandbox.ts'
import { HardforkTracker, advertisedForkHash, chainConfigForNetwork } from '../net/chainHardfork.ts'
import { networkGenesisHash } from '../net/genesisStatus.ts'
import { NoticeBoard } from '../notify/board.ts'
import { type DataDirLockHandle, acquireDataDirLock } from '../persist/dataDirLock.ts'
import { ensureDataDirSchema } from '../persist/dataDirMeta.ts'
import { DirtyOverlayStore } from '../persist/dirtyOverlayStore.ts'
import { resolveEthyDataDir } from '../persist/ethyDataRoot.ts'
import { buildCustodyFlatStateHooks } from '../persist/flatStateCustodyHooks.ts'
import { EthyFlightRecorder } from '../persist/flightRecorder.ts'
import { PeerBookStore, networkPersistDir } from '../persist/peerBook.ts'
import { SnapPivotStore } from '../persist/snapStore.ts'
import { RpcBlockWindowStore } from '../rpc/blockWindowStore.ts'
import { dispatchRpcMethod } from '../rpc/methods.ts'
import { createSpine, deriveCapabilities } from '../spine/createSpine.ts'
import { RuntimeTelemetry, bindRuntimeTelemetry } from '../telemetry/runtimeTelemetry.ts'
import { type EthyTxPool, createEthyTxPool } from '../txpool/pool.ts'

import type { FlatStateManager } from '@ethereumjs/statemanager'
import type { AiRuntimeController } from '../ai/aiRuntime.ts'
import type { AiMemoryMode, HybridIntentEngine } from '../ai/hybridEngine.ts'
import type { IntentEngine, IntentResult } from '../ai/intentEngine.ts'
import type { ResolvedEthyNetwork } from '../net/networkConfig.ts'
import type { EthyAiConfig } from '../persist/userConfig.ts'
import type { JsonRpcError } from '../rpc/types.ts'
import type { EthySpine } from '../spine/types.ts'

export interface CreateEthyNodeOptions {
  network: string
  chainId: bigint
  demo?: boolean
  headless?: boolean
  /** Wipe pivot journals; peer book is kept (WP-04a). */
  fresh?: boolean
  dataDir?: string
  /** Enable on-disk flight recorder logs in `networks/<net>/logs/` (default: `!demo && dataDir !== undefined`). */
  enableFlightRecorder?: boolean
  /** Resolved effective AI config (WP-10a). */
  aiConfig?: EthyAiConfig
  llmUrl?: string
  llmAllowRemote?: boolean
  aiMemory?: AiMemoryMode
  recordFixturePath?: string
  /** WP-23a preset, --genesis, or --dev resolution. */
  resolved?: ResolvedEthyNetwork
  /** Exclusive `<dataDir>/ethy.lock` (default false; CLI acquires before createEthyNode). */
  acquireLock?: boolean
}

export interface EthyNode {
  spine: EthySpine
  chain: ChainConfig
  stateManager: FlatStateManager
  /** Network, fork, and runtime events for the lower-right notice box. */
  notices: NoticeBoard
  intentEngine: IntentEngine
  /** Present when `--llm-url` is configured (WP-07c). */
  hybridEngine?: HybridIntentEngine
  llm?: { base: string; transport: LlmTransport }
  demo: boolean
  headless: boolean
  disconnectPeer?: (peerId: string) => void
  snapStore?: SnapPivotStore
  peerBook?: PeerBookStore
  flightRecorder?: EthyFlightRecorder
  economy: ETHEconomyDataManager
  blockWindow: RpcBlockWindowStore
  createSandboxOverlay: () => FlatStateManager
  executeTool: (line: string) => Promise<IntentResult>
  rpc: {
    dispatch: (
      method: string,
      params: unknown[],
    ) => Promise<{ result?: unknown; error?: JsonRpcError }>
  }
  /** Wired when P2P coordinator or demo pool is attached (`main.ts`). */
  txPool?: EthyTxPool
  submitRawTransaction?: (hex: string) => Promise<{ result: string } | { error: JsonRpcError }>
  /** Live AI mode switching (WP-10a). */
  aiRuntime?: AiRuntimeController
  dataDir?: string
  dossierStore?: ContractDossierStore
  investigationJournal: InvestigationJournal
  userInterest: UserInterestRing
  sandbox: EthySandbox
  hardforkTracker: HardforkTracker
  dataFormatLabel?: string
  /** Late-bound WP-16d open-world miss hooks (filled by peer coordinator). */
  custodyMissDelegate?: CustodyMissDelegate
  runtimeTelemetry?: RuntimeTelemetry
  dirtyOverlay?: DirtyOverlayStore
  dataDirLock?: DataDirLockHandle
}

export function createEthyNode(opts: CreateEthyNodeOptions): EthyNode {
  const networkSlug = opts.resolved?.slug ?? opts.network
  const spine = createSpine(networkSlug, opts.chainId)
  const demo = opts.demo === true
  if (demo) spine.demoClock = true
  const dataDir = opts.dataDir ?? resolveEthyDataDir()
  let dataDirLock: DataDirLockHandle | undefined
  if (opts.acquireLock === true && !demo) {
    const lockMode = opts.headless === true ? 'headless' : 'tui'
    dataDirLock = acquireDataDirLock(dataDir, { network: networkSlug, mode: lockMode })
    process.once('exit', () => dataDirLock?.release())
  }
  const chain = opts.resolved?.chain ?? chainConfigForNetwork(opts.network)
  let dataFormatLabel: string | undefined
  if (!demo) {
    const meta = ensureDataDirSchema(dataDir, {
      network: networkSlug,
      fresh: opts.fresh === true,
      enabled: true,
    })
    if (meta.action !== 'unchanged' && meta.action !== 'created') {
      dataFormatLabel = `v3 (${meta.action}${meta.rebuiltSubsystems.length > 0 ? `: ${meta.rebuiltSubsystems.join(',')}` : ''})`
    } else if (meta.action === 'created') {
      dataFormatLabel = 'v3'
    }
  }
  const hardforkTracker = new HardforkTracker({ chain })
  const hardfork = hardforkTracker.currentHardfork()
  const forkSnap = hardforkTracker.snapshot()
  spine.activeHardfork = forkSnap.hardfork
  spine.activeForkHash = forkSnap.forkHash
  spine.nextHardforkName = forkSnap.next?.name
  spine.nextHardforkTimestamp = forkSnap.next?.timestamp
  spine.forkRolloverCount = forkSnap.rolloverCount
  spine.dataFormatLabel = dataFormatLabel
  const snapStore = SnapPivotStore.open({
    dataDir,
    network: networkSlug,
    chainId: opts.chainId,
    genesisHash: opts.resolved?.genesisHash ?? networkGenesisHash(opts.network),
    enabled: !demo,
  })
  const common = new Common({
    chain,
    hardfork,
    customCrypto: { keccak256: ethyKeccak256 },
  })
  const custodyMiss = demo ? undefined : createCustodyMissDelegate()
  const dirtyOverlay = demo
    ? undefined
    : new DirtyOverlayStore(
        path.join(networkPersistDir(dataDir, networkSlug), 'dirty-overlay.jsonl'),
      )
  const runtimeTelemetry = demo ? undefined : new RuntimeTelemetry()
  if (runtimeTelemetry !== undefined) {
    runtimeTelemetry.arm(spine)
    bindRuntimeTelemetry(runtimeTelemetry)
  }
  const custodyFlatHooks =
    dirtyOverlay === undefined
      ? {}
      : buildCustodyFlatStateHooks(snapStore, dirtyOverlay, {
          shouldPersistBucket: (bucket) => {
            const mask = spine.closedBucketsMask ?? snapStore.closedBucketsMaskFromPlanes()
            return (mask & (1 << bucket)) !== 0
          },
        })
  const stateManager = createFlatStateManager(
    demo
      ? { common }
      : {
          common,
          maxResidentAccounts: 500_000,
          closedBucketsMask: snapStore.closedBucketsMaskFromPlanes(),
          coldAccountBatchLookup: (hashes) => snapStore.lookupBinaryAccountsBatchAsync(hashes),
          coldCodeLookup: (codeHash) => snapStore.lookupCodeByHash(codeHash),
          ...custodyFlatHooks,
          ...missHookOpts(custodyMiss?.delegate ?? {}),
        },
  )
  const peerBook = PeerBookStore.open({
    dataDir,
    network: networkSlug,
    expectedForkHash: advertisedForkHash(chain, hardfork),
    enabled: !demo,
  })
  if (opts.fresh === true && !demo) {
    snapStore.discardPivots()
  }
  const recorderEnabled = opts.enableFlightRecorder ?? (!demo && opts.dataDir !== undefined)
  const flightRecorder = new EthyFlightRecorder({
    dataDir,
    network: opts.network,
    spine,
    enabled: recorderEnabled,
  })
  if (recorderEnabled) {
    spine.logsDirPath = flightRecorder.paths.logsDir
    spine.onDiagnosticRecorded = (entry) => flightRecorder.recordDiagnostic(entry)
    flightRecorder.start()
  }
  const blockWindow = new RpcBlockWindowStore(chain, () => hardforkTracker.currentHardfork())
  const sandbox = createEthySandbox({
    spine,
    stateManager,
    chain,
    hardfork: () => hardforkTracker.currentHardfork(),
    blockWindow,
  })
  const economy = new ETHEconomyDataManager({ spine, chain, hardfork, stateManager, sandbox })

  const effectiveAi: EthyAiConfig = opts.aiConfig ?? {
    mode: opts.llmUrl !== undefined && opts.llmUrl.length > 0 ? 'local' : 'off',
    memory: opts.aiMemory ?? 'ephemeral',
    baseUrl: opts.llmUrl,
    model: undefined,
    localProvider: 'openai-compatible',
    allowRemote: opts.llmAllowRemote,
  }
  spine.aiMode = effectiveAi.mode
  spine.sharePromptHistory = effectiveAi.sharePromptHistory === true
  deriveCapabilities(spine)
  const investigationJournal = new InvestigationJournal()
  const userInterest = new UserInterestRing()
  const dossierStore = ContractDossierStore.open(demo ? undefined : dataDir, opts.network)

  let llm: EthyNode['llm']
  let hybridEngine: HybridIntentEngine | undefined
  let intentEngine: IntentEngine

  const wireLocalLlm = (config: EthyAiConfig): void => {
    const url =
      config.baseUrl ?? (config.localProvider === 'ollama' ? DEFAULT_OLLAMA_BASE : opts.llmUrl)
    if (url === undefined || url.length === 0) return
    const parsed = assertLlmBaseUrl(
      url,
      config.allowRemote === true || opts.llmAllowRemote === true,
    )
    const base = normalizeLlmBase(parsed)
    let transport: LlmTransport = new FetchLlmTransport(base, {
      model: config.model,
      provider: config.localProvider,
    })
    const fixturePath = opts.recordFixturePath
    if (fixturePath !== undefined) {
      transport = new RecordingTransport(transport, (line) => {
        fs.appendFileSync(fixturePath, `${line}\n`)
      })
    }
    llm = { base, transport }
    hybridEngine = new HybridIntentEngineClass({
      stateManager,
      snapStore,
      transport,
      llmBase: base,
      llmModel: config.model,
      llmProvider: config.localProvider,
      memoryMode: config.memory ?? opts.aiMemory ?? 'ephemeral',
      economy,
      chain,
      sandbox,
      journal: investigationJournal,
      dataDir: demo ? undefined : dataDir,
      dossierStore,
    })
    intentEngine = hybridEngine
  }

  if (effectiveAi.mode === 'local') {
    wireLocalLlm(effectiveAi)
  }
  if (hybridEngine === undefined) {
    hybridEngine = new HybridIntentEngineClass({
      stateManager,
      snapStore,
      memoryMode: effectiveAi.memory ?? opts.aiMemory ?? 'ephemeral',
      economy,
      chain,
      sandbox,
      journal: investigationJournal,
      dataDir: demo ? undefined : dataDir,
      dossierStore,
    })
  }
  intentEngine = hybridEngine

  // Disk restore and resume policy run in `startPeerCoordinator` once a peer head is known.
  let submitRawTransaction: EthyNode['submitRawTransaction']
  let txPool: EthyTxPool | undefined
  if (demo) {
    txPool = createEthyTxPool({
      stateManager,
      chain,
      hardfork,
      chainId: opts.chainId,
      getEthPeerIds: () => [],
      sendEth: () => {},
    })
    submitRawTransaction = (hex) => txPool!.submitRawTransactionHex(hex)
    hybridEngine?.setSubmitRawTransaction((hex) =>
      txPool!
        .submitRawTransactionHex(hex)
        .then((out) => ('error' in out ? { error: { message: out.error.message } } : out)),
    )
  }

  const node: EthyNode = {
    spine,
    chain,
    investigationJournal,
    userInterest,
    sandbox,
    dataDir,
    dossierStore,
    dirtyOverlay,
    runtimeTelemetry,
    stateManager,
    notices: new NoticeBoard(),
    intentEngine,
    hybridEngine,
    llm,
    demo,
    headless: opts.headless === true,
    snapStore,
    peerBook,
    flightRecorder,
    economy,
    blockWindow,
    txPool,
    submitRawTransaction,
    createSandboxOverlay: () => stateManager.shallowCopy() as FlatStateManager,
    executeTool: (line) =>
      intentEngine.handle({
        text: line,
        spine,
        lastQuerySlot: spine.currentSlot,
      }),
    rpc: {
      dispatch: (method, params) =>
        dispatchRpcMethod(
          {
            spine,
            stateManager,
            chain,
            hardfork,
            demo,
            blockWindow,
            economy,
            sandbox,
            submitRawTransaction: (hex) =>
              node.submitRawTransaction !== undefined
                ? node.submitRawTransaction(hex)
                : Promise.resolve({
                    error: { code: -32000, message: 'Transaction pool unavailable' },
                  }),
          },
          method,
          params,
        ),
    },
    custodyMissDelegate: custodyMiss?.delegate,
    hardforkTracker,
    dataFormatLabel,
    dataDirLock,
  }
  return node
}
