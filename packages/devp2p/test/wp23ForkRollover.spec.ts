import { Common, Hardfork, Sepolia } from '@ethereumjs/common'
import { assert, describe, it } from 'vitest'

import {
  DPT,
  createThreadedNetwork,
  genPrivateKey,
  resolveThreadedNetworkModuleUrl,
} from '../src/index.ts'
import type { Capabilities } from '../src/types.ts'
import type { WorkerTelemetrySnapshot } from '../src/worker/protocol.ts'

type HelloCap = { name: string; version: number }

/** Mirrors RLPx `Peer` HELLO capability negotiation (`peer.ts`). */
function negotiateHighestSharedCapability(
  helloCaps: HelloCap[],
  localCaps: Capabilities[],
): Capabilities[] {
  const shared: Record<string, Capabilities> = {}
  for (const item of helloCaps) {
    for (const c of localCaps) {
      if (c.name !== item.name || c.version !== item.version) continue
      if (shared[c.name] !== undefined && shared[c.name].version > c.version) continue
      shared[c.name] = c
    }
  }
  return Object.keys(shared)
    .map((key) => shared[key]!)
    .sort((a, b) => (a.name < b.name ? -1 : 1))
}

describe('[Devp2p/WP-23]: fork rollover & ethy capability negotiation', () => {
  it('DPT.updateForkContext() crosses Sepolia osaka → bpo1 timestamp', () => {
    const common = new Common({ chain: Sepolia, hardfork: Hardfork.Osaka })
    const dpt = new DPT(genPrivateKey(), {
      common,
      shouldFindNeighbours: false,
      refreshInterval: 60_000,
      endpoint: { address: '127.0.0.1', udpPort: 30444, tcpPort: 30444 },
    })
    try {
      common.setHardforkBy({ timestamp: 1_761_017_183n })
      const osaka = dpt.updateForkContext({ timestamp: 1_761_017_183n })!
      assert.strictEqual(osaka.forkHash, '0xe2ae4999')

      const bpo1 = dpt.updateForkContext({ timestamp: 1_761_017_184n })!
      assert.strictEqual(bpo1.forkHash, '0x56078a1e')

      const again = dpt.updateForkContext({ timestamp: 1_761_017_184n })!
      assert.strictEqual(again.forkHash, '0x56078a1e')
    } finally {
      dpt.destroy()
    }
  })

  it('negotiateHighestSharedCapability() picks ethy/0 or ethy/1 per HELLO tuple', () => {
    const ethy0 = { name: 'ethy', version: 0, length: 15, constructor: class {} }
    const ethy1 = { name: 'ethy', version: 1, length: 15, constructor: class {} }

    const onlyV0 = negotiateHighestSharedCapability(
      [{ name: 'ethy', version: 0 }],
      [ethy0 as Capabilities, ethy1 as Capabilities],
    )
    assert.strictEqual(onlyV0.length, 1)
    assert.strictEqual(onlyV0[0]!.version, 0)

    const both = negotiateHighestSharedCapability(
      [
        { name: 'ethy', version: 0 },
        { name: 'ethy', version: 1 },
      ],
      [ethy0 as Capabilities, ethy1 as Capabilities],
    )
    assert.strictEqual(both[0]!.version, 1)
  })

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
