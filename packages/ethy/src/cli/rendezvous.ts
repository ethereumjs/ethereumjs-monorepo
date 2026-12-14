import * as os from 'node:os'
import * as path from 'node:path'
import { createThreadedNetwork, pk2id } from '@ethereumjs/devp2p'
import { EthereumJSErrorWithoutCode, bytesToUnprefixedHex } from '@ethereumjs/util'
import { secp256k1 } from '@noble/curves/secp256k1.js'

import { HardforkTracker, chainConfigForNetwork } from '../net/chainHardfork.ts'
import { p2pHandshakeStatusFields } from '../net/genesisStatus.ts'
import { ethyCallerModuleUrl } from '../net/workerModuleUrl.ts'
import { writeFileAtomicDurable } from '../persist/atomicFile.ts'
import {
  type DataDirLockHandle,
  DataDirLockedError,
  acquireDataDirLock,
} from '../persist/dataDirLock.ts'
import { startDiskWatchdog } from '../persist/diskWatchdog.ts'
import { resolveEthyDataDir } from '../persist/ethyDataRoot.ts'
import { readOrCreateNodeKey } from '../persist/nodeKey.ts'
import { type OpsServerHandle, createOpsServer } from '../rpc/opsServer.ts'
import { isLoopbackBindHost } from '../rpc/security.ts'
import { createSpine } from '../spine/createSpine.ts'

import { resolveNetwork } from './chain.ts'
import { createGracefulShutdown, installShutdownSignals } from './shutdown.ts'

import type { Devp2pWorkerClient } from '@ethereumjs/devp2p'
import type { EthyCliArgs } from './args.ts'

function countUnionBucketBits(endpoints: Array<{ bucketsBitmask: number }>): number {
  let mask = 0
  for (const e of endpoints) mask |= e.bucketsBitmask
  let n = 0
  for (let b = 0; b < 16; b++) {
    if ((mask & (1 << b)) !== 0) n++
  }
  return n
}

