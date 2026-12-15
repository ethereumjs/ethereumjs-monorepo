import { RLP } from '@ethereumjs/rlp'
import { devp2pTestData } from '@ethereumjs/testdata'
import { utf8ToBytes } from '@ethereumjs/util'
import { secp256k1 } from '@noble/curves/secp256k1.js'
import { assert, describe, it } from 'vitest'

import { ENR } from '../../src/dns/enr.ts'
import {
  decodeEthForkIdFromEnrValue,
  ethyCapableFromDiscv4Record,
  peerFieldsFromEnrPairs,
} from '../../src/dns/enrPeerFields.ts'
import { genPrivateKey, pk2id } from '../../src/util.ts'

describe('[Devp2p/DNS]: ENR peer fields', () => {
  it('peerFieldsFromEnrPairs() sets id and 1-byte tcp port', () => {
    const pk = secp256k1.getPublicKey(genPrivateKey(), true)
    const obj: Record<string, Uint8Array> = {
      secp256k1: pk,
      ip: Uint8Array.from([127, 0, 0, 1]),
      tcp: Uint8Array.from([0x50]),
      udp: Uint8Array.from([0x50, 0x50]),
    }
    const peer = peerFieldsFromEnrPairs(obj)
    assert.strictEqual(peer.address, '127.0.0.1')
    assert.strictEqual(peer.tcpPort, 80)
    assert.strictEqual(peer.udpPort, 0x5050)
    assert.deepEqual(peer.id, pk2id(pk))
  })

  it('parseAndVerifyRecord() includes node id', () => {
    const peer = ENR.parseAndVerifyRecord(devp2pTestData.dns.enr)
    assert.strictEqual(peer.id?.length, 64)
  })

  it('peerFieldsFromEnrPairs() skips missing ip without throwing', () => {
    const peer = peerFieldsFromEnrPairs({ tcp: Uint8Array.from([0x01, 0xbb]) })
    assert.strictEqual(peer.address, undefined)
    assert.strictEqual(peer.tcpPort, 443)
  })

  it('decodeEthForkIdFromEnrValue() accepts nested and flat RLP', () => {
    const fork = Uint8Array.from([0x26, 0x89, 0x56, 0xb6])
    const nested = RLP.encode([[fork, new Uint8Array()]])
    const flat = RLP.encode([fork, new Uint8Array()])
    const a = decodeEthForkIdFromEnrValue(nested)
    const b = decodeEthForkIdFromEnrValue(flat)
    assert.strictEqual(a?.forkHash, '0x268956b6')
    assert.strictEqual(b?.forkHash, '0x268956b6')
    assert.strictEqual(a?.nextFork, 0n)
  })

  it('decodeEthForkIdFromEnrValue() accepts an already-decoded ENR list', () => {
    const fork = Uint8Array.from([0x6c, 0x1d, 0x94, 0x23])
    const decoded = [[fork, new Uint8Array()]]
    const id = decodeEthForkIdFromEnrValue(decoded)
    assert.strictEqual(id?.forkHash, '0x6c1d9423')
    assert.strictEqual(id?.nextFork, 0n)
  })

  it('decodeEthForkIdFromEnrValue() returns undefined for garbage', () => {
    assert.strictEqual(decodeEthForkIdFromEnrValue(utf8ToBytes('nope')), undefined)
  })

  it('peerFieldsFromEnrPairs() marks ethyCapable for empty and non-empty ethy ENR values', () => {
    const base = {
      secp256k1: secp256k1.getPublicKey(genPrivateKey(), true),
      ip: Uint8Array.from([127, 0, 0, 1]),
      tcp: Uint8Array.from([0x50]),
    }
    const empty = peerFieldsFromEnrPairs({ ...base, ethy: new Uint8Array(0) })
    assert.strictEqual(empty.ethyCapable, true)
    const versioned = peerFieldsFromEnrPairs({ ...base, ethy: Uint8Array.from([0, 1]) })
    assert.strictEqual(versioned.ethyCapable, true)
    const absent = peerFieldsFromEnrPairs(base)
    assert.strictEqual(absent.ethyCapable, undefined)
  })

  it('ethyCapableFromDiscv4Record() accepts empty and non-empty ethy values', () => {
    const record = [
      new Uint8Array(65),
      1n,
      utf8ToBytes('ethy'),
      new Uint8Array([0, 1]),
      utf8ToBytes('id'),
      utf8ToBytes('v4'),
    ]
    assert.strictEqual(ethyCapableFromDiscv4Record(record), true)
    const empty = [new Uint8Array(65), 1n, utf8ToBytes('ethy'), new Uint8Array(0)]
    assert.strictEqual(ethyCapableFromDiscv4Record(empty), true)
  })
})
