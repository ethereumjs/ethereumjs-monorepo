import { createBlockHeader } from '@ethereumjs/block'
import { Common, Sepolia } from '@ethereumjs/common'
import { EthyMessageCodes, createThreadedNetwork, genPrivateKey, pk2id } from '@ethereumjs/devp2p'
import { RLP } from '@ethereumjs/rlp'
import { intToUnpaddedBytes } from '@ethereumjs/util'
import { secp256k1 } from '@noble/curves/secp256k1.js'
import { assert, describe, it } from 'vitest'

import { p2pHandshakeStatusFields } from '../src/net/genesisStatus.ts'
const BASE = 35_200

function nodeId(key: Uint8Array): Uint8Array {
  return pk2id(secp256k1.getPublicKey(key, false))
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

describe('[Ethy/Net]: NAT topology loopback', () => {
  it('rendezvous advertises reachable public custodian and omits refuseInboundTcp peer', async () => {
    const common = new Common({ chain: Sepolia, hardfork: 'paris' })
    const status = p2pHandshakeStatusFields('sepolia')
    const keyR = genPrivateKey()
    const keyP = genPrivateKey()
    const keyN = genPrivateKey()
    const portR = BASE
    const portP = BASE + 10
    const portN = BASE + 20

    const R = await createThreadedNetwork({
      inProcess: true,
      privateKey: keyR,
      chain: 'sepolia',
      maxPeers: 32,
      maxInboundPeers: 24,
      capabilities: ['eth71', 'ethy0'],
      listenPort: portR,
      endpoint: { address: '127.0.0.1', udpPort: portR, tcpPort: portR },
      status,
      goodCitizen: false,
      shouldFindNeighbours: false,
      ethyKnownPeerCap: 1_000,
      ethyRendezvousMode: true,
      ethyServeChunks: false,
      maxGuestEthyPeers: 0,
      minEthyPeers: 0,
    })

    const P = await createThreadedNetwork({
      inProcess: true,
      privateKey: keyP,
      chain: 'sepolia',
      maxPeers: 8,
      capabilities: ['eth71', 'ethy0'],
      listenPort: portP,
      endpoint: { address: '127.0.0.1', udpPort: portP, tcpPort: portP },
      status,
      goodCitizen: false,
      shouldFindNeighbours: false,
    })
    P.setEthyStatus({ bucketsBitmask: '0x000f', basePivotBlock: '1000' })

    const N = await createThreadedNetwork({
      inProcess: true,
      privateKey: keyN,
      chain: 'sepolia',
      maxPeers: 8,
      capabilities: ['eth71', 'ethy0'],
      listenPort: portN,
      endpoint: { address: '127.0.0.1', udpPort: portN, tcpPort: portN },
      status,
      goodCitizen: false,
      shouldFindNeighbours: false,
      refuseInboundTcp: true,
    })
    N.setEthyStatus({ bucketsBitmask: '0x00f0', basePivotBlock: '1000' })

    try {
      P.connectPeer({ id: nodeId(keyR), address: '127.0.0.1', udpPort: portR, tcpPort: portR })
      N.connectPeer({ id: nodeId(keyR), address: '127.0.0.1', udpPort: portR, tcpPort: portR })

      await sleep(3_500)

      const exported = await R.exportVerifiedEndpoints()
      const hasP = exported.some((e) => e.tcpPort === portP && e.address === '127.0.0.1')
      const hasN = exported.some((e) => e.tcpPort === portN)
      assert.isTrue(hasP, 'public custodian P should be verified on rendezvous')
      assert.isFalse(hasN, 'NAT node N must not appear in verified export after failed dial-back')
    } finally {
      P.stop()
      N.stop()
      R.stop()
    }
  }, 5_000)

  it('public custodian fetches witness over NAT outbound tunnel', async () => {
    const common = new Common({ chain: Sepolia, hardfork: 'paris' })
    const header = createBlockHeader(
      {
        number: 2_000_000n,
        parentHash: new Uint8Array(32),
        stateRoot: Uint8Array.from({ length: 32 }, (_, i) => i + 1),
        gasLimit: 30_000_000n,
        timestamp: 1_700_000_000n,
        difficulty: 0n,
      },
      { common, skipConsensusFormatValidation: true },
    )
    const status = p2pHandshakeStatusFields('sepolia')
    const keyN = genPrivateKey()
    const keyP = genPrivateKey()
    const portN = BASE + 30
    const portP = BASE + 40
    const accountHash = Uint8Array.from({ length: 32 }, (_, i) => (i + 3) % 256)
    const anchorRoot = header.stateRoot

    let served = 0
    const N = await createThreadedNetwork({
      inProcess: true,
      privateKey: keyN,
      chain: 'sepolia',
      maxPeers: 4,
      capabilities: ['eth71', 'ethy0'],
      listenPort: portN,
      endpoint: { address: '127.0.0.1', udpPort: portN, tcpPort: portN },
      status,
      goodCitizen: true,
      shouldFindNeighbours: false,
      refuseInboundTcp: true,
    })
    N.setEthyStatus({ bucketsBitmask: '0x00f0', basePivotBlock: '2000000' })
    N.putEthyWitness({
      accountHash,
      anchorBlock: 2_000_000n,
      anchorStateRoot: anchorRoot,
      accountRlpOrEmpty: new Uint8Array(0),
      slots: [],
      proofNodes: [new Uint8Array([0x80])],
    })
    N.events.on('telemetry', (snap) => {
      if ((snap.serving.ethyWitnessesServed ?? 0) > served) {
        served = snap.serving.ethyWitnessesServed ?? 0
      }
    })

    const P = await createThreadedNetwork({
      inProcess: true,
      privateKey: keyP,
      chain: 'sepolia',
      maxPeers: 4,
      capabilities: ['eth71', 'ethy0'],
      listenPort: portP,
      endpoint: { address: '127.0.0.1', udpPort: portP, tcpPort: portP },
      status,
      goodCitizen: false,
      shouldFindNeighbours: false,
    })
    P.setEthyStatus({ bucketsBitmask: '0x000f', basePivotBlock: '2000000' })

    try {
      N.connectPeer({
        id: nodeId(keyP),
        address: '127.0.0.1',
        udpPort: portP,
        tcpPort: portP,
      })
      await sleep(1_500)
      const reqId = intToUnpaddedBytes(1)
      const payload = RLP.encode([
        reqId,
        intToUnpaddedBytes(2_000_000),
        anchorRoot,
        [[accountHash, []]],
      ] as never)
      P.sendEthyMessage(nodeId(keyN), EthyMessageCodes.GET_STATE_WITNESS, payload)
      await sleep(1_000)
      assert.ok(served > 0, 'NAT-side witness serve counter should increment')
    } finally {
      P.stop()
      N.stop()
    }
  }, 5_000)
})
