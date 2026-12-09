import { Common, Mainnet } from '@ethereumjs/common'
import { bytesToUnprefixedHex, randomBytes } from '@ethereumjs/util'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ETH } from '../../src/protocol/eth.ts'
import { ETHY } from '../../src/protocol/ethy.ts'
import { SNAP } from '../../src/protocol/snap.ts'
import {
  DIAL_FAILURE_HOLD_MS,
  MAX_SNAP_TOO_MANY_PEERS_DIAL_HOLD_MS,
  MAX_TOO_MANY_PEERS_DIAL_HOLD_MS,
  RLPx,
  SNAP_TOO_MANY_PEERS_DIAL_HOLD_MS,
  TOO_MANY_PEERS_DIAL_HOLD_MS,
} from '../../src/rlpx/rlpx.ts'
import { DISCONNECT_REASON } from '../../src/types.ts'

import type { Capabilities, PeerInfo } from '../../src/types.ts'

const privateKey = randomBytes(32)

function createRlpx(capabilities: Capabilities[] = [ETH.eth71, SNAP.snap]): RLPx {
  return new RLPx(privateKey, {
    timeout: 1000,
    maxPeers: 25,
    capabilities,
    common: new Common({ chain: Mainnet }),
  })
}

function peer(fill: number): PeerInfo {
  return {
    id: new Uint8Array(32).fill(fill),
    address: '1.2.3.4',
    udpPort: 30303,
    tcpPort: 30303,
  }
}

