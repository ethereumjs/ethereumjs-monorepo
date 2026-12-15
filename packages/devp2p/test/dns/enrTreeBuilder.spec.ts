import { hexToBytes } from '@ethereumjs/util'
import { secp256k1 } from '@noble/curves/secp256k1.js'
import { base32 } from '@scure/base'
import { assert, describe, it } from 'vitest'

import { DNS } from '../../src/dns/dns.ts'
import { ENR } from '../../src/dns/enr.ts'
import {
  buildEip1459Tree,
  encodeEnrRecord,
  formatEnrTreeZone,
} from '../../src/dns/enrTreeBuilder.ts'
import { genPrivateKey } from '../../src/util.ts'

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

  it('handles multi-level trees (>64 records) without orphaning branches and keeps every TXT <= 255 chars', async () => {
    const records = Array.from({ length: 80 }, (_, i) =>
      encodeEnrRecord(genPrivateKey(), {
        address: `203.0.113.${i + 1}`,
        udpPort: 30303,
        tcpPort: 30303,
      }),
    )
    const built = buildEip1459Tree({
      domain,
      privateKey,
      records,
      seq: 2,
      links: ['enrtree://AAAA@one.test', 'enrtree://BBBB@two.test'],
    })
    for (const value of Object.values(built.txtRecords)) {
      assert.isTrue(value.length <= 255, `TXT length ${value.length} exceeded 255`)
    }
    const resolveTxt = async (hostname: string): Promise<string[][]> => {
      for (const [sub, value] of Object.entries(built.txtRecords)) {
        const full = sub === domain ? domain : `${sub}.${domain}`
        if (full === hostname) return [[value]]
      }
      return []
    }
    const dns = new DNS({ resolveTxt })
    const discovered = new Set<string>()
    for (let attempt = 0; attempt < 8 && discovered.size < 80; attempt++) {
      const batch = await dns.getPeers(80, [built.treeUrl])
      for (const p of batch) {
        if (p.address !== undefined) discovered.add(p.address)
      }
    }
    assert.equal(discovered.size, 80)
  })

  it('rejects tampered root signature and formats zone root without duplicating domain', () => {
    const built = buildEip1459Tree({
      domain,
      privateKey,
      records: [],
      seq: 3,
    })
    const wrongPub = base32.encode(secp256k1.getPublicKey(genPrivateKey(), true)).replace(/=/g, '')
    assert.throws(() => ENR.parseAndVerifyRoot(built.rootRecord, wrongPub))

    const zone = formatEnrTreeZone(domain, built.txtRecords)
    assert.include(zone, `${domain}. IN TXT "enrtree-root:v1`)
    assert.notInclude(zone, `${domain}.${domain}.`)
  })

  it('escapes and splits zone TXT values, and rejects input that could add records', () => {
    const zone = formatEnrTreeZone(domain, {
      [domain]: 'a"b\\c',
      SUB: 'x'.repeat(300),
      EMPTY: '',
    })
    assert.include(zone, `${domain}. IN TXT "a\\"b\\\\c"\n`)
    assert.include(zone, `SUB.${domain}. IN TXT "${'x'.repeat(255)}" "${'x'.repeat(45)}"\n`)
    assert.include(zone, `EMPTY.${domain}. IN TXT ""\n`)

    // A newline would end the TXT line and start a new record (here, an NS takeover).
    assert.throws(
      () => formatEnrTreeZone(domain, { SUB: `enr:x"\nevil.${domain}. IN NS attacker.example.` }),
      /printable ASCII/,
    )
    assert.throws(() => formatEnrTreeZone(domain, { 'SUB\nevil': 'x' }), /Invalid TXT record name/)
    assert.throws(() => formatEnrTreeZone(`${domain} IN NS x`, {}), /Invalid zone domain/)
  })
})
