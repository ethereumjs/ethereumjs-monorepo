import { createGenesisBlockHeader } from '@ethereumjs/block'
import { Hardfork, createCommonFromGethGenesis, parseGethGenesis } from '@ethereumjs/common'
import { postMergeGethGenesis } from '@ethereumjs/testdata'
import { KECCAK256_RLP, bytesToUnprefixedHex } from '@ethereumjs/util'
import { assert, describe, it } from 'vitest'

import { createThreadedNetwork, genPrivateKey, parseEnodeUrl } from '../../src/index.ts'

import type { ChainConfig } from '@ethereumjs/common'
import type { WorkerTelemetrySnapshot } from '../../src/worker/protocol.ts'

function waitForkHash(expected: string): {
  attach(
    client: Awaited<ReturnType<typeof createThreadedNetwork>>,
  ): Promise<WorkerTelemetrySnapshot>
} {
  return {
    attach(client) {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('timeout waiting for fork hash')), 5000)
        const onTelemetry = (snap: WorkerTelemetrySnapshot) => {
          if (snap.discovery?.advertisedFork?.hash === expected) {
            clearTimeout(timer)
            client.events.off('telemetry', onTelemetry)
            resolve(snap)
          }
        }
        client.events.on('telemetry', onTelemetry)
      })
    },
  }
}

describe('[Devp2p/Worker]: custom chain init', () => {
  it('resolves hoodi preset via findPresetChainConfig', async () => {
    const client = await createThreadedNetwork({
      inProcess: true,
      privateKey: genPrivateKey(),
      chain: 'hoodi',
      hardfork: Hardfork.Prague,
      maxPeers: 2,
      capabilities: ['eth69'],
      endpoint: { address: '127.0.0.1', udpPort: 0, tcpPort: 0 },
      listenPort: 0,
      shouldFindNeighbours: false,
      telemetryIntervalMs: 50,
    })
    try {
      const snap = await new Promise<WorkerTelemetrySnapshot>((resolve) => {
        client.events.once('telemetry', resolve)
      })
      assert.strictEqual(snap.discovery?.advertisedFork?.hardfork, Hardfork.Prague)
    } finally {
      client.stop()
    }
  })

  it('throws Unsupported worker chain for unknown preset name', async () => {
    try {
      await createThreadedNetwork({
        inProcess: true,
        privateKey: genPrivateKey(),
        chain: 'no-such-net',
        maxPeers: 1,
        capabilities: ['eth69'],
        endpoint: { address: '127.0.0.1', udpPort: 0, tcpPort: 0 },
        listenPort: 0,
        shouldFindNeighbours: false,
      })
      assert.fail('expected Unsupported worker chain')
    } catch (e: unknown) {
      assert.match((e as Error).message, /Unsupported worker chain: no-such-net/)
    }
  })

  it('accepts parseGethGenesis ChainConfig with forkHash and bootstrapNodes', async () => {
    const genesisTs = 1_700_000_000
    const customData = JSON.parse(
      JSON.stringify(postMergeGethGenesis),
    ) as typeof postMergeGethGenesis
    customData.timestamp = `0x${genesisTs.toString(16)}`
    customData.config.pragueTime = genesisTs - 100
    customData.config.amsterdamTime = genesisTs
    const params = parseGethGenesis(customData, 'amsterdam-worker') as ChainConfig
    const common = createCommonFromGethGenesis(customData, { chain: 'amsterdam-worker' })
    const genesisHeader = createGenesisBlockHeader(common, KECCAK256_RLP)
    common.setForkHashes(genesisHeader.hash())
    for (const hf of params.hardforks) {
      const row = common.hardforks().find((r) => r.name === hf.name)
      if (row?.forkHash !== undefined && row.forkHash !== null && row.forkHash.length > 0) {
        hf.forkHash = row.forkHash
      }
    }
    params.defaultHardfork = Hardfork.Amsterdam
    const enode = parseEnodeUrl(
      'enode://a979fbfdcc24940a1c89aeff579243c3a0e444e3dca35c7e3657766a8c4d94f1d38e99c900d338d8968bf73ae4ed05552a193107a39d3f2c2203744eae3a9a57@127.0.0.1:30303',
    )
    params.bootstrapNodes = [
      {
        ip: enode.address,
        port: enode.tcpPort,
        id: bytesToUnprefixedHex(enode.id),
        location: '',
        comment: '',
      },
    ]
    const expectedForkHash = common.forkHash(Hardfork.Amsterdam)
    const waiter = waitForkHash(expectedForkHash)
    const client = await createThreadedNetwork({
      inProcess: true,
      privateKey: genPrivateKey(),
      chain: params,
      hardfork: Hardfork.Amsterdam,
      maxPeers: 2,
      capabilities: ['eth69'],
      endpoint: { address: '127.0.0.1', udpPort: 0, tcpPort: 0 },
      listenPort: 0,
      bootnodes: [{ address: enode.address, tcpPort: enode.tcpPort, id: enode.id }],
      shouldFindNeighbours: false,
      telemetryIntervalMs: 50,
    })
    try {
      const snap = await waiter.attach(client)
      assert.strictEqual(snap.discovery?.advertisedFork?.hardfork, Hardfork.Amsterdam)
      assert.strictEqual(snap.discovery?.advertisedFork?.hash, expectedForkHash)
      assert.isAbove(params.bootstrapNodes?.length ?? 0, 0)
    } finally {
      client.stop()
    }
  })

  it('exposes boundPorts() for listenPort 0 and rejects promptly on EADDRINUSE', async () => {
    const first = await createThreadedNetwork({
      inProcess: true,
      privateKey: genPrivateKey(),
      chain: 'hoodi',
      hardfork: Hardfork.Prague,
      maxPeers: 1,
      capabilities: ['eth69'],
      endpoint: { address: '127.0.0.1', udpPort: 0, tcpPort: 0 },
      listenPort: 0,
      nat: { mode: 'none' },
      shouldFindNeighbours: false,
    })
    try {
      const ports = first.boundPorts()
      assert.isNotNull(ports)
      assert.isAbove(ports!.tcpPort, 0)
      assert.isAbove(ports!.udpPort, 0)

      let err: Error | undefined
      try {
        await createThreadedNetwork({
          inProcess: true,
          privateKey: genPrivateKey(),
          chain: 'hoodi',
          hardfork: Hardfork.Prague,
          maxPeers: 1,
          capabilities: ['eth69'],
          endpoint: { address: '127.0.0.1', udpPort: 0, tcpPort: ports!.tcpPort },
          listenPort: ports!.tcpPort,
          nat: { mode: 'none' },
          shouldFindNeighbours: false,
        })
      } catch (e: unknown) {
        err = e as Error
      }
      assert.isDefined(err)
      assert.match(err!.message, /EADDRINUSE/)
    } finally {
      first.stop()
    }
  })
})
