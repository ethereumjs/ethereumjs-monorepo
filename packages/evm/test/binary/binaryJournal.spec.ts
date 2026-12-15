import { Common, Hardfork, Mainnet } from '@ethereumjs/common'
import { SimpleStateManager } from '@ethereumjs/statemanager'
import {
  Account,
  Address,
  RIPEMD160_ADDRESS_STRING,
  bytesToHex,
  bytesToUnprefixedHex,
  hexToBytes,
  unprefixedHexToBytes,
} from '@ethereumjs/util'
import { keccak_256 } from '@noble/hashes/sha3.js'
import { assert, describe, it } from 'vitest'

import { BinaryJournal } from '../../src/binary/binaryJournal.ts'
import { Journal } from '../../src/journal.ts'

import { createRng } from './rng.ts'

import type { StateManagerInterface } from '@ethereumjs/common'

function addr(i: number): Uint8Array {
  const b = new Uint8Array(20)
  b[19] = i
  return b
}

function slot(i: number): Uint8Array {
  const b = new Uint8Array(32)
  b[31] = i
  return b
}

function accessSnapshot(journal: Journal | BinaryJournal) {
  return journal.accessList
    ? [...journal.accessList.entries()].map(([a, slots]) => [a, [...slots]])
    : undefined
}

function compareWarmth(
  classic: Journal,
  binary: BinaryJournal,
  addresses: Uint8Array[],
  slots: Uint8Array[],
) {
  for (const a of addresses) {
    assert.strictEqual(binary.isWarmedAddress(a), classic.isWarmedAddress(a))
    assert.strictEqual(binary.isWarmedAddressBytes(a), classic.isWarmedAddress(a))
  }
  for (const a of addresses) {
    for (const s of slots) {
      assert.strictEqual(binary.isWarmedStorage(a, s), classic.isWarmedStorage(a, s))
      assert.strictEqual(binary.isWarmedStorageBytes(a, s), classic.isWarmedStorage(a, s))
    }
  }
  assert.deepEqual(accessSnapshot(binary), accessSnapshot(classic))
}

