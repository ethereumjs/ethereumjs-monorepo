import { readBigIntFromBytes32, writeBigIntToBytes32 } from '@ethereumjs/util'
import { assert, describe, it } from 'vitest'

import {
  BinaryStack,
  acquireBinaryStack,
  releaseBinaryStack,
} from '../../src/binary/binaryStack.ts'
import { EVMError } from '../../src/errors.ts'
import { Stack } from '../../src/stack.ts'

import { createRng } from './rng.ts'

function assertEvmError(fn: () => void, expected: string): void {
  try {
    fn()
    assert.fail(`expected EVMError(${expected})`)
  } catch (e: unknown) {
    assert.strictEqual((e as EVMError).error, expected)
  }
}

describe('[EVM/Binary]: BinaryStack', () => {
  it('empty pop and peekAt(0) throw STACK_UNDERFLOW', () => {
    const stack = new BinaryStack()
    assertEvmError(() => stack.pop(), EVMError.errorMessages.STACK_UNDERFLOW)
    assertEvmError(() => stack.peekAt(0), EVMError.errorMessages.STACK_UNDERFLOW)
  })

  it('push pop round-trip preserves backing length', () => {
    const stack = new BinaryStack()
    stack.push(42n)
    assert.strictEqual(stack.pop(), 42n)
    assert.strictEqual(stack.items.length, 1024)
    assert.strictEqual(stack.length, 0)
  })

  it('overflow at default height and custom maxHeight 3', () => {
    const full = new BinaryStack()
    for (let i = 0; i < 1024; i++) {
      full.push(BigInt(i))
    }
    assertEvmError(() => full.push(0n), EVMError.errorMessages.STACK_OVERFLOW)
    const small = new BinaryStack(3)
    small.push(1n)
    small.push(2n)
    small.push(3n)
    assertEvmError(() => small.push(4n), EVMError.errorMessages.STACK_OVERFLOW)
  })

  it('dup checks underflow before overflow', () => {
    const stack = new BinaryStack(2)
    stack.push(1n)
    stack.push(2n)
    assertEvmError(() => stack.dup(3), EVMError.errorMessages.STACK_UNDERFLOW)
    assertEvmError(() => stack.dup(1), EVMError.errorMessages.STACK_OVERFLOW)
  })

  it('swap edge cases', () => {
    const one = new BinaryStack()
    one.push(9n)
    one.swap(0)
    assert.strictEqual(one.pop(), 9n)
    const two = new BinaryStack()
    two.push(1n)
    two.push(2n)
    two.swap(1)
    assert.deepEqual(two.toBigIntArray(), [2n, 1n])
    assertEvmError(() => two.swap(2), EVMError.errorMessages.STACK_UNDERFLOW)
  })

  it('exchange matches EIP-8024 shape and classic', () => {
    const binary = new BinaryStack()
    const classic = new Stack()
    for (const v of [1n, 2n, 3n, 4n]) {
      binary.push(v)
      classic.push(v)
    }
    binary.exchange(1, 2)
    classic.exchange(1, 2)
    assert.deepEqual(binary.toBigIntArray(), classic.getStack())
    assert.deepEqual(binary.toBigIntArray(), [1n, 3n, 2n, 4n])
    const b2 = new BinaryStack()
    const c2 = new Stack()
    b2.push(5n)
    b2.push(6n)
    c2.push(5n)
    c2.push(6n)
    b2.exchange(0, 1)
    c2.exchange(0, 1)
    assert.deepEqual(b2.toBigIntArray(), c2.getStack())
  })

  it('toBigIntArray matches classic and does not alias backing', () => {
    const binary = new BinaryStack()
    const classic = new Stack()
    const script = [3n, 7n, 11n, 2n]
    for (const v of script) {
      binary.push(v)
      classic.push(v)
    }
    binary.dup(2)
    classic.dup(2)
    const exported = binary.toBigIntArray()
    assert.deepEqual(exported, classic.getStack())
    exported.push(999n)
    assert.strictEqual(binary.length, 5)
  })

  it('pushBytes32 and popBytes32 round-trip at offset 4', () => {
    const values = [0n, 1n, 2n ** 256n - 1n]
    for (const value of values) {
      const buf = new Uint8Array(40).fill(0xa5)
      writeBigIntToBytes32(value, buf, 4)
      const stack = new BinaryStack()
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
    }
  })

  it('stack pool acquire and release respects cap of 32', () => {
    // Drain any pre-existing pool entries first
    for (let i = 0; i < 32; i++) {
      acquireBinaryStack(1024)
    }
    const s = new BinaryStack()
    const items = s.items
    releaseBinaryStack(s)
    const acquired = acquireBinaryStack(1024)
    assert.strictEqual(acquired.length, 0)
    assert.strictEqual(acquired.items, items)

    const released: bigint[][] = []
    for (let i = 0; i < 33; i++) {
      const stack = new BinaryStack()
      released.push(stack.items)
      releaseBinaryStack(stack)
    }
    const popped = new Set<bigint[]>()
    for (let i = 0; i < 32; i++) {
      popped.add(acquireBinaryStack(1024).items)
    }
    // The 33rd released array was dropped because the pool was at cap (32)
    assert.isFalse(popped.has(released[32]))
    assert.strictEqual(popped.size, 32)

    const custom = new BinaryStack(8)
    releaseBinaryStack(custom)
    const again = acquireBinaryStack(8)
    assert.notStrictEqual(again.items, custom.items)
    assert.strictEqual(again.items.length, 8)
  })

  it('fuzz 200 steps seed 0x0202 matches classic Stack(32)', () => {
    const rng = createRng(0x0202)
    const classic = new Stack(32)
    const binary = new BinaryStack(32)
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
      const runClassic = () => {
        if (op === 0) {
          classic.push(args.push)
        } else if (op === 1) {
          classic.pop()
        } else if (op === 2) {
          classic.dup(args.dup)
        } else if (op === 3) {
          classic.swap(args.swap)
        } else if (op === 4) {
          classic.exchange(args.exA, args.exB)
        } else {
          classic.peek(args.peek)
        }
      }
      const runBinary = () => {
        if (op === 0) {
          binary.push(args.push)
        } else if (op === 1) {
          binary.pop()
        } else if (op === 2) {
          binary.dup(args.dup)
        } else if (op === 3) {
          binary.swap(args.swap)
        } else if (op === 4) {
          binary.exchange(args.exA, args.exB)
        } else {
          binary.peek(args.peek)
        }
      }
      let classicErr: string | undefined
      try {
        runClassic()
      } catch (ce: unknown) {
        classicErr = (ce as EVMError).error
      }
      if (classicErr !== undefined) {
        assertEvmError(runBinary, classicErr)
      } else {
        runBinary()
      }
      assert.deepEqual(binary.toBigIntArray(), classic.getStack())
    }
  })
})
