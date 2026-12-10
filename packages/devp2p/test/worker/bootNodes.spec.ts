import { Common, Mainnet } from '@ethereumjs/common'
import { assert, describe, it } from 'vitest'

import {
  bootstrapBootnodesFromCommon,
  dptDnsOptionsFromCommon,
  peerInfoFromBootstrapNode,
  resolveWorkerBootnodes,
} from '../../src/worker/bootNodes.ts'

import type { ChainConfig } from '@ethereumjs/common'

describe('[Devp2p/Worker]: bootNodes', () => {
  it('peerInfoFromBootstrapNode() maps ip, ports, and node id', () => {
    const common = new Common({ chain: Mainnet })
    const node = common.bootstrapNodes()[0]
    assert.ok(node !== undefined)
    const peer = peerInfoFromBootstrapNode(node)
    assert.equal(peer.address, node.ip)
    assert.equal(peer.udpPort, Number(node.port))
    assert.equal(peer.tcpPort, Number(node.port))
    assert.ok(peer.id !== undefined)
    assert.equal(peer.id!.length, 64)
  })

  it('resolveWorkerBootnodes() uses explicit bootnodes including empty array', () => {
    const common = new Common({ chain: Mainnet })
    const explicit: never[] = []
    const resolved = resolveWorkerBootnodes(
      {
        privateKey: new Uint8Array(32),
        chain: 'mainnet',
        bootnodes: explicit,
        shouldFindNeighbours: true,
      },
      common,
    )
    assert.strictEqual(resolved, explicit)
  })

  it('resolveWorkerBootnodes() returns chain bootnodes when discovery on and bootnodes omitted', () => {
    const common = new Common({ chain: Mainnet })
    const resolved = resolveWorkerBootnodes(
      {
        privateKey: new Uint8Array(32),
        chain: 'mainnet',
        shouldFindNeighbours: true,
      },
      common,
    )
    assert.equal(resolved.length, bootstrapBootnodesFromCommon(common).length)
    assert.ok(resolved.length > 0)
  })

  it('dptDnsOptionsFromCommon appends ethyDnsNetworks and extraDnsNetworks after chain DNS', () => {
    const ethyTree = 'enrtree://AAEAAABQ2_SUBtbnZjLmN5ay5nc2pyb2NhdGUuY29t@ethy.example'
    const custom: ChainConfig = {
      ...Mainnet,
      dnsNetworks: ['enrtree://CHAIN@chain.example'],
      ethyDnsNetworks: [ethyTree],
    }
    const common = new Common({ chain: custom })
    const opts = dptDnsOptionsFromCommon(common, ['enrtree://EXTRA@extra.example'])
    assert.equal(opts.shouldGetDnsPeers, true)
    assert.deepEqual(opts.dnsNetworks, [
      'enrtree://CHAIN@chain.example',
      ethyTree,
      'enrtree://EXTRA@extra.example',
    ])
  })

  it('resolveWorkerBootnodes() appends ethy bootstrap nodes after chain bootnodes', () => {
    const custom: ChainConfig = {
      ...Mainnet,
      ethyBootstrapNodes: [
        {
          ip: '203.0.113.10',
          port: 30303,
          id: 'a'.repeat(128),
          location: 'test',
          comment: 'ethy',
        },
      ],
    }
    const common = new Common({ chain: custom })
    const resolved = resolveWorkerBootnodes(
      {
        privateKey: new Uint8Array(32),
        chain: 'mainnet',
        shouldFindNeighbours: true,
      },
      common,
    )
    const chainOnly = bootstrapBootnodesFromCommon(common).length
    assert.equal(resolved.length, chainOnly + 1)
    assert.equal(resolved[resolved.length - 1]!.address, '203.0.113.10')
  })

  it('resolveWorkerBootnodes() returns no bootnodes when discovery off and bootnodes omitted', () => {
    const common = new Common({ chain: Mainnet })
    const resolved = resolveWorkerBootnodes(
      {
        privateKey: new Uint8Array(32),
        chain: 'mainnet',
        shouldFindNeighbours: false,
      },
      common,
    )
    assert.equal(resolved.length, 0)
  })
})
