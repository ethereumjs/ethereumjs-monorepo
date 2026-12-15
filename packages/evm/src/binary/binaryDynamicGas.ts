import { EVMError } from '../errors.ts'

import type { EVMErrorType } from '../errors.ts'
import type { BinaryMemory } from './binaryMemory.ts'
import type { ForkConfig } from './forkConfig.ts'

/** Frame keeps running. */
export const HALT_NONE = 0
/** `STOP`, `RETURN`, `SELFDESTRUCT`: normal halt, no exception. */
export const HALT_STOP = 1
export const HALT_REVERT = 2
export const HALT_OUT_OF_GAS = 3
export const HALT_STACK_UNDERFLOW = 4
export const HALT_STACK_OVERFLOW = 5
export const HALT_INVALID_OPCODE = 6
export const HALT_INVALID_JUMP = 7
export const HALT_STATIC_STATE_CHANGE = 8
export const HALT_OUT_OF_RANGE = 9
export const HALT_REFUND_EXHAUSTED = 10
export const HALT_INITCODE_SIZE_VIOLATION = 11

const HALT_MESSAGES: (EVMErrorType | undefined)[] = [
  undefined,
  undefined,
  EVMError.errorMessages.REVERT,
  EVMError.errorMessages.OUT_OF_GAS,
  EVMError.errorMessages.STACK_UNDERFLOW,
  EVMError.errorMessages.STACK_OVERFLOW,
  EVMError.errorMessages.INVALID_OPCODE,
  EVMError.errorMessages.INVALID_JUMP,
  EVMError.errorMessages.STATIC_STATE_CHANGE,
  EVMError.errorMessages.OUT_OF_RANGE,
  EVMError.errorMessages.REFUND_EXHAUSTED,
  EVMError.errorMessages.INITCODE_SIZE_VIOLATION,
]

/** Classic {@link EVMError} message for a halt code (`undefined` for a normal stop). */
export function haltErrorMessage(halt: number): EVMErrorType | undefined {
  return HALT_MESSAGES[halt]
}

const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER)

/**
 * Memory expansion cost for touching `[offset, offset + size)`, mirroring classic `subMemUsage`.
 *
 * Size `0` is free and does not grow memory. A range that does not fit a safe integer returns
 * `Infinity`, which the caller charges as an ordinary out-of-gas (`useGas` zeros `gasLeft`).
 */
export function memoryExpansionGas(
  mem: BinaryMemory,
  offset: bigint,
  size: bigint,
  fork: ForkConfig,
): number {
  if (size === 0n) return 0
  if (offset > MAX_SAFE || size > MAX_SAFE) return Number.POSITIVE_INFINITY
  return mem.expandGas(Number(offset), Number(size), fork.memoryGas, fork.quadCoefficientDivGas)
}

/** `perWord * ceil(length / 32)`; `Infinity` when `length` is not a safe integer. */
export function wordGas(length: bigint, perWord: number): number {
  if (length > MAX_SAFE) return Number.POSITIVE_INFINITY
  return Math.ceil(Number(length) / 32) * perWord
}

/** Minimal bit length of a non-negative word (`0n` has length `0`). */
export function bitLengthOfWord(x: bigint): number {
  let bits = 0
  while (x >= 18446744073709551616n) {
    x >>= 64n
    bits += 64
  }
  const hi = Number(x >> 32n)
  if (hi !== 0) return bits + 64 - Math.clz32(hi)
  const lo = Number(x)
  return lo === 0 ? bits : bits + 32 - Math.clz32(lo)
}

/**
 * Dynamic gas for the synchronous opcodes that do not have an inline fast path in the loop
 * (`EXP`, `KECCAK256`, the copy family, `LOG0`–`LOG4`, `RETURN`, `REVERT`).
 *
 * Returns the cost to add to the base fee, or `-halt` when classic traps during its gas
 * handler (stack underflow, static context, out of range, return-data out of gas). A trap
 * leaves `gasLeft` unchanged; only an unaffordable cost zeros it.
 */
export function syncDynamicGas(
  op: number,
  items: bigint[],
  sp: number,
  mem: BinaryMemory,
  fork: ForkConfig,
  isStatic: boolean,
  returnDataLength: number,
): number {
  switch (op) {
    case 0x0a: {
      if (sp < 2) return -HALT_STACK_UNDERFLOW
      const exponent = items[sp - 2]
      if (exponent === 0n) return 0
      const byteLength = Math.ceil(bitLengthOfWord(exponent) / 8)
      if (byteLength < 1 || byteLength > 32) return -HALT_OUT_OF_RANGE
      return byteLength * fork.expByteGas
    }
    case 0x20: {
      if (sp < 2) return -HALT_STACK_UNDERFLOW
      const length = items[sp - 2]
      return (
        memoryExpansionGas(mem, items[sp - 1], length, fork) +
        wordGas(length, fork.keccak256WordGas)
      )
    }
    case 0x37:
    case 0x39: {
      if (sp < 3) return -HALT_STACK_UNDERFLOW
      const length = items[sp - 3]
      let cost = memoryExpansionGas(mem, items[sp - 1], length, fork)
      if (length !== 0n) cost += wordGas(length, fork.copyGas)
      return cost
    }
    case 0x3e: {
      if (sp < 3) return -HALT_STACK_UNDERFLOW
      const length = items[sp - 3]
      if (items[sp - 2] + length > BigInt(returnDataLength)) return -HALT_OUT_OF_GAS
      let cost = memoryExpansionGas(mem, items[sp - 1], length, fork)
      if (length !== 0n) cost += wordGas(length, fork.copyGas)
      return cost
    }
    case 0x5e: {
      if (sp < 3) return -HALT_STACK_UNDERFLOW
      const length = items[sp - 3]
      let cost = wordGas(length, 3)
      cost += memoryExpansionGas(mem, items[sp - 2], length, fork)
      cost += memoryExpansionGas(mem, items[sp - 1], length, fork)
      return cost
    }
    case 0xa0:
    case 0xa1:
    case 0xa2:
    case 0xa3:
    case 0xa4: {
      if (isStatic) return -HALT_STATIC_STATE_CHANGE
      if (sp < 2) return -HALT_STACK_UNDERFLOW
      const length = items[sp - 2]
      let cost = memoryExpansionGas(mem, items[sp - 1], length, fork)
      cost += fork.logTopicGas * (op - 0xa0)
      cost += length > MAX_SAFE ? Number.POSITIVE_INFINITY : Number(length) * fork.logDataGas
      return cost
    }
    case 0xf3:
    case 0xfd: {
      if (sp < 2) return -HALT_STACK_UNDERFLOW
      return memoryExpansionGas(mem, items[sp - 1], items[sp - 2], fork)
    }
    default:
      return 0
  }
}
