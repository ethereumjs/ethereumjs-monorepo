import { readBigIntFromBytes32, writeBigIntToBytes32 } from '@ethereumjs/util'
import { bench, describe } from 'vitest'

const STACK_DEPTH = 1024
const MASK32 = 0xffffffffn
const MASK64 = 0xffffffffffffffffn

const POOL: bigint[] = [
  0n,
  1n,
  2n,
  3n,
  7n,
  8n,
  31n,
  32n,
  63n,
  64n,
  128n,
  255n,
  256n,
  0xffn,
  2n ** 32n - 1n,
  2n ** 64n - 1n,
  2n ** 128n,
  2n ** 256n - 1n,
]

const OP = {
  PUSH: 1,
  POP: 2,
  DUP1: 3,
  SWAP1: 4,
  ADD: 5,
  SUB: 6,
  MUL: 7,
  AND: 8,
  OR: 9,
  XOR: 10,
  LT: 11,
  EQ: 12,
  SHL: 13,
  SHR: 14,
  DIV: 15,
  MOD: 16,
  MLOAD: 17,
  MSTORE: 18,
} as const

type Program = Uint8Array

const OPS_WITH_IMM = new Set<number>([OP.PUSH, OP.MLOAD, OP.MSTORE])

function validateProgram(program: Program, name: string): void {
  let pc = 0
  while (pc < program.length) {
    const op = program[pc]!
    if (op < OP.PUSH || op > OP.MSTORE) {
      const slice = Array.from(program.slice(Math.max(0, pc - 4), pc + 4))
      throw new Error(`${name}: invalid opcode ${op} at pc ${pc} near ${slice}`)
    }
    pc++
    if (OPS_WITH_IMM.has(op)) {
      if (pc >= program.length) {
        throw new Error(`${name}: missing immediate for op at pc ${pc - 1}`)
      }
      pc++
    }
  }
}

function buildMixedProgram(repeats: number): Program {
  const bytes: number[] = []
  for (let r = 0; r < repeats; r++) {
    const i = r
    const a = i % POOL.length
    const b = (i + 3) % POOL.length
    const c = (i + 5) % POOL.length
    const mask = 13
    const shift = (i + 11) % POOL.length
    const offset = [0, 7, 9, 10][i % 4]!
    bytes.push(
      OP.PUSH,
      a,
      OP.PUSH,
      b,
      OP.ADD,
      OP.DUP1,
      OP.PUSH,
      c,
      OP.MUL,
      OP.SUB,
      OP.PUSH,
      mask,
      OP.AND,
      OP.PUSH,
      mask,
      OP.OR,
      OP.XOR,
      OP.PUSH,
      1,
      OP.LT,
      OP.EQ,
      OP.PUSH,
      shift,
      OP.SHL,
      OP.PUSH,
      shift,
      OP.SHR,
      OP.DUP1,
      OP.SWAP1,
      OP.MSTORE,
      offset,
      OP.PUSH,
      offset,
      OP.MLOAD,
      OP.PUSH,
      8,
      OP.DIV,
      OP.PUSH,
      8,
      OP.MOD,
      OP.POP,
    )
  }
  const program = Uint8Array.from(bytes)
  validateProgram(program, 'mixed')
  return program
}

function buildArithmeticProgram(repeats: number): Program {
  const bytes: number[] = []
  for (let r = 0; r < repeats; r++) {
    const i = r
    const a = i % POOL.length
    const b = (i + 3) % POOL.length
    const c = (i + 5) % POOL.length
    const mask = 13
    const shift = (i + 11) % POOL.length
    bytes.push(
      OP.PUSH,
      a,
      OP.PUSH,
      b,
      OP.ADD,
      OP.DUP1,
      OP.PUSH,
      c,
      OP.MUL,
      OP.SUB,
      OP.PUSH,
      mask,
      OP.AND,
      OP.PUSH,
      mask,
      OP.OR,
      OP.XOR,
      OP.PUSH,
      1,
      OP.LT,
      OP.EQ,
      OP.PUSH,
      shift,
      OP.SHL,
      OP.PUSH,
      shift,
      OP.SHR,
      OP.DUP1,
      OP.SWAP1,
      OP.POP,
    )
  }
  const program = Uint8Array.from(bytes)
  validateProgram(program, 'arithmetic')
  return program
}