describe('[EVM/Binary]: BinaryJournal', () => {
  it('warm address and slot behavior matches classic', async () => {
    const common = new Common({ chain: Mainnet, hardfork: Hardfork.SpuriousDragon })
    const classic = new Journal(new SimpleStateManager({ common }), common)
    const binary = new BinaryJournal(new SimpleStateManager({ common }), common)
    const a = addr(1)
    classic.addWarmedAddress(a)
    binary.addWarmedAddress(a)
    classic.addWarmedAddress(a)
    binary.addWarmedAddress(a)
    await classic.checkpoint()
    await binary.checkpoint()
    classic.addWarmedStorage(a, slot(1))
    binary.addWarmedStorage(a, slot(1))
    await classic.revert()
    await binary.revert()
    compareWarmth(classic, binary, [a], [slot(1)])
  })

  it('always-warm survives revert while normal warm inside frame reverts', async () => {
    const common = new Common({ chain: Mainnet, hardfork: Hardfork.SpuriousDragon })
    const classic = new Journal(new SimpleStateManager({ common }), common)
    const binary = new BinaryJournal(new SimpleStateManager({ common }), common)
    const aw = bytesToUnprefixedHex(addr(2))
    const as = bytesToUnprefixedHex(slot(2))
    classic.addAlwaysWarmSlot(`0x${aw}`, `0x${as}`)
    binary.addAlwaysWarmSlot(`0x${aw}`, `0x${as}`)
    const normal = addr(3)
    await classic.checkpoint()
    await binary.checkpoint()
    classic.addWarmedAddress(normal)
    binary.addWarmedAddress(normal)
    await classic.revert()
    await binary.revert()
    assert.strictEqual(binary.isWarmedAddress(unprefixedHexToBytes(aw)), true)
    assert.strictEqual(
      binary.isWarmedStorage(unprefixedHexToBytes(aw), unprefixedHexToBytes(as)),
      true,
    )
    assert.strictEqual(binary.isWarmedAddress(normal), false)
    compareWarmth(classic, binary, [unprefixedHexToBytes(aw), normal], [unprefixedHexToBytes(as)])
  })

  it('nested checkpoint commit keeps child undo records for parent revert', async () => {
    const common = new Common({ chain: Mainnet, hardfork: Hardfork.SpuriousDragon })
    const classic = new Journal(new SimpleStateManager({ common }), common)
    const binary = new BinaryJournal(new SimpleStateManager({ common }), common)
    const a = addr(4)
    const b = addr(5)

    await classic.checkpoint() // parent (depth 1)
    await binary.checkpoint()
    await classic.checkpoint() // outer (depth 2)
    await binary.checkpoint()
    classic.addWarmedAddress(a)
    binary.addWarmedAddress(a)
    await classic.checkpoint() // inner (depth 3)
    await binary.checkpoint()
    classic.addWarmedAddress(b)
    binary.addWarmedAddress(b)
    await classic.revert() // reverts inner: A stays, B gone
    await binary.revert()
    assert.strictEqual(binary.isWarmedAddress(a), true)
    assert.strictEqual(binary.isWarmedAddress(b), false)
    compareWarmth(classic, binary, [a, b], [])

    await classic.commit() // commits outer into parent
    await binary.commit()
    assert.strictEqual(binary.isWarmedAddress(a), true)
    await classic.revert() // parent revert drops A too
    await binary.revert()
    assert.strictEqual(binary.isWarmedAddress(a), false)
    compareWarmth(classic, binary, [a, b], [])
  })

  it('commit and revert without checkpoint do not throw', async () => {
    const common = new Common({ chain: Mainnet, hardfork: Hardfork.SpuriousDragon })
    const binary = new BinaryJournal(new SimpleStateManager({ common }), common)
    const a = addr(6)
    binary.addWarmedAddress(a)
    await binary.commit()
    await binary.revert()
    assert.strictEqual(binary.isWarmedAddress(a), true)
  })

  it('RIPEMD-160 touch revert cleanup on SpuriousDragon and Homestead', async () => {
    for (const hf of [Hardfork.SpuriousDragon, Hardfork.Homestead] as const) {
      const common = new Common({ chain: Mainnet, hardfork: hf })
      const smC = new SimpleStateManager({ common })
      const smB = new SimpleStateManager({ common })
      const classic = new Journal(smC, common)
      const binary = new BinaryJournal(smB, common)
      const other = new Address(addr(7))
      const ripe = new Address(hexToBytes(`0x${RIPEMD160_ADDRESS_STRING}`))
      const emptyAcct = new Account()
      await smC.putAccount(other, emptyAcct)
      await smB.putAccount(other, emptyAcct)
      await classic.checkpoint()
      await binary.checkpoint()
      await classic.putAccount(ripe, emptyAcct)
      await binary.putAccount(ripe, emptyAcct)
      await classic.revert()
      await binary.revert()
      await classic.cleanup()
      await binary.cleanup()
      assert.isDefined(await smC.getAccount(other))
      assert.isDefined(await smB.getAccount(other))
      if (hf === Hardfork.SpuriousDragon) {
        assert.isUndefined(await smC.getAccount(ripe))
        assert.isUndefined(await smB.getAccount(ripe))
      }
    }
  })

  it('access list reporting matches classic', () => {
    const common = new Common({ chain: Mainnet, hardfork: Hardfork.SpuriousDragon })
    const classic = new Journal(new SimpleStateManager({ common }), common)
    const binary = new BinaryJournal(new SimpleStateManager({ common }), common)
    const pre = addr(8)
    const post = addr(9)
    classic.addWarmedAddress(pre)
    binary.addWarmedAddress(pre)
    classic.startReportingAccessList()
    binary.startReportingAccessList()
    classic.addWarmedAddress(post)
    binary.addWarmedAddress(post)
    classic.addWarmedStorage(post, slot(8))
    binary.addWarmedStorage(post, slot(8))
    assert.deepEqual(accessSnapshot(binary), accessSnapshot(classic))
    assert.isFalse(binary.accessList!.has(bytesToUnprefixedHex(pre)))
  })

  it('preimages store hashed address when getAppliedKey exists and reject when absent', async () => {
    const common = new Common({ chain: Mainnet, hardfork: Hardfork.SpuriousDragon })
    const noKey = new BinaryJournal(new SimpleStateManager({ common }), common)
    noKey.startReportingPreimages()
    try {
      await noKey.putAccount(new Address(addr(9)), new Account())
      assert.fail('expected missing getAppliedKey error')
    } catch (e: unknown) {
      assert.match((e as Error).message, /preimage/)
    }

    const base = new SimpleStateManager({ common })
    const stub = Object.assign(base, {
      getAppliedKey: (addressBytes: Uint8Array) => keccak_256(addressBytes),
    }) as StateManagerInterface
    const withKey = new BinaryJournal(stub, common)
    withKey.startReportingPreimages()
    const target = new Address(addr(10))
    await withKey.putAccount(target, new Account(1n))
    const expectedHash = bytesToHex(keccak_256(target.bytes))
    assert.deepEqual(withKey.preimages!.get(expectedHash), target.bytes)
  })

  it('fuzz warmth 150 steps seed 0x0206 matches classic', async () => {
    const common = new Common({ chain: Mainnet, hardfork: Hardfork.SpuriousDragon })
    const classic = new Journal(new SimpleStateManager({ common }), common)
    const binary = new BinaryJournal(new SimpleStateManager({ common }), common)
    const rng = createRng(0x0206)
    const addresses = [addr(10), addr(11), addr(12), addr(13)]
    const slots = [slot(10), slot(11), slot(12), slot(13)]
    let depth = 0
    for (let step = 0; step < 150; step++) {
      const op = rng(6)
      if (op === 0 && depth < 8) {
        await classic.checkpoint()
        await binary.checkpoint()
        depth++
      } else if (op === 1 && depth > 0) {
        await classic.commit()
        await binary.commit()
        depth--
      } else if (op === 2 && depth > 0) {
        await classic.revert()
        await binary.revert()
        depth--
      } else if (op === 3) {
        const a = addresses[rng(4)]
        classic.addWarmedAddress(a)
        binary.addWarmedAddress(a)
      } else if (op === 4) {
        const a = addresses[rng(4)]
        const s = slots[rng(4)]
        classic.addWarmedStorage(a, s)
        binary.addWarmedStorage(a, s)
      } else {
        const aw = bytesToUnprefixedHex(addresses[rng(4)])
        classic.addAlwaysWarmAddress(aw)
        binary.addAlwaysWarmAddress(aw)
      }
      compareWarmth(classic, binary, addresses, slots)
    }
  })
})
