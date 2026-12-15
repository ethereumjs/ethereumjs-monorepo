import assert from 'node:assert'
import { Common, Hardfork, Mainnet } from '@ethereumjs/common'
import { SimpleStateManager } from '@ethereumjs/statemanager'
import {
  Account,
  Address,
  RIPEMD160_ADDRESS_STRING,
  bytesToUnprefixedHex,
  hexToBytes,
  unprefixedHexToBytes,
} from '@ethereumjs/util'
import { describe, it } from 'vitest'

import { BinaryJournal } from '../../src/binary/binaryJournal.ts'
import { Journal } from '../../src/journal.ts'

import { createRng } from './rng.ts'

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

async function compareWarmth(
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
  assert.deepStrictEqual(accessSnapshot(binary), accessSnapshot(classic))
}

describe('[EVM/Binary] BinaryJournal', () => {
  it('warm address and slot behavior matches classic', async () => {
    const common = new Common({ chain: Mainnet, hardfork: Hardfork.SpuriousDragon })
    const sm1 = new SimpleStateManager({ common })
    const sm2 = new SimpleStateManager({ common })
    const classic = new Journal(sm1, common)
    const binary = new BinaryJournal(sm2, common)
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
    await compareWarmth(classic, binary, [a], [slot(1)])
  })

  it('always-warm survives revert', async () => {
    const common = new Common({ chain: Mainnet, hardfork: Hardfork.SpuriousDragon })
    const classic = new Journal(new SimpleStateManager({ common }), common)
    const binary = new BinaryJournal(new SimpleStateManager({ common }), common)
    const aw = bytesToUnprefixedHex(addr(2))
    const as = bytesToUnprefixedHex(slot(2))
    classic.addAlwaysWarmSlot(`0x${aw}`, `0x${as}`)
    binary.addAlwaysWarmSlot(`0x${aw}`, `0x${as}`)
    const normal = addr(3)
    classic.addWarmedAddress(normal)
    binary.addWarmedAddress(normal)
    await classic.checkpoint()
    await binary.checkpoint()
    await classic.revert()
    await binary.revert()
    assert.strictEqual(classic.isWarmedAddress(unprefixedHexToBytes(aw)), true)
    assert.strictEqual(binary.isWarmedAddress(unprefixedHexToBytes(aw)), true)
    assert.strictEqual(classic.isWarmedAddress(normal), true)
    assert.strictEqual(binary.isWarmedAddress(normal), true)
  })

  it('nested checkpoint commit revert', async () => {
    const common = new Common({ chain: Mainnet, hardfork: Hardfork.SpuriousDragon })
    const classic = new Journal(new SimpleStateManager({ common }), common)
    const binary = new BinaryJournal(new SimpleStateManager({ common }), common)
    const a = addr(4)
    const b = addr(5)
    await classic.checkpoint()
    await binary.checkpoint()
    classic.addWarmedAddress(a)
    binary.addWarmedAddress(a)
    await classic.checkpoint()
    await binary.checkpoint()
    classic.addWarmedAddress(b)
    binary.addWarmedAddress(b)
    await classic.revert()
    await binary.revert()
    assert.strictEqual(classic.isWarmedAddress(a), true)
    assert.strictEqual(binary.isWarmedAddress(a), true)
    assert.strictEqual(classic.isWarmedAddress(b), false)
    assert.strictEqual(binary.isWarmedAddress(b), false)
    await classic.commit()
    await binary.commit()
    await classic.revert()
    await binary.revert()
    assert.strictEqual(classic.isWarmedAddress(a), false)
    assert.strictEqual(binary.isWarmedAddress(a), false)
  })

  it('commit and revert without checkpoint do not throw', async () => {
    const common = new Common({ chain: Mainnet, hardfork: Hardfork.SpuriousDragon })
    const classic = new Journal(new SimpleStateManager({ common }), common)
    const binary = new BinaryJournal(new SimpleStateManager({ common }), common)
    const a = addr(6)
    classic.addWarmedAddress(a)
    binary.addWarmedAddress(a)
    await classic.commit()
    await binary.commit()
    await classic.revert()
    await binary.revert()
    assert.strictEqual(classic.isWarmedAddress(a), false)
    assert.strictEqual(binary.isWarmedAddress(a), false)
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
      const acct = new Account(1n)
      await classic.putAccount(other, acct)
      await binary.putAccount(other, acct)
      await classic.checkpoint()
      await binary.checkpoint()
      await classic.putAccount(ripe, acct)
      await binary.putAccount(ripe, acct)
      await classic.revert()
      await binary.revert()
      await classic.cleanup()
      await binary.cleanup()
      const cOther = await smC.getAccount(other)
      const bOther = await smB.getAccount(other)
      assert.notStrictEqual(cOther, undefined)
      assert.notStrictEqual(bOther, undefined)
      if (hf === Hardfork.SpuriousDragon) {
        assert.strictEqual(await smC.getAccount(ripe), undefined)
        assert.strictEqual(await smB.getAccount(ripe), undefined)
      }
    }
  })

  it('access list reporting', async () => {
    const common = new Common({ chain: Mainnet, hardfork: Hardfork.SpuriousDragon })
    const classic = new Journal(new SimpleStateManager({ common }), common)
    const binary = new BinaryJournal(new SimpleStateManager({ common }), common)
    const a = addr(8)
    classic.addWarmedAddress(a)
    binary.addWarmedAddress(a)
    classic.startReportingAccessList()
    binary.startReportingAccessList()
    classic.addWarmedAddress(a)
    binary.addWarmedAddress(a)
    classic.addWarmedStorage(a, slot(8))
    binary.addWarmedStorage(a, slot(8))
    assert.deepStrictEqual(accessSnapshot(classic), accessSnapshot(binary))
  })

  it('preimages require getAppliedKey', async () => {
    const common = new Common({ chain: Mainnet, hardfork: Hardfork.SpuriousDragon })
    const binary = new BinaryJournal(new SimpleStateManager({ common }), common)
    binary.startReportingPreimages()
    await assert.rejects(() => binary.putAccount(new Address(addr(9)), new Account()), /preimage/)
  })

  it('fuzz warmth 150 steps seed 0x0206', async () => {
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
      await compareWarmth(classic, binary, addresses, slots)
    }
  })
})
