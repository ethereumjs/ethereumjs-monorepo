import { EventEmitter } from 'node:events'
import { RLP } from '@ethereumjs/rlp'
import { concatBytes, intToUnpaddedBytes, utf8ToBytes } from '@ethereumjs/util'
import { secp256k1 } from '@noble/curves/secp256k1.js'
import { describe, expect, it } from 'vitest'

import { discv4ENRList, verifyDiscv4EnrRecord } from '../../src/dpt/discv4Enr.ts'
import { decode as decodeDiscv4, encode as encodeDiscv4 } from '../../src/dpt/message.ts'
import { Server } from '../../src/dpt/server.ts'
import { MAX_ETHY_RESPONSE_BYTES } from '../../src/protocol/ethy/codec.ts'
import { ECIES } from '../../src/rlpx/ecies.ts'
import { isPublicRoutableIp } from '../../src/rlpx/subnet.ts'
import { tryServeEthGet } from '../../src/serve/ethServer.ts'
import { EthyChunkStore } from '../../src/serve/ethyChunkStore.ts'
import { tryServeEthyGet } from '../../src/serve/ethyServer.ts'
import { EthyStorageStore } from '../../src/serve/ethyStorageStore.ts'
import { RollingBlockStore } from '../../src/serve/rollingBlockStore.ts'
import { SharedCodeDisk } from '../../src/serve/sharedCodeDisk.ts'
import { genPrivateKey, pk2id } from '../../src/util.ts'

