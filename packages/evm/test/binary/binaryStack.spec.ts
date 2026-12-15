import { readBigIntFromBytes32, writeBigIntToBytes32 } from '@ethereumjs/util'
import { assert, describe, it } from 'vitest'

import { EVMError } from '../../src/errors.ts'
import { Stack, acquireStack, releaseStack } from '../../src/stack.ts'

import { createRng } from './rng.ts'

function assertEvmError(fn: () => void, expected: string): void {
  try {
    fn()
    assert.fail(`expected EVMError(${expected})`)
  } catch (e: unknown) {
    assert.strictEqual((e as EVMError).error, expected)
  }
}

describe('[EVM/Binary]: Stack pooling & binary helpers', () => {
  it('empty pop and peekAt(0) throw STACK_UNDERFLOW', () => {
    const stack = acquireStack()
    assertEvmError(() => stack.pop(), EVMError.errorMessages.STACK_UNDERFLOW)
    assertEvmError(() => stack.peekAt(0), EVMError.errorMessages.STACK_UNDERFLOW)
    releaseStack(stack)
  })

  it('push pop round-trip preserves pooled backing length until release', () => {
    const stack = acquireStack()
    stack.push(42n)
    assert.strictEqual(stack.pop(), 42n)
    assert.strictEqual(stack._store.length, 1024)
    assert.strictEqual(stack.length, 0)
    releaseStack(stack)
    assert.strictEqual(stack._store.length, 0)
  })

  it('overflow at default height and custom maxHeight 3', () => {
    const full = acquireStack()
    for (let i = 0; i < 1024; i++) {
      full.push(BigInt(i))
    }
    assertEvmError(() => full.push(0n), EVMError.errorMessages.STACK_OVERFLOW)
    releaseStack(full)
    assert.strictEqual(full.length, 1024)
    assert.strictEqual(full.getStack().length, 1024)

    const small = acquireStack(3)
    small.push(1n)
    small.push(2n)
    small.push(3n)
    assertEvmError(() => small.push(4n), EVMError.errorMessages.STACK_OVERFLOW)
  })

  it('dup checks underflow before overflow', () => {
    const stack = acquireStack(2)
    stack.push(1n)
    stack.push(2n)
    assertEvmError(() => stack.dup(3), EVMError.errorMessages.STACK_UNDERFLOW)
    assertEvmError(() => stack.dup(1), EVMError.errorMessages.STACK_OVERFLOW)
  })

  it('swap and exchange edge cases', () => {
    const two = acquireStack()
    two.push(1n)
    two.push(2n)
    two.swap(1)
    assert.deepEqual(two.getStack(), [2n, 1n])
    assertEvmError(() => two.swap(2), EVMError.errorMessages.STACK_UNDERFLOW)
    releaseStack(two)

    const ex = acquireStack()
    for (const v of [1n, 2n, 3n, 4n]) {
      ex.push(v)
    }
    ex.exchange(1, 2)
    assert.deepEqual(ex.getStack(), [1n, 3n, 2n, 4n])
    releaseStack(ex)
  })

  it('pushBytes32 and popBytes32 round-trip at offset 4', () => {
    const values = [0n, 1n, 2n ** 256n - 1n]
    for (const value of values) {
      const buf = new Uint8Array(40).fill(0xa5)
      writeBigIntToBytes32(value, buf, 4)
      const stack = acquireStack()
      stack.pushBytes32(buf, 4)
      const out = new Uint8Array(40).fill(0xa5)
      stack.popBytes32(out, 4)
      assert.strictEqual(readBigIntFromBytes32(buf, 4), value)
      assert.strictEqual(readBigIntFromBytes32(out, 4), value)
      for (let i = 0; i < 4; i++) {
        assert.strictEqual(out[i], 0xa5)
      }
      for (let i = 36; i < 40; i++) {
        assert.strictEqual(out[i], 0xa5)
      }
      releaseStack(stack)
    }
  })

  it('stack pool acquire and release respects cap of 32 and detaches snapshot', () => {
    for (let i = 0; i < 32; i++) {
      acquireStack(1024)
    }
    const s = acquireStack(1024)
    s.push(7n)
    const backing = s._store
    releaseStack(s)
    // Snapshot on `s` no longer aliases the pooled array
    assert.notStrictEqual(s._store, backing)
    assert.deepEqual(s.getStack(), [7n])

    const acquired = acquireStack(1024)
    assert.strictEqual(acquired.length, 0)
    assert.strictEqual(acquired._store, backing)

    const stacks: Stack[] = []
    const released: bigint[][] = []
    for (let i = 0; i < 33; i++) {
      const stack = acquireStack(1024)
      stacks.push(stack)
      released.push(stack._store)
    }
    for (const stack of stacks) {
      releaseStack(stack)
    }
    const popped = new Set<bigint[]>()
    for (let i = 0; i < 32; i++) {
      popped.add(acquireStack(1024)._store)
    }
    assert.isFalse(popped.has(released[32]))
    assert.strictEqual(popped.size, 32)

    const custom = acquireStack(8)
    releaseStack(custom)
    const again = acquireStack(8)
    assert.notStrictEqual(again._store, custom._store)
    assert.strictEqual(again._store.length, 8)
  })

  it('fuzz 200 steps seed 0x0202 matches default Stack(32)', () => {
    const rng = createRng(0x0202)
    const lazy = new Stack(32)
    const pooled = acquireStack(32)
    for (let step = 0; step < 200; step++) {
      const op = rng(6)
      const args = {
        push: BigInt(rng(1000)),
        dup: rng(5) + 1,
        swap: rng(4),
        exA: rng(4),
        exB: rng(4),
        peek: rng(4) + 1,
      }
      const runOn = (target: Stack) => {
        if (op === 0) target.push(args.push)
        else if (op === 1) target.pop()
        else if (op === 2) target.dup(args.dup)
        else if (op === 3) target.swap(args.swap)
        else if (op === 4) target.exchange(args.exA, args.exB)
        else target.peek(args.peek)
      }
      let expectedErr: string | undefined
      try {
        runOn(lazy)
      } catch (ce: unknown) {
        expectedErr = (ce as EVMError).error
      }
      if (expectedErr !== undefined) {
        assertEvmError(() => runOn(pooled), expectedErr)
      } else {
        runOn(pooled)
      }
      assert.deepEqual(pooled.getStack(), lazy.getStack())
    }
  })
})
