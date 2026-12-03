import { createAccount, setLengthLeft } from '@ethereumjs/util'
import { keccak_256 } from '@noble/hashes/sha3.js'
import { assert, describe, it } from 'vitest'

import { foldWitnessToHead } from '../src/staty/witnessFold.ts'
import { StatyWriteIndex } from '../src/staty/writeIndex.ts'

describe('[Ethy/perfInvariants]', () => {
  it('foldWitnessToHead reads at most three BALs via StatyWriteIndex', () => {
    const address = setLengthLeft(new Uint8Array([0x42]), 20)
    const accountHashHex = keccak_256(address).reduce(
      (hex, b) => hex + b.toString(16).padStart(2, '0'),
      '',
    )
    const writeIndex = new StatyWriteIndex(keccak_256)
    writeIndex.ingestVerifiedBal(100, [
      {
        address: `0x${Buffer.from(address).toString('hex')}`,
        balanceChanges: [{ blockAccessIndex: '0x1', postBalance: '0x64' }],
        nonceChanges: [],
        codeChanges: [],
        storageChanges: [],
        storageReads: [],
      },
    ])
    writeIndex.ingestVerifiedBal(2000, [
      {
        address: `0x${Buffer.from(address).toString('hex')}`,
        nonceChanges: [{ blockAccessIndex: '0x1', postNonce: '0x2' }],
        balanceChanges: [],
        codeChanges: [],
        storageChanges: [],
        storageReads: [],
      },
    ])
    writeIndex.ingestVerifiedBal(4096, [
      {
        address: `0x${Buffer.from(address).toString('hex')}`,
        balanceChanges: [{ blockAccessIndex: '0x1', postBalance: '0x3e8' }],
        nonceChanges: [],
        codeChanges: [],
        storageChanges: [],
        storageReads: [],
      },
    ])
    let balReads = 0
    const root = keccak_256(new Uint8Array([0xaa]))
    const acc = createAccount({ balance: 1n })
    const fold = foldWitnessToHead(
      {
        anchorBlock: 100,
        anchorStateRoot: root,
        accountHashHex,
        accountRlpOrEmpty: acc.serialize(),
      },
      {
        localBalEarliestBlock: 100,
        latestVerifiedBlock: 4096,
        stateRootAt: (b) => (b === 100 ? root : undefined),
        readVerifiedBal: (b) => {
          balReads++
          if (b === 2000 || b === 4096) return []
          return []
        },
        writeIndex,
        keccak256: keccak_256,
      },
    )
    assert.isTrue(fold.ok)
    assert.isAtMost(balReads, 3)
  })
})