function buildMemoryProgram(repeats: number): Program {
  const bytes: number[] = []
  const offsetIdx = [0, 7, 9, 10]
  for (let r = 0; r < repeats; r++) {
    const val = (r + 2) % POOL.length
    const off = offsetIdx[r % 4]!
    bytes.push(OP.PUSH, val, OP.MSTORE, off, OP.PUSH, off, OP.MLOAD, OP.POP)
  }
  const program = Uint8Array.from(bytes)
  validateProgram(program, 'memory')
  return program
}

function packU32(limbs: Uint32Array, sp: number): bigint {
  const buf = new Uint8Array(32)
  const view = new DataView(buf.buffer)
  for (let i = 0; i < 4; i++) {
    const lo = BigInt(limbs[sp * 8 + i * 2] ?? 0)
    const hi = BigInt(limbs[sp * 8 + i * 2 + 1] ?? 0)
    view.setBigUint64(i * 8, (hi << 32n) | lo, false)
  }
  return readBigIntFromBytes32(buf, 0)
}

function unpackU32(value: bigint, limbs: Uint32Array, sp: number): void {
  const buf = new Uint8Array(32)
  writeBigIntToBytes32(BigInt.asUintN(256, value), buf, 0)
  const view = new DataView(buf.buffer)
  for (let i = 0; i < 4; i++) {
    const limb64 = view.getBigUint64(i * 8, false)
    limbs[sp * 8 + i * 2] = Number(limb64 & MASK32) >>> 0
    limbs[sp * 8 + i * 2 + 1] = Number((limb64 >> 32n) & MASK32) >>> 0
  }
}

function packU64(limbs: BigUint64Array, sp: number): bigint {
  const buf = new Uint8Array(32)
  const view = new DataView(buf.buffer)
  for (let i = 0; i < 4; i++) {
    view.setBigUint64(i * 8, limbs[sp * 4 + i] ?? 0n, false)
  }
  return readBigIntFromBytes32(buf, 0)
}

function unpackU64(value: bigint, limbs: BigUint64Array, sp: number): void {
  const buf = new Uint8Array(32)
  writeBigIntToBytes32(BigInt.asUintN(256, value), buf, 0)
  const view = new DataView(buf.buffer)
  for (let i = 0; i < 4; i++) {
    limbs[sp * 4 + i] = view.getBigUint64(i * 8, false)
  }
}

abstract class StackMachine {
  sp = 0
  memory = new Uint8Array(256)

  abstract reset(): void
  abstract pushWord(v: bigint): void
  abstract popWord(): bigint
  abstract dup1(): void
  abstract swap1(): void
  abstract add(): void
  abstract sub(): void
  abstract mul(): void
  abstract and(): void
  abstract or(): void
  abstract xor(): void
  abstract lt(): void
  abstract eq(): void
  abstract shl(): void
  abstract shr(): void
  abstract div(): void
  abstract mod(): void
  abstract mload(offset: bigint): void
  abstract readWordAt(spIndex: number): bigint

  run(program: Program): void {
    this.reset()
    for (let pc = 0; pc < program.length; ) {
      const op = program[pc]!
      pc++
      switch (op) {
        case OP.PUSH:
          this.pushWord(POOL[program[pc]!] ?? 0n)
          pc++
          break
        case OP.POP:
          this.sp--
          break
        case OP.DUP1:
          this.dup1()
          break
        case OP.SWAP1:
          this.swap1()
          break
        case OP.ADD:
          this.add()
          break
        case OP.SUB:
          this.sub()
          break
        case OP.MUL:
          this.mul()
          break
        case OP.AND:
          this.and()
          break
        case OP.OR:
          this.or()
          break
        case OP.XOR:
          this.xor()
          break
        case OP.LT:
          this.lt()
          break
        case OP.EQ:
          this.eq()
          break
        case OP.SHL:
          this.shl()
          break
        case OP.SHR:
          this.shr()
          break
        case OP.DIV:
          this.div()
          break
        case OP.MOD:
          this.mod()
          break
        case OP.MLOAD:
          this.mload(POOL[program[pc]!]!)
          pc++
          break
        case OP.MSTORE: {
          const off = POOL[program[pc]!]!
          pc++
          const val = this.popWord()
          writeBigIntToBytes32(val, this.memory, Number(off))
          break
        }
        default:
          throw new Error(`unknown op ${op}`)
      }
    }
  }
}

