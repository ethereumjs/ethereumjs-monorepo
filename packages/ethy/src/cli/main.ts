import { EthereumJSErrorWithoutCode, createBlockLevelAccessListFromRLP } from '@ethereumjs/util'

import { createAiRuntimeController } from '../ai/aiRuntime.ts'
import { startConsensusTracker } from '../cl/consensusTracker.ts'
import { createEthyNode } from '../core/createEthyNode.ts'
import { initEthyKeccak } from '../crypto/keccak.ts'
import { advanceDemo } from '../demo/advanceDemo.ts'
import {
  type ResolvedEthyNetwork,
  resolveDevNetwork,
  resolveGenesisFile,
  resolvePresetNetwork,
} from '../net/networkConfig.ts'
import { startPeerCoordinator } from '../net/peerCoordinator.ts'
import { readBalTailBundle } from '../persist/balTailArchive.ts'
import {
  loadUserConfig,
  mergeUserConfig,
  resolveEffectiveAiConfig,
  resolveEffectiveCustodyCount,
  writeUserConfig,
} from '../persist/userConfig.ts'
import { initRpcTelemetry } from '../rpc/methods.ts'
import { isLoopbackBindHost, parseRpcCorsCsv, parseRpcHostsCsv } from '../rpc/security.ts'
import { type JsonRpcHandle, startJsonRpcServer } from '../rpc/server.ts'
import { recordDiagnostic } from '../spine/diagnostics.ts'
import { runEthySession } from '../tui/session.ts'

import { parseEthyArgs, printEthyUsage } from './args.ts'
import { runHeadlessUntilSignal } from './headlessSoak.ts'
import { runRendezvous } from './rendezvous.ts'

