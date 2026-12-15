import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Common, Sepolia } from '@ethereumjs/common'
import { secp256k1 } from '@noble/curves/secp256k1.js'
import { assert, describe, it, vi } from 'vitest'

import { DPT } from '../../src/dpt/dpt.ts'
import { encode as encodeDptMessage } from '../../src/dpt/message.ts'
import { JSONNodeStore } from '../../src/dpt/nodeStore.ts'
import { genPrivateKey, pk2id } from '../../src/util.ts'

describe('[Devp2p/DPT]: DNS direct dial', () => {
  it('_feedDnsDirectoryPeers() emits peer:new and skips addPeer for complete ENR peers', async () => {
    const dpt = new DPT(genPrivateKey(), {
      common: new Common({ chain: Sepolia, hardfork: 'amsterdam' }),
      endpoint: { address: '127.0.0.1', udpPort: 0, tcpPort: 0 },
      shouldFindNeighbours: false,
      shouldGetDnsPeers: false,
    })

    const addPeerSpy = vi.spyOn(dpt, 'addPeer')
    const seen: unknown[] = []
    dpt.events.on('peer:new', (p) => seen.push(p))

    const id = new Uint8Array(64).fill(0xab)
    dpt._feedDnsDirectoryPeers([
      {
        id,
        address: '1.2.3.4',
        tcpPort: 30303,
        udpPort: 30303,
        ethForkId: { forkHash: '0x6c1d9423', nextFork: 0n },
      },
    ])

    assert.strictEqual(seen.length, 1)

    dpt._feedDnsDirectoryPeers([
      {
        id: new Uint8Array(64).fill(0xcd),
        address: '5.6.7.8',
        tcpPort: 30303,
      },
    ])
    assert.strictEqual(seen.length, 1, 'ENR without eth is skipped when common is set')
    assert.strictEqual(addPeerSpy.mock.calls.length, 0)

    dpt._feedDnsDirectoryPeers([
      {
        id,
        address: '1.2.3.4',
        tcpPort: 30303,
        ethForkId: { forkHash: '0xdeadbeef', nextFork: 0n },
      },
    ])
    assert.strictEqual(seen.length, 1)

    dpt.destroy()
    addPeerSpy.mockRestore()
  })

  it('bonds up to 4 DNS seeds into DPT when shouldFindNeighbours is enabled and bootstraps verified stored nodes on listening', async () => {
    const storedId = 'aa'.repeat(64)
    const legacyUnverifiedId = 'bb'.repeat(64)
    const alienForkId = 'cc'.repeat(64)
    const removed: string[] = []
    const mockStore = {
      get: () => undefined,
      put: () => {},
      remove: (id: string) => {
        removed.push(id)
      },
      list: () => [
        {
          id: storedId,
          address: '10.0.0.1',
          udpPort: 30303,
          tcpPort: 30303,
          failCount: 0,
          forkHash: '0x6c1d9423',
        },
        {
          id: legacyUnverifiedId,
          address: '10.0.0.2',
          udpPort: 30303,
          tcpPort: 30303,
          failCount: 0,
        },
        {
          id: alienForkId,
          address: '10.0.0.3',
          udpPort: 30303,
          tcpPort: 30303,
          failCount: 0,
          forkHash: '0xdeadbeef',
        },
      ],
    }
    const dpt = new DPT(genPrivateKey(), {
      common: new Common({ chain: Sepolia, hardfork: 'amsterdam' }),
      endpoint: { address: '127.0.0.1', udpPort: 0, tcpPort: 0 },
      shouldFindNeighbours: true,
      shouldGetDnsPeers: false,
      nodeStore: mockStore,
    })

    const bootstrapSpy = vi.spyOn(dpt, 'bootstrap').mockResolvedValue(undefined)
    dpt['_server'].events.emit('listening')
    assert.strictEqual(
      bootstrapSpy.mock.calls.length,
      1,
      'bootstraps only forkHash-verified stored node on listening',
    )

    // Even if k-bucket already has >= 64 unconfirmed nodes, verified DNS seeds still bond
    // until _confirmedPeers reaches 64.
    for (let i = 0; i < 70; i++) {
      dpt['_kbucket'].add({
        id: new Uint8Array(64).fill(i + 20),
        address: `10.1.0.${i + 1}`,
        udpPort: 30303,
        tcpPort: 30303,
      })
    }

    const dnsBatch = Array.from({ length: 6 }, (_, i) => ({
      id: new Uint8Array(64).fill(i + 1),
      address: `10.0.1.${i + 1}`,
      tcpPort: 30303,
      udpPort: 30303,
      ethForkId: { forkHash: '0x6c1d9423', nextFork: 0n },
    }))
    dpt._feedDnsDirectoryPeers(dnsBatch)
    assert.strictEqual(bootstrapSpy.mock.calls.length, 1 + 4, 'bonds up to 4 DNS seeds per refresh')

    dpt.confirmPeer(storedId)
    dpt.banPeer(storedId, 60_000)
    assert.isTrue(removed.includes(storedId), 'banPeer removes banned id from nodeStore')
    assert.isFalse(dpt['_confirmedPeers'].has(storedId), 'banPeer removes banned id from confirmed')

    dpt.destroy()
    bootstrapSpy.mockRestore()
  })

  it('JSONNodeStore bounds node count and debounces disk writes until flush', () => {
    const dir = mkdtempSync(join(tmpdir(), 'devp2p-node-store-'))
    const filePath = join(dir, 'discovery-nodes.json')
    try {
      const store = new JSONNodeStore(filePath, { maxNodes: 3, flushDebounceMs: 10_000 })
      for (let i = 1; i <= 5; i++) {
        store.put({
          id: i.toString(16).padStart(128, '0'),
          address: `10.0.0.${i}`,
          udpPort: 30303,
          tcpPort: 30303,
          lastPong: i * 1000,
          failCount: 0,
          forkHash: '0x6c1d9423',
        })
      }
      assert.strictEqual(store.list().length, 3, 'caps stored nodes at maxNodes')
      let existedBeforeFlush = true
      try {
        readFileSync(filePath, 'utf8')
      } catch {
        existedBeforeFlush = false
      }
      assert.isFalse(existedBeforeFlush, 'does not synchronously write on every put')

      store.flush()
      const saved = JSON.parse(readFileSync(filePath, 'utf8')) as Record<
        string,
        { lastPong: number }
      >
      const pongs = Object.values(saved)
        .map((n) => n.lastPong)
        .sort((a, b) => a - b)
      assert.deepEqual(pongs, [3000, 4000, 5000], 'retains freshest nodes after eviction')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('reverse ping with Common retries ENRRequest instead of prematurely confirming alien peers', () => {
    vi.useFakeTimers()
    const dpt = new DPT(genPrivateKey(), {
      common: new Common({ chain: Sepolia, hardfork: 'amsterdam' }),
      endpoint: { address: '127.0.0.1', udpPort: 0, tcpPort: 0 },
      shouldFindNeighbours: true,
      shouldGetDnsPeers: false,
    })
    try {
      const server = dpt['_server']
      const remoteKey = genPrivateKey()
      const remotePeerId = pk2id(secp256k1.getPublicKey(remoteKey, false))
      const remoteHex = Array.from(remotePeerId, (b) => b.toString(16).padStart(2, '0')).join('')
      dpt['_kbucket'].add({
        id: remotePeerId,
        address: '203.0.113.55',
        udpPort: 30303,
        tcpPort: 30303,
      })

      const requestEnrSpy = vi.spyOn(server, 'requestEnr').mockImplementation(() => {})
      const sendSpy = vi.spyOn(server as any, '_send').mockImplementation(() => {})
      const findSpy = vi.spyOn(server, 'findneighbours').mockImplementation(() => {})

      const pingPacket = encodeDptMessage(
        'ping',
        {
          version: 4,
          from: { address: '203.0.113.55', udpPort: 30303, tcpPort: 30303 },
          to: { address: '127.0.0.1', udpPort: 30303, tcpPort: 30303 },
        },
        remoteKey,
      )
      server['_handler'](pingPacket, {
        address: '203.0.113.55',
        port: 30303,
        family: 'IPv4',
        size: pingPacket.length,
      })

      assert.isFalse(dpt.isConfirmedPeer(remoteHex), 'does not confirm peer before forkHash check')
      assert.strictEqual(
        findSpy.mock.calls.length,
        0,
        'does not findneighbours on unconfirmed peer',
      )
      vi.advanceTimersByTime(250)
      assert.strictEqual(
        requestEnrSpy.mock.calls.length,
        1,
        'retries ENRRequest after reverse-ping pong lands',
      )

      // Once confirmed, a later reverse ping triggers findneighbours instead of re-requesting ENR
      dpt.confirmPeer(remoteHex)
      server['_handler'](pingPacket, {
        address: '203.0.113.55',
        port: 30303,
        family: 'IPv4',
        size: pingPacket.length,
      })
      vi.advanceTimersByTime(300)
      assert.strictEqual(findSpy.mock.calls.length, 1, 'queries findneighbours on confirmed peer')

      requestEnrSpy.mockRestore()
      sendSpy.mockRestore()
      findSpy.mockRestore()
    } finally {
      dpt.destroy()
      vi.useRealTimers()
    }
  })

  it('does not ban newPeer when k-bucket is full and still retries ENRRequest on reverse ping', async () => {
    vi.useFakeTimers()
    const stored: string[] = []
    const mockStore = {
      get: () => undefined,
      put: (entry: { id: string }) => {
        stored.push(entry.id)
      },
      remove: () => {},
      list: () => [],
    }
    const dpt = new DPT(genPrivateKey(), {
      common: new Common({ chain: Sepolia, hardfork: 'amsterdam' }),
      endpoint: { address: '127.0.0.1', udpPort: 0, tcpPort: 0 },
      shouldFindNeighbours: true,
      shouldGetDnsPeers: false,
      nodeStore: mockStore,
    })

    try {
      const server = dpt['_server']
      const pingSpy = vi.spyOn(server, 'ping').mockResolvedValue({
        id: new Uint8Array(64).fill(0x01),
        address: '198.51.100.1',
        udpPort: 30303,
        tcpPort: 30303,
      })

      const newPeerKey = genPrivateKey()
      const newPeerId = pk2id(secp256k1.getPublicKey(newPeerKey, false))
      const newPeerHex = Buffer.from(newPeerId).toString('hex')
      const newPeer = {
        id: newPeerId,
        address: '198.51.100.99',
        udpPort: 30303,
        tcpPort: 30303,
      }
      const oldPeers = [
        {
          id: new Uint8Array(64).fill(0x01),
          address: '198.51.100.1',
          udpPort: 30303,
          tcpPort: 30303,
        },
      ]

      // Full k-bucket ping succeeds for oldPeers -> newPeer must NOT be added to _banlist
      dpt['_onKBucketPing'](oldPeers, newPeer)
      await Promise.resolve()
      await Promise.resolve()
      assert.isFalse(
        dpt['_banlist'].has(newPeer),
        'full k-bucket must not ban a healthy live peer from RLPx dial',
      )

      // Mark peer as awaiting ENR (not in _kbucket) and simulate reverse ping arriving
      dpt['_pendingEnrPeers'].set(newPeerHex, true)
      const requestEnrSpy = vi.spyOn(server, 'requestEnr').mockImplementation(() => {})
      const sendSpy = vi.spyOn(server as any, '_send').mockImplementation(() => {})

      const pingPacket = encodeDptMessage(
        'ping',
        {
          version: 4,
          from: { address: '198.51.100.99', udpPort: 30303, tcpPort: 30303 },
          to: { address: '127.0.0.1', udpPort: 30303, tcpPort: 30303 },
        },
        newPeerKey,
      )
      server['_handler'](pingPacket, {
        address: '198.51.100.99',
        port: 30303,
        family: 'IPv4',
        size: pingPacket.length,
      })
      vi.advanceTimersByTime(250)
      assert.strictEqual(
        requestEnrSpy.mock.calls.length,
        1,
        'retries ENRRequest for pending peer even when absent from k-bucket',
      )

      // Verified node outside k-bucket is still persisted to nodeStore
      dpt.noteVerifiedNode({
        ...newPeer,
        ethForkId: { forkHash: '0x6c1d9423', nextFork: 0n },
      })
      assert.isTrue(stored.includes(newPeerHex), 'persists verified peer to nodeStore')

      pingSpy.mockRestore()
      requestEnrSpy.mockRestore()
      sendSpy.mockRestore()
    } finally {
      dpt.destroy()
      vi.useRealTimers()
    }
  })
})