class BigIntStack extends StackMachine {
  stack = new Array<bigint>(STACK_DEPTH).fill(0n)

  reset(): void {
    this.sp = 0
    this.memory.fill(0)
  }

  pushWord(v: bigint): void {
    this.stack[this.sp] = BigInt.asUintN(256, v ?? 0n)
    this.sp++
  }

  popWord(): bigint {
    this.sp--
    return this.stack[this.sp] ?? 0n
  }

  readWordAt(index: number): bigint {
    return this.stack[index]!
  }

  dup1(): void {
    this.stack[this.sp] = this.stack[this.sp - 1]!
    this.sp++
  }

  swap1(): void {
    const top = this.stack[this.sp - 1]!
    this.stack[this.sp - 1] = this.stack[this.sp - 2]!
    this.stack[this.sp - 2] = top
  }

  add(): void {
    const b = this.popWord()
    const a = this.popWord()
    this.pushWord(a + b)
  }

  sub(): void {
    const b = this.popWord()
    const a = this.popWord()
    this.pushWord(BigInt.asUintN(256, a - b))
  }

  mul(): void {
    const b = this.popWord()
    const a = this.popWord()
    this.pushWord(BigInt.asUintN(256, a * b))
  }

  and(): void {
    const b = this.popWord()
    const a = this.popWord()
    this.pushWord(BigInt.asUintN(256, a & b))
  }

  or(): void {
    const b = this.popWord()
    const a = this.popWord()
    this.pushWord(BigInt.asUintN(256, a | b))
  }

  xor(): void {
    const b = this.popWord()
    const a = this.popWord()
    this.pushWord(BigInt.asUintN(256, a ^ b))
  }

  lt(): void {
    const b = this.popWord()
    const a = this.popWord()
    this.pushWord(a < b ? 1n : 0n)
  }

  eq(): void {
    const b = this.popWord()
    const a = this.popWord()
    this.pushWord(a === b ? 1n : 0n)
  }

  shl(): void {
    const shift = this.popWord()
    const value = this.popWord()
    if (shift >= 256n) {
      this.pushWord(0n)
      return
    }
    this.pushWord(BigInt.asUintN(256, value << shift))
  }

  shr(): void {
    const shift = this.popWord()
    const value = this.popWord()
    if (shift >= 256n) {
      this.pushWord(0n)
      return
    }
    this.pushWord(value >> shift)
  }

  div(): void {
    const b = this.popWord()
    const a = this.popWord()
    this.pushWord(b === 0n ? 0n : a / b)
  }

  mod(): void {
    const b = this.popWord()
    const a = this.popWord()
    this.pushWord(b === 0n ? 0n : a % b)
  }

  mload(offset: bigint): void {
    this.pushWord(readBigIntFromBytes32(this.memory, Number(offset)))
  }
}

class Uint32Stack extends StackMachine {
  limbs = new Uint32Array(STACK_DEPTH * 8)

  reset(): void {
    this.sp = 0
    this.memory.fill(0)
  }

  pushWord(v: bigint): void {
    unpackU32(v, this.limbs, this.sp)
    this.sp++
  }

  popWord(): bigint {
    this.sp--
    return packU32(this.limbs, this.sp)
  }

  readWordAt(index: number): bigint {
    return packU32(this.limbs, index)
  }

  dup1(): void {
    const base = (this.sp - 1) * 8
    const dest = this.sp * 8
    for (let i = 0; i < 8; i++) this.limbs[dest + i] = this.limbs[base + i]!
    this.sp++
  }