async function main(): Promise<void> {
  let cli
  try {
    cli = parseEthyArgs(process.argv)
  } catch (e: unknown) {
    const msg = (e as Error).message
    if (msg === 'HELP') {
      process.stderr.write(printEthyUsage())
      process.exit(0)
    }
    process.stderr.write(`${msg}\n\n${printEthyUsage()}`)
    process.exit(1)
  }

  if (cli.rendezvous) {
    await runRendezvous(cli)
    return
  }

  let resolved: ResolvedEthyNetwork
  try {
    if (cli.genesisPath !== undefined) {
      resolved = await resolveGenesisFile({
        filePath: cli.genesisPath,
        bootnodes: cli.bootnodeUrls,
        networkName: cli.networkName,
        sourceOverride: cli.dev ? 'dev' : 'genesis',
      })
      if (cli.dev && !resolved.amsterdamAtGenesis) {
        throw EthereumJSErrorWithoutCode(
          '--dev requires an Amsterdam-at-genesis chain (EIP-7928 active at block 0)',
        )
      }
    } else if (cli.dev) {
      resolved = await resolveDevNetwork(cli.networkName)
    } else {
      resolved = resolvePresetNetwork(cli.network)
    }
  } catch (e: unknown) {
    process.stderr.write(`${(e as Error).message}\n`)
    process.exit(1)
  }
  const network = resolved.slug
  const chainId = resolved.chainId

  await initEthyKeccak()

  const loadedConfig = loadUserConfig(cli.dataDir)
  if (loadedConfig.warning !== undefined) {
    process.stderr.write(`ethy: ${loadedConfig.warning}\n`)
  }
  const saved = loadedConfig.config
  const aiResolution = resolveEffectiveAiConfig(saved, cli, { isTTY: process.stdin.isTTY === true })
  if (aiResolution.persistOnBoot) {
    writeUserConfig(cli.dataDir, aiResolution.effective)
  }
  const custodyResolution = resolveEffectiveCustodyCount(saved, cli)
  if (custodyResolution.persistOnBoot) {
    const merged = mergeUserConfig(cli.dataDir, { custodyCount: custodyResolution.count })
    if (!merged.written && merged.warning !== undefined) {
      process.stderr.write(`ethy: ${merged.warning}\n`)
    }
  }
  cli.custodyCount = custodyResolution.count

  if (cli.dev) {
    process.stderr.write('DEV MODE — WELL-KNOWN UNSAFE TEST KEYS; LOCAL TESTING ONLY\n')
  }

  const node = createEthyNode({
    network,
    chainId,
    resolved,
    demo: cli.demo,
    headless: cli.headless,
    fresh: cli.fresh,
    dataDir: cli.dataDir,
    enableFlightRecorder: !cli.demo,
    aiConfig: aiResolution.effective,
    llmUrl: cli.llmUrl,
    llmAllowRemote: cli.llmAllowRemote,
    aiMemory: cli.aiMemory,
    recordFixturePath: cli.recordFixturePath,
  })
  node.spine.custodyDialCount = custodyResolution.count
  node.spine.custodyReason = custodyResolution.reason
  if (
    custodyResolution.reason === 'genesis_default' ||
    custodyResolution.reason === 'dev_default'
  ) {
    const flag = custodyResolution.reason === 'dev_default' ? '--dev' : '--genesis'
    node.notices.post(
      {
        key: 'custody-default',
        level: 'info',
        text: `Custody: 16/16 buckets (full — default for ${flag}; pass --custody 2 for lightweight partial custody)`,
      },
      Date.now(),
    )
  }

  if (
    cli.aiAllowUnverifiedDownload ||
    process.env.ETHY_ALLOW_UNVERIFIED_AI_DOWNLOAD === '1' ||
    process.env.ETHY_ALLOW_UNVERIFIED_AI_DOWNLOAD === 'true'
  ) {
    recordDiagnostic(node.spine, {
      subsystem: 'ai',
      severity: 'warn',
      message: 'Unverified AI binary/model downloads enabled (--ai-allow-unverified-download)',
    })
  }
  const aiRuntime = createAiRuntimeController({
    node,
    dataDir: cli.dataDir,
    initial: aiResolution.effective,
    recordFixturePath: cli.recordFixturePath,
    sessionNoSave: aiResolution.sessionOnly,
    allowUnverifiedDownload: cli.aiAllowUnverifiedDownload,
  })
  node.aiRuntime = aiRuntime
  node.hybridEngine?.attachAiRuntime(aiRuntime, aiResolution.sessionOnly)
  await aiRuntime.setAiConfig(aiResolution.effective, { persist: false })

  let coordinatorStop: (() => void) | undefined
  let consensusStop: (() => void) | undefined
  let rpcHandle: JsonRpcHandle | undefined
  let shuttingDown = false
  let witnessExecutionHeader: ((blockNumber: bigint, blockHash: Uint8Array) => void) | undefined
  let noteChainHead: ((blockNumber: bigint) => void) | undefined
  let p2pError: string | undefined
  const bindPeerCoordinator = (handle: Awaited<ReturnType<typeof startPeerCoordinator>>) => {
    node.disconnectPeer = handle.disconnectPeer
    node.intentEngine.setDisconnectPeer?.(handle.disconnectPeer)
    coordinatorStop = handle.stop
  }
  const reportP2pStartError = (e: unknown) => {
    const message = (e as Error).message
    p2pError = message
    recordDiagnostic(node.spine, {
      subsystem: 'devp2p',
      severity: 'error',
      message,
    })
    node.notices.post(
      {
        key: 'p2p-start',
        level: 'alert',
        text: `Network did not start. ${message}`,
      },
      Date.now(),
    )
  }
  const chain = resolved.chain
  if (cli.rpcEnabled) {
    if (!isLoopbackBindHost(cli.rpcHost) && !cli.rpcAllowRemote) {
      throw EthereumJSErrorWithoutCode(
        'non-loopback --rpc-host requires --rpc-allow-remote (JSON-RPC has no authentication; use a reverse proxy)',
      )
    }
    const corsParsed = parseRpcCorsCsv(cli.rpcCorsDomain)
    const allowedHosts = parseRpcHostsCsv(cli.rpcHosts, cli.rpcHost)
    initRpcTelemetry(node.spine, true)
    rpcHandle = await startJsonRpcServer({
      spine: node.spine,
      stateManager: node.stateManager,
      chain,
      hardfork: () => node.hardforkTracker.currentHardfork(),
      demo: cli.demo,
      host: cli.rpcHost,
      port: cli.rpcPort,
      portExplicit: cli.rpcPortExplicit,
      rpcSecurity: {
        boundHost: cli.rpcHost,
        allowedHosts,
        hostCheckDisabled: cli.rpcHosts?.trim() === '*',
        corsDomains: corsParsed.domains,
        corsWildcard: corsParsed.wildcard,
      },
      economy: node.economy,
      blockWindow: node.blockWindow,
      wsEnabled: cli.rpcWsEnabled,
      readHistoricalBalJson: (blockNumber) => {
        const pivotRoot = node.snapStore?.activePivotRootDir()
        if (pivotRoot === undefined) return undefined
        const bundle = readBalTailBundle(pivotRoot, blockNumber)
        if (bundle === undefined) return undefined
        try {
          return createBlockLevelAccessListFromRLP(bundle.balRlp).toJSON()
        } catch {
          return undefined
        }
      },
      submitRawTransaction: (hex) => {
        if (node.submitRawTransaction !== undefined) {
          return node.submitRawTransaction(hex)
        }
        return Promise.resolve({ error: { code: -32000, message: 'Transaction pool unavailable' } })
      },
      pendingTxCount: () => node.txPool?.pendingCount() ?? 0,
    })
    rpcHandle?.wireTxPool(node.txPool)
  } else {
    node.spine.rpc = {
      enabled: false,
      listening: false,
      host: cli.rpcHost,
      port: 0,
      url: '',
      totalRequests: 0,
      totalErrors: 0,
      methodStats: {},
      recentCalls: [],
    }
  }

  let coordinatorReady: Promise<void> = Promise.resolve()
  if (!cli.demo) {
    let onClMismatch: ((blockNumber: bigint) => void) | undefined
    if (cli.dev) {
      node.spine.clStatus = 'p2p_only'
      node.spine.clStatusReason = 'Local --dev single-authority producer (untrusted; testing only)'
    }
    const consensus = cli.dev
      ? {
          stop: () => {},
          notePeerHeader: undefined,
          setPollIntervalMs: () => {},
        }
      : startConsensusTracker({
          spine: node.spine,
          network,
          chain: resolved.chain,
          dataDir: cli.dataDir,
          notices: node.notices,
          checkpointRootHex: cli.clCheckpoint,
          beaconEndpoints: cli.beaconUrls.length > 0 ? cli.beaconUrls : undefined,
          onOptimisticHead: (blockNumber) => {
            noteChainHead?.(blockNumber)
          },
          onClExecutionMismatch: (blockNumber) => {
            onClMismatch?.(blockNumber)
          },
        })
    consensusStop = consensus.stop
    witnessExecutionHeader = consensus.notePeerHeader
    coordinatorReady = startPeerCoordinator({
      spine: node.spine,
      stateManager: node.stateManager,
      network,
      dataDir: cli.dataDir,
      notices: node.notices,
      snapStore: node.snapStore,
      peerBook: node.peerBook,
      fresh: cli.fresh,
      listenPort: cli.listenPort,
      connectEnodeUrls: cli.connectEnodeUrls.length > 0 ? cli.connectEnodeUrls : undefined,
      nat: cli.nat,
      publicNode: cli.publicNode,
      maxInboundOverride: cli.maxInbound,
      extraDnsNetworks: cli.ethyDnsUrls.length > 0 ? cli.ethyDnsUrls : undefined,
      syncMode: cli.syncMode,
      custodyCount: cli.custodyCount,
      snapBootstrap: cli.snapBootstrap,
      snapPolicy: cli.snapPolicy,
      shadowRefreshEnabled: cli.shadowRefreshEnabled,
      custodyMissDelegate: node.custodyMissDelegate,
      dirtyOverlay: node.dirtyOverlay,
      witnessExecutionHeader,
      setConsensusPollInterval: consensus.setPollIntervalMs,
      economy: node.economy,
      hardforkTracker: node.hardforkTracker,
      resolvedNetwork: resolved,
      devMode: cli.dev,
      devBlockTimeSec: cli.devBlockTimeSec,
      onRpcBundle: (note) => rpcHandle?.noteBundle(note),
      onRpcBlockWindowRewind: (keepThrough) => rpcHandle?.noteReorg(BigInt(keepThrough)),
    })
      .then((handle) => {
        if (shuttingDown) {
          handle.stop()
          return
        }
        bindPeerCoordinator(handle)
        noteChainHead = handle.noteChainHead
        onClMismatch = handle.handleClMismatch
        if (
          node.spine.clOptimisticBlockNumber !== undefined &&
          node.spine.clOptimisticBlockNumber > 0n
        ) {
          handle.noteChainHead(node.spine.clOptimisticBlockNumber)
        }
        node.submitRawTransaction = handle.submitRawTransaction
        rpcHandle?.wireTxPool(handle.txPool)
        rpcHandle?.setStateProof({
          registry: handle.subtreeRegistry,
          resolver: handle.custodyResolver,
          fullCustody: cli.fullCustody,
        })
        node.hybridEngine?.setSubmitRawTransaction((hex) =>
          handle
            .submitRawTransaction(hex)
            .then((out) => ('error' in out ? { error: { message: out.error.message } } : out)),
        )
      })
      .catch((e: unknown) => {
        reportP2pStartError(e)
      })
  }

  if (!cli.demo) {
    node.runtimeTelemetry?.start()
  }

  const shutdown = () => {
    shuttingDown = true
    void node.aiRuntime?.stop()
    void rpcHandle?.stop()
    coordinatorStop?.()
    consensusStop?.()
    node.flightRecorder?.stop()
    node.runtimeTelemetry?.stop()
    node.dirtyOverlay?.flushJournal()
  }

  const shutdownAndWait = async (): Promise<void> => {
    shuttingDown = true
    coordinatorStop?.()
    consensusStop?.()
    node.flightRecorder?.stop()
    const stops: Promise<unknown>[] = []
    if (node.aiRuntime !== undefined) {
      stops.push(node.aiRuntime.stop().catch(() => {}))
    }
    if (rpcHandle !== undefined) {
      stops.push(rpcHandle.stop().catch(() => {}))
    }
    if (stops.length > 0) {
      await Promise.race([
        Promise.allSettled(stops),
        new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 2_500)
          timer.unref?.()
        }),
      ])
    }
  }

  if (cli.headless) {
    if (cli.demo) {
      advanceDemo(node.spine, 5000)
    } else {
      await coordinatorReady
    }
    await runHeadlessUntilSignal({
      network,
      node,
      p2pStarted: cli.demo || coordinatorStop !== undefined,
      p2pError,
      onShutdown: shutdown,
    })
    return
  }

  try {
    await runEthySession(node, {
      showOnboarding: aiResolution.showOnboarding,
      sessionNoSave: aiResolution.sessionOnly,
    })
  } finally {
    await shutdownAndWait()
  }
  process.exit(0)
}

main().catch((err: unknown) => {
  process.stderr.write(`${(err as Error).message}\n`)
  process.exit(1)
})