describe('[Devp2p/WP-21a]: discv4 bonding, ENR, subnet, serve & ECIES hardening', () => {
  it('verifyDiscv4EnrRecord accepts 64-byte EIP-778 canonical and 65-byte signatures and rejects forged or malformed records', () => {
    const privateKey = genPrivateKey()
    const peerId = pk2id(secp256k1.getPublicKey(privateKey, false))
    // Standard EIP-778 64-byte compact signature (used by Geth/Reth/Nethermind/Besu)
    const record64 = discv4ENRList(privateKey, {
      address: '203.0.113.42',
      udpPort: 30303,
      tcpPort: 30303,
    })
    expect(verifyDiscv4EnrRecord(record64)).toBe(true)
    expect(verifyDiscv4EnrRecord(record64, peerId)).toBe(true)

    // Legacy 65-byte r || s || v signature is still accepted
    const sig64 = record64[0] as Uint8Array
    const record65 = [concatBytes(sig64, Uint8Array.from([0])), ...record64.slice(1)]
    expect(verifyDiscv4EnrRecord(record65, peerId)).toBe(true)

    // Tampered signature byte rejected
    const badSig = new Uint8Array(sig64)
    badSig[0]! ^= 0xff
    expect(verifyDiscv4EnrRecord([badSig, ...record64.slice(1)], peerId)).toBe(false)

    // Wrong peerId rejected
    const other = genPrivateKey()
    expect(verifyDiscv4EnrRecord(record64, pk2id(secp256k1.getPublicKey(other, false)))).toBe(false)

    // Odd k/v pairs or invalid shapes return false without throwing
    expect(verifyDiscv4EnrRecord([sig64, record64[1], utf8ToBytes('ip')])).toBe(false)
    expect(verifyDiscv4EnrRecord([new Uint8Array(10), record64[1], utf8ToBytes('id')])).toBe(false)
  })

  it('Server drops findneighbours and enrRequest from non-bonded public IPs and drops unsolicited enrResponse', () => {
    const localKey = genPrivateKey()
    const remoteKey = genPrivateKey()
    const sent: Array<{ msg: Uint8Array; port: number; address: string }> = []
    const fakeSocket = Object.assign(new EventEmitter(), {
      send(msg: Uint8Array, _off: number, _len: number, port: number, address: string) {
        sent.push({ msg, port, address })
      },
      close() {},
      bind() {},
    })
    const fakeDpt = {
      getClosestPeers: () => [
        { id: new Uint8Array(64).fill(1), address: '8.8.8.8', udpPort: 30303, tcpPort: 30303 },
      ],
      getPeer: () => null,
      addPeer: () => {},
      clearPendingEnrPeer: () => {},
      markEnrConfirmed: () => {},
      banPeer: () => {},
    }
    const server = new Server(fakeDpt as never, localKey, {
      createSocket: () => fakeSocket as never,
      endpoint: { address: '203.0.113.1', udpPort: 30303, tcpPort: 30303 },
    })
    const futureExp = Math.floor(Date.now() / 1000) + 60

    // Non-bonded public IP sending findneighbours must receive zero replies
    const findMsg = encodeDiscv4(
      'findneighbours',
      { id: new Uint8Array(64).fill(2), timestamp: futureExp },
      remoteKey,
    )
    fakeSocket.emit('message', findMsg, {
      address: '198.51.100.7',
      port: 30303,
      family: 'IPv4',
      size: findMsg.length,
    })
    expect(sent.length).toBe(0)

    // Non-bonded public IP sending enrRequest must receive zero replies
    const enrReqMsg = encodeDiscv4('enrRequest', { timestamp: futureExp }, remoteKey)
    fakeSocket.emit('message', enrReqMsg, {
      address: '198.51.100.7',
      port: 30303,
      family: 'IPv4',
      size: enrReqMsg.length,
    })
    expect(sent.length).toBe(0)

    // Unsolicited enrResponse must not confirm peer
    let confirmed = false
    ;(fakeDpt as { markEnrConfirmed: () => void }).markEnrConfirmed = () => {
      confirmed = true
    }
    const enrRespMsg = encodeDiscv4(
      'enrResponse',
      {
        requestHash: new Uint8Array(32).fill(0x55),
        record: discv4ENRList(remoteKey, {
          address: '198.51.100.7',
          udpPort: 30303,
          tcpPort: 30303,
        }),
      },
      remoteKey,
    )
    fakeSocket.emit('message', enrRespMsg, {
      address: '198.51.100.7',
      port: 30303,
      family: 'IPv4',
      size: enrRespMsg.length,
    })
    expect(confirmed).toBe(false)

    server.destroy()
  })

  it('Server accepts a Pong only from the pinged IP and bonds only that IP', async () => {
    const localKey = genPrivateKey()
    const remoteKey = genPrivateKey()
    const remoteId = pk2id(secp256k1.getPublicKey(remoteKey, false))
    const sent: Array<{ msg: Uint8Array; port: number; address: string }> = []
    const fakeSocket = Object.assign(new EventEmitter(), {
      send(msg: Uint8Array, _off: number, _len: number, port: number, address: string) {
        sent.push({ msg, port, address })
      },
      address: () => ({ address: '203.0.113.1', port: 30303 }),
      close() {},
      bind() {},
    })
    const fakeDpt = {
      getClosestPeers: () => [
        { id: new Uint8Array(64).fill(1), address: '8.8.8.8', udpPort: 30303, tcpPort: 30303 },
      ],
      getPeer: () => null,
    }
    const server = new Server(fakeDpt as never, localKey, {
      createSocket: () => fakeSocket as never,
      endpoint: { address: '203.0.113.1', udpPort: 30303, tcpPort: 30303 },
    })
    const futureExp = Math.floor(Date.now() / 1000) + 60
    const receive = (msg: Uint8Array, address: string) =>
      fakeSocket.emit('message', msg, { address, port: 30303, family: 'IPv4', size: msg.length })
    const typesSentTo = (address: string) =>
      sent.filter((s) => s.address === address).map((s) => decodeDiscv4(s.msg).typename)

    const pinged = '198.51.100.10'
    const other = '198.51.100.99'
    let resolved = false
    const pong = server.ping({ address: pinged, udpPort: 30303, tcpPort: 30303 }).then((peer) => {
      resolved = true
      return peer
    })
    const pingHash = sent[0]!.msg.subarray(0, 32)
    const pongMsg = encodeDiscv4(
      'pong',
      {
        to: { address: '203.0.113.1', udpPort: 30303, tcpPort: 30303 },
        hash: pingHash,
        timestamp: futureExp,
      },
      remoteKey,
    )
    const findMsg = encodeDiscv4(
      'findneighbours',
      { id: new Uint8Array(64).fill(2), timestamp: futureExp },
      remoteKey,
    )
    const enrReqMsg = encodeDiscv4('enrRequest', { timestamp: futureExp }, remoteKey)

    // A Pong with the right hash from another IP neither answers the Ping nor bonds that IP
    receive(pongMsg, other)
    receive(findMsg, other)
    receive(enrReqMsg, other)
    await new Promise((r) => setTimeout(r, 0))
    expect(resolved).toBe(false)
    expect(typesSentTo(other)).toEqual([])

    // The Pong from the pinged IP still answers the Ping and bonds that IP
    receive(pongMsg, pinged)
    expect((await pong).id).toEqual(remoteId)
    receive(findMsg, pinged)
    receive(enrReqMsg, pinged)
    expect(typesSentTo(pinged)).toEqual(['ping', 'neighbours', 'enrResponse'])

    server.destroy()
  })

  it('isPublicRoutableIp blocks private, loopback, multicast, unspecified, and IPv4-mapped private ranges', () => {
    for (const blocked of [
      '0.0.0.0',
      '127.0.0.1',
      '10.0.0.1',
      '100.64.0.1',
      '169.254.169.254',
      '172.16.0.1',
      '192.168.1.1',
      '224.0.0.1',
      '255.255.255.255',
      '::',
      '::1',
      'fc00::1',
      'fd12::1',
      'fe80::1',
      'ff02::1',
      '::ffff:127.0.0.1',
      '::ffff:10.0.0.1',
      '::ffff:a00:1',
      'not-an-ip',
    ]) {
      expect(isPublicRoutableIp(blocked), `expected blocked: ${blocked}`).toBe(false)
    }
    expect(isPublicRoutableIp('8.8.8.8')).toBe(true)
    expect(isPublicRoutableIp('1.1.1.1')).toBe(true)
    expect(isPublicRoutableIp('2606:4700:4700::1111')).toBe(true)
  })

  it('ethServer guards malformed RLP types, huge skip values, and caps hash lists to 256', () => {
    const store = new RollingBlockStore(8)
    const hash = new Uint8Array(32).fill(0x11)
    store.put({
      number: 10n,
      hash,
      headerRlp: RLP.encode([new Uint8Array(32)]),
      bodyRlp: RLP.encode([[], []]),
      receiptsEth69Rlp: RLP.encode([]),
    })

    // Huge skip (2^2000) must not throw RangeError
    const hugeSkip = new Uint8Array(256).fill(0xff)
    const res = tryServeEthGet(
      store,
      71,
      'GET_BLOCK_HEADERS',
      [
        intToUnpaddedBytes(1),
        [intToUnpaddedBytes(10), intToUnpaddedBytes(4), hugeSkip, new Uint8Array(0)],
      ],
      1024 * 1024,
    )
    expect(res).toBeDefined()

    // Non-Uint8Array inner field returns undefined cleanly
    expect(
      tryServeEthGet(
        store,
        71,
        'GET_BLOCK_HEADERS',
        [intToUnpaddedBytes(1), [[], [], [], []]],
        1024,
      ),
    ).toBeUndefined()

    // Repeated 1000 hashes capped to 256 in serveBodies
    const manyHashes = Array.from({ length: 1000 }, () => hash)
    const bodies = tryServeEthGet(
      store,
      71,
      'GET_BLOCK_BODIES',
      [intToUnpaddedBytes(2), manyHashes],
      10 * 1024 * 1024,
    )
    expect(bodies).toBeDefined()
    const bodyList = (bodies!.rlp as unknown[])[1] as unknown[]
    expect(bodyList.length).toBeLessThanOrEqual(256)
  })

  it('ethyServer enforces MAX_ETHY_RESPONSE_BYTES on GET_BAL_RANGE', () => {
    const blocks = new RollingBlockStore(64)
    const chunks = new EthyChunkStore()
    const bigBal = new Uint8Array(300_000).fill(0xaa)
    for (let n = 1; n <= 5; n++) {
      blocks.put({
        number: BigInt(n),
        hash: new Uint8Array(32).fill(n),
        headerRlp: new Uint8Array(512).fill(n),
        bodyRlp: RLP.encode([[], []]),
        receiptsEth69Rlp: RLP.encode([]),
        balRlp: bigBal,
      })
    }
    const reply = tryServeEthyGet(
      chunks,
      blocks,
      [],
      new Uint8Array(64),
      undefined,
      'GET_BAL_RANGE',
      [intToUnpaddedBytes(7), intToUnpaddedBytes(1), intToUnpaddedBytes(5)],
      new SharedCodeDisk(),
      new EthyStorageStore(),
      {} as never,
    )
    expect(reply).toBeDefined()
    expect(reply!.bytesEstimate).toBeLessThanOrEqual(MAX_ETHY_RESPONSE_BYTES + 2048)
    const tuples = (reply!.rlp as unknown[])[1] as unknown[]
    expect(tuples.length).toBe(1)
  })

  it('ECIES rejects cipher text shorter than 113 bytes', () => {
    const priv = genPrivateKey()
    const id = pk2id(secp256k1.getPublicKey(priv, false))
    const ecies = new ECIES(priv, id, id)
    expect(() => ecies._decryptMessage(new Uint8Array(50))).toThrow(/too short/i)
  })
})
