import { Common, Hardfork, Sepolia } from '@ethereumjs/common'
import { secp256k1 } from '@noble/curves/secp256k1.js'
import { EventEmitter } from 'eventemitter3'
import { assert, describe, it } from 'vitest'

import {
  DPT,
  ETHY,
  RLPx,
  createThreadedNetwork,
  genPrivateKey,
  pk2id,
  resolveThreadedNetworkModuleUrl,
} from '../src/index.ts'

import type { Peer } from '../src/rlpx/peer.ts'
import type { Capabilities } from '../src/types.ts'
import type { WorkerTelemetrySnapshot } from '../src/worker/protocol.ts'

class MockEthy1 {
  readonly version: number
  readonly events = new EventEmitter()
  constructor(version: number, _peer: Peer, _send: (code: number, data: Uint8Array) => void) {
    this.version = version
  }
  _handleMessage(_code: number, _data: Uint8Array): void {}
}

const mockEthy1Cap: Capabilities = {
  name: 'ethy',
  version: 1,
  length: 15,
  constructor: MockEthy1 as unknown as Capabilities['constructor'],
}

async function negotiateLoopbackCapabilities(
  capsA: Capabilities[],
  capsB: Capabilities[],
): Promise<{ peerA: Peer; peerB: Peer; cleanup: () => void }> {
  const keyA = genPrivateKey()
  const keyB = genPrivateKey()
  const common = new Common({ chain: Sepolia, hardfork: Hardfork.Amsterdam })
  const rlpxA = new RLPx(keyA, {
    common,
    capabilities: capsA,
    maxPeers: 4,
    listenPort: 0,
  })
  const rlpxB = new RLPx(keyB, {
    common,
    capabilities: capsB,
    maxPeers: 4,
    listenPort: 0,
  })

  await new Promise<void>((resolve, reject) => {
    rlpxB.events.once('listening', () => resolve())
    rlpxB.events.once('error', reject)
    rlpxB.listen(0, '127.0.0.1')
  })
  const addrB = (
    rlpxB as unknown as { _server: { address: () => { port: number } } }
  )._server.address()

  let peerA: Peer | undefined
  let peerB: Peer | undefined
  const bothAdded = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('loopback RLPx handshake timeout')), 8000)
    const check = () => {
      if (peerA !== undefined && peerB !== undefined) {
        clearTimeout(timer)
        resolve()
      }
    }
    rlpxA.events.on('peer:added', (p) => {
      peerA = p
      check()
    })
    rlpxB.events.on('peer:added', (p) => {
      peerB = p
      check()
    })
  })

  const idB = pk2id(secp256k1.getPublicKey(keyB, false))
  await rlpxA.connect({ id: idB, address: '127.0.0.1', tcpPort: addrB.port, udpPort: addrB.port })
  await bothAdded

  return {
    peerA: peerA!,
    peerB: peerB!,
    cleanup: () => {
      rlpxA.destroy()
      rlpxB.destroy()
    },
  }
}

describe('[Devp2p/WP-23]: fork rollover & ethy capability negotiation', () => {
  it('DPT.updateForkContext() crosses Sepolia osaka → bpo1 timestamp and advances ENR seq', () => {
    const common = new Common({ chain: Sepolia, hardfork: Hardfork.Osaka })
    const dpt = new DPT(genPrivateKey(), {
      common,
      shouldFindNeighbours: false,
      refreshInterval: 60_000,
      endpoint: { address: '127.0.0.1', udpPort: 30444, tcpPort: 30444 },
    })
    try {
      const server = (dpt as unknown as { _server: { _enrSeq: bigint } })._server
      common.setHardforkBy({ timestamp: 1_761_017_183n })
      const osaka = dpt.updateForkContext({ timestamp: 1_761_017_183n })!
      assert.strictEqual(osaka.forkHash, '0xe2ae4999')
      const seqAfterOsaka = server._enrSeq

      const bpo1 = dpt.updateForkContext({ timestamp: 1_761_017_184n })!
      assert.strictEqual(bpo1.forkHash, '0x56078a1e')
      const seqAfterBpo1 = server._enrSeq
      assert.isTrue(
        seqAfterBpo1 > seqAfterOsaka,
        'ENR seq must advance monotonically on fork change',
      )

      const again = dpt.updateForkContext({ timestamp: 1_761_017_184n })!
      assert.strictEqual(again.forkHash, '0x56078a1e')
    } finally {
      dpt.destroy()
    }
  })

  it('real RLPx Peer negotiates ethy/0 against v0-only peer and ethy/1 when both support v1', async () => {
    const mixed = await negotiateLoopbackCapabilities([ETHY.ethy0], [ETHY.ethy0, mockEthy1Cap])
    try {
      const protosA = mixed.peerA.getProtocols()
      const protosB = mixed.peerB.getProtocols()
      assert.strictEqual(protosA.length, 1)
      assert.strictEqual(protosB.length, 1)
      assert.strictEqual((protosA[0] as unknown as { _version: number })._version, 0)
      assert.strictEqual((protosB[0] as unknown as { _version: number })._version, 0)
    } finally {
      mixed.cleanup()
    }

    const upgraded = await negotiateLoopbackCapabilities(
      [ETHY.ethy0, mockEthy1Cap],
      [ETHY.ethy0, mockEthy1Cap],
    )
    try {
      const protosA = upgraded.peerA.getProtocols()
      const protosB = upgraded.peerB.getProtocols()
      assert.strictEqual(protosA.length, 1)
      assert.strictEqual(protosB.length, 1)
      assert.strictEqual((protosA[0] as unknown as MockEthy1).version, 1)
      assert.strictEqual((protosB[0] as unknown as MockEthy1).version, 1)
    } finally {
      upgraded.cleanup()
    }
  }, 15_000)

  it('createThreadedNetwork rolls Sepolia forkHash after updateForkContext timestamp', async () => {
    const workerModuleUrl = resolveThreadedNetworkModuleUrl(import.meta.url)
    const client = await createThreadedNetwork(
      {
        inProcess: true,
        privateKey: genPrivateKey(),
        chain: 'sepolia',
        maxPeers: 2,
        capabilities: ['eth71'],
        endpoint: { address: '127.0.0.1', udpPort: 0, tcpPort: 0 },
        listenPort: 0,
        shouldFindNeighbours: false,
        telemetryIntervalMs: 50,
      },
      workerModuleUrl,
    )

    const waitForkHash = (hash: string, timeoutMs = 8000): Promise<WorkerTelemetrySnapshot> =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`timeout waiting for ${hash}`)), timeoutMs)
        const onTelemetry = (snap: WorkerTelemetrySnapshot) => {
          if (snap.discovery?.advertisedFork?.hash === hash) {
            clearTimeout(timer)
            client.events.off('telemetry', onTelemetry)
            resolve(snap)
          }
        }
        client.events.on('telemetry', onTelemetry)
      })

    try {
      const rolled = waitForkHash('0x56078a1e')
      client.updateForkContext({ hardfork: Hardfork.Bpo1 })
      const snap = await rolled
      assert.strictEqual(snap.discovery?.advertisedFork?.hash, '0x56078a1e')
    } finally {
      client.stop()
    }
  }, 10_000)
})
