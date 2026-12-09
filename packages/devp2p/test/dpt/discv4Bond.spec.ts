import { secp256k1 } from '@noble/curves/secp256k1.js'
import { describe, expect, it } from 'vitest'

import { discv4ENRList, verifyDiscv4EnrRecord } from '../../src/dpt/discv4Enr.ts'
import { genPrivateKey, pk2id } from '../../src/util.ts'

describe('[Devp2p/DPT]: discv4 bond helpers', () => {
  it('verifyDiscv4EnrRecord accepts a freshly signed record for the node key', () => {
    const privateKey = genPrivateKey()
    const peerId = pk2id(secp256k1.getPublicKey(privateKey, false))
    const record = discv4ENRList(privateKey, {
      address: '127.0.0.1',
      udpPort: 30303,
      tcpPort: 30303,
    })
    expect(verifyDiscv4EnrRecord(record)).toBe(true)
    expect(verifyDiscv4EnrRecord(record, peerId)).toBe(true)
  })

  it('verifyDiscv4EnrRecord rejects wrong peer id', () => {
    const privateKey = genPrivateKey()
    const other = genPrivateKey()
    const record = discv4ENRList(privateKey, {
      address: '127.0.0.1',
      udpPort: 30303,
      tcpPort: 30303,
    })
    expect(verifyDiscv4EnrRecord(record, pk2id(secp256k1.getPublicKey(other, false)))).toBe(false)
  })
})