describe('[Devp2p/RLPx]: TOO_MANY_PEERS dial hold', () => {
  const open: RLPx[] = []

  afterEach(() => {
    vi.useRealTimers()
    for (const rlpx of open) rlpx.destroy()
    open.length = 0
  })

  it('allows redialing a full node after the hold window', () => {
    vi.useFakeTimers()
    const rlpx = createRlpx()
    open.push(rlpx)
    const target = peer(42)
    const key = bytesToUnprefixedHex(target.id!)
    rlpx['_peersLRU'].set(key, true)

    rlpx._handlePeerDisconnect(
      {
        getId: () => target.id,
        getHelloMessage: () => ({ clientId: 'Geth/v1.15.0' }),
      } as never,
      DISCONNECT_REASON.TOO_MANY_PEERS,
      false,
    )

    expect(rlpx['_peersLRU'].has(key)).toBe(false)

    const dialed: PeerInfo[] = []
    rlpx['_connectToPeer'] = (p: PeerInfo) => {
      dialed.push(p)
    }

    rlpx['_onDiscoveredPeer'](target)
    expect(dialed).toHaveLength(0)

    vi.advanceTimersByTime(TOO_MANY_PEERS_DIAL_HOLD_MS + 1)
    rlpx['_onDiscoveredPeer'](target)
    expect(dialed).toHaveLength(1)
  })

  it('keeps reth in LRU after TOO_MANY_PEERS when snap/1 is mounted', () => {
    vi.useFakeTimers()
    const rlpx = createRlpx([ETH.eth71, SNAP.snap])
    open.push(rlpx)
    const target = peer(88)
    const key = bytesToUnprefixedHex(target.id!)
    rlpx['_peersLRU'].set(key, true)

    rlpx._handlePeerDisconnect(
      {
        getId: () => target.id,
        getHelloMessage: () => ({ clientId: 'Reth/v1.0.0/linux-amd64' }),
      } as never,
      DISCONNECT_REASON.TOO_MANY_PEERS,
      false,
    )

    expect(rlpx['_peersLRU'].has(key)).toBe(true)

    const dialed: PeerInfo[] = []
    rlpx['_connectToPeer'] = (p: PeerInfo) => {
      dialed.push(p)
    }

    vi.advanceTimersByTime(TOO_MANY_PEERS_DIAL_HOLD_MS * 10)
    rlpx['_onDiscoveredPeer'](target)
    expect(dialed).toHaveLength(0)
  })

  it('keeps eth-only peers in LRU when snap/1 is mounted and not negotiated on TOO_MANY_PEERS', () => {
    vi.useFakeTimers()
    const rlpx = createRlpx([ETH.eth71, SNAP.snap])
    open.push(rlpx)
    const target = peer(77)
    const key = bytesToUnprefixedHex(target.id!)
    rlpx['_peersLRU'].set(key, true)

    rlpx._handlePeerDisconnect(
      {
        getId: () => target.id,
        getHelloMessage: () => ({ clientId: 'Geth/v1.15.0' }),
        getProtocols: () => [{ constructor: { name: 'ETH' } }],
      } as never,
      DISCONNECT_REASON.TOO_MANY_PEERS,
      false,
    )

    expect(rlpx['_peersLRU'].has(key)).toBe(true)

    const dialed: PeerInfo[] = []
    rlpx['_connectToPeer'] = (p: PeerInfo) => {
      dialed.push(p)
    }

    vi.advanceTimersByTime(TOO_MANY_PEERS_DIAL_HOLD_MS * 10)
    rlpx['_onDiscoveredPeer'](target)
    expect(dialed).toHaveLength(0)
  })

  it('keeps non-snap clients in LRU when snap/1 is mounted on TOO_MANY_PEERS', () => {
    vi.useFakeTimers()
    const rlpx = createRlpx([ETH.eth71, SNAP.snap])
    open.push(rlpx)
    const target = peer(99)
    const key = bytesToUnprefixedHex(target.id!)
    rlpx['_peersLRU'].set(key, true)

    rlpx._handlePeerDisconnect(
      {
        getId: () => target.id,
        getHelloMessage: () => ({ clientId: 'eri' + 'gon/v2.60.0/linux-amd64' }),
      } as never,
      DISCONNECT_REASON.TOO_MANY_PEERS,
      false,
    )

    expect(rlpx['_peersLRU'].has(key)).toBe(true)

    const dialed: PeerInfo[] = []
    rlpx['_connectToPeer'] = (p: PeerInfo) => {
      dialed.push(p)
    }

    vi.advanceTimersByTime(TOO_MANY_PEERS_DIAL_HOLD_MS * 10)
    rlpx['_onDiscoveredPeer'](target)
    expect(dialed).toHaveLength(0)
  })

  it('releases eth-only and non-snap peers after hold when snap/1 is NOT mounted (default ETHY/0 boot)', () => {
    vi.useFakeTimers()
    const rlpx = createRlpx([ETH.eth71, ETHY.ethy0])
    open.push(rlpx)

    const cases = [
      { id: 101, clientId: 'Nethermind/v1.31.0' },
      { id: 102, clientId: 'eri' + 'gon/v3.0.0/linux-amd64' },
      { id: 103, clientId: 'Reth/v1.2.0/linux-amd64' },
    ]
    const dialed: PeerInfo[] = []
    rlpx['_connectToPeer'] = (p: PeerInfo) => {
      dialed.push(p)
    }

    for (const c of cases) {
      const target = peer(c.id)
      const key = bytesToUnprefixedHex(target.id!)
      rlpx['_peersLRU'].set(key, true)
      rlpx._handlePeerDisconnect(
        {
          getId: () => target.id,
          getHelloMessage: () => ({ clientId: c.clientId }),
          getProtocols: () => [{ constructor: { name: 'ETH' } }],
        } as never,
        DISCONNECT_REASON.TOO_MANY_PEERS,
        false,
      )
      expect(rlpx['_peersLRU'].has(key)).toBe(false)
      rlpx['_onDiscoveredPeer'](target)
    }
    expect(dialed).toHaveLength(0)

    vi.advanceTimersByTime(TOO_MANY_PEERS_DIAL_HOLD_MS + 1)
    for (const c of cases) {
      rlpx['_onDiscoveredPeer'](peer(c.id))
    }
    expect(dialed).toHaveLength(3)
  })

  it('always keeps scout crawlers in LRU even when snap/1 is not mounted', () => {
    vi.useFakeTimers()
    const rlpx = createRlpx([ETH.eth71, ETHY.ethy0])
    open.push(rlpx)
    const target = peer(105)
    const key = bytesToUnprefixedHex(target.id!)
    rlpx['_peersLRU'].set(key, true)

    rlpx._handlePeerDisconnect(
      {
        getId: () => target.id,
        getHelloMessage: () => ({ clientId: 'enr' + 'scout/v0.1' }),
        getProtocols: () => [{ constructor: { name: 'ETH' } }],
      } as never,
      DISCONNECT_REASON.DISCONNECT_REQUESTED,
      false,
    )

    expect(rlpx['_peersLRU'].has(key)).toBe(true)
    expect(rlpx['_crawlerBan'].has(key)).toBe(true)

    // Crawler ban survives applyNetworkProfile snap1 capability changes.
    rlpx.applyNetworkProfile({
      capabilities: ['eth71', 'ethy0', 'snap1'],
      maxPeers: 12,
      discoveryMode: 'active',
      ethyDiscoveryTag: true,
    })
    const dialed: PeerInfo[] = []
    rlpx['_connectToPeer'] = (p: PeerInfo) => {
      dialed.push(p)
    }
    rlpx['_onDiscoveredPeer'](target)
    expect(dialed).toHaveLength(0)
  })

  it('holds redial for dial-hold window after CLIENT_QUITTING instead of immediate retry', () => {
    vi.useFakeTimers()
    const rlpx = createRlpx([ETH.eth71, ETHY.ethy0])
    open.push(rlpx)
    const target = peer(106)
    const key = bytesToUnprefixedHex(target.id!)
    rlpx['_peersLRU'].set(key, true)

    rlpx._handlePeerDisconnect(
      {
        getId: () => target.id,
        getHelloMessage: () => ({ clientId: 'Geth/v1.17.7' }),
        getProtocols: () => [{ constructor: { name: 'ETH' } }],
      } as never,
      DISCONNECT_REASON.CLIENT_QUITTING,
      false,
    )

    const dialed: PeerInfo[] = []
    rlpx['_connectToPeer'] = (p: PeerInfo) => {
      dialed.push(p)
    }
    rlpx['_onDiscoveredPeer'](target)
    expect(dialed).toHaveLength(0)

    vi.advanceTimersByTime(TOO_MANY_PEERS_DIAL_HOLD_MS + 1)
    rlpx['_onDiscoveredPeer'](target)
    expect(dialed).toHaveLength(1)
  })

  it('clears peersLRU when snap1 capability changes in applyNetworkProfile', () => {
    const rlpx = createRlpx([ETH.eth71, SNAP.snap])
    open.push(rlpx)
    const key = bytesToUnprefixedHex(peer(110).id!)
    rlpx['_peersLRU'].set(key, true)

    rlpx.applyNetworkProfile({
      capabilities: ['eth71', 'ethy0'],
      maxPeers: 12,
      discoveryMode: 'active',
      ethyDiscoveryTag: true,
    })

    expect(rlpx['_peersLRU'].has(key)).toBe(false)
  })

  it('doubles TOO_MANY_PEERS dial hold on consecutive rejections up to cap', () => {
    vi.useFakeTimers()
    const rlpx = createRlpx([ETH.eth71, ETHY.ethy0])
    open.push(rlpx)
    const target = peer(111)
    const dialed: PeerInfo[] = []
    rlpx['_connectToPeer'] = (p: PeerInfo) => {
      dialed.push(p)
    }

    const reject = () => {
      rlpx._handlePeerDisconnect(
        {
          getId: () => target.id,
          getHelloMessage: () => ({ clientId: 'Geth/v1.17.7' }),
          getProtocols: () => [{ constructor: { name: 'ETH' } }],
        } as never,
        DISCONNECT_REASON.TOO_MANY_PEERS,
        false,
      )
    }

    // 1st rejection: 1x hold (60s)
    reject()
    vi.advanceTimersByTime(TOO_MANY_PEERS_DIAL_HOLD_MS + 1)
    rlpx['_onDiscoveredPeer'](target)
    expect(dialed).toHaveLength(1)

    // 2nd consecutive rejection: 2x hold (120s)
    reject()
    vi.advanceTimersByTime(TOO_MANY_PEERS_DIAL_HOLD_MS + 1)
    rlpx['_onDiscoveredPeer'](target)
    expect(dialed).toHaveLength(1)
    vi.advanceTimersByTime(TOO_MANY_PEERS_DIAL_HOLD_MS)
    rlpx['_onDiscoveredPeer'](target)
    expect(dialed).toHaveLength(2)

    // Repeated rejections cap at MAX_TOO_MANY_PEERS_DIAL_HOLD_MS
    reject()
    reject()
    reject()
    vi.advanceTimersByTime(MAX_TOO_MANY_PEERS_DIAL_HOLD_MS - 10)
    rlpx['_onDiscoveredPeer'](target)
    expect(dialed).toHaveLength(2)
    vi.advanceTimersByTime(20)
    rlpx['_onDiscoveredPeer'](target)
    expect(dialed).toHaveLength(3)
  })

  it('bans rotating-ID scout crawlers by non-loopback IP address', () => {
    const rlpx = createRlpx([ETH.eth71, ETHY.ethy0])
    open.push(rlpx)
    const first = { ...peer(112), address: '146.190.132.182' }
    const secondDifferentId = { ...peer(113), address: '146.190.132.182' }

    rlpx._handlePeerDisconnect(
      {
        getId: () => first.id,
        getHelloMessage: () => ({ clientId: 'enr' + 'scout/v0.1' }),
        getProtocols: () => [{ constructor: { name: 'ETH' } }],
        endpointTcp: () => ({ address: '::ffff:146.190.132.182', tcpPort: 40418 }),
      } as never,
      DISCONNECT_REASON.DISCONNECT_REQUESTED,
      false,
    )

    expect(rlpx['_crawlerIpBan'].has('146.190.132.182')).toBe(true)

    const dialed: PeerInfo[] = []
    rlpx['_connectToPeer'] = (p: PeerInfo) => {
      dialed.push(p)
    }
    rlpx['_onDiscoveredPeer'](secondDifferentId)
    expect(dialed).toHaveLength(0)

    let destroyed = false
    rlpx._onConnect(
      {
        remoteAddress: '::ffff:146.190.132.182',
        remotePort: 40419,
        destroy: () => {
          destroyed = true
        },
      } as never,
      null,
    )
    expect(destroyed).toBe(true)
  })

  it('allows higher outbound pending dial concurrency during cold warmup (< 3 peers)', () => {
    const rlpx = createRlpx([ETH.eth71, ETHY.ethy0])
    open.push(rlpx)
    for (let i = 0; i < 10; i++) {
      rlpx['_pendingDials'].set(`p${i}`, {} as never)
    }
    expect(rlpx._canStartOutboundDial()).toBe(true)
    for (let i = 10; i < 16; i++) {
      rlpx['_pendingDials'].set(`p${i}`, {} as never)
    }
    expect(rlpx._canStartOutboundDial()).toBe(false)
  })

  it('keeps high outbound dial concurrency while under-peered (< 8 peers or < 6 snap peers)', () => {
    const rlpx = createRlpx([ETH.eth71, ETHY.ethy0, SNAP.snap])
    open.push(rlpx)
    // Simulate 4 connected non-SNAP eth peers (e.g. Reth)
    rlpx['_connectedPeerCount'] = () => 4
    rlpx['_connectedSnapPeerCount'] = () => 0
    for (let i = 0; i < 10; i++) {
      rlpx['_pendingDials'].set(`p${i}`, {} as never)
    }
    expect(rlpx._canStartOutboundDial()).toBe(true)

    // Even with 8 peers and 2 SNAP peers, keep high concurrency until 6 SNAP peers are connected
    rlpx['_connectedPeerCount'] = () => 8
    rlpx['_connectedSnapPeerCount'] = () => 2
    expect(rlpx._canStartOutboundDial()).toBe(true)

    // Once >= 8 peers and >= 6 SNAP peers are connected, outbound pending dial concurrency drops to steady cap (8)
    rlpx['_connectedSnapPeerCount'] = () => 6
    expect(rlpx._canStartOutboundDial()).toBe(false)
  })

  it('blocks wrong-chain session-banned peers even on priority connect()', async () => {
    const rlpx = createRlpx([ETH.eth71, SNAP.snap])
    open.push(rlpx)
    const alien = peer(141)
    rlpx.banWrongChainPeer(alien.id!)

    const dialed: PeerInfo[] = []
    rlpx['_connectToPeer'] = (p: PeerInfo) => {
      dialed.push(p)
    }
    rlpx['_onDiscoveredPeer'](alien)
    expect(dialed).toHaveLength(0)

    await rlpx.connect(alien, { priority: true })
    expect(rlpx['_pendingDials'].size).toBe(0)
  })

  it('retains and redials non-DPT DNS peers rejected with TOO_MANY_PEERS once their hold expires', () => {
    vi.useFakeTimers()
    const rlpx = createRlpx([ETH.eth71, SNAP.snap])
    open.push(rlpx)
    const dnsPeer: PeerInfo = { ...peer(142), chainDirectory: true }
    const dialed: PeerInfo[] = []
    rlpx['_connectToPeer'] = (p: PeerInfo) => {
      if (p.id !== undefined) {
        rlpx['_dialedPeerInfo'].set(bytesToUnprefixedHex(p.id), p)
      }
      dialed.push(p)
    }

    // Initial dial from DNS discovery (no DPT k-bucket entry)
    rlpx['_onDiscoveredPeer'](dnsPeer)
    expect(dialed).toHaveLength(1)

    // Remote SNAP peer rejects with TOO_MANY_PEERS
    rlpx._handlePeerDisconnect(
      {
        getId: () => dnsPeer.id,
        getHelloMessage: () => ({ clientId: 'Nethermind/v2.3.0' }),
        getProtocols: () => [{ constructor: { name: 'ETH' } }, { constructor: { name: 'SNAP' } }],
      } as never,
      DISCONNECT_REASON.TOO_MANY_PEERS,
      false,
    )

    // Before hold expires, refill must not redial
    rlpx._refillConnections()
    expect(dialed).toHaveLength(1)

    // Once SNAP TOO_MANY_PEERS hold (30s) expires, refill redials the remembered peer automatically
    vi.advanceTimersByTime(SNAP_TOO_MANY_PEERS_DIAL_HOLD_MS + 1)
    rlpx._refillConnections()
    expect(dialed).toHaveLength(2)
  })

  it('re-enqueues verified DPT peers immediately when snap1 activates in applyNetworkProfile', () => {
    const rlpx = createRlpx([ETH.eth71, ETHY.ethy0])
    open.push(rlpx)
    const dptPeer = peer(114)
    const key = bytesToUnprefixedHex(dptPeer.id!)
    rlpx['_peersLRU'].set(key, true)
    const dialed: PeerInfo[] = []
    rlpx['_connectToPeer'] = (p: PeerInfo) => {
      dialed.push(p)
    }
    rlpx['_dpt'] = {
      getPeers: () => [dptPeer],
      setDiscoveryMode: () => {},
      setEthyDiscoveryTag: () => {},
    } as never

    rlpx.applyNetworkProfile({
      capabilities: ['eth71', 'ethy0', 'snap1'],
      maxPeers: 20,
      discoveryMode: 'active',
      ethyDiscoveryTag: true,
    })

    expect(dialed.some((p) => p.id !== undefined && bytesToUnprefixedHex(p.id) === key)).toBe(true)
  })

  it('clears stale warmup dial holds when snap1 activates in applyNetworkProfile', () => {
    vi.useFakeTimers()
    const rlpx = createRlpx([ETH.eth71, ETHY.ethy0])
    open.push(rlpx)
    const dptPeer = peer(115)
    const key = bytesToUnprefixedHex(dptPeer.id!)
    rlpx['_peerDialHoldUntil'].set(key, Date.now() + MAX_TOO_MANY_PEERS_DIAL_HOLD_MS)
    rlpx['_peerTooManyPeersCount'].set(key, 5)
    const dialed: PeerInfo[] = []
    rlpx['_connectToPeer'] = (p: PeerInfo) => {
      dialed.push(p)
    }
    rlpx['_dpt'] = {
      getPeers: () => [dptPeer],
      setDiscoveryMode: () => {},
      setEthyDiscoveryTag: () => {},
    } as never

    rlpx.applyNetworkProfile({
      capabilities: ['eth71', 'ethy0', 'snap1'],
      maxPeers: 20,
      discoveryMode: 'active',
      ethyDiscoveryTag: true,
    })

    expect(rlpx['_peerDialHoldUntil'].has(key)).toBe(false)
    expect(rlpx['_peerTooManyPeersCount'].has(key)).toBe(false)
    expect(dialed.some((p) => p.id !== undefined && bytesToUnprefixedHex(p.id) === key)).toBe(true)
  })

  it('uses gentler TOO_MANY_PEERS backoff for snap/1-negotiating peers when snap1 is wanted', () => {
    vi.useFakeTimers()
    const rlpx = createRlpx([ETH.eth71, ETHY.ethy0, SNAP.snap])
    open.push(rlpx)
    const target = peer(116)
    const dialed: PeerInfo[] = []
    rlpx['_connectToPeer'] = (p: PeerInfo) => {
      dialed.push(p)
    }

    const rejectSnap = () => {
      rlpx._handlePeerDisconnect(
        {
          getId: () => target.id,
          getHelloMessage: () => ({ clientId: 'Nethermind/v2.2.2' }),
          getProtocols: () => [{ constructor: { name: 'ETH' } }, { constructor: { name: 'SNAP' } }],
        } as never,
        DISCONNECT_REASON.TOO_MANY_PEERS,
        false,
      )
    }

    // 1st rejection: 30s (half of non-SNAP 60s)
    rejectSnap()
    vi.advanceTimersByTime(SNAP_TOO_MANY_PEERS_DIAL_HOLD_MS + 1)
    rlpx['_onDiscoveredPeer'](target)
    expect(dialed).toHaveLength(1)

    // Repeated rejections cap at MAX_SNAP_TOO_MANY_PEERS_DIAL_HOLD_MS (120s)
    rejectSnap()
    rejectSnap()
    rejectSnap()
    vi.advanceTimersByTime(MAX_SNAP_TOO_MANY_PEERS_DIAL_HOLD_MS - 10)
    rlpx['_onDiscoveredPeer'](target)
    expect(dialed).toHaveLength(1)
    vi.advanceTimersByTime(20)
    rlpx['_onDiscoveredPeer'](target)
    expect(dialed).toHaveLength(2)
  })

  it('holds unreachable peers for DIAL_FAILURE_HOLD_MS after TCP dial failure', async () => {
    vi.useFakeTimers()
    const rlpx = createRlpx([ETH.eth71, SNAP.snap])
    open.push(rlpx)
    const target = peer(121)
    const key = bytesToUnprefixedHex(target.id!)
    rlpx['_peersLRU'].set(key, true)

    vi.spyOn(rlpx, 'connect').mockRejectedValueOnce(
      Object.assign(new Error('Connection timeout'), { code: 'ETIMEDOUT' }),
    )
    rlpx['_connectToPeer'](target)
    await Promise.resolve()
    await Promise.resolve()

    expect(rlpx['_peersLRU'].has(key)).toBe(false)
    const holdUntil = rlpx['_peerDialHoldUntil'].get(key)
    expect(holdUntil).toBeDefined()
    expect(holdUntil! - Date.now()).toBeGreaterThanOrEqual(DIAL_FAILURE_HOLD_MS - 100)

    const dialed: PeerInfo[] = []
    rlpx['_connectToPeer'] = (p: PeerInfo) => {
      dialed.push(p)
    }
    vi.advanceTimersByTime(TOO_MANY_PEERS_DIAL_HOLD_MS + 1)
    rlpx['_onDiscoveredPeer'](target)
    expect(dialed).toHaveLength(0)

    vi.advanceTimersByTime(DIAL_FAILURE_HOLD_MS)
    rlpx['_onDiscoveredPeer'](target)
    expect(dialed).toHaveLength(1)
  })

  it('reseeds ready DPT k-bucket peers on refill after TOO_MANY_PEERS hold expires', () => {
    vi.useFakeTimers()
    const target = {
      ...peer(144),
      ethForkId: { forkHash: '0x6c1d9423', nextFork: 0n },
    }
    const key = bytesToUnprefixedHex(target.id!)
    const mockDpt = {
      events: { on: vi.fn(), off: vi.fn() },
      getPeers: () => [target],
      banPeer: vi.fn(),
      setDiscoveryMode: vi.fn(),
      setEthyDiscoveryTag: vi.fn(),
      destroy: vi.fn(),
    }
    const rlpx = new RLPx(privateKey, {
      timeout: 1000,
      maxPeers: 25,
      capabilities: [ETH.eth71],
      common: new Common({ chain: Mainnet }),
      dpt: mockDpt as never,
    })
    open.push(rlpx)

    const dialed: PeerInfo[] = []
    rlpx['_connectToPeer'] = (p: PeerInfo) => {
      dialed.push(p)
    }

    // Peer already tried once and rejected with TOO_MANY_PEERS; DPT will not re-emit peer:new.
    rlpx['_peersLRU'].set(key, true)
    rlpx._handlePeerDisconnect(
      {
        getId: () => target.id,
        getHelloMessage: () => ({ clientId: 'Geth/v1.15.0' }),
      } as never,
      DISCONNECT_REASON.TOO_MANY_PEERS,
      false,
    )

    // Still inside hold window -> refill must not redial.
    rlpx._refillConnections()
    expect(dialed).toHaveLength(0)

    // After hold expires -> refill reseeds from DPT k-bucket automatically.
    vi.advanceTimersByTime(TOO_MANY_PEERS_DIAL_HOLD_MS + 1)
    rlpx._refillConnections()
    expect(dialed).toHaveLength(1)
    expect(bytesToUnprefixedHex(dialed[0].id!)).toBe(key)
  })

  it('sustains dials across 20 simulated minutes of 50-peer TOO_MANY_PEERS/timeout churn and connects when 1 slot opens', () => {
    vi.useFakeTimers()
    const pool: PeerInfo[] = Array.from({ length: 50 }, (_, i) => ({
      id: new Uint8Array(32).fill(i + 1),
      address: `10.0.0.${i + 1}`,
      udpPort: 30303,
      tcpPort: 30303,
      ethForkId: { forkHash: '0x6c1d9423', nextFork: 0n },
    }))
    const openKey = bytesToUnprefixedHex(pool[49].id!)
    const mockDpt = {
      events: { on: vi.fn(), off: vi.fn() },
      getPeers: () => pool,
      banPeer: vi.fn(),
      setDiscoveryMode: vi.fn(),
      setEthyDiscoveryTag: vi.fn(),
      destroy: vi.fn(),
    }
    const rlpx = new RLPx(privateKey, {
      timeout: 1000,
      maxPeers: 25,
      capabilities: [ETH.eth71],
      common: new Common({ chain: Mainnet }),
      dpt: mockDpt as never,
    })
    open.push(rlpx)

    let slotOpen = false
    let connectedOpenPeer = false
    let totalDials = 0
    let lateMinuteDials = 0
    const startMs = Date.now()

    rlpx['_connectToPeer'] = (p: PeerInfo) => {
      totalDials++
      const elapsedMs = Date.now() - startMs
      if (elapsedMs >= 15 * 60_000) lateMinuteDials++
      const key = bytesToUnprefixedHex(p.id!)
      if (slotOpen && key === openKey) {
        connectedOpenPeer = true
        return
      }
      // Half reject with TOO_MANY_PEERS, half simulate TCP failure hold
      if ((p.id![0] ?? 0) % 2 === 0) {
        rlpx._handlePeerDisconnect(
          {
            getId: () => p.id,
            getHelloMessage: () => ({ clientId: 'Nethermind/v2.2.2' }),
          } as never,
          DISCONNECT_REASON.TOO_MANY_PEERS,
          false,
        )
      } else {
        rlpx['_peersLRU'].delete(key)
        rlpx['_peerDialHoldUntil'].set(key, Date.now() + DIAL_FAILURE_HOLD_MS)
      }
    }

    // Seed initial discovery once (DPT k-buckets will not re-emit peer:new afterwards).
    for (const p of pool) rlpx['_onDiscoveredPeer'](p)

    // Simulate 20 minutes of full-network rejection in 10s steps.
    for (let sec = 0; sec < 20 * 60; sec += 10) {
      vi.advanceTimersByTime(10_000)
      rlpx._refillConnections()
    }
    expect(totalDials).toBeGreaterThan(100)
    // Dial pipeline must remain alive in minutes 15..20 (never starve to 0 dials).
    expect(lateMinuteDials).toBeGreaterThan(10)

    // Now 1 peer opens a slot -> RLPx must redial and connect within one max hold cycle.
    slotOpen = true
    for (let sec = 0; sec < 11 * 60 && !connectedOpenPeer; sec += 10) {
      vi.advanceTimersByTime(10_000)
      rlpx._refillConnections()
    }
    expect(connectedOpenPeer).toBe(true)
  })
})
