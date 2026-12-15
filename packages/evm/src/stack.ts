import { readBigIntFromBytes32, writeBigIntToBytes32 } from '@ethereumjs/util'

import { EVMError } from './errors.ts'

const DEFAULT_HEIGHT = 1024
const STACK_POOL_MAX = 32

const stackPool: bigint[][] = []

/**
 * Implementation of the stack used in evm.
 */
export class Stack {
  // This array is initialized empty for default `new Stack()` (or pre-sized when acquired from the pool).
  // Once values are pushed, the array size never decreases until the stack is released.
  /** @internal */
  _store: bigint[]
  private _maxHeight: number

  /** @internal */
  _len: number = 0

  constructor(maxHeight?: number, backing?: bigint[]) {
    this._maxHeight = maxHeight ?? DEFAULT_HEIGHT
    if (backing !== undefined) {
      if (backing.length !== this._maxHeight) {
        throw new Error('Stack backing length must match maxHeight')
      }
      this._store = backing
    } else {
      // It is possible to initialize the array with `maxHeight` items. However,
      // this makes the constructor 10x slower for cold allocations; hot frames use `acquireStack()`.
      this._store = []
    }
  }

  get length() {
    return this._len
  }

  /**
   * Pushes a new bigint onto the stack.
   * @param value - Value to push (must fit within the configured max height)
   */
  push(value: bigint) {
    if (this._len >= this._maxHeight) {
      throw new EVMError(EVMError.errorMessages.STACK_OVERFLOW)
    }

    // Read current length, set `_store` to value, and then increase the length
    this._store[this._len++] = value
  }

  /**
   * Pops the top value from the stack.
   * @returns The value removed from the stack
   */
  pop(): bigint {
    if (this._len < 1) {
      throw new EVMError(EVMError.errorMessages.STACK_UNDERFLOW)
    }

    // Length is checked above, so pop shouldn't return undefined
    // First decrease current length, then read the item and return it
    // Note: this does thus not delete the item from the internal array
    // However, the length is decreased, so it is not accessible to external observers
    return this._store[--this._len]
  }

  /**
   * Pops multiple items from the stack with the top-most item returned first.
   * @param num - Number of items to pop (defaults to 1)
   * @returns Array containing the popped values
   */
  popN(num: number = 1): bigint[] {
    if (this._len < num) {
      throw new EVMError(EVMError.errorMessages.STACK_UNDERFLOW)
    }

    if (num === 0) {
      return []
    }

    const arr = Array(num)
    const cache = this._store

    for (let pop = 0; pop < num; pop++) {
      // Note: this thus also (correctly) reduces the length of the internal array (without deleting items)
      arr[pop] = cache[--this._len]
    }

    return arr
  }

  /**
   * Returns the stack item at {@link depthFromTop} (`0` = top) without allocating.
   */
  peekAt(depthFromTop: number): bigint {
    const index = this._len - 1 - depthFromTop
    if (index < 0) {
      throw new EVMError(EVMError.errorMessages.STACK_UNDERFLOW)
    }
    return this._store[index]
  }

  /**
   * Returns items from the stack without removing them.
   * @param num - Number of items to return (defaults to 1)
   * @returns Array of items, with index 0 representing the top of the stack
   * @throws {@link EVMError} with code STACK_UNDERFLOW if there are not enough items on the stack
   */
  peek(num: number = 1): bigint[] {
    const peekArray: bigint[] = Array(num)
    let start = this._len

    for (let peek = 0; peek < num; peek++) {
      const index = --start
      if (index < 0) {
        throw new EVMError(EVMError.errorMessages.STACK_UNDERFLOW)
      }
      peekArray[peek] = this._store[index]
    }
    return peekArray
  }

  /**
   * Swaps the top of the stack with another item.
   * @param position - Zero-based index from the top of the stack (0 swaps with the top itself)
   */
  swap(position: number) {
    if (this._len <= position) {
      throw new EVMError(EVMError.errorMessages.STACK_UNDERFLOW)
    }

    const head = this._len - 1
    const i = head - position
    const storageCached = this._store

    const tmp = storageCached[head]
    storageCached[head] = storageCached[i]
    storageCached[i] = tmp
  }

  /**
   * Pushes a copy of an item deeper in the stack.
   * @param position - One-based index of the item to duplicate
   */
  dup(position: number) {
    const len = this._len
    if (len < position) {
      throw new EVMError(EVMError.errorMessages.STACK_UNDERFLOW)
    }

    // Note: this code is borrowed from `push()` (avoids a call)
    if (len >= this._maxHeight) {
      throw new EVMError(EVMError.errorMessages.STACK_OVERFLOW)
    }

    const i = len - position
    this._store[this._len++] = this._store[i]
  }

  /**
   * Swaps two arbitrary entries relative to the top of the stack.
   * @param swap1 - Distance from the top (0 = top element) for the first entry
   * @param swap2 - Distance from the top for the second entry
   */
  exchange(swap1: number, swap2: number) {
    const headIndex = this._len - 1
    const exchangeIndex1 = headIndex - swap1
    const exchangeIndex2 = headIndex - swap2

    // Stack underflow is not possible in EOF
    if (exchangeIndex1 < 0 || exchangeIndex2 < 0) {
      throw new EVMError(EVMError.errorMessages.STACK_UNDERFLOW)
    }

    const cache = this._store[exchangeIndex2]
    this._store[exchangeIndex2] = this._store[exchangeIndex1]
    this._store[exchangeIndex1] = cache
  }

  /**
   * Pushes a 32-byte big-endian word read directly from `buf` at `offset`.
   */
  pushBytes32(buf: Uint8Array, offset = 0): void {
    this.push(readBigIntFromBytes32(buf, offset))
  }

  /**
   * Pops the top word and writes it as 32 big-endian bytes into `target` at `offset`.
   */
  popBytes32(target: Uint8Array, offset = 0): void {
    writeBigIntToBytes32(this.pop(), target, offset)
  }

  /**
   * Returns a copy of the current stack. This represents the actual state of the stack
   * (not the internal state of the stack, which might have unreachable elements in it)
   */
  getStack() {
    return this._store.slice(0, this._len)
  }
}

/**
 * Acquire a {@link Stack} backed by a pre-sized pooled `bigint[1024]` array (ADR D-007).
 */
export function acquireStack(maxHeight?: number): Stack {
  const height = maxHeight ?? DEFAULT_HEIGHT
  if (height === DEFAULT_HEIGHT) {
    const backing =
      stackPool.length > 0 ? stackPool.pop()! : Array.from({ length: height }, () => 0n)
    return new Stack(height, backing)
  }
  return new Stack(
    height,
    Array.from({ length: height }, () => 0n),
  )
}

/**
 * Detach and return a pooled `bigint[1024]` backing array, leaving `stack` holding a
 * compact snapshot of its live items (`0 .. _len`).
 */
export function releaseStack(stack: Stack): void {
  const backing = stack._store
  if (backing.length === DEFAULT_HEIGHT) {
    stack._store = backing.slice(0, stack._len)
    if (stackPool.length < STACK_POOL_MAX) {
      stackPool.push(backing)
    }
  }
}
