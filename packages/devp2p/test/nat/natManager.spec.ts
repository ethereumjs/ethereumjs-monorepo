import { assert, describe, it, vi } from 'vitest'

import { NatManager } from '../../src/nat/natManager.ts'

import type { NatMapper, NatMappingResult } from '../../src/nat/types.ts'

class HangingMapper implements NatMapper {
  aborted = false
  async start(signal: AbortSignal): Promise<NatMappingResult | undefined> {
    await new Promise<void>((resolve) => {
      if (signal.aborted) {
        this.aborted = true
        resolve()
        return
      }
      signal.addEventListener(
        'abort',
        () => {
          this.aborted = true
          resolve()
        },
        { once: true },
      )
    })
    return undefined
  }
  async stop(): Promise<void> {}
}

class FailingMapper implements NatMapper {
  async start(): Promise<NatMappingResult | undefined> {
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
  it('auto settles to nat and aborts hanging mappers at 1500 ms', async () => {
    vi.useFakeTimers()
    const pmp = new HangingMapper()
    const igd = new HangingMapper()
    const mgr = new NatManager({
      config: { mode: 'auto' },
      tcpPort: 30303,
      udpPort: 30303,
      resolveGateway: () => '192.168.1.1',
      createPmp: () => pmp,
      createIgd: () => igd,
    })
    const pending = mgr.start()
    vi.advanceTimersByTime(1500)
    const res = await pending
    assert.equal(res.reachability, 'nat')
    assert.isTrue(pmp.aborted)
    assert.isTrue(igd.aborted)
    vi.useRealTimers()
  })

  it('auto fails fast without waiting 1500 ms when all mappers return undefined', async () => {
    const t0 = Date.now()
    const mgr = new NatManager({
      config: { mode: 'auto' },
      tcpPort: 30303,
      udpPort: 30303,
      resolveGateway: () => '192.168.1.1',
      createPmp: () => new FailingMapper(),
      createIgd: () => new FailingMapper(),
    })
    const res = await mgr.start()
    assert.equal(res.reachability, 'nat')
    assert.isBelow(Date.now() - t0, 500)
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
    await mgr.stop()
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
