import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { createThreadedNetwork, pk2id } from '@ethereumjs/devp2p'
import { bytesToUnprefixedHex } from '@ethereumjs/util'
import { secp256k1 } from '@noble/curves/secp256k1.js'

import { HardforkTracker, chainConfigForNetwork } from '../net/chainHardfork.ts'
import { p2pHandshakeStatusFields } from '../net/genesisStatus.ts'
import { ethyCallerModuleUrl } from '../net/workerModuleUrl.ts'
import { readOrCreateNodeKey } from '../persist/nodeKey.ts'

import { resolveNetwork } from './chain.ts'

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

async function writeExportAtomic(target: string, body: string): Promise<void> {
  const dir = path.dirname(target)
  fs.mkdirSync(dir, { recursive: true })
  const tmp = path.join(dir, `.${path.basename(target)}.${process.pid}.tmp`)
  fs.writeFileSync(tmp, body)
  fs.renameSync(tmp, target)
}

export async function runRendezvous(cli: EthyCliArgs): Promise<void> {
  const { network } = resolveNetwork(cli.network)
  const dataDir =
    cli.dataDir ?? path.join(os.homedir(), '.ethy', 'rendezvous', network.toLowerCase())
  const privateKey = readOrCreateNodeKey(dataDir, { persist: true })
  const nodeId = pk2id(secp256k1.getPublicKey(privateKey, false))
  const chain = chainConfigForNetwork(network)
  const hardforkTracker = new HardforkTracker({ chain, trustWallClock: true })
  const hardfork = hardforkTracker.currentHardfork()
  const port = cli.listenPort ?? 30303
  const maxPeers = cli.maxPeers ?? 128
  const maxInbound = cli.maxInbound ?? 96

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
  let stopping = false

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

  const shutdown = () => {
    if (stopping) return
    stopping = true
    clearInterval(forkTimer)
    unsubscribe()
    client.stop()
  }
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)

  client.events.on('telemetry', (snap) => {
    lastPexServed = snap.serving.totalRequestsServed
    void snap
  })

  const statusTimer = setInterval(() => {
    void (async () => {
      try {
        const endpoints = await client.exportVerifiedEndpoints()
        const bits = countUnionBucketBits(endpoints)
        const rssMb = Math.round(process.memoryUsage().rss / (1024 * 1024))
        process.stderr.write(
          `[rendezvous] verified=${endpoints.length} buckets=${bits}/16 pex=${lastPexServed} rss=${rssMb}MiB node=${bytesToUnprefixedHex(nodeId).slice(0, 16)}…\n`,
        )
        if (cli.exportEnrPath !== undefined) {
          await writeExportAtomic(cli.exportEnrPath, `${JSON.stringify(endpoints, null, 2)}\n`)
        }
      } catch (e: unknown) {
        process.stderr.write(`[rendezvous] status: ${(e as Error).message}\n`)
      }
    })()
  }, 60_000)
  statusTimer.unref?.()

  await new Promise<void>((resolve) => {
    client.events.once('stopped', () => {
      clearInterval(statusTimer)
      resolve()
    })
  })
}
