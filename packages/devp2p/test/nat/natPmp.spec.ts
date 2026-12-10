import * as dgram from 'node:dgram'
import { assert, describe, it } from 'vitest'

import { NatPmpMapper } from '../../src/nat/natPmp.ts'

import type { NatPmpSend } from '../../src/nat/natPmp.ts'

/** RFC 6886 §3.2 External Address response: [ver=0, op=128, result(u16), epoch(u32), ip(4B)] */
function externalIpResponse(octets: [number, number, number, number], resultCode = 0): Uint8Array {
  const buf = new Uint8Array(12)
  buf[0] = 0
  buf[1] = 128
  buf[2] = (resultCode >>> 8) & 0xff
  buf[3] = resultCode & 0xff
  // Non-zero epoch seconds in bytes 4..7 so reading wrong offset is immediately caught!
  buf[4] = 0x00
  buf[5] = 0x01
  buf[6] = 0x51
  buf[7] = 0x80
  buf[8] = octets[0]
  buf[9] = octets[1]
  buf[10] = octets[2]
  buf[11] = octets[3]
  return buf
}

/** RFC 6886 §3.3 Mapping response: [ver=0, op=128+reqOp, result(u16), epoch(u32), intPort(u16), extPort(u16), lifetime(u32)] */
function mapPortResponse(
  reqOp: number,
  internalPort: number,
  externalPort: number,
  resultCode = 0,
  lifetime = 3600,
): Uint8Array {
  const buf = new Uint8Array(16)
  buf[0] = 0
  buf[1] = 128 + reqOp
  buf[2] = (resultCode >>> 8) & 0xff
  buf[3] = resultCode & 0xff
  buf[4] = 0x00
  buf[5] = 0x01
  buf[6] = 0x51
  buf[7] = 0x80
  buf[8] = (internalPort >>> 8) & 0xff
  buf[9] = internalPort & 0xff
  buf[10] = (externalPort >>> 8) & 0xff
  buf[11] = externalPort & 0xff
  buf[12] = (lifetime >>> 24) & 0xff
  buf[13] = (lifetime >>> 16) & 0xff
  buf[14] = (lifetime >>> 8) & 0xff
  buf[15] = lifetime & 0xff
  return buf
}

describe('[Devp2p/NAT]: NatPmpMapper', () => {
  it('maps RFC 6886 external address and TCP/UDP ports and deletes on stop', async () => {
    const sent: Uint8Array[] = []
    const send: NatPmpSend = async (_gw, payload) => {
      sent.push(payload)
      if (payload.length === 2 && payload[1] === 0) {
        return externalIpResponse([203, 0, 113, 55])
      }
      const op = payload[1]!
      const internalPort = (payload[4]! << 8) | payload[5]!
      const requestedExt = (payload[6]! << 8) | payload[7]!
      const lifetime =
        ((payload[8]! << 24) >>> 0) + (payload[9]! << 16) + (payload[10]! << 8) + payload[11]!
      if (lifetime === 0) {
        return mapPortResponse(op, internalPort, 0, 0, 0)
      }
      assert.equal(requestedExt, internalPort)
      return mapPortResponse(op, internalPort, 40001)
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
    const deletePackets = sent.filter(
      (p) => p.length === 12 && p[8] === 0 && p[9] === 0 && p[10] === 0 && p[11] === 0,
    )
    assert.equal(deletePackets.length, 2)
  })

  it('fails cleanly when 16-bit result code in byte 3 is non-zero or external IP is private', async () => {
    // Non-zero error code in low byte (RFC 6886 error 3 = Network Failure)
    const sendErr: NatPmpSend = async (_gw, payload) => {
      if (payload.length === 2) return externalIpResponse([203, 0, 113, 55])
      return mapPortResponse(payload[1]!, 30303, 0, 3)
    }
    const mapper1 = new NatPmpMapper({
      gateway: '192.168.1.1',
      internalTcpPort: 30303,
      internalUdpPort: 30303,
      send: sendErr,
    })
    assert.equal(await mapper1.start(new AbortController().signal), undefined)

    // Double-NAT private external IP returned by gateway must be rejected
    const sendPriv: NatPmpSend = async (_gw, payload) => {
      if (payload.length === 2) return externalIpResponse([10, 0, 0, 1])
      return mapPortResponse(payload[1]!, 30303, 30303)
    }
    const mapper2 = new NatPmpMapper({
      gateway: '192.168.1.1',
      internalTcpPort: 30303,
      internalUdpPort: 30303,
      send: sendPriv,
    })
    assert.equal(await mapper2.start(new AbortController().signal), undefined)
  })

  it('returns immediately when gateway is empty or send rejects', async () => {
    const mapperEmpty = new NatPmpMapper({
      gateway: '',
      internalTcpPort: 30303,
      internalUdpPort: 30303,
    })
    assert.equal(await mapperEmpty.start(new AbortController().signal), undefined)

    const mapperErr = new NatPmpMapper({
      gateway: '192.168.1.1',
      internalTcpPort: 30303,
      internalUdpPort: 30303,
      send: async () => {
        throw new Error('no gateway')
      },
    })
    assert.equal(await mapperErr.start(new AbortController().signal), undefined)
  })

  it('round-trips with a local ephemeral-port UDP responder on 127.0.0.1', async () => {
    const server = dgram.createSocket('udp4')
    await new Promise<void>((resolve) => server.bind(0, '127.0.0.1', resolve))
    const gwPort = server.address().port
    server.on('message', (msg, rinfo) => {
      if (msg.length === 2) {
        server.send(externalIpResponse([203, 0, 113, 60]), rinfo.port, rinfo.address)
        return
      }
      const op = msg[1]!
      const intPort = (msg[4]! << 8) | msg[5]!
      if (op === 2 || op === 1) {
        server.send(mapPortResponse(op, intPort, 30303), rinfo.port, rinfo.address)
      }
    })
    try {
      const mapper = new NatPmpMapper({
        gateway: '127.0.0.1',
        gatewayPort: gwPort,
        internalTcpPort: 30303,
        internalUdpPort: 30303,
      })
      const res = await mapper.start(new AbortController().signal)
      assert.ok(res !== undefined)
      assert.equal(res!.externalIp, '203.0.113.60')
      assert.equal(res!.mappedTcpPort, 30303)
      assert.equal(res!.mappedUdpPort, 30303)
      await mapper.stop()
    } finally {
      server.close()
    }
  })
})
