import { createAccount, setLengthLeft } from '@ethereumjs/util'
import { keccak_256 } from '@noble/hashes/sha3.js'
import { assert, describe, it } from 'vitest'

import { NegativeLookupBloom } from '../src/persist/negativeLookupBloom.ts'
import { createSpine } from '../src/spine/createSpine.ts'
import { foldWitnessToHead } from '../src/staty/witnessFold.ts'
import { StatyWriteIndex } from '../src/staty/writeIndex.ts'
import { RuntimeTelemetry } from '../src/telemetry/runtimeTelemetry.ts'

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

  it('NegativeLookupBloom stays bounded after many insertions', () => {
    const bloom = new NegativeLookupBloom(262_144)
    for (let i = 0; i < 50_000; i++) {
      bloom.add(i.toString(16).padStart(64, '0'))
    }
    assert.equal(bloom.mightContain('ff'.repeat(32)), false)
    assert.isBelow(bloom.estimatedFillRatio(), 0.65)
  })

  it('StatyWriteIndex pruneBefore drops rows older than the BAL tail', () => {
    const writeIndex = new StatyWriteIndex(keccak_256)
    const addrA = setLengthLeft(new Uint8Array([0x11]), 20)
    const addrB = setLengthLeft(new Uint8Array([0x22]), 20)
    const hashA = keccak_256(addrA).reduce((h, b) => h + b.toString(16).padStart(2, '0'), '')
    const hashB = keccak_256(addrB).reduce((h, b) => h + b.toString(16).padStart(2, '0'), '')
    writeIndex.ingestVerifiedBal(100, [
      {
        address: `0x${Buffer.from(addrA).toString('hex')}`,
        balanceChanges: [{ blockAccessIndex: '0x1', postBalance: '0x1' }],
        nonceChanges: [],
        codeChanges: [],
        storageChanges: [],
        storageReads: [],
      },
    ])
    writeIndex.ingestVerifiedBal(5000, [
      {
        address: `0x${Buffer.from(addrB).toString('hex')}`,
        balanceChanges: [{ blockAccessIndex: '0x1', postBalance: '0x2' }],
        nonceChanges: [],
        codeChanges: [],
        storageChanges: [],
        storageReads: [],
      },
    ])
    writeIndex.pruneBefore(4000)
    assert.isUndefined(writeIndex.accountIndex(hashA))
    assert.isDefined(writeIndex.accountIndex(hashB))
  })

  it('RuntimeTelemetry writes spine.runtimeHealth on sample', () => {
    const spine = createSpine('sepolia', 11155111n)
    const rt = new RuntimeTelemetry()
    rt.arm(spine)
    rt.noteBalApplyMs(12)
    rt.sampleNow()
    assert.isDefined(spine.runtimeHealth)
    assert.equal(spine.runtimeHealth?.balApplyMs, 12)
    assert.isAtLeast(spine.runtimeHealth!.rssMb, 1)
  })
})
