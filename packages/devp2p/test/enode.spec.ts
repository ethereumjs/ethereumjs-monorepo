import { assert, describe, it } from 'vitest'

import { formatEnodeUrl, parseEnodeUrl } from '../src/index.ts'

const nodeId = '11'.repeat(64)

describe('[DevP2P/Enode]: URL codec', () => {
  it('round-trips bracketed IPv6 and discovery port', () => {
    const url = `enode://${nodeId}@[2001:db8::1]:30303?discport=30301`
    const parsed = parseEnodeUrl(url)
    assert.equal(parsed.address, '2001:db8::1')
    assert.equal(parsed.tcpPort, 30303)
    assert.equal(parsed.udpPort, 30301)
    assert.equal(formatEnodeUrl(parsed), url)
  })

  it('parses IPv4 and rejects invalid IDs and ports', () => {
    assert.equal(parseEnodeUrl(`enode://${nodeId}@127.0.0.1:30303`).address, '127.0.0.1')
    assert.throws(() => parseEnodeUrl(`enode://11@127.0.0.1:30303`), /Invalid enode URL/u)
    assert.throws(
      () => parseEnodeUrl(`enode://${nodeId}@127.0.0.1:30303?discport=0`),
      /Invalid UDP discovery port/u,
    )
    assert.throws(
      () => formatEnodeUrl({ id: new Uint8Array(64).fill(0x11), address: '[]', tcpPort: 30303 }),
      /Invalid enode address/u,
    )
    assert.throws(
      () =>
        formatEnodeUrl({
          id: new Uint8Array(64).fill(0x11),
          address: '127.0.0.1/bad',
          tcpPort: 30303,
        }),
      /Invalid enode address/u,
    )
  })
})
