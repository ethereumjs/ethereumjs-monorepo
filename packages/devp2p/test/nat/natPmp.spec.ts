import * as dgram from 'node:dgram'

import { assert, describe, it } from 'vitest'

import { NatPmpMapper } from '../../src/nat/natPmp.ts'
import type { NatPmpSend } from '../../src/nat/natPmp.ts'

function externalIpResponse(octets: [number, number, number, number]): Uint8Array {
  return new Uint8Array([0, 128, 0, 0, octets[0], octets[1], octets[2], octets[3], 0, 0, 0, 0])
}

function mapPortResponse(externalPort: number, resultCode = 0): Uint8Array {
  const buf = new Uint8Array(16)
  buf[0] = 0
  buf[1] = 128
  buf[2] = resultCode
  buf[8] = (externalPort >>> 24) & 0xff
  buf[9] = (externalPort >>> 16) & 0xff
  buf[10] = (externalPort >>> 8) & 0xff
  buf[11] = externalPort & 0xff
  return buf
}

describe('[Devp2p/NAT]: NatPmpMapper', () => {
  it('maps external address and TCP/UDP ports via injectable send', async () => {
    const send: NatPmpSend = async (_gw, payload) => {
      if (payload.length === 2) return externalIpResponse([203, 0, 113, 55])
      if (payload[1] === 2) return mapPortResponse(40001)
      if (payload[1] === 1) return mapPortResponse(40001)
      return mapPortResponse(0, 2)
    }
    const mapper = new NatPmpMapper({
      gateway: '192.168.1.1',
      internalTcpPort: 30303,
      internalUdpPort: 30303,
      send,
    })
    const res = await mapper.start(new AbortController().signal)
    assert.ok(res !== undefined)
    assert.equal(res!.externalIp, '203.0.113.55')
    assert.equal(res!.mappedTcpPort, 40001)
    assert.equal(res!.mappedUdpPort, 40001)
    assert.equal(res!.source, 'pmp')
    await mapper.stop()
  })

  it('fails cleanly when map result code is non-zero', async () => {
    const send: NatPmpSend = async (_gw, payload) => {
      if (payload.length === 2) return externalIpResponse([10, 0, 0, 1])
      return mapPortResponse(0, 3)
    }
    const mapper = new NatPmpMapper({
      gateway: '192.168.1.1',
      internalTcpPort: 30303,
      internalUdpPort: 30303,
      send,
    })
    const res = await mapper.start(new AbortController().signal)
    assert.equal(res, undefined)
  })

  it('returns immediately when gateway send rejects', async () => {
    const send: NatPmpSend = async () => {
      throw new Error('no gateway')
    }
    const mapper = new NatPmpMapper({
      gateway: '',
      internalTcpPort: 30303,
      internalUdpPort: 30303,
      send,
    })
    const res = await mapper.start(new AbortController().signal)
    assert.equal(res, undefined)
  })

  it('round-trips with a local UDP responder on 127.0.0.1', async () => {
    const server = dgram.createSocket('udp4')
    await new Promise<void>((resolve) => server.bind(5351, '127.0.0.1', resolve))
    server.on('message', (msg, rinfo) => {
      if (msg.length === 2) {
        server.send(externalIpResponse([203, 0, 113, 60]), rinfo.port, rinfo.address)
        return
      }
      const op = msg[1]!
      if (op === 2 || op === 1) {
        server.send(mapPortResponse(30303), rinfo.port, rinfo.address)
      }
    })
    const mapper = new NatPmpMapper({
      gateway: '127.0.0.1',
      internalTcpPort: 30303,
      internalUdpPort: 30303,
    })
    const res = await mapper.start(new AbortController().signal)
    assert.ok(res !== undefined)
    assert.equal(res!.externalIp, '203.0.113.60')
    await mapper.stop()
    server.close()
  })
})