export async function runRendezvous(cli: EthyCliArgs): Promise<void> {
  const { network, chainId } = resolveNetwork(cli.network)
  const dataDir =
    cli.dataDir ?? path.join(os.homedir(), '.ethy', 'rendezvous', network.toLowerCase())
  const effectiveDataDir = resolveEthyDataDir(dataDir)
  const startedAtMs = Date.now()
  let dataDirLock: DataDirLockHandle | undefined
  try {
    dataDirLock = acquireDataDirLock(effectiveDataDir, { network, mode: 'rendezvous' })
    process.once('exit', () => dataDirLock?.release())
  } catch (e: unknown) {
    if (e instanceof DataDirLockedError) {
      process.stderr.write(`${e.message}\n`)
      process.exit(1)
    }
    throw e
  }

  const spine = createSpine(network, chainId)
  spine.phase = 'HEAD_FOLLOWING'
  const diskWatchdogStop = startDiskWatchdog({
    dataDir: effectiveDataDir,
    network,
    minDiskGb: cli.minDiskGb,
    spine,
  }).stop

  const privateKey = readOrCreateNodeKey(dataDir, { persist: true })
  const nodeId = pk2id(secp256k1.getPublicKey(privateKey, false))
  const chain = chainConfigForNetwork(network)
  const hardforkTracker = new HardforkTracker({ chain, trustWallClock: true })
  const hardfork = hardforkTracker.currentHardfork()
  const port = cli.listenPort ?? 30303
  const maxPeers = cli.maxPeers ?? 128
  const maxInbound = cli.maxInbound ?? 96

  let opsHandle: OpsServerHandle | undefined
  if (cli.healthPort !== undefined) {
    if (!isLoopbackBindHost(cli.rpcHost) && !cli.rpcAllowRemote) {
      throw EthereumJSErrorWithoutCode(
        'non-loopback --rpc-host requires --rpc-allow-remote for --health-port',
      )
    }
    opsHandle = await createOpsServer({
      host: cli.rpcHost,
      port: cli.healthPort,
      portExplicit: cli.healthPortExplicit,
      rpcHosts: cli.rpcHosts,
      rpcCorsDomain: cli.rpcCorsDomain,
      opsHttp: {
        spine,
        mode: 'rendezvous',
        startedAtMs,
        demo: false,
        metrics: cli.metrics,
      },
    })
  }

  let client: Devp2pWorkerClient
  try {
    client = await createThreadedNetwork(
      {
        privateKey,
        chain: network.toLowerCase() as 'sepolia' | 'mainnet' | 'hoodi' | 'holesky',
        hardfork,
        maxPeers,
        maxInboundPeers: maxInbound,
        capabilities: ['eth69', 'eth70', 'eth71', 'eth72', 'ethy0'],
        listenPort: port,
        endpoint: { address: '0.0.0.0', udpPort: port, tcpPort: port },
        status: p2pHandshakeStatusFields(network),
        goodCitizen: false,
        shouldFindNeighbours: false,
        chainDirectoryDiscovery: true,
        throttleDiscovery: true,
        minEthyPeers: 0,
        maxPeersPerSubnet: 2,
        nat: cli.nat,
        ethyKnownPeerCap: 1_000,
        ethyRendezvousMode: true,
        ethyServeChunks: false,
        maxGuestEthyPeers: 0,
        extraDnsNetworks: cli.ethyDnsUrls.length > 0 ? cli.ethyDnsUrls : undefined,
      },
      ethyCallerModuleUrl(),
    )
  } catch (e: unknown) {
    process.stderr.write(`rendezvous start failed: ${(e as Error).message}\n`)
    process.exit(1)
  }

  let lastPexServed = 0
  const statusTimerRef: { current?: ReturnType<typeof setInterval> } = {}

  const unsubscribe = hardforkTracker.onChange((_prev, next) => {
    void client.updateForkContext({
      hardfork: next.hardfork,
      ...(next.triggeredAt !== undefined ? { timestamp: next.triggeredAt } : {}),
    })
  })
  const forkTimer = setInterval(() => {
    hardforkTracker.evaluate({ nowSec: BigInt(Math.floor(Date.now() / 1000)) })
  }, 12_000)
  forkTimer.unref?.()

  const runShutdown = createGracefulShutdown(() => ({
    stopHealth: () => opsHandle?.stop() ?? Promise.resolve(),
    stopCoordinator: () => client.stop(),
    stopConsensus: () => {
      clearInterval(forkTimer)
      unsubscribe()
      if (statusTimerRef.current !== undefined) clearInterval(statusTimerRef.current)
    },
    stopDiskWatchdog: diskWatchdogStop,
    releaseLock: () => dataDirLock?.release(),
  }))
  const uninstallSignals = installShutdownSignals(
    () => runShutdown(),
    () => dataDirLock?.release(),
  )

  client.events.on('telemetry', (snap) => {
    lastPexServed = snap.serving.totalRequestsServed
    void snap
  })

  statusTimerRef.current = setInterval(() => {
    void (async () => {
      try {
        const endpoints = await client.exportVerifiedEndpoints()
        const bits = countUnionBucketBits(endpoints)
        const rssMb = Math.round(process.memoryUsage().rss / (1024 * 1024))
        process.stderr.write(
          `[rendezvous] verified=${endpoints.length} buckets=${bits}/16 pex=${lastPexServed} rss=${rssMb}MiB node=${bytesToUnprefixedHex(nodeId).slice(0, 16)}…\n`,
        )
        if (cli.exportEnrPath !== undefined) {
          writeFileAtomicDurable(cli.exportEnrPath, `${JSON.stringify(endpoints, null, 2)}\n`)
        }
      } catch (e: unknown) {
        process.stderr.write(`[rendezvous] status: ${(e as Error).message}\n`)
      }
    })()
  }, 60_000)
  statusTimerRef.current.unref?.()

  await new Promise<void>((resolve) => {
    client.events.once('stopped', () => resolve())
  })
  uninstallSignals()
  await runShutdown()
}
