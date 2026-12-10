import { type ChainConfig, Common, Hardfork, Mainnet, Sepolia } from '@ethereumjs/common'
import { equalsBytes, utf8ToBytes } from '@ethereumjs/util'
import { secp256k1 } from '@noble/curves/secp256k1.js'
import { keccak_256 } from '@noble/hashes/sha3.js'
import { assert, describe, it } from 'vitest'

import {
  DPT,
  ETH,
  RLPx,
  createThreadedNetwork,
  discv4ENRList,
  extractDevp2pCrypto,
  genPrivateKey,
  pk2id,
  verifyDiscv4EnrRecord,
} from '../src/index.ts'

import type { Peer } from '../src/rlpx/peer.ts'
import type { WorkerTelemetrySnapshot } from '../src/worker/protocol.ts'

describe('[Devp2p/Common]: extractDevp2pCrypto, isolated Common, dynamic fork rollover & custom ChainConfig', () => {
  it('extractDevp2pCrypto provides pure-JS defaults and honors customCrypto overrides', () => {
    const privKey = genPrivateKey()
    const pubUncompressed = secp256k1.getPublicKey(privKey, false)
    const pubCompressed = secp256k1.getPublicKey(privKey, true)

    const defaults = extractDevp2pCrypto()
    const msgHash = defaults.keccak256(utf8ToBytes('devp2p-crypto'))
    assert.strictEqual(msgHash.length, 32)
    const sig = defaults.ecsign(msgHash, privKey)
    assert.strictEqual(sig.length, 65)
    assert.isTrue(
      equalsBytes(defaults.ecdsaRecover(sig.subarray(0, 64), sig[64]!, msgHash), pubUncompressed),
    )
    assert.isTrue(
      equalsBytes(
        defaults.ecdsaRecover(sig.subarray(0, 64), sig[64]!, msgHash, true),
        pubCompressed,
      ),
    )

    let customKeccakCalls = 0
    const customCommon = new Common({
      chain: Mainnet,
      hardfork: Hardfork.Osaka,
      customCrypto: {
        keccak256: (msg: Uint8Array) => {
          customKeccakCalls++
          return keccak_256(msg)
        },
      },
    })
    const custom = extractDevp2pCrypto(customCommon)
    custom.keccak256(utf8ToBytes('probe'))
    assert.strictEqual(customKeccakCalls, 1)

    // discv4ENRList + verifyDiscv4EnrRecord also thread common.customCrypto.keccak256
    const rec = discv4ENRList(
      privKey,
      { address: '127.0.0.1', udpPort: 30303, tcpPort: 30303 },
      { common: customCommon },
    )
    assert.strictEqual(customKeccakCalls, 2)
    assert.isTrue(verifyDiscv4EnrRecord(rec, pk2id(pubUncompressed), customCommon))
    assert.strictEqual(customKeccakCalls, 3)
  })

  it('DPT stays chain-agnostic when common is omitted', () => {
    const dpt = new DPT(genPrivateKey(), {
      shouldFindNeighbours: false,
      refreshInterval: 60_000,
    })
    try {
      assert.isUndefined(dpt.getForkContext())
      assert.isUndefined(dpt.updateForkContext({ hardfork: Hardfork.Cancun }))
    } finally {
      dpt.destroy()
    }
  })

  it('RLPx and DPT clone Common on entry and advance together via updateForkContext', () => {
    const callerCommon = new Common({ chain: Sepolia, hardfork: Hardfork.Cancun })
    const initialForkHash = callerCommon.forkHash()

    const dpt = new DPT(genPrivateKey(), {
      common: callerCommon,
      shouldFindNeighbours: false,
      refreshInterval: 60_000,
    })
    const rlpx = new RLPx(genPrivateKey(), {
      dpt,
      common: callerCommon,
      capabilities: [ETH.eth68],
    })
    try {
      // Mutating callerCommon externally must NOT leak into RLPx or DPT
      callerCommon.setHardfork(Hardfork.Byzantium)
      assert.strictEqual(rlpx.getForkContext().hardfork, Hardfork.Cancun)
      assert.strictEqual(rlpx.getForkContext().forkHash, initialForkHash)
      assert.strictEqual(dpt.getForkContext()?.hardfork, Hardfork.Cancun)
      assert.strictEqual(dpt.getForkContext()?.forkHash, initialForkHash)

      // Advancing via updateForkContext updates both RLPx and DPT without touching callerCommon
      const updated = rlpx.updateForkContext({ hardfork: Hardfork.Prague })
      const expectedPrague = new Common({ chain: Sepolia, hardfork: Hardfork.Prague })
      assert.strictEqual(updated.hardfork, Hardfork.Prague)
      assert.strictEqual(updated.forkHash, expectedPrague.forkHash())
      assert.strictEqual(dpt.getForkContext()?.hardfork, Hardfork.Prague)
      assert.strictEqual(dpt.getForkContext()?.forkHash, expectedPrague.forkHash())
      assert.strictEqual(callerCommon.hardfork(), Hardfork.Byzantium)

      // ETH.refreshForkId recomputes forkHash from its peer's Common
      const peerCommon = new Common({ chain: Sepolia, hardfork: Hardfork.Cancun })
      const fakePeer = {
        common: peerCommon,
        _socket: { remoteAddress: '127.0.0.1' },
        getHelloMessage: () => null,
      } as unknown as Peer
      const eth = new ETH(69, fakePeer, () => {})
      assert.strictEqual((eth as unknown as { _forkHash: string })._forkHash, initialForkHash)
      peerCommon.setHardfork(Hardfork.Prague)
      eth.refreshForkId()
      assert.strictEqual(
        (eth as unknown as { _forkHash: string })._forkHash,
        expectedPrague.forkHash(),
      )
    } finally {
      rlpx.destroy()
      dpt.destroy()
    }
  })

  it('createThreadedNetwork accepts a custom ChainConfig (L2/devnet) and rolls forks live', async () => {
    const customChain: ChainConfig = {
      ...Sepolia,
      name: 'custom-l2-devnet',
      chainId: 42069,
      defaultHardfork: Hardfork.Shanghai,
      bootstrapNodes: [],
      dnsNetworks: [],
      hardforks: [
        { name: Hardfork.Chainstart, block: 0, forkHash: '0x11111111' },
        { name: Hardfork.Shanghai, block: 0, forkHash: '0x22222222' },
        { name: Hardfork.Cancun, block: null, timestamp: 1_800_000_000, forkHash: '0x33333333' },
      ],
    }

    const client = await createThreadedNetwork({
      inProcess: true,
      privateKey: genPrivateKey(),
      chain: customChain,
      hardfork: Hardfork.Shanghai,
      maxPeers: 2,
      capabilities: ['eth69'],
      endpoint: { address: '127.0.0.1', udpPort: 0, tcpPort: 0 },
      listenPort: 0,
      shouldFindNeighbours: false,
      telemetryIntervalMs: 50,
    })

    const waitFork = (expectedHardfork: string): Promise<WorkerTelemetrySnapshot> =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error(`timeout waiting for fork ${expectedHardfork}`)),
          5000,
        )
        const onTelemetry = (snap: WorkerTelemetrySnapshot) => {
          if (snap.discovery?.advertisedFork?.hardfork === expectedHardfork) {
            clearTimeout(timer)
            client.events.off('telemetry', onTelemetry)
            resolve(snap)
          }
        }
        client.events.on('telemetry', onTelemetry)
      })

    try {
      const initialSnap = await waitFork(Hardfork.Shanghai)
      assert.strictEqual(initialSnap.discovery?.advertisedFork?.hash, '0x22222222')
      assert.strictEqual(initialSnap.discovery?.advertisedFork?.next, '1800000000')

      const nextSnapPromise = waitFork(Hardfork.Cancun)
      client.updateForkContext({ timestamp: 1_800_000_012n })
      const rolledSnap = await nextSnapPromise
      assert.strictEqual(rolledSnap.discovery?.advertisedFork?.hardfork, Hardfork.Cancun)
      assert.strictEqual(rolledSnap.discovery?.advertisedFork?.hash, '0x33333333')
      assert.strictEqual(rolledSnap.discovery?.advertisedFork?.next, '0')
    } finally {
      client.stop()
    }
  })
})
