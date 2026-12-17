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

/** Simple snapshot-cloning oracle to verify the flat undo-log Journal under randomized checkpoints. */
class ReferenceWarmthOracle {
  private warmStack: Array<Map<string, Set<string>>> = [new Map()]
  private alwaysWarm: Map<string, Set<string>> = new Map()

  private top(): Map<string, Set<string>> {
    return this.warmStack[this.warmStack.length - 1]
  }

  checkpoint(): void {
    const next = new Map<string, Set<string>>()
    for (const [k, v] of this.top()) {
      next.set(k, new Set(v))
    }
    this.warmStack.push(next)
  }

  commit(): void {
    if (this.warmStack.length > 1) {
      const committed = this.warmStack.pop()!
      this.warmStack[this.warmStack.length - 1] = committed
    }
  }

  revert(): void {
    if (this.warmStack.length > 1) {
      this.warmStack.pop()
    }
  }

  addWarmedAddress(a: Uint8Array): void {
    const h = bytesToUnprefixedHex(a)
    if (!this.top().has(h)) this.top().set(h, new Set())
  }

  addWarmedStorage(a: Uint8Array, s: Uint8Array): void {
    const h = bytesToUnprefixedHex(a)
    let set = this.top().get(h)
    if (!set) {
      set = new Set()
      this.top().set(h, set)
    }
    set.add(bytesToUnprefixedHex(s))
  }

  addAlwaysWarmAddress(hex: string): void {
    if (!this.alwaysWarm.has(hex)) this.alwaysWarm.set(hex, new Set())
  }

  isWarmedAddress(a: Uint8Array): boolean {
    const h = bytesToUnprefixedHex(a)
    return this.top().has(h) || this.alwaysWarm.has(h)
  }

  isWarmedStorage(a: Uint8Array, s: Uint8Array): boolean {
    const h = bytesToUnprefixedHex(a)
    const sh = bytesToUnprefixedHex(s)
    return (this.top().get(h)?.has(sh) ?? false) || (this.alwaysWarm.get(h)?.has(sh) ?? false)
  }
}

