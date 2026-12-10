import * as dgram from 'node:dgram'
import * as http from 'node:http'
import { assert, describe, it } from 'vitest'

import { IgdMapper } from '../../src/nat/igdMapper.ts'

/** Realistic multi-service IGD XML where Layer3Forwarding precedes WANIPConnection. */
const multiServiceDeviceXml =
  '<?xml version="1.0"?><root><URLBase>http://127.0.0.1:PORT/</URLBase>' +
  '<device><serviceList>' +
  '<service><serviceType>urn:schemas-upnp-org:service:Layer3Forwarding:1</serviceType>' +
  '<controlURL>/wrong-l3</controlURL></service>' +
  '<service><serviceType>urn:schemas-upnp-org:service:WANIPConnection:1</serviceType>' +
  '<controlURL>/wan-ctl</controlURL></service>' +
  '</serviceList></device></root>'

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
        this.emit('message', new TextEncoder().encode(reply), {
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
  it('selects WANIPConnection controlURL from multi-service XML and maps ports', async () => {
    let port = 0
    const hitUrls: string[] = []
    const httpServer = http.createServer((req, res) => {
      hitUrls.push(req.url ?? '')
      if (req.url === '/desc.xml') {
        res.setHeader('Content-Type', 'text/xml')
        res.end(multiServiceDeviceXml.replace('PORT', String(port)))
        return
      }
      if (req.url === '/wan-ctl') {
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
        return
      }
      res.writeHead(404)
      res.end()
    })
    await new Promise<void>((resolve) =>
      httpServer.listen(0, '127.0.0.1', () => {
        port = (httpServer.address() as { port: number }).port
        resolve()
      }),
    )
    try {
      const location = `http://127.0.0.1:${port}/desc.xml`
      const mapper = new IgdMapper({
        internalTcpPort: 30303,
        internalUdpPort: 30303,
        localHost: '127.0.0.1',
        createSocket: mockSocketFactory(location),
      })
      const res = await mapper.start(new AbortController().signal)
      assert.isDefined(res)
      assert.equal(res!.externalIp, '203.0.113.77')
      assert.equal(res!.mappedTcpPort, 30303)
      assert.equal(res!.mappedUdpPort, 30303)
      assert.equal(res!.source, 'igd')
      assert.isFalse(hitUrls.includes('/wrong-l3'))
      await mapper.stop()
    } finally {
      httpServer.close()
    }
  })

  it('rejects public routable, hostname, localhost, and cross-host controlURL SSRF attempts', async () => {
    for (const badLocation of [
      'http://8.8.8.8:8080/desc.xml',
      'http://myrouter.local/desc.xml',
      'http://localhost:8080/desc.xml',
      'https://127.0.0.1:8080/desc.xml',
    ]) {
      const mapper = new IgdMapper({
        internalTcpPort: 30303,
        internalUdpPort: 30303,
        localHost: '127.0.0.1',
        createSocket: mockSocketFactory(badLocation),
      })
      const res = await mapper.start(new AbortController().signal)
      assert.equal(res, undefined, `should reject ${badLocation}`)
    }

    // Cross-host controlURL inside an otherwise-valid loopback device XML must be rejected
    const crossHost = new IgdMapper({
      internalTcpPort: 30303,
      internalUdpPort: 30303,
      localHost: '127.0.0.1',
      createSocket: mockSocketFactory('http://127.0.0.1:9/desc.xml'),
      httpFetch: async () => '<root><controlURL>http://192.168.1.1:5000/ctl</controlURL></root>',
    })
    assert.equal(await crossHost.start(new AbortController().signal), undefined)
  })

  it('rejects device description with DOCTYPE or ENTITY', async () => {
    for (const xml of ['<!DOCTYPE html><root/>', '<!ENTITY xxe "bad"><root/>']) {
      const mapper = new IgdMapper({
        internalTcpPort: 30303,
        internalUdpPort: 30303,
        localHost: '127.0.0.1',
        createSocket: mockSocketFactory('http://127.0.0.1:9/desc.xml'),
        httpFetch: async () => xml,
      })
      const res = await mapper.start(new AbortController().signal)
      assert.equal(res, undefined)
    }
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
    try {
      const mapper = new IgdMapper({
        internalTcpPort: 30303,
        internalUdpPort: 30303,
        localHost: '127.0.0.1',
        createSocket: mockSocketFactory(`http://127.0.0.1:${port}/huge`),
      })
      const res = await mapper.start(new AbortController().signal)
      assert.equal(res, undefined)
    } finally {
      httpServer.close()
    }
  })
})
