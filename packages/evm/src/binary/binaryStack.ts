import { readBigIntFromBytes32, writeBigIntToBytes32 } from '@ethereumjs/util'

import { EVMError } from '../errors.ts'

const STACK_POOL_MAX = 32
const DEFAULT_HEIGHT = 1024

const stackPool: bigint[][] = []

/**
 * EVM stack with a pre-sized {@link bigint} backing array and integer stack pointer (ADR D-007).
 */
export class BinaryStack {
  readonly items: bigint[]
  readonly maxHeight: number
  sp: number

  constructor(maxHeight?: number, backing?: bigint[]) {
    this.maxHeight = maxHeight ?? DEFAULT_HEIGHT
    if (backing !== undefined) {
      if (backing.length !== this.maxHeight) {
        throw new Error('BinaryStack backing length must match maxHeight')
      }
      this.items = backing
    } else {
      this.items = Array.from({ length: this.maxHeight }, () => 0n)
    }
    this.sp = 0
  }

  get length(): number {
    return this.sp
  }

  push(value: bigint): void {
    if (this.sp >= this.maxHeight) {
      throw new EVMError(EVMError.errorMessages.STACK_OVERFLOW)
    }
    this.items[this.sp++] = value
  }

  pop(): bigint {
    if (this.sp < 1) {
      throw new EVMError(EVMError.errorMessages.STACK_UNDERFLOW)
    }
    return this.items[--this.sp]
  }

  /** Top of stack at {@link depthFromTop} (0 = top). No allocation. */
  peekAt(depthFromTop: number): bigint {
    const index = this.sp - 1 - depthFromTop
    if (index < 0) {
      throw new EVMError(EVMError.errorMessages.STACK_UNDERFLOW)
    }
    return this.items[index]
  }

  /**
   * Classic stack order: index 0 is the top. Allocates (differential tests only).
   */
  peek(num: number = 1): bigint[] {
    const peekArray: bigint[] = Array(num)
    let start = this.sp
    for (let peek = 0; peek < num; peek++) {
      const index = --start
      if (index < 0) {
        throw new EVMError(EVMError.errorMessages.STACK_UNDERFLOW)
      }
      peekArray[peek] = this.items[index]
    }
    return peekArray
  }

  dup(position: number): void {
    const len = this.sp
    if (len < position) {
      throw new EVMError(EVMError.errorMessages.STACK_UNDERFLOW)
    }
    if (len >= this.maxHeight) {
      throw new EVMError(EVMError.errorMessages.STACK_OVERFLOW)
    }
    const i = len - position
    this.items[this.sp++] = this.items[i]
  }

  swap(position: number): void {
    if (this.sp <= position) {
      throw new EVMError(EVMError.errorMessages.STACK_UNDERFLOW)
    }
    const head = this.sp - 1
    const i = head - position
    const storageCached = this.items
    const tmp = storageCached[head]
    storageCached[head] = storageCached[i]
    storageCached[i] = tmp
  }

  exchange(swap1: number, swap2: number): void {
    const headIndex = this.sp - 1
    const exchangeIndex1 = headIndex - swap1
    const exchangeIndex2 = headIndex - swap2
    if (exchangeIndex1 < 0 || exchangeIndex2 < 0) {
      throw new EVMError(EVMError.errorMessages.STACK_UNDERFLOW)
    }
    const cache = this.items[exchangeIndex2]
    this.items[exchangeIndex2] = this.items[exchangeIndex1]
    this.items[exchangeIndex1] = cache
  }

  toBigIntArray(): bigint[] {
    return this.items.slice(0, this.sp)
  }

  pushBytes32(buf: Uint8Array, offset = 0): void {
    this.push(readBigIntFromBytes32(buf, offset))
  }

  popBytes32(target: Uint8Array, offset = 0): void {
    writeBigIntToBytes32(this.pop(), target, offset)
  }
}

export function acquireBinaryStack(maxHeight?: number): BinaryStack {
  const height = maxHeight ?? DEFAULT_HEIGHT
  if (height === DEFAULT_HEIGHT && stackPool.length > 0) {
    const backing = stackPool.pop()!
    return new BinaryStack(height, backing)
  }
  return new BinaryStack(height)
}

export function releaseBinaryStack(stack: BinaryStack): void {
  if (stack.maxHeight !== DEFAULT_HEIGHT) {
    return
  }
  stack.sp = 0
  if (stackPool.length < STACK_POOL_MAX) {
    stackPool.push(stack.items)
  }
}