describe('[EVM/Binary]: Flat undo-log Journal', () => {
  it('warm address and slot revert correctly', async () => {
    const common = new Common({ chain: Mainnet, hardfork: Hardfork.SpuriousDragon })
    const journal = new Journal(new SimpleStateManager({ common }), common)
    const a = addr(1)
    journal.addWarmedAddress(a)
    journal.addWarmedAddress(a)
    await journal.checkpoint()
    journal.addWarmedStorage(a, slot(1))
    assert.strictEqual(journal.isWarmedStorage(a, slot(1)), true)
    await journal.revert()
    assert.strictEqual(journal.isWarmedAddress(a), true)
    assert.strictEqual(journal.isWarmedStorage(a, slot(1)), false)
  })

  it('always-warm survives revert while normal warm inside frame reverts', async () => {
    const common = new Common({ chain: Mainnet, hardfork: Hardfork.SpuriousDragon })
    const journal = new Journal(new SimpleStateManager({ common }), common)
    const aw = bytesToUnprefixedHex(addr(2))
    const as = bytesToUnprefixedHex(slot(2))
    journal.addAlwaysWarmSlot(`0x${aw}`, `0x${as}`)
    const normal = addr(3)
    await journal.checkpoint()
    journal.addWarmedAddress(normal)
    await journal.revert()
    assert.strictEqual(journal.isWarmedAddress(unprefixedHexToBytes(aw)), true)
    assert.strictEqual(
      journal.isWarmedStorage(unprefixedHexToBytes(aw), unprefixedHexToBytes(as)),
      true,
    )
    assert.strictEqual(journal.isWarmedAddress(normal), false)
  })

  it('nested checkpoint commit keeps child undo records for parent revert', async () => {
    const common = new Common({ chain: Mainnet, hardfork: Hardfork.SpuriousDragon })
    const journal = new Journal(new SimpleStateManager({ common }), common)
    const a = addr(4)
    const b = addr(5)

    await journal.checkpoint() // parent (depth 1)
    await journal.checkpoint() // outer (depth 2)
    journal.addWarmedAddress(a)
    await journal.checkpoint() // inner (depth 3)
    journal.addWarmedAddress(b)
    await journal.revert() // reverts inner: A stays, B gone
    assert.strictEqual(journal.isWarmedAddress(a), true)
    assert.strictEqual(journal.isWarmedAddress(b), false)

    await journal.commit() // commits outer into parent
    assert.strictEqual(journal.isWarmedAddress(a), true)
    await journal.revert() // parent revert drops A too
    assert.strictEqual(journal.isWarmedAddress(a), false)
  })

  it('commit and revert without checkpoint do not throw', async () => {
    const common = new Common({ chain: Mainnet, hardfork: Hardfork.SpuriousDragon })
    const journal = new Journal(new SimpleStateManager({ common }), common)
    const a = addr(6)
    journal.addWarmedAddress(a)
    await journal.commit()
    await journal.revert()
    assert.strictEqual(journal.isWarmedAddress(a), true)
  })

  it('RIPEMD-160 touch revert cleanup on SpuriousDragon and Homestead', async () => {
    for (const hf of [Hardfork.SpuriousDragon, Hardfork.Homestead] as const) {
      const common = new Common({ chain: Mainnet, hardfork: hf })
      const sm = new SimpleStateManager({ common })
      const journal = new Journal(sm, common)
      const other = new Address(addr(7))
      const ripe = new Address(hexToBytes(`0x${RIPEMD160_ADDRESS_STRING}`))
      const emptyAcct = new Account()
      await sm.putAccount(other, emptyAcct)
      await journal.checkpoint()
      await journal.putAccount(ripe, emptyAcct)
      await journal.revert()
      await journal.cleanup()
      assert.isDefined(await sm.getAccount(other))
      if (hf === Hardfork.SpuriousDragon) {
        assert.isUndefined(await sm.getAccount(ripe))
      }
    }
  })

  it('access list reporting records only post-start accesses', () => {
    const common = new Common({ chain: Mainnet, hardfork: Hardfork.SpuriousDragon })
    const journal = new Journal(new SimpleStateManager({ common }), common)
    const pre = addr(8)
    const post = addr(9)
    journal.addWarmedAddress(pre)
    journal.startReportingAccessList()
    journal.addWarmedAddress(post)
    journal.addWarmedStorage(post, slot(8))
    assert.isFalse(journal.accessList!.has(bytesToUnprefixedHex(pre)))
    assert.deepEqual(
      [...journal.accessList!.get(bytesToUnprefixedHex(post))!],
      [bytesToUnprefixedHex(slot(8))],
    )
  })

  it('preimages store hashed address when getAppliedKey exists and reject when absent', async () => {
    const common = new Common({ chain: Mainnet, hardfork: Hardfork.SpuriousDragon })
    const noKey = new Journal(new SimpleStateManager({ common }), common)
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
    const withKey = new Journal(stub, common)
    withKey.startReportingPreimages()
    const target = new Address(addr(10))
    await withKey.putAccount(target, new Account(1n))
    const expectedHash = bytesToHex(keccak_256(target.bytes))
    assert.deepEqual(withKey.preimages!.get(expectedHash), target.bytes)
  })

  it('fuzz warmth 150 steps seed 0x0206 matches reference snapshot oracle', async () => {
    const common = new Common({ chain: Mainnet, hardfork: Hardfork.SpuriousDragon })
    const journal = new Journal(new SimpleStateManager({ common }), common)
    const oracle = new ReferenceWarmthOracle()
    const rng = createRng(0x0206)
    const addresses = [addr(10), addr(11), addr(12), addr(13)]
    const slots = [slot(10), slot(11), slot(12), slot(13)]
    let depth = 0
    for (let step = 0; step < 150; step++) {
      const op = rng(6)
      if (op === 0 && depth < 8) {
        await journal.checkpoint()
        oracle.checkpoint()
        depth++
      } else if (op === 1 && depth > 0) {
        await journal.commit()
        oracle.commit()
        depth--
      } else if (op === 2 && depth > 0) {
        await journal.revert()
        oracle.revert()
        depth--
      } else if (op === 3) {
        const a = addresses[rng(4)]
        journal.addWarmedAddress(a)
        oracle.addWarmedAddress(a)
      } else if (op === 4) {
        const a = addresses[rng(4)]
        const s = slots[rng(4)]
        journal.addWarmedStorage(a, s)
        oracle.addWarmedStorage(a, s)
      } else {
        const aw = bytesToUnprefixedHex(addresses[rng(4)])
        journal.addAlwaysWarmAddress(aw)
        oracle.addAlwaysWarmAddress(aw)
      }
      for (const a of addresses) {
        assert.strictEqual(journal.isWarmedAddress(a), oracle.isWarmedAddress(a))
        for (const s of slots) {
          assert.strictEqual(journal.isWarmedStorage(a, s), oracle.isWarmedStorage(a, s))
        }
      }
    }
  })
})
