import { assert, describe, it } from 'vitest'

import { subnetKeyForIp } from '../../src/rlpx/subnet.ts'

describe('[Devp2p/RLPx]: subnet keys', () => {
  it('subnetKeyForIp() returns undefined for loopback', () => {
    assert.equal(subnetKeyForIp('127.0.0.1'), undefined)
    assert.equal(subnetKeyForIp('127.0.0.5'), undefined)
    assert.equal(subnetKeyForIp('::1'), undefined)
    assert.equal(subnetKeyForIp('::ffff:127.0.0.1'), undefined)
  })

  it('subnetKeyForIp() maps IPv4 to /16', () => {
    assert.equal(subnetKeyForIp('203.0.113.44'), 'v4:203.0')
    assert.equal(subnetKeyForIp('::ffff:203.0.113.44'), 'v4:203.0')
  })

  it('subnetKeyForIp() maps IPv6 to /32 prefix groups', () => {
    assert.equal(subnetKeyForIp('2001:db8:1234:5678::1'), 'v6:2001:db8')
  })
})
