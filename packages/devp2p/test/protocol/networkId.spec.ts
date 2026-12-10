import { Common, Sepolia } from '@ethereumjs/common'
import { RLP } from '@ethereumjs/rlp'
import { hexToBytes, intToBytes } from '@ethereumjs/util'
import { assert, describe, it } from 'vitest'

import { ETH } from '../../src/protocol/eth.ts'
import { EthMessageCodes } from '../../src/protocol/eth/codes.ts'
import { assertSameGenesis, assertSameNetworkId } from '../../src/protocol/statusAssert.ts'

import type { Peer } from '../../src/rlpx/peer.ts'

describe('[Devp2p/ETH]: network id', () => {
  it('accepts the same chain id with or without a leading zero byte', () => {
    const canonical = hexToBytes('0xaa36a7')
    const padded = hexToBytes('0x00aa36a7')
    assert.doesNotThrow(() => assertSameNetworkId(canonical, padded))
  })

  it('names both chain ids when they differ', () => {
    const sepolia = hexToBytes('0xaa36a7')
    const mainnet = hexToBytes('0x01')
    assert.throws(
      () => assertSameNetworkId(sepolia, mainnet),
      /Network id mismatch: we=11155111 remote=1/,
    )
  })

  it('names a short prefix when genesis hashes differ', () => {
    const ours = hexToBytes('0x25a5cc106eea7138acab33231d7160d69cb777ee0c2c553fcddf5138993e6dd9')
    const remote = hexToBytes(`0x${'11'.repeat(32)}`)
    assert.throws(
      () => assertSameGenesis(ours, remote),
      /Genesis mismatch: we=0x25a5cc10\.\.\. remote=0x11111111\.\.\./,
    )
  })

  it('reports network id / forkId errors cleanly when a foreign eth/70 peer sends non-list forkId', () => {
    const common = new Common({ chain: Sepolia, hardfork: 'amsterdam' })
    const fakePeer = {
      common,
      _hello: null,
      _socket: { remoteAddress: '127.0.0.1', remotePort: 30303 },
    } as unknown as Peer
    const eth = new ETH(70, fakePeer, () => {})
    const genesis = hexToBytes('0x25a5cc106eea7138acab33231d7160d69cb777ee0c2c553fcddf5138993e6dd9')
    eth.sendStatus({
      genesisHash: genesis,
      earliestBlock: new Uint8Array(),
      latestBlock: intToBytes(100),
      latestBlockHash: genesis,
    })

    // Foreign/legacy-shaped eth/70 STATUS: networkId=56, index 3 is a 32-byte hash instead of [forkHash, nextFork]
    const foreignStatus = RLP.encode([
      intToBytes(70),
      intToBytes(56),
      new Uint8Array(32).fill(0xaa),
      new Uint8Array(32).fill(0xbb),
      new Uint8Array(),
      intToBytes(1),
      new Uint8Array(32).fill(0xcc),
    ])
    assert.throws(
      () => eth._handleMessage(EthMessageCodes.STATUS, foreignStatus),
      /Network id mismatch: we=11155111 remote=56/,
    )

    // Same networkId + genesis, malformed non-list forkId -> clean format error (never expected Uint8Array)
    const eth2 = new ETH(70, fakePeer, () => {})
    eth2.sendStatus({
      genesisHash: genesis,
      earliestBlock: new Uint8Array(),
      latestBlock: intToBytes(100),
      latestBlockHash: genesis,
    })
    const badForkIdStatus = RLP.encode([
      intToBytes(70),
      hexToBytes('0xaa36a7'),
      genesis,
      new Uint8Array(32).fill(0xbb),
      new Uint8Array(),
      intToBytes(1),
      genesis,
    ])
    assert.throws(
      () => eth2._handleMessage(EthMessageCodes.STATUS, badForkIdStatus),
      /Incorrect forkId msg format/,
    )
    assert.doesNotThrow(() =>
      eth2._getStatusString([
        intToBytes(70),
        hexToBytes('0xaa36a7'),
        genesis,
        new Uint8Array(32).fill(0xbb),
        new Uint8Array(),
        intToBytes(1),
        genesis,
      ]),
    )
  })
})
