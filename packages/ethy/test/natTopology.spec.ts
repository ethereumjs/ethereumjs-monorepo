import { createBlockHeader } from '@ethereumjs/block'
import { Common, Sepolia } from '@ethereumjs/common'
import { EthyMessageCodes, createThreadedNetwork, genPrivateKey, pk2id } from '@ethereumjs/devp2p'
import { RLP } from '@ethereumjs/rlp'
import { bytesToUnprefixedHex, intToUnpaddedBytes } from '@ethereumjs/util'
import { secp256k1 } from '@noble/curves/secp256k1.js'
import { assert, describe, it } from 'vitest'

import { p2pHandshakeStatusFields } from '../src/net/genesisStatus.ts'

const BASE = 35_240

function nodeId(key: Uint8Array): Uint8Array {
  return pk2id(secp256k1.getPublicKey(key, false))
}

async function waitUntil(
  cond: () => boolean | Promise<boolean>,
  timeoutMs = 4_000,
  stepMs = 50,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await cond()) return true
    await new Promise((resolve) => setTimeout(resolve, stepMs))
  }
  return cond()
}

describe('[Ethy/Net]: NAT topology loopback', () => {
  it('rendezvous filters refuseInboundTcp NAT peer even when NAT connects first, advertises public custodian via ETHY_PEERS, and serves witness back over NAT outbound tunnel', async () => {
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
    const keyR = genPrivateKey()
    const keyP = genPrivateKey()
    const keyN = genPrivateKey()
    const idR = nodeId(keyR)
    const idP = nodeId(keyP)
    const idN = nodeId(keyN)
    const portR = BASE
    const portP = BASE + 10
    const portN = BASE + 20
    const accountHash = Uint8Array.from({ length: 32 }, (_, i) => (i + 3) % 256)
    const anchorRoot = header.stateRoot

    const R = await createThreadedNetwork({
      inProcess: true,
      privateKey: keyR,
      chain: 'sepolia',
      hardfork: 'amsterdam',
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
      nat: { mode: 'none' },
    })

    const pIdHex = bytesToUnprefixedHex(idP)
    const nIdHex = bytesToUnprefixedHex(idN)
    const rIdHex = bytesToUnprefixedHex(idR)

    let pReceivedWitness = false
    let pHasEthyN = false
    const P = await createThreadedNetwork({
      inProcess: true,
      privateKey: keyP,
      chain: 'sepolia',
      hardfork: 'amsterdam',
      maxPeers: 8,
      capabilities: ['eth71', 'ethy0'],
      listenPort: portP,
      endpoint: { address: '127.0.0.1', udpPort: portP, tcpPort: portP },
      status,
      goodCitizen: false,
      shouldFindNeighbours: false,
      nat: { mode: 'none' },
    })
    P.setEthyStatus({ bucketsBitmask: '0x000f', basePivotBlock: '2000000' })
    P.events.on('protocol', (msg) => {
      if (msg.protocol === 'ethy' && msg.code === EthyMessageCodes.STATE_WITNESS) {
        pReceivedWitness = true
      }
    })
    P.events.on('telemetry', (snap) => {
      if (
        snap.peers.some(
          (p) => p.id === nIdHex && p.ethySession === true && p.ethyStatus !== undefined,
        )
      ) {
        pHasEthyN = true
      }
    })

    let nServedWitnesses = 0
    let nHasEthyR = false
    let nHasEthyP = false
    const N = await createThreadedNetwork({
      inProcess: true,
      privateKey: keyN,
      chain: 'sepolia',
      hardfork: 'amsterdam',
      maxPeers: 8,
      capabilities: ['eth71', 'ethy0'],
      listenPort: portN,
      endpoint: { address: '127.0.0.1', udpPort: portN, tcpPort: portN },
      status,
      goodCitizen: true,
      shouldFindNeighbours: false,
      refuseInboundTcp: true,
      nat: { mode: 'none' },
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
      if ((snap.serving.ethyWitnessesServed ?? 0) > nServedWitnesses) {
        nServedWitnesses = snap.serving.ethyWitnessesServed ?? 0
      }
      if (
        snap.peers.some(
          (p) => p.id === rIdHex && p.ethySession === true && p.ethyStatus !== undefined,
        )
      ) {
        nHasEthyR = true
      }
      if (
        snap.peers.some(
          (p) => p.id === pIdHex && p.ethySession === true && p.ethyStatus !== undefined,
        )
      ) {
        nHasEthyP = true
      }
    })

    try {
      // Connect NAT node N FIRST so R probes N (getting ECONNREFUSED) before P connects.
      N.connectPeer({ id: idR, address: '127.0.0.1', udpPort: portR, tcpPort: portR })
      await new Promise((resolve) => setTimeout(resolve, 250))

      // Then public custodian P connects to R and passes TCP dial-back probe.
      P.connectPeer({ id: idR, address: '127.0.0.1', udpPort: portR, tcpPort: portR })

      const verifiedP = await waitUntil(async () => {
        const exported = await R.exportVerifiedEndpoints()
        return exported.some((e) => e.tcpPort === portP && e.address === '127.0.0.1')
      }, 4_000)
      assert.isTrue(verifiedP, 'public custodian P should be verified on rendezvous')

      const exported = await R.exportVerifiedEndpoints()
      assert.isFalse(
        exported.some((e) => e.tcpPort === portN),
        'NAT node N must not appear in verified export after failed dial-back',
      )

      const nReadyR = await waitUntil(() => nHasEthyR, 4_000)
      assert.isTrue(nReadyR, 'NAT node N should complete ETHY handshake with rendezvous R')

      // Ask R for ETHY_PEERS from N (verifying 0x0a wire reply contains P and omits N).
      let pexSawP = false
      let pexSawN = false
      N.events.on('protocol', (msg) => {
        if (msg.protocol !== 'ethy' || msg.code !== EthyMessageCodes.ETHY_PEERS) return
        const decoded = RLP.decode(msg.payload) as unknown[]
        const rows = Array.isArray(decoded[1]) ? (decoded[1] as unknown[][]) : []
        for (const row of rows) {
          const id = row[0] instanceof Uint8Array ? bytesToUnprefixedHex(row[0]) : ''
          if (id === pIdHex) pexSawP = true
          if (id === nIdHex) pexSawN = true
        }
      })
      const pexReq = RLP.encode([intToUnpaddedBytes(99), intToUnpaddedBytes(16)] as never)
      N.sendEthyMessage(idR, EthyMessageCodes.GET_ETHY_PEERS, pexReq)

      const gotPex = await waitUntil(() => pexSawP, 4_000)
      assert.isTrue(gotPex, 'R 0x0a ETHY_PEERS must advertise verified custodian P')
      assert.isFalse(pexSawN, 'R 0x0a ETHY_PEERS must never advertise NAT node N')

      // N dials P outbound (using discovered endpoint) and P fetches a witness back over N's outbound tunnel.
      // Wait for both sides to complete RLPx + ETHY STATUS before P sends GET_STATE_WITNESS.
      if (!nHasEthyP) {
        N.connectPeer({ id: idP, address: '127.0.0.1', udpPort: portP, tcpPort: portP })
      }
      const connected = await waitUntil(() => nHasEthyP && pHasEthyN, 4_000)
      assert.isTrue(
        connected,
        'NAT node N and public custodian P should complete ETHY handshake over outbound socket',
      )

      const witnessReq = RLP.encode([
        intToUnpaddedBytes(1),
        intToUnpaddedBytes(2_000_000),
        anchorRoot,
        [[accountHash, []]],
      ] as never)
      P.sendEthyMessage(idN, EthyMessageCodes.GET_STATE_WITNESS, witnessReq)

      const servedOk = await waitUntil(() => pReceivedWitness && nServedWitnesses > 0, 4_000)
      assert.isTrue(
        servedOk,
        'P should receive STATE_WITNESS over N outbound socket and N serve counter should increment',
      )
    } finally {
      P.stop()
      N.stop()
      R.stop()
    }
  }, 15_000)
})