  swap1(): void {
    const a = (this.sp - 1) * 8
    const b = (this.sp - 2) * 8
    for (let i = 0; i < 8; i++) {
      const tmp = this.limbs[a + i]!
      this.limbs[a + i] = this.limbs[b + i]!
      this.limbs[b + i] = tmp
    }
  }

  private popTwoPushOne(fn: (a: bigint, b: bigint) => bigint): void {
    const b = this.popWord()
    const a = this.popWord()
    this.pushWord(fn(a, b))
  }

  add(): void {
    this.popTwoPushOne((a, b) => BigInt.asUintN(256, a + b))
  }

  sub(): void {
    this.popTwoPushOne((a, b) => BigInt.asUintN(256, a - b))
  }

  mul(): void {
    this.popTwoPushOne((a, b) => BigInt.asUintN(256, a * b))
  }

  and(): void {
    this.popTwoPushOne((a, b) => a & b)
  }
  or(): void {
    this.popTwoPushOne((a, b) => a | b)
  }
  xor(): void {
    this.popTwoPushOne((a, b) => a ^ b)
  }
  lt(): void {
    this.popTwoPushOne((a, b) => (a < b ? 1n : 0n))
  }
  eq(): void {
    this.popTwoPushOne((a, b) => (a === b ? 1n : 0n))
  }

  shl(): void {
    const shift = this.popWord()
    const value = this.popWord()
    if (shift >= 256n) {
      this.pushWord(0n)
      return
    }
    this.pushWord(BigInt.asUintN(256, value << shift))
  }

  shr(): void {
    const shift = this.popWord()
    const value = this.popWord()
    if (shift >= 256n) {
      this.pushWord(0n)
      return
    }
    this.pushWord(value >> shift)
  }

  div(): void {
    const b = this.popWord()
    const a = this.popWord()
    this.pushWord(b === 0n ? 0n : a / b)
  }

  mod(): void {
    const b = this.popWord()
    const a = this.popWord()
    this.pushWord(b === 0n ? 0n : a % b)
  }

  mload(offset: bigint): void {
    this.pushWord(readBigIntFromBytes32(this.memory, Number(offset)))
  }
}

class Uint64Stack extends StackMachine {
  limbs = new BigUint64Array(STACK_DEPTH * 4)

  reset(): void {
    this.sp = 0
    this.memory.fill(0)
  }

  pushWord(v: bigint): void {
    unpackU64(v, this.limbs, this.sp)
    this.sp++
  }

  popWord(): bigint {
    this.sp--
    return packU64(this.limbs, this.sp)
  }

  readWordAt(index: number): bigint {
    return packU64(this.limbs, index)
  }

  dup1(): void {
    const base = (this.sp - 1) * 4
    const dest = this.sp * 4
    for (let i = 0; i < 4; i++) this.limbs[dest + i] = this.limbs[base + i] ?? 0n
    this.sp++
  }

  swap1(): void {
    const a = (this.sp - 1) * 4
    const b = (this.sp - 2) * 4
    for (let i = 0; i < 4; i++) {
      const tmp = this.limbs[a + i] ?? 0n
      this.limbs[a + i] = this.limbs[b + i] ?? 0n
      this.limbs[b + i] = tmp
    }
  }

  private popTwoPushOne(fn: (a: bigint, b: bigint) => bigint): void {
    const b = this.popWord()
    const a = this.popWord()
    this.pushWord(fn(a, b))
  }

  add(): void {
    this.popTwoPushOne((a, b) => BigInt.asUintN(256, a + b))
  }
  sub(): void {
    this.popTwoPushOne((a, b) => BigInt.asUintN(256, a - b))
  }
  mul(): void {
    this.popTwoPushOne((a, b) => BigInt.asUintN(256, a * b))
  }
  and(): void {
    this.popTwoPushOne((a, b) => a & b)
  }
  or(): void {
    this.popTwoPushOne((a, b) => a | b)
  }
  xor(): void {
    this.popTwoPushOne((a, b) => a ^ b)
  }
  lt(): void {
    this.popTwoPushOne((a, b) => (a < b ? 1n : 0n))
  }
  eq(): void {
    this.popTwoPushOne((a, b) => (a === b ? 1n : 0n))
  }

