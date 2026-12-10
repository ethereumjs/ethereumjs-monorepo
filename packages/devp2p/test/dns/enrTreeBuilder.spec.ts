import { hexToBytes } from '@ethereumjs/util'
import { assert, describe, it } from 'vitest'

import { DNS } from '../../src/dns/dns.ts'
import { buildEip1459Tree, encodeEnrRecord } from '../../src/dns/enrTreeBuilder.ts'

describe('[Devp2p/DNS]: ENR tree builder', () => {
  const privateKey = hexToBytes(
    '0xb71c71a67e1177ad4e901695e1b4b9ee17ae16c6668d313eac2f96dbcda3f291',
  )
  const domain = 'ethy.test'

  it('round-trips through DNS.getPeers with injectable resolveTxt', async () => {
    const enr = encodeEnrRecord(privateKey, {
      address: '203.0.113.50',
      udpPort: 30303,
      tcpPort: 30303,
    })
    const built = buildEip1459Tree({
      domain,
      privateKey,
      records: [enr],
      seq: 1,
    })
    const resolveTxt = async (hostname: string): Promise<string[][]> => {
      for (const [sub, value] of Object.entries(built.txtRecords)) {
        const full = sub === domain ? domain : `${sub}.${domain}`
        if (full === hostname) return [[value]]
      }
      return []
    }
    const dns = new DNS({ resolveTxt })
    const peers = await dns.getPeers(1, [built.treeUrl])
    assert.equal(peers.length, 1)
    assert.equal(peers[0]!.address, '203.0.113.50')
    assert.equal(peers[0]!.tcpPort, 30303)
  })

  it('keeps branch TXT records within 255 characters', () => {
    const records = Array.from({ length: 12 }, (_, i) =>
      encodeEnrRecord(privateKey, {
        address: `203.0.113.${i + 1}`,
        udpPort: 30303,
        tcpPort: 30303,
      }),
    )
    const built = buildEip1459Tree({ domain, privateKey, records, seq: 2 })
    for (const value of Object.values(built.txtRecords)) {
      assert.ok(value.length <= 255)
    }
  })
})
