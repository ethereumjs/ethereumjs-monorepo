import { createBlockHeader } from '@ethereumjs/block'
import { Common, Mainnet } from '@ethereumjs/common'
import { EthMessageCodes, createThreadedNetwork, genPrivateKey, pk2id } from '@ethereumjs/devp2p'
import { RLP } from '@ethereumjs/rlp'
import { createFlatStateManager } from '@ethereumjs/statemanager'
import { bytesToHex, intToUnpaddedBytes } from '@ethereumjs/util'
import { secp256k1 } from '@noble/curves/secp256k1.js'
import { assert, describe, it } from 'vitest'

import { encodeBlockHeadersReply, startPeerCoordinator } from '../src/net/peerCoordinator.ts'
import { peerIdToBytes } from '../src/net/pivotHeader.ts'
import { createSpine } from '../src/spine/createSpine.ts'

const MAINNET_STATUS_JSON = {
  td: '0x040000000000',
  bestHash: '0xd4e56740f876aef8c010b86a40d5f56745a118d0906a34e69aec8c0db1cb8fa3',
  genesisHash: '0xd4e56740f876aef8c010b86a40d5f56745a118d0906a34e69aec8c0db1cb8fa3',
} as const

import { activeHardfork } from '../src/net/chainHardfork.ts'

function nodeIdFromPrivateKey(privateKey: Uint8Array): Uint8Array {
  return pk2id(secp256k1.getPublicKey(privateKey, false))
}

describe('[Ethy/Net]: PeerCoordinator pivot', () => {
  it('acquires pivot stateRoot from in-process peer STATUS and BLOCK_HEADERS', async () => {
    const common = new Common({ chain: Mainnet, hardfork: 'paris' })
    const header = createBlockHeader(
      {
        number: 17_000_000n,
        parentHash: new Uint8Array(32),
        stateRoot: Uint8Array.from({ length: 32 }, (_, i) => i),
        gasLimit: 30_000_000n,
        timestamp: 1_650_000_000n,
        difficulty: 0n,
      },
      { common, skipConsensusFormatValidation: true },
    )
    const headHash = bytesToHex(header.hash())
    const status = { ...MAINNET_STATUS_JSON, bestHash: headHash, latestBlock: '0x1036640' }

    const keyB = genPrivateKey()
    const idB = nodeIdFromPrivateKey(keyB)
    const BASE = 31100

    const nodeB = await createThreadedNetwork({
      inProcess: true,
      privateKey: keyB,
      chain: 'mainnet',
      hardfork: activeHardfork(Mainnet),
      maxPeers: 2,
      capabilities: ['eth71'],
      endpoint: { address: '127.0.0.1', udpPort: BASE + 1, tcpPort: BASE + 1 },
      listenPort: BASE + 1,
      status,
      goodCitizen: false,
      shouldFindNeighbours: false,
      throttleDiscovery: false,
    })

    nodeB.events.on('protocol', (msg) => {
      if (msg.protocol !== 'eth') return
      const peer = peerIdToBytes(msg.peerId)
      if (msg.code === EthMessageCodes.GET_BLOCK_HEADERS) {
        const reply = encodeBlockHeadersReply(71, header.serialize())
        nodeB.sendEthMessage(peer, EthMessageCodes.BLOCK_HEADERS, reply)
        return
      }
      if (msg.code === EthMessageCodes.GET_BLOCK_BODIES) {
        const body = RLP.encode([[], []])
        nodeB.sendEthMessage(
          peer,
          EthMessageCodes.BLOCK_BODIES,
          RLP.encode([intToUnpaddedBytes(2), [body]] as never),
        )
        return
      }
      if (msg.code === EthMessageCodes.GET_RECEIPTS) {
        nodeB.sendEthMessage(
          peer,
          EthMessageCodes.RECEIPTS,
          RLP.encode([intToUnpaddedBytes(3), intToUnpaddedBytes(0), [[]]] as never),
        )
        return
      }
      if (msg.code === EthMessageCodes.GET_BLOCK_ACCESS_LISTS) {
        nodeB.sendEthMessage(
          peer,
          EthMessageCodes.BLOCK_ACCESS_LISTS,
          RLP.encode([intToUnpaddedBytes(4), [new Uint8Array(0)]] as never),
        )
      }
    })

    const spine = createSpine('mainnet', 1n)
    let handle: Awaited<ReturnType<typeof startPeerCoordinator>> | undefined
    try {
      handle = await startPeerCoordinator({
        spine,
        stateManager: createFlatStateManager(),
        network: 'mainnet',
        inProcess: true,
        shouldFindNeighbours: false,
        goodCitizen: true,
        listenPort: BASE,
        pivotBundleTimeoutMs: 8000,
        dial: {
          id: idB,
          address: '127.0.0.1',
          udpPort: BASE + 1,
          tcpPort: BASE + 1,
        },
      })

      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(
          () =>
            reject(
              new Error(
                `timeout waiting for pivot (peers=${spine.peers.size} pivot=${String(spine.pivotBlockNumber)} diags=${spine.diagnosticRingBuffer.length})`,
              ),
            ),
          20_000,
        )
        const tick = setInterval(() => {
          if (spine.pivotBlockNumber === 17_000_000n && spine.pivotStateRoot !== undefined) {
            clearTimeout(timer)
            clearInterval(tick)
            resolve()
          }
        }, 50)
      })

      assert.equal(spine.pivotBlockNumber, 17_000_000n)
      assert.equal(bytesToHex(spine.pivotStateRoot!), bytesToHex(header.stateRoot))
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(
          () =>
            reject(
              new Error(
                `timeout waiting for servable pivot bundle (diags=${spine.diagnosticRingBuffer
                  .slice(-5)
                  .map((e) => e.message)
                  .join(' | ')})`,
              ),
            ),
          20_000,
        )
        const tick = setInterval(() => {
          const registered = spine.diagnosticRingBuffer.some((e) =>
            e.message.includes('Servable pivot bundle registered'),
          )
          const stored = (spine.serving?.blocksStored ?? 0) >= 1
          if (registered && stored) {
            clearTimeout(timer)
            clearInterval(tick)
            resolve()
          }
        }, 50)
      })
      assert.isAtLeast(spine.serving?.blocksStored ?? 0, 1)
    } finally {
      handle?.stop()
      nodeB.stop()
    }
  }, 30_000)
})