  shl(): void {
    const shift = this.popWord()
    const value = this.popWord()
    if (shift >= 256n) {
      this.pushWord(0n)
      return
    }
    this.pushWord(BigInt.asUintN(256, value << shift))
  }

  shr(): void {
    const shift = this.popWord()
    const value = this.popWord()
    if (shift >= 256n) {
      this.pushWord(0n)
      return
    }
    this.pushWord(value >> shift)
  }

  div(): void {
    const b = this.popWord()
    const a = this.popWord()
    this.pushWord(b === 0n ? 0n : a / b)
  }

  mod(): void {
    const b = this.popWord()
    const a = this.popWord()
    this.pushWord(b === 0n ? 0n : a % b)
  }

  mload(offset: bigint): void {
    this.pushWord(readBigIntFromBytes32(this.memory, Number(offset)))
  }
}

function assertMachinesMatch(
  oracle: BigIntStack,
  other: StackMachine,
  program: Program,
  name: string,
): void {
  oracle.run(program)
  other.run(program)
  if (oracle.sp !== other.sp) {
    throw new Error(`${name}: sp mismatch ${oracle.sp} vs ${other.sp}`)
  }
  for (let i = 0; i < oracle.sp; i++) {
    if (oracle.readWordAt(i) !== other.readWordAt(i)) {
      throw new Error(`${name}: stack mismatch at ${i}`)
    }
  }
  for (let i = 0; i < oracle.memory.length; i++) {
    if (oracle.memory[i] !== other.memory[i]) {
      throw new Error(`${name}: memory mismatch at ${i}`)
    }
  }
}

const mixedProgram = buildMixedProgram(256)
const arithmeticProgram = buildArithmeticProgram(256)
const memoryProgram = buildMemoryProgram(256)

const oracle = new BigIntStack()
const u32 = new Uint32Stack()
const u64 = new Uint64Stack()

for (const [prog, label] of [
  [mixedProgram, 'mixed'],
  [arithmeticProgram, 'arithmetic'],
  [memoryProgram, 'memory'],
] as const) {
  assertMachinesMatch(oracle, oracle, prog, `bigint sanity ${label}`)
}

function qualifyCandidate(other: StackMachine, id: string): boolean {
  for (const [prog, label] of [
    [mixedProgram, 'mixed'],
    [arithmeticProgram, 'arithmetic'],
    [memoryProgram, 'memory'],
  ] as const) {
    try {
      assertMachinesMatch(oracle, other, prog, `${id} ${label}`)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      console.warn(`[stack limb bench] ${id} disqualified: ${msg}`)
      return false
    }
  }
  return true
}

const uint32Qualified = qualifyCandidate(u32, 'uint32')
const uint64Qualified = qualifyCandidate(u64, 'uint64')

describe('stack limb bake-off', () => {
  bench('stack bigint mixed', () => {
    oracle.run(mixedProgram)
  })
  if (uint32Qualified) {
    bench('stack uint32 mixed', () => {
      u32.run(mixedProgram)
    })
  }
  if (uint64Qualified) {
    bench('stack uint64 mixed', () => {
      u64.run(mixedProgram)
    })
  }
  bench('stack bigint arithmetic', () => {
    oracle.run(arithmeticProgram)
  })
  if (uint32Qualified) {
    bench('stack uint32 arithmetic', () => {
      u32.run(arithmeticProgram)
    })
  }
  if (uint64Qualified) {
    bench('stack uint64 arithmetic', () => {
      u64.run(arithmeticProgram)
    })
  }
  bench('stack bigint memory', () => {
    oracle.run(memoryProgram)
  })
  if (uint32Qualified) {
    bench('stack uint32 memory', () => {
      u32.run(memoryProgram)
    })
  }
  if (uint64Qualified) {
    bench('stack uint64 memory', () => {
      u64.run(memoryProgram)
    })
  }
})
