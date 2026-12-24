import { Common, Hardfork, Sepolia } from '@ethereumjs/common'
import { RLP } from '@ethereumjs/rlp'
import { bytesToUtf8, hexToBytes } from '@ethereumjs/util'
import { secp256k1 } from '@noble/curves/secp256k1.js'
import { keccak_256 } from '@noble/hashes/sha3.js'
import { describe, expect, it } from 'vitest'

import {
  enrPairsFromKvs,
  ethForkIdFromDiscv4Record,
  ethyCapableFromDiscv4Record,
  peerFieldsFromEnrPairs,
} from '../../src/dns/enrPeerFields.ts'
import {
  discv4ENRList,
  tcpPortFromDiscv4Enr,
  verifyDiscv4EnrRecord,
} from '../../src/dpt/discv4Enr.ts'

describe('[Devp2p/DPT]: discv4 ENR', () => {
  it('signs a v4 record with a 64-byte r || s signature the node key can verify', () => {
    const privateKey = hexToBytes(
      '0xb71c71a67e1177ad4e901695e1b4b9ee17ae16c6668d313eac2f96dbcda3f291',
    )
    const record = discv4ENRList(privateKey, {
      address: '127.0.0.1',
      udpPort: 30303,
      tcpPort: 30303,
    })
    const [signature, seq, ...pairs] = record
    const content = RLP.encode([seq, ...pairs])
    const sig = signature as Uint8Array
    // EIP-778 "v4" scheme: 64-byte signature, recovery id omitted (Geth rejects any other length)
    expect(sig.length).toBe(64)
    const ok = secp256k1.verify(
      sig,
      keccak_256(content),
      secp256k1.getPublicKey(privateKey, true),
      {
        lowS: false,
        prehash: false,
      },
    )
    expect(ok).toBe(true)
  })

  it('includes EIP-868 eth forkId and sorts all ENR keys lexicographically per EIP-778', () => {
    const privateKey = hexToBytes(
      '0xb71c71a67e1177ad4e901695e1b4b9ee17ae16c6668d313eac2f96dbcda3f291',
    )
    const common = new Common({ chain: Sepolia, hardfork: Hardfork.Osaka })
    const record = discv4ENRList(
      privateKey,
      {
        address: '203.0.113.42',
        udpPort: 30303,
        tcpPort: 30304,
      },
      { includeEthyTag: true, common },
    )
    const [signature, seq, ...pairs] = record
    const keys: string[] = []
    for (let i = 0; i < pairs.length; i += 2) {
      keys.push(bytesToUtf8(pairs[i] as Uint8Array))
    }
    expect(keys).toEqual(['eth', 'ethy', 'id', 'ip', 'secp256k1', 'tcp', 'udp'])
    expect(ethForkIdFromDiscv4Record(record)?.forkHash).toBe(common.forkHash())
    expect(ethyCapableFromDiscv4Record(record)).toBe(true)
    expect(tcpPortFromDiscv4Enr(record)).toBe(30304)

    const content = RLP.encode([seq, ...pairs])
    const sig = signature as Uint8Array
    expect(
      secp256k1.verify(
        sig.subarray(0, 64),
        keccak_256(content),
        secp256k1.getPublicKey(privateKey, true),
        { lowS: false, prehash: false },
      ),
    ).toBe(true)
  })

  it('changes seq when explicit seq option changes', () => {
    const privateKey = hexToBytes(
      '0xb71c71a67e1177ad4e901695e1b4b9ee17ae16c6668d313eac2f96dbcda3f291',
    )
    const a = discv4ENRList(
      privateKey,
      { address: '127.0.0.1', udpPort: 30303, tcpPort: 30303 },
      { seq: 1n },
    )
    const b = discv4ENRList(
      privateKey,
      { address: '127.0.0.1', udpPort: 30303, tcpPort: 30303 },
      { seq: 2n },
    )
    expect(a[1]).not.toEqual(b[1])
  })

  it('encodes ipv6 keys and peerFieldsFromEnrPairs round-trip', () => {
    const privateKey = hexToBytes(
      '0xb71c71a67e1177ad4e901695e1b4b9ee17ae16c6668d313eac2f96dbcda3f291',
    )
    const record = discv4ENRList(
      privateKey,
      { address: '203.0.113.8', udpPort: 30303, tcpPort: 30303 },
      {
        seq: 3n,
        ipv6Endpoint: { address: '2001:db8::1', tcpPort: 30304, udpPort: 30304 },
      },
    )
    expect(verifyDiscv4EnrRecord(record)).toBe(true)
    const pairs = record.slice(2)
    const fields = peerFieldsFromEnrPairs(enrPairsFromKvs(pairs as Uint8Array[]))
    expect(fields.address).toBe('203.0.113.8')
    expect(fields.ipv6).toBe('2001:db8::1')
    expect(fields.tcp6Port).toBe(30304)
    expect(fields.udp6Port).toBe(30304)

    // IPv6-only pair map falls back to ip6 for `address`
    const ipv6OnlyMap = enrPairsFromKvs(pairs as Uint8Array[])
    delete ipv6OnlyMap.ip
    const ipv6Only = peerFieldsFromEnrPairs(ipv6OnlyMap)
    expect(ipv6Only.address).toBe('2001:db8::1')
    expect(ipv6Only.ipv6).toBe('2001:db8::1')
  })
})
