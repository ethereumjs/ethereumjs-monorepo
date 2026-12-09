import { assert, describe, it } from 'vitest'

import { Common, Mainnet } from '@ethereumjs/common'
import { genPrivateKey } from '../../src/index.ts'
import { ETH } from '../../src/protocol/index.ts'
import { Peer } from '../../src/rlpx/peer.ts'
import { RLPx } from '../../src/rlpx/rlpx.ts'

function stubPeer(remoteIp: string): Peer {
  const peer = Object.create(Peer.prototype) as Peer
  ;(peer as any)._socket = { remoteAddress: remoteIp }
  return peer
}

describe('[Devp2p/RLPx]: subnet peer cap', () => {
  it('_subnetAtCapacity() counts connected peers on the same /16', () => {
    const rlpx = new RLPx(genPrivateKey(), {
      capabilities: [ETH.eth68],
      common: new Common({ chain: Mainnet }),
      maxPeers: 20,
      maxPeersPerSubnet: 2,
    })
    rlpx['_peers'].set('aa', stubPeer('203.0.113.1'))
    rlpx['_peers'].set('bb', stubPeer('203.0.113.2'))
    assert.equal(rlpx['_subnetAtCapacity']('203.0.113.99'), true)
    assert.equal(rlpx['_subnetAtCapacity']('198.51.100.1'), false)
    assert.equal(rlpx['_subnetAtCapacity']('127.0.0.1'), false)
  })
})
