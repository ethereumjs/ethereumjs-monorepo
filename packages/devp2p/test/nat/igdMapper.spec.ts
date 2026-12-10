import * as dgram from 'node:dgram'
import * as http from 'node:http'

import { assert, describe, it } from 'vitest'

import { IgdMapper } from '../../src/nat/igdMapper.ts'

const deviceXml =
  '<?xml version="1.0"?><root><URLBase>http://127.0.0.1:PORT/</URLBase>' +
  '<controlURL>/ctl</controlURL></root>'

function soapEnvelope(inner: string): string {
  return (
    `<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/">` +
    `<s:Body>${inner}</s:Body></s:Envelope>`
  )
}

function mockSocketFactory(location: string) {
  return ((type: dgram.SocketType) => {
    const socket = dgram.createSocket(type)
    type SendArgs = Parameters<dgram.Socket['send']>
    const fakeSend = function (this: dgram.Socket, ...args: SendArgs): void {
      const cb =
        typeof args[args.length - 1] === 'function' ? (args.pop() as () => void) : undefined
      const reply = 'HTTP/1.1 200 OK\r\n' + `LOCATION: ${location}\r\n` + '\r\n'
      setImmediate(() => {
        this.emit('message', Buffer.from(reply), {
          address: '127.0.0.1',
          port: 1900,
          family: 'IPv4',
          size: reply.length,
        })
      })
      cb?.()
    }
    Object.assign(socket, { send: fakeSend })
    return socket
  }) as typeof dgram.createSocket
}

describe('[Devp2p/NAT]: IgdMapper', () => {
  it('accepts loopback LOCATION and maps ports', async () => {
    let port = 0
    const httpServer = http.createServer((req, res) => {
      if (req.url === '/desc.xml') {
        res.setHeader('Content-Type', 'text/xml')
        res.end(deviceXml.replace('PORT', String(port)))
        return
      }
      if (req.url === '/ctl') {
        let body = ''
        req.on('data', (c) => {
          body += c.toString()
        })
        req.on('end', () => {
          res.setHeader('Content-Type', 'text/xml')
          if (body.includes('GetExternalIPAddress')) {
            res.end(soapEnvelope('<NewExternalIPAddress>203.0.113.77</NewExternalIPAddress>'))
            return
          }
          res.end(soapEnvelope('<ok/>'))
        })
      }
    })
    await new Promise<void>((resolve) =>
      httpServer.listen(0, '127.0.0.1', () => {
        port = (httpServer.address() as { port: number }).port
        resolve()
      }),
    )
    const location = `http://127.0.0.1:${port}/desc.xml`
    const mapper = new IgdMapper({
      internalTcpPort: 30303,
      internalUdpPort: 30303,
      localHost: '127.0.0.1',
      createSocket: mockSocketFactory(location),
    })
    const res = await mapper.start(new AbortController().signal)
    assert.ok(res !== undefined)
    assert.equal(res!.externalIp, '203.0.113.77')
    assert.equal(res!.source, 'igd')
    await mapper.stop()
    httpServer.close()
  })

  it('rejects public routable LOCATION hosts', async () => {
    const mapper = new IgdMapper({
      internalTcpPort: 30303,
      internalUdpPort: 30303,
      localHost: '127.0.0.1',
      createSocket: mockSocketFactory('http://8.8.8.8:8080/desc.xml'),
    })
    const res = await mapper.start(new AbortController().signal)
    assert.equal(res, undefined)
  })

  it('rejects hostname LOCATION', async () => {
    const mapper = new IgdMapper({
      internalTcpPort: 30303,
      internalUdpPort: 30303,
      localHost: '127.0.0.1',
      createSocket: mockSocketFactory('http://myrouter.local/desc.xml'),
    })
    const res = await mapper.start(new AbortController().signal)
    assert.equal(res, undefined)
  })

  it('rejects device description with DOCTYPE', async () => {
    const mapper = new IgdMapper({
      internalTcpPort: 30303,
      internalUdpPort: 30303,
      localHost: '127.0.0.1',
      createSocket: mockSocketFactory('http://127.0.0.1:9/desc.xml'),
      httpFetch: async () => '<!DOCTYPE html><root/>',
    })
    const res = await mapper.start(new AbortController().signal)
    assert.equal(res, undefined)
  })

  it('rejects HTTP bodies larger than 64 KiB', async () => {
    let port = 0
    const httpServer = http.createServer((req, res) => {
      if (req.url === '/huge') {
        res.writeHead(200)
        res.write('x'.repeat(65 * 1024))
        res.end()
      }
    })
    await new Promise<void>((resolve) =>
      httpServer.listen(0, '127.0.0.1', () => {
        port = (httpServer.address() as { port: number }).port
        resolve()
      }),
    )
    const mapper = new IgdMapper({
      internalTcpPort: 30303,
      internalUdpPort: 30303,
      localHost: '127.0.0.1',
      createSocket: mockSocketFactory(`http://127.0.0.1:${port}/huge`),
    })
    const res = await mapper.start(new AbortController().signal)
    assert.equal(res, undefined)
    httpServer.close()
  })
})
