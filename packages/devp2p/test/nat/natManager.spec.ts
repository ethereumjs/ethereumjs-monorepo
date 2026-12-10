import { assert, describe, it, vi } from 'vitest'

import { NatManager } from '../../src/nat/natManager.ts'
import type { NatMapper, NatMappingResult } from '../../src/nat/types.ts'

class HangingMapper implements NatMapper {
  async start(_signal: AbortSignal): Promise<NatMappingResult | undefined> {
    await new Promise(() => {})
    return undefined
  }
  async stop(): Promise<void> {}
}

class QuickMapper implements NatMapper {
  async start(): Promise<NatMappingResult> {
    return {
      reachability: 'port_mapped',
      externalIp: '203.0.113.44',
      mappedTcpPort: 30303,
      mappedUdpPort: 30303,
      source: 'pmp',
    }
  }
  async stop(): Promise<void> {}
}

describe('[Devp2p/NAT]: NatManager', () => {
  it('auto settles to nat when mappers hang', async () => {
    vi.useFakeTimers()
    const mgr = new NatManager({
      config: { mode: 'auto' },
      tcpPort: 30303,
      udpPort: 30303,
      resolveGateway: () => '192.168.1.1',
      createPmp: () => new HangingMapper(),
      createIgd: () => new HangingMapper(),
    })
    const pending = mgr.start()
    vi.advanceTimersByTime(1500)
    const res = await pending
    assert.equal(res.reachability, 'nat')
    vi.useRealTimers()
  })

  it('extip pins public reachability', async () => {
    let pinned = ''
    const mgr = new NatManager({
      config: { mode: 'extip', ip: '203.0.113.10' },
      tcpPort: 30303,
      udpPort: 30303,
      hooks: {
        onPinExternalIp: (ip) => {
          pinned = ip
        },
      },
    })
    const res = await mgr.start()
    assert.equal(res.reachability, 'public')
    assert.equal(pinned, '203.0.113.10')
  })

  it('auto uses first successful mapper', async () => {
    const mgr = new NatManager({
      config: { mode: 'auto' },
      tcpPort: 30303,
      udpPort: 30303,
      createPmp: () => new QuickMapper(),
      createIgd: () => new HangingMapper(),
      resolveGateway: () => '192.168.1.1',
    })
    const res = await mgr.start()
    assert.equal(res.reachability, 'port_mapped')
    assert.equal(res.externalIp, '203.0.113.44')
  })

  it('stop finishes within budget', async () => {
    vi.useFakeTimers()
    const mgr = new NatManager({
      config: { mode: 'pmp' },
      tcpPort: 30303,
      udpPort: 30303,
      resolveGateway: () => '192.168.1.1',
      createPmp: () => new QuickMapper(),
    })
    await mgr.start()
    const pending = mgr.stop()
    vi.advanceTimersByTime(500)
    await pending
    vi.useRealTimers()
  })
})
