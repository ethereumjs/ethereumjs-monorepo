import { bench, describe } from 'vitest'

const STACK_DEPTH = 1024
const MASK64 = 0xffffffffffffffffn
const MEM_BYTES = 256

const POOL: readonly bigint[] = [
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

const POOL_U32 = new Uint32Array(POOL.length * 8)
const POOL_U64 = new BigUint64Array(POOL.length * 4)
for (let p = 0; p < POOL.length; p++) {
  let v = POOL[p]!
  for (let i = 0; i < 8; i++) {
    POOL_U32[p * 8 + i] = Number(v & 0xffffffffn) >>> 0
    v >>= 32n
  }
  v = POOL[p]!
  for (let i = 0; i < 4; i++) {
    POOL_U64[p * 4 + i] = v & MASK64
    v >>= 64n
  }
}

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

const MEM_OFFSETS = [0, 32, 64, 128] as const

function validateProgram(program: Program, name: string): void {
  let pc = 0
  while (pc < program.length) {
    const op = program[pc]!
    if (op < OP.PUSH || op > OP.MSTORE) {
      throw new Error(`${name}: invalid opcode ${op} at pc ${pc}`)
    }
    pc++
    if (op === OP.PUSH || op === OP.MLOAD || op === OP.MSTORE) {
      if (pc >= program.length) {
        throw new Error(`${name}: missing immediate for op ${op} at pc ${pc - 1}`)
      }
      pc++
    }
  }
}

/**
 * Balanced mixed workload: every repeat starts and ends at sp = 0, exercises
 * every opcode including 256-bit wraparound, shift >= 256, and DIV/MOD by 0.
 */
function buildMixedProgram(repeats: number): Program {
  const bytes: number[] = []
  for (let r = 0; r < repeats; r++) {
    const a = r % POOL.length
    const b = (r + 3) % POOL.length
    const c = (r + 5) % POOL.length
    const mask = 13 // 0xffn
    const shift1 = (r + 11) % POOL.length // hits 256n (index 12) and huge shifts
    const shift2 = (r + 4) % POOL.length
    const divIdx = r % 8 === 0 ? 0 : (r + 7) % POOL.length // hits 0n divisor
    const modIdx = r % 8 === 1 ? 0 : (r + 9) % POOL.length // hits 0n divisor
    const off = MEM_OFFSETS[r & 3]!
    bytes.push(
      OP.PUSH,
      a, // sp=1
      OP.PUSH,
      b, // sp=2
      OP.ADD, // sp=1
      OP.DUP1, // sp=2
      OP.PUSH,
      c, // sp=3
      OP.MUL, // sp=2
      OP.SUB, // sp=1
      OP.PUSH,
      mask, // sp=2
      OP.AND, // sp=1
      OP.PUSH,
      mask, // sp=2
      OP.OR, // sp=1
      OP.PUSH,
      a, // sp=2
      OP.XOR, // sp=1
      OP.DUP1, // sp=2
      OP.PUSH,
      1, // sp=3
      OP.LT, // sp=2
      OP.PUSH,
      1, // sp=3
      OP.EQ, // sp=2
      OP.POP, // sp=1
      OP.PUSH,
      shift1, // sp=2
      OP.SHL, // sp=1
      OP.PUSH,
      shift2, // sp=2
      OP.SHR, // sp=1
      OP.DUP1, // sp=2
      OP.SWAP1, // sp=2
      OP.MSTORE,
      off, // sp=1
      OP.MLOAD,
      off, // sp=2
      OP.ADD, // sp=1
      OP.PUSH,
      divIdx, // sp=2
      OP.SWAP1, // sp=2 (top = numerator, second = divisor)
      OP.DIV, // sp=1
      OP.PUSH,
      modIdx, // sp=2
      OP.SWAP1, // sp=2
      OP.MOD, // sp=1
      OP.POP, // sp=0
    )
  }
  const program = Uint8Array.from(bytes)
  validateProgram(program, 'mixed')
  return program
}

/** Arithmetic + bitwise + shift subset (no DIV, MOD, MLOAD, MSTORE). */
function buildArithmeticProgram(repeats: number): Program {
  const bytes: number[] = []
  for (let r = 0; r < repeats; r++) {
    const a = r % POOL.length
    const b = (r + 3) % POOL.length
    const c = (r + 5) % POOL.length
    const mask = 13
    const shift1 = (r + 11) % POOL.length
    const shift2 = (r + 4) % POOL.length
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
      OP.PUSH,
      a,
      OP.XOR,
      OP.DUP1,
      OP.PUSH,
      1,
      OP.LT,
      OP.PUSH,
      1,
      OP.EQ,
      OP.POP,
      OP.PUSH,
      shift1,
      OP.SHL,
      OP.PUSH,
      shift2,
      OP.SHR,
      OP.DUP1,
      OP.SWAP1,
      OP.POP,
      OP.POP,
    )
  }
  const program = Uint8Array.from(bytes)
  validateProgram(program, 'arithmetic')
  return program
}

/** Memory round-trip workload: PUSH, MSTORE, MLOAD, POP. */
function buildMemoryProgram(repeats: number): Program {
  const bytes: number[] = []
  for (let r = 0; r < repeats; r++) {
    const val = (r + 2) % POOL.length
    const off = MEM_OFFSETS[r & 3]!
    bytes.push(OP.PUSH, val, OP.MSTORE, off, OP.MLOAD, off, OP.POP)
  }
  const program = Uint8Array.from(bytes)
  validateProgram(program, 'memory')
  return program
}

/** Candidate C: pre-sized bigint[] (1024) + integer sp + cached DataView. */
class BigIntStackMachine {
  stack = new Array<bigint>(STACK_DEPTH).fill(0n)
  sp = 0
  memory = new Uint8Array(MEM_BYTES)
  memView = new DataView(this.memory.buffer)

  reset(): void {
    this.sp = 0
    this.memory.fill(0)
  }

  readWordAt(index: number): bigint {
    return this.stack[index]!
  }

  step(program: Program, pc: number): number {
    const stack = this.stack
    const view = this.memView
    let sp = this.sp
    const op = program[pc++]!
    switch (op) {
      case OP.PUSH:
        stack[sp++] = POOL[program[pc++]!]!
        break
      case OP.POP:
        sp--
        break
      case OP.DUP1:
        stack[sp] = stack[sp - 1]!
        sp++
        break
      case OP.SWAP1: {
        const t = stack[sp - 1]!
        stack[sp - 1] = stack[sp - 2]!
        stack[sp - 2] = t
        break
      }
      case OP.ADD:
        sp--
        stack[sp - 1] = BigInt.asUintN(256, stack[sp]! + stack[sp - 1]!)
        break
      case OP.SUB:
        sp--
        stack[sp - 1] = BigInt.asUintN(256, stack[sp]! - stack[sp - 1]!)
        break
      case OP.MUL:
        sp--
        stack[sp - 1] = BigInt.asUintN(256, stack[sp]! * stack[sp - 1]!)
        break
      case OP.AND:
        sp--
        stack[sp - 1] = stack[sp]! & stack[sp - 1]!
        break
      case OP.OR:
        sp--
        stack[sp - 1] = stack[sp]! | stack[sp - 1]!
        break
      case OP.XOR:
        sp--
        stack[sp - 1] = stack[sp]! ^ stack[sp - 1]!
        break
      case OP.LT:
        sp--
        stack[sp - 1] = stack[sp]! < stack[sp - 1]! ? 1n : 0n
        break
      case OP.EQ:
        sp--
        stack[sp - 1] = stack[sp]! === stack[sp - 1]! ? 1n : 0n
        break
      case OP.SHL: {
        sp--
        const shift = stack[sp]!
        stack[sp - 1] = shift >= 256n ? 0n : BigInt.asUintN(256, stack[sp - 1]! << shift)
        break
      }
      case OP.SHR: {
        sp--
        const shift = stack[sp]!
        stack[sp - 1] = shift >= 256n ? 0n : stack[sp - 1]! >> shift
        break
      }
      case OP.DIV: {
        sp--
        const b = stack[sp - 1]!
        stack[sp - 1] = b === 0n ? 0n : stack[sp]! / b
        break
      }
      case OP.MOD: {
        sp--
        const b = stack[sp - 1]!
        stack[sp - 1] = b === 0n ? 0n : stack[sp]! % b
        break
      }
      case OP.MLOAD: {
        const off = program[pc++]!
        stack[sp++] =
          (view.getBigUint64(off, false) << 192n) |
          (view.getBigUint64(off + 8, false) << 128n) |
          (view.getBigUint64(off + 16, false) << 64n) |
          view.getBigUint64(off + 24, false)
        break
      }
      case OP.MSTORE: {
        const off = program[pc++]!
        const val = stack[--sp]!
        view.setBigUint64(off, (val >> 192n) & MASK64, false)
        view.setBigUint64(off + 8, (val >> 128n) & MASK64, false)
        view.setBigUint64(off + 16, (val >> 64n) & MASK64, false)
        view.setBigUint64(off + 24, val & MASK64, false)
        break
      }
      default:
        throw new Error(`unknown op ${op}`)
    }
    this.sp = sp
    return pc
  }

  run(program: Program): void {
    const stack = this.stack
    const view = this.memView
    this.memory.fill(0)
    let sp = 0
    const len = program.length
    for (let pc = 0; pc < len; ) {
      const op = program[pc++]!
      switch (op) {
        case OP.PUSH:
          stack[sp++] = POOL[program[pc++]!]!
          break
        case OP.POP:
          sp--
          break
        case OP.DUP1:
          stack[sp] = stack[sp - 1]!
          sp++
          break
        case OP.SWAP1: {
          const t = stack[sp - 1]!
          stack[sp - 1] = stack[sp - 2]!
          stack[sp - 2] = t
          break
        }
        case OP.ADD:
          sp--
          stack[sp - 1] = BigInt.asUintN(256, stack[sp]! + stack[sp - 1]!)
          break
        case OP.SUB:
          sp--
          stack[sp - 1] = BigInt.asUintN(256, stack[sp]! - stack[sp - 1]!)
          break
        case OP.MUL:
          sp--
          stack[sp - 1] = BigInt.asUintN(256, stack[sp]! * stack[sp - 1]!)
          break
        case OP.AND:
          sp--
          stack[sp - 1] = stack[sp]! & stack[sp - 1]!
          break
        case OP.OR:
          sp--
          stack[sp - 1] = stack[sp]! | stack[sp - 1]!
          break
        case OP.XOR:
          sp--
          stack[sp - 1] = stack[sp]! ^ stack[sp - 1]!
          break
        case OP.LT:
          sp--
          stack[sp - 1] = stack[sp]! < stack[sp - 1]! ? 1n : 0n
          break
        case OP.EQ:
          sp--
          stack[sp - 1] = stack[sp]! === stack[sp - 1]! ? 1n : 0n
          break
        case OP.SHL: {
          sp--
          const shift = stack[sp]!
          stack[sp - 1] = shift >= 256n ? 0n : BigInt.asUintN(256, stack[sp - 1]! << shift)
          break
        }
        case OP.SHR: {
          sp--
          const shift = stack[sp]!
          stack[sp - 1] = shift >= 256n ? 0n : stack[sp - 1]! >> shift
          break
        }
        case OP.DIV: {
          sp--
          const b = stack[sp - 1]!
          stack[sp - 1] = b === 0n ? 0n : stack[sp]! / b
          break
        }
        case OP.MOD: {
          sp--
          const b = stack[sp - 1]!
          stack[sp - 1] = b === 0n ? 0n : stack[sp]! % b
          break
        }
        case OP.MLOAD: {
          const off = program[pc++]!
          stack[sp++] =
            (view.getBigUint64(off, false) << 192n) |
            (view.getBigUint64(off + 8, false) << 128n) |
            (view.getBigUint64(off + 16, false) << 64n) |
            view.getBigUint64(off + 24, false)
          break
        }
        case OP.MSTORE: {
          const off = program[pc++]!
          const val = stack[--sp]!
          view.setBigUint64(off, (val >> 192n) & MASK64, false)
          view.setBigUint64(off + 8, (val >> 128n) & MASK64, false)
          view.setBigUint64(off + 16, (val >> 64n) & MASK64, false)
          view.setBigUint64(off + 24, val & MASK64, false)
          break
        }
        default:
          throw new Error(`unknown op ${op}`)
      }
    }
    this.sp = sp
  }
}

/** Candidate A: flat Uint32Array (8 x 32-bit LE limbs), zero heap allocation on hot ops. */
class Uint32StackMachine {
  limbs = new Uint32Array(STACK_DEPTH * 8)
  sp = 0
  memory = new Uint8Array(MEM_BYTES)
  memView = new DataView(this.memory.buffer)
  private ah = new Uint32Array(16)
  private bh = new Uint32Array(16)
  private mulOut = new Uint32Array(16)

  reset(): void {
    this.sp = 0
    this.memory.fill(0)
  }

  readWordAt(index: number): bigint {
    const base = index << 3
    const limbs = this.limbs
    return (
      (BigInt(limbs[base + 7]!) << 224n) |
      (BigInt(limbs[base + 6]!) << 192n) |
      (BigInt(limbs[base + 5]!) << 160n) |
      (BigInt(limbs[base + 4]!) << 128n) |
      (BigInt(limbs[base + 3]!) << 96n) |
      (BigInt(limbs[base + 2]!) << 64n) |
      (BigInt(limbs[base + 1]!) << 32n) |
      BigInt(limbs[base]!)
    )
  }

  private writeWordAt(base: number, v: bigint): void {
    const limbs = this.limbs
    limbs[base] = Number(v & 0xffffffffn) >>> 0
    limbs[base + 1] = Number((v >> 32n) & 0xffffffffn) >>> 0
    limbs[base + 2] = Number((v >> 64n) & 0xffffffffn) >>> 0
    limbs[base + 3] = Number((v >> 96n) & 0xffffffffn) >>> 0
    limbs[base + 4] = Number((v >> 128n) & 0xffffffffn) >>> 0
    limbs[base + 5] = Number((v >> 160n) & 0xffffffffn) >>> 0
    limbs[base + 6] = Number((v >> 192n) & 0xffffffffn) >>> 0
    limbs[base + 7] = Number((v >> 224n) & 0xffffffffn) >>> 0
  }

  private execOp(op: number, program: Program, pc: number, sp: number): [number, number] {
    const limbs = this.limbs
    const view = this.memView
    switch (op) {
      case OP.PUSH: {
        const src = program[pc++]! << 3
        const dst = sp << 3
        limbs[dst] = POOL_U32[src]!
        limbs[dst + 1] = POOL_U32[src + 1]!
        limbs[dst + 2] = POOL_U32[src + 2]!
        limbs[dst + 3] = POOL_U32[src + 3]!
        limbs[dst + 4] = POOL_U32[src + 4]!
        limbs[dst + 5] = POOL_U32[src + 5]!
        limbs[dst + 6] = POOL_U32[src + 6]!
        limbs[dst + 7] = POOL_U32[src + 7]!
        sp++
        break
      }
      case OP.POP:
        sp--
        break
      case OP.DUP1: {
        const src = (sp - 1) << 3
        const dst = sp << 3
        limbs[dst] = limbs[src]!
        limbs[dst + 1] = limbs[src + 1]!
        limbs[dst + 2] = limbs[src + 2]!
        limbs[dst + 3] = limbs[src + 3]!
        limbs[dst + 4] = limbs[src + 4]!
        limbs[dst + 5] = limbs[src + 5]!
        limbs[dst + 6] = limbs[src + 6]!
        limbs[dst + 7] = limbs[src + 7]!
        sp++
        break
      }
      case OP.SWAP1: {
        const a = (sp - 1) << 3
        const b = (sp - 2) << 3
        for (let i = 0; i < 8; i++) {
          const t = limbs[a + i]!
          limbs[a + i] = limbs[b + i]!
          limbs[b + i] = t
        }
        break
      }
      case OP.ADD: {
        sp--
        const a = sp << 3
        const b = (sp - 1) << 3
        let carry = 0
        for (let i = 0; i < 8; i++) {
          const sum = limbs[a + i]! + limbs[b + i]! + carry
          limbs[b + i] = sum >>> 0
          carry = sum >= 0x100000000 ? 1 : 0
        }
        break
      }
      case OP.SUB: {
        sp--
        const a = sp << 3
        const b = (sp - 1) << 3
        let borrow = 0
        for (let i = 0; i < 8; i++) {
          const diff = limbs[a + i]! - limbs[b + i]! - borrow
          if (diff < 0) {
            limbs[b + i] = (diff + 0x100000000) >>> 0
            borrow = 1
          } else {
            limbs[b + i] = diff >>> 0
            borrow = 0
          }
        }
        break
      }
      case OP.MUL: {
        sp--
        const a = sp << 3
        const b = (sp - 1) << 3
        const ah = this.ah
        const bh = this.bh
        const out = this.mulOut
        for (let i = 0; i < 8; i++) {
          const va = limbs[a + i]!
          const vb = limbs[b + i]!
          ah[i << 1] = va & 0xffff
          ah[(i << 1) | 1] = va >>> 16
          bh[i << 1] = vb & 0xffff
          bh[(i << 1) | 1] = vb >>> 16
        }
        out.fill(0)
        for (let i = 0; i < 16; i++) {
          const ai = ah[i]!
          if (ai === 0) continue
          let carry = 0
          const maxJ = 16 - i
          for (let j = 0; j < maxJ; j++) {
            const prod = out[i + j]! + ai * bh[j]! + carry
            out[i + j] = prod & 0xffff
            carry = prod >>> 16
          }
        }
        for (let i = 0; i < 8; i++) {
          limbs[b + i] = (out[i << 1]! | (out[(i << 1) | 1]! << 16)) >>> 0
        }
        break
      }
      case OP.AND: {
        sp--
        const a = sp << 3
        const b = (sp - 1) << 3
        for (let i = 0; i < 8; i++) limbs[b + i] = (limbs[a + i]! & limbs[b + i]!) >>> 0
        break
      }
      case OP.OR: {
        sp--
        const a = sp << 3
        const b = (sp - 1) << 3
        for (let i = 0; i < 8; i++) limbs[b + i] = (limbs[a + i]! | limbs[b + i]!) >>> 0
        break
      }
      case OP.XOR: {
        sp--
        const a = sp << 3
        const b = (sp - 1) << 3
        for (let i = 0; i < 8; i++) limbs[b + i] = (limbs[a + i]! ^ limbs[b + i]!) >>> 0
        break
      }
      case OP.LT: {
        sp--
        const a = sp << 3
        const b = (sp - 1) << 3
        let res = 0
        for (let i = 7; i >= 0; i--) {
          const va = limbs[a + i]!
          const vb = limbs[b + i]!
          if (va !== vb) {
            res = va < vb ? 1 : 0
            break
          }
        }
        limbs[b] = res
        limbs[b + 1] = 0
        limbs[b + 2] = 0
        limbs[b + 3] = 0
        limbs[b + 4] = 0
        limbs[b + 5] = 0
        limbs[b + 6] = 0
        limbs[b + 7] = 0
        break
      }
      case OP.EQ: {
        sp--
        const a = sp << 3
        const b = (sp - 1) << 3
        const diff =
          (limbs[a]! ^ limbs[b]!) |
          (limbs[a + 1]! ^ limbs[b + 1]!) |
          (limbs[a + 2]! ^ limbs[b + 2]!) |
          (limbs[a + 3]! ^ limbs[b + 3]!) |
          (limbs[a + 4]! ^ limbs[b + 4]!) |
          (limbs[a + 5]! ^ limbs[b + 5]!) |
          (limbs[a + 6]! ^ limbs[b + 6]!) |
          (limbs[a + 7]! ^ limbs[b + 7]!)
        limbs[b] = diff === 0 ? 1 : 0
        limbs[b + 1] = 0
        limbs[b + 2] = 0
        limbs[b + 3] = 0
        limbs[b + 4] = 0
        limbs[b + 5] = 0
        limbs[b + 6] = 0
        limbs[b + 7] = 0
        break
      }
      case OP.SHL: {
        sp--
        const a = sp << 3
        const b = (sp - 1) << 3
        const hi =
          limbs[a + 1]! |
          limbs[a + 2]! |
          limbs[a + 3]! |
          limbs[a + 4]! |
          limbs[a + 5]! |
          limbs[a + 6]! |
          limbs[a + 7]!
        const shift = limbs[a]!
        if (hi !== 0 || shift >= 256) {
          for (let i = 0; i < 8; i++) limbs[b + i] = 0
        } else if (shift !== 0) {
          const wordShift = shift >>> 5
          const bitShift = shift & 31
          if (bitShift === 0) {
            for (let i = 7; i >= wordShift; i--) limbs[b + i] = limbs[b + i - wordShift]!
            for (let i = wordShift - 1; i >= 0; i--) limbs[b + i] = 0
          } else {
            const inv = 32 - bitShift
            for (let i = 7; i > wordShift; i--) {
              limbs[b + i] =
                ((limbs[b + i - wordShift]! << bitShift) |
                  (limbs[b + i - wordShift - 1]! >>> inv)) >>>
                0
            }
            limbs[b + wordShift] = (limbs[b]! << bitShift) >>> 0
            for (let i = wordShift - 1; i >= 0; i--) limbs[b + i] = 0
          }
        }
        break
      }
      case OP.SHR: {
        sp--
        const a = sp << 3
        const b = (sp - 1) << 3
        const hi =
          limbs[a + 1]! |
          limbs[a + 2]! |
          limbs[a + 3]! |
          limbs[a + 4]! |
          limbs[a + 5]! |
          limbs[a + 6]! |
          limbs[a + 7]!
        const shift = limbs[a]!
        if (hi !== 0 || shift >= 256) {
          for (let i = 0; i < 8; i++) limbs[b + i] = 0
        } else if (shift !== 0) {
          const wordShift = shift >>> 5
          const bitShift = shift & 31
          const limit = 7 - wordShift
          if (bitShift === 0) {
            for (let i = 0; i <= limit; i++) limbs[b + i] = limbs[b + i + wordShift]!
            for (let i = limit + 1; i < 8; i++) limbs[b + i] = 0
          } else {
            const inv = 32 - bitShift
            for (let i = 0; i < limit; i++) {
              limbs[b + i] =
                ((limbs[b + i + wordShift]! >>> bitShift) |
                  (limbs[b + i + wordShift + 1]! << inv)) >>>
                0
            }
            limbs[b + limit] = limbs[b + 7]! >>> bitShift
            for (let i = limit + 1; i < 8; i++) limbs[b + i] = 0
          }
        }
        break
      }
      case OP.DIV: {
        sp--
        const bVal = this.readWordAt(sp - 1)
        const res = bVal === 0n ? 0n : this.readWordAt(sp) / bVal
        this.writeWordAt((sp - 1) << 3, res)
        break
      }
      case OP.MOD: {
        sp--
        const bVal = this.readWordAt(sp - 1)
        const res = bVal === 0n ? 0n : this.readWordAt(sp) % bVal
        this.writeWordAt((sp - 1) << 3, res)
        break
      }
      case OP.MLOAD: {
        const off = program[pc++]!
        const dst = sp << 3
        limbs[dst + 7] = view.getUint32(off, false)
        limbs[dst + 6] = view.getUint32(off + 4, false)
        limbs[dst + 5] = view.getUint32(off + 8, false)
        limbs[dst + 4] = view.getUint32(off + 12, false)
        limbs[dst + 3] = view.getUint32(off + 16, false)
        limbs[dst + 2] = view.getUint32(off + 20, false)
        limbs[dst + 1] = view.getUint32(off + 24, false)
        limbs[dst] = view.getUint32(off + 28, false)
        sp++
        break
      }
      case OP.MSTORE: {
        const off = program[pc++]!
        const src = --sp << 3
        view.setUint32(off, limbs[src + 7]!, false)
        view.setUint32(off + 4, limbs[src + 6]!, false)
        view.setUint32(off + 8, limbs[src + 5]!, false)
        view.setUint32(off + 12, limbs[src + 4]!, false)
        view.setUint32(off + 16, limbs[src + 3]!, false)
        view.setUint32(off + 20, limbs[src + 2]!, false)
        view.setUint32(off + 24, limbs[src + 1]!, false)
        view.setUint32(off + 28, limbs[src]!, false)
        break
      }
      default:
        throw new Error(`unknown op ${op}`)
    }
    return [pc, sp]
  }

  step(program: Program, pc: number): number {
    const op = program[pc++]!
    const [nextPc, nextSp] = this.execOp(op, program, pc, this.sp)
    this.sp = nextSp
    return nextPc
  }

  run(program: Program): void {
    const limbs = this.limbs
    const view = this.memView
    const ah = this.ah
    const bh = this.bh
    const out = this.mulOut
    this.memory.fill(0)
    let sp = 0
    const len = program.length
    for (let pc = 0; pc < len; ) {
      const op = program[pc++]!
      switch (op) {
        case OP.PUSH: {
          const src = program[pc++]! << 3
          const dst = sp << 3
          limbs[dst] = POOL_U32[src]!
          limbs[dst + 1] = POOL_U32[src + 1]!
          limbs[dst + 2] = POOL_U32[src + 2]!
          limbs[dst + 3] = POOL_U32[src + 3]!
          limbs[dst + 4] = POOL_U32[src + 4]!
          limbs[dst + 5] = POOL_U32[src + 5]!
          limbs[dst + 6] = POOL_U32[src + 6]!
          limbs[dst + 7] = POOL_U32[src + 7]!
          sp++
          break
        }
        case OP.POP:
          sp--
          break
        case OP.DUP1: {
          const src = (sp - 1) << 3
          const dst = sp << 3
          limbs[dst] = limbs[src]!
          limbs[dst + 1] = limbs[src + 1]!
          limbs[dst + 2] = limbs[src + 2]!
          limbs[dst + 3] = limbs[src + 3]!
          limbs[dst + 4] = limbs[src + 4]!
          limbs[dst + 5] = limbs[src + 5]!
          limbs[dst + 6] = limbs[src + 6]!
          limbs[dst + 7] = limbs[src + 7]!
          sp++
          break
        }
        case OP.SWAP1: {
          const a = (sp - 1) << 3
          const b = (sp - 2) << 3
          for (let i = 0; i < 8; i++) {
            const t = limbs[a + i]!
            limbs[a + i] = limbs[b + i]!
            limbs[b + i] = t
          }
          break
        }
        case OP.ADD: {
          sp--
          const a = sp << 3
          const b = (sp - 1) << 3
          let carry = 0
          for (let i = 0; i < 8; i++) {
            const sum = limbs[a + i]! + limbs[b + i]! + carry
            limbs[b + i] = sum >>> 0
            carry = sum >= 0x100000000 ? 1 : 0
          }
          break
        }
        case OP.SUB: {
          sp--
          const a = sp << 3
          const b = (sp - 1) << 3
          let borrow = 0
          for (let i = 0; i < 8; i++) {
            const diff = limbs[a + i]! - limbs[b + i]! - borrow
            if (diff < 0) {
              limbs[b + i] = (diff + 0x100000000) >>> 0
              borrow = 1
            } else {
              limbs[b + i] = diff >>> 0
              borrow = 0
            }
          }
          break
        }
        case OP.MUL: {
          sp--
          const a = sp << 3
          const b = (sp - 1) << 3
          for (let i = 0; i < 8; i++) {
            const va = limbs[a + i]!
            const vb = limbs[b + i]!
            ah[i << 1] = va & 0xffff
            ah[(i << 1) | 1] = va >>> 16
            bh[i << 1] = vb & 0xffff
            bh[(i << 1) | 1] = vb >>> 16
          }
          out.fill(0)
          for (let i = 0; i < 16; i++) {
            const ai = ah[i]!
            if (ai === 0) continue
            let carry = 0
            const maxJ = 16 - i
            for (let j = 0; j < maxJ; j++) {
              const prod = out[i + j]! + ai * bh[j]! + carry
              out[i + j] = prod & 0xffff
              carry = prod >>> 16
            }
          }
          for (let i = 0; i < 8; i++) {
            limbs[b + i] = (out[i << 1]! | (out[(i << 1) | 1]! << 16)) >>> 0
          }
          break
        }
        case OP.AND: {
          sp--
          const a = sp << 3
          const b = (sp - 1) << 3
          for (let i = 0; i < 8; i++) limbs[b + i] = (limbs[a + i]! & limbs[b + i]!) >>> 0
          break
        }
        case OP.OR: {
          sp--
          const a = sp << 3
          const b = (sp - 1) << 3
          for (let i = 0; i < 8; i++) limbs[b + i] = (limbs[a + i]! | limbs[b + i]!) >>> 0
          break
        }
        case OP.XOR: {
          sp--
          const a = sp << 3
          const b = (sp - 1) << 3
          for (let i = 0; i < 8; i++) limbs[b + i] = (limbs[a + i]! ^ limbs[b + i]!) >>> 0
          break
        }
        case OP.LT: {
          sp--
          const a = sp << 3
          const b = (sp - 1) << 3
          let res = 0
          for (let i = 7; i >= 0; i--) {
            const va = limbs[a + i]!
            const vb = limbs[b + i]!
            if (va !== vb) {
              res = va < vb ? 1 : 0
              break
            }
          }
          limbs[b] = res
          limbs[b + 1] = 0
          limbs[b + 2] = 0
          limbs[b + 3] = 0
          limbs[b + 4] = 0
          limbs[b + 5] = 0
          limbs[b + 6] = 0
          limbs[b + 7] = 0
          break
        }
        case OP.EQ: {
          sp--
          const a = sp << 3
          const b = (sp - 1) << 3
          const diff =
            (limbs[a]! ^ limbs[b]!) |
            (limbs[a + 1]! ^ limbs[b + 1]!) |
            (limbs[a + 2]! ^ limbs[b + 2]!) |
            (limbs[a + 3]! ^ limbs[b + 3]!) |
            (limbs[a + 4]! ^ limbs[b + 4]!) |
            (limbs[a + 5]! ^ limbs[b + 5]!) |
            (limbs[a + 6]! ^ limbs[b + 6]!) |
            (limbs[a + 7]! ^ limbs[b + 7]!)
          limbs[b] = diff === 0 ? 1 : 0
          limbs[b + 1] = 0
          limbs[b + 2] = 0
          limbs[b + 3] = 0
          limbs[b + 4] = 0
          limbs[b + 5] = 0
          limbs[b + 6] = 0
          limbs[b + 7] = 0
          break
        }
        case OP.SHL: {
          sp--
          const a = sp << 3
          const b = (sp - 1) << 3
          const hi =
            limbs[a + 1]! |
            limbs[a + 2]! |
            limbs[a + 3]! |
            limbs[a + 4]! |
            limbs[a + 5]! |
            limbs[a + 6]! |
            limbs[a + 7]!
          const shift = limbs[a]!
          if (hi !== 0 || shift >= 256) {
            for (let i = 0; i < 8; i++) limbs[b + i] = 0
          } else if (shift !== 0) {
            const wordShift = shift >>> 5
            const bitShift = shift & 31
            if (bitShift === 0) {
              for (let i = 7; i >= wordShift; i--) limbs[b + i] = limbs[b + i - wordShift]!
              for (let i = wordShift - 1; i >= 0; i--) limbs[b + i] = 0
            } else {
              const inv = 32 - bitShift
              for (let i = 7; i > wordShift; i--) {
                limbs[b + i] =
                  ((limbs[b + i - wordShift]! << bitShift) |
                    (limbs[b + i - wordShift - 1]! >>> inv)) >>>
                  0
              }
              limbs[b + wordShift] = (limbs[b]! << bitShift) >>> 0
              for (let i = wordShift - 1; i >= 0; i--) limbs[b + i] = 0
            }
          }
          break
        }
        case OP.SHR: {
          sp--
          const a = sp << 3
          const b = (sp - 1) << 3
          const hi =
            limbs[a + 1]! |
            limbs[a + 2]! |
            limbs[a + 3]! |
            limbs[a + 4]! |
            limbs[a + 5]! |
            limbs[a + 6]! |
            limbs[a + 7]!
          const shift = limbs[a]!
          if (hi !== 0 || shift >= 256) {
            for (let i = 0; i < 8; i++) limbs[b + i] = 0
          } else if (shift !== 0) {
            const wordShift = shift >>> 5
            const bitShift = shift & 31
            const limit = 7 - wordShift
            if (bitShift === 0) {
              for (let i = 0; i <= limit; i++) limbs[b + i] = limbs[b + i + wordShift]!
              for (let i = limit + 1; i < 8; i++) limbs[b + i] = 0
            } else {
              const inv = 32 - bitShift
              for (let i = 0; i < limit; i++) {
                limbs[b + i] =
                  ((limbs[b + i + wordShift]! >>> bitShift) |
                    (limbs[b + i + wordShift + 1]! << inv)) >>>
                  0
              }
              limbs[b + limit] = limbs[b + 7]! >>> bitShift
              for (let i = limit + 1; i < 8; i++) limbs[b + i] = 0
            }
          }
          break
        }
        case OP.DIV: {
          sp--
          const bVal = this.readWordAt(sp - 1)
          const res = bVal === 0n ? 0n : this.readWordAt(sp) / bVal
          this.writeWordAt((sp - 1) << 3, res)
          break
        }
        case OP.MOD: {
          sp--
          const bVal = this.readWordAt(sp - 1)
          const res = bVal === 0n ? 0n : this.readWordAt(sp) % bVal
          this.writeWordAt((sp - 1) << 3, res)
          break
        }
        case OP.MLOAD: {
          const off = program[pc++]!
          const dst = sp << 3
          limbs[dst + 7] = view.getUint32(off, false)
          limbs[dst + 6] = view.getUint32(off + 4, false)
          limbs[dst + 5] = view.getUint32(off + 8, false)
          limbs[dst + 4] = view.getUint32(off + 12, false)
          limbs[dst + 3] = view.getUint32(off + 16, false)
          limbs[dst + 2] = view.getUint32(off + 20, false)
          limbs[dst + 1] = view.getUint32(off + 24, false)
          limbs[dst] = view.getUint32(off + 28, false)
          sp++
          break
        }
        case OP.MSTORE: {
          const off = program[pc++]!
          const src = --sp << 3
          view.setUint32(off, limbs[src + 7]!, false)
          view.setUint32(off + 4, limbs[src + 6]!, false)
          view.setUint32(off + 8, limbs[src + 5]!, false)
          view.setUint32(off + 12, limbs[src + 4]!, false)
          view.setUint32(off + 16, limbs[src + 3]!, false)
          view.setUint32(off + 20, limbs[src + 2]!, false)
          view.setUint32(off + 24, limbs[src + 1]!, false)
          view.setUint32(off + 28, limbs[src]!, false)
          break
        }
        default:
          throw new Error(`unknown op ${op}`)
      }
    }
    this.sp = sp
  }
}

/** Candidate B: flat BigUint64Array (4 x 64-bit LE limbs), in-place limb ops. */
class Uint64StackMachine {
  limbs = new BigUint64Array(STACK_DEPTH * 4)
  sp = 0
  memory = new Uint8Array(MEM_BYTES)
  memView = new DataView(this.memory.buffer)
  private mulOut = new BigUint64Array(4)

  reset(): void {
    this.sp = 0
    this.memory.fill(0)
  }

  readWordAt(index: number): bigint {
    const base = index << 2
    const limbs = this.limbs
    return (
      (limbs[base + 3]! << 192n) |
      (limbs[base + 2]! << 128n) |
      (limbs[base + 1]! << 64n) |
      limbs[base]!
    )
  }

  private writeWordAt(base: number, v: bigint): void {
    const limbs = this.limbs
    limbs[base] = v & MASK64
    limbs[base + 1] = (v >> 64n) & MASK64
    limbs[base + 2] = (v >> 128n) & MASK64
    limbs[base + 3] = (v >> 192n) & MASK64
  }

  private execOp(op: number, program: Program, pc: number, sp: number): [number, number] {
    const limbs = this.limbs
    const view = this.memView
    switch (op) {
      case OP.PUSH: {
        const src = program[pc++]! << 2
        const dst = sp << 2
        limbs[dst] = POOL_U64[src]!
        limbs[dst + 1] = POOL_U64[src + 1]!
        limbs[dst + 2] = POOL_U64[src + 2]!
        limbs[dst + 3] = POOL_U64[src + 3]!
        sp++
        break
      }
      case OP.POP:
        sp--
        break
      case OP.DUP1: {
        const src = (sp - 1) << 2
        const dst = sp << 2
        limbs[dst] = limbs[src]!
        limbs[dst + 1] = limbs[src + 1]!
        limbs[dst + 2] = limbs[src + 2]!
        limbs[dst + 3] = limbs[src + 3]!
        sp++
        break
      }
      case OP.SWAP1: {
        const a = (sp - 1) << 2
        const b = (sp - 2) << 2
        for (let i = 0; i < 4; i++) {
          const t = limbs[a + i]!
          limbs[a + i] = limbs[b + i]!
          limbs[b + i] = t
        }
        break
      }
      case OP.ADD: {
        sp--
        const a = sp << 2
        const b = (sp - 1) << 2
        let carry = 0n
        for (let i = 0; i < 4; i++) {
          const sum = limbs[a + i]! + limbs[b + i]! + carry
          limbs[b + i] = sum
          carry = sum >> 64n
        }
        break
      }
      case OP.SUB: {
        sp--
        const a = sp << 2
        const b = (sp - 1) << 2
        let borrow = 0n
        for (let i = 0; i < 4; i++) {
          const diff = limbs[a + i]! - limbs[b + i]! - borrow
          if (diff < 0n) {
            limbs[b + i] = diff + (1n << 64n)
            borrow = 1n
          } else {
            limbs[b + i] = diff
            borrow = 0n
          }
        }
        break
      }
      case OP.MUL: {
        sp--
        const a = sp << 2
        const b = (sp - 1) << 2
        const out = this.mulOut
        out[0] = 0n
        out[1] = 0n
        out[2] = 0n
        out[3] = 0n
        for (let i = 0; i < 4; i++) {
          const ai = limbs[a + i]!
          if (ai === 0n) continue
          let carry = 0n
          for (let j = 0; i + j < 4; j++) {
            const prod = out[i + j]! + ai * limbs[b + j]! + carry
            out[i + j] = prod
            carry = prod >> 64n
          }
        }
        limbs[b] = out[0]!
        limbs[b + 1] = out[1]!
        limbs[b + 2] = out[2]!
        limbs[b + 3] = out[3]!
        break
      }
      case OP.AND: {
        sp--
        const a = sp << 2
        const b = (sp - 1) << 2
        limbs[b] = limbs[a]! & limbs[b]!
        limbs[b + 1] = limbs[a + 1]! & limbs[b + 1]!
        limbs[b + 2] = limbs[a + 2]! & limbs[b + 2]!
        limbs[b + 3] = limbs[a + 3]! & limbs[b + 3]!
        break
      }
      case OP.OR: {
        sp--
        const a = sp << 2
        const b = (sp - 1) << 2
        limbs[b] = limbs[a]! | limbs[b]!
        limbs[b + 1] = limbs[a + 1]! | limbs[b + 1]!
        limbs[b + 2] = limbs[a + 2]! | limbs[b + 2]!
        limbs[b + 3] = limbs[a + 3]! | limbs[b + 3]!
        break
      }
      case OP.XOR: {
        sp--
        const a = sp << 2
        const b = (sp - 1) << 2
        limbs[b] = limbs[a]! ^ limbs[b]!
        limbs[b + 1] = limbs[a + 1]! ^ limbs[b + 1]!
        limbs[b + 2] = limbs[a + 2]! ^ limbs[b + 2]!
        limbs[b + 3] = limbs[a + 3]! ^ limbs[b + 3]!
        break
      }
      case OP.LT: {
        sp--
        const a = sp << 2
        const b = (sp - 1) << 2
        let res = 0n
        for (let i = 3; i >= 0; i--) {
          const va = limbs[a + i]!
          const vb = limbs[b + i]!
          if (va !== vb) {
            res = va < vb ? 1n : 0n
            break
          }
        }
        limbs[b] = res
        limbs[b + 1] = 0n
        limbs[b + 2] = 0n
        limbs[b + 3] = 0n
        break
      }
      case OP.EQ: {
        sp--
        const a = sp << 2
        const b = (sp - 1) << 2
        const diff =
          (limbs[a]! ^ limbs[b]!) |
          (limbs[a + 1]! ^ limbs[b + 1]!) |
          (limbs[a + 2]! ^ limbs[b + 2]!) |
          (limbs[a + 3]! ^ limbs[b + 3]!)
        limbs[b] = diff === 0n ? 1n : 0n
        limbs[b + 1] = 0n
        limbs[b + 2] = 0n
        limbs[b + 3] = 0n
        break
      }
      case OP.SHL: {
        sp--
        const a = sp << 2
        const b = (sp - 1) << 2
        const hi = limbs[a + 1]! | limbs[a + 2]! | limbs[a + 3]!
        const shiftBig = limbs[a]!
        if (hi !== 0n || shiftBig >= 256n) {
          limbs[b] = 0n
          limbs[b + 1] = 0n
          limbs[b + 2] = 0n
          limbs[b + 3] = 0n
        } else if (shiftBig !== 0n) {
          const shift = Number(shiftBig)
          const wordShift = shift >>> 6
          const bitShift = BigInt(shift & 63)
          if (bitShift === 0n) {
            for (let i = 3; i >= wordShift; i--) limbs[b + i] = limbs[b + i - wordShift]!
            for (let i = wordShift - 1; i >= 0; i--) limbs[b + i] = 0n
          } else {
            const inv = 64n - bitShift
            for (let i = 3; i > wordShift; i--) {
              limbs[b + i] =
                (limbs[b + i - wordShift]! << bitShift) | (limbs[b + i - wordShift - 1]! >> inv)
            }
            limbs[b + wordShift] = limbs[b]! << bitShift
            for (let i = wordShift - 1; i >= 0; i--) limbs[b + i] = 0n
          }
        }
        break
      }
      case OP.SHR: {
        sp--
        const a = sp << 2
        const b = (sp - 1) << 2
        const hi = limbs[a + 1]! | limbs[a + 2]! | limbs[a + 3]!
        const shiftBig = limbs[a]!
        if (hi !== 0n || shiftBig >= 256n) {
          limbs[b] = 0n
          limbs[b + 1] = 0n
          limbs[b + 2] = 0n
          limbs[b + 3] = 0n
        } else if (shiftBig !== 0n) {
          const shift = Number(shiftBig)
          const wordShift = shift >>> 6
          const bitShift = BigInt(shift & 63)
          const limit = 3 - wordShift
          if (bitShift === 0n) {
            for (let i = 0; i <= limit; i++) limbs[b + i] = limbs[b + i + wordShift]!
            for (let i = limit + 1; i < 4; i++) limbs[b + i] = 0n
          } else {
            const inv = 64n - bitShift
            for (let i = 0; i < limit; i++) {
              limbs[b + i] =
                (limbs[b + i + wordShift]! >> bitShift) | (limbs[b + i + wordShift + 1]! << inv)
            }
            limbs[b + limit] = limbs[b + 3]! >> bitShift
            for (let i = limit + 1; i < 4; i++) limbs[b + i] = 0n
          }
        }
        break
      }
      case OP.DIV: {
        sp--
        const bVal = this.readWordAt(sp - 1)
        const res = bVal === 0n ? 0n : this.readWordAt(sp) / bVal
        this.writeWordAt((sp - 1) << 2, res)
        break
      }
      case OP.MOD: {
        sp--
        const bVal = this.readWordAt(sp - 1)
        const res = bVal === 0n ? 0n : this.readWordAt(sp) % bVal
        this.writeWordAt((sp - 1) << 2, res)
        break
      }
      case OP.MLOAD: {
        const off = program[pc++]!
        const dst = sp << 2
        limbs[dst + 3] = view.getBigUint64(off, false)
        limbs[dst + 2] = view.getBigUint64(off + 8, false)
        limbs[dst + 1] = view.getBigUint64(off + 16, false)
        limbs[dst] = view.getBigUint64(off + 24, false)
        sp++
        break
      }
      case OP.MSTORE: {
        const off = program[pc++]!
        const src = --sp << 2
        view.setBigUint64(off, limbs[src + 3]!, false)
        view.setBigUint64(off + 8, limbs[src + 2]!, false)
        view.setBigUint64(off + 16, limbs[src + 1]!, false)
        view.setBigUint64(off + 24, limbs[src]!, false)
        break
      }
      default:
        throw new Error(`unknown op ${op}`)
    }
    return [pc, sp]
  }

  step(program: Program, pc: number): number {
    const op = program[pc++]!
    const [nextPc, nextSp] = this.execOp(op, program, pc, this.sp)
    this.sp = nextSp
    return nextPc
  }

  run(program: Program): void {
    const limbs = this.limbs
    const view = this.memView
    const out = this.mulOut
    this.memory.fill(0)
    let sp = 0
    const len = program.length
    for (let pc = 0; pc < len; ) {
      const op = program[pc++]!
      switch (op) {
        case OP.PUSH: {
          const src = program[pc++]! << 2
          const dst = sp << 2
          limbs[dst] = POOL_U64[src]!
          limbs[dst + 1] = POOL_U64[src + 1]!
          limbs[dst + 2] = POOL_U64[src + 2]!
          limbs[dst + 3] = POOL_U64[src + 3]!
          sp++
          break
        }
        case OP.POP:
          sp--
          break
        case OP.DUP1: {
          const src = (sp - 1) << 2
          const dst = sp << 2
          limbs[dst] = limbs[src]!
          limbs[dst + 1] = limbs[src + 1]!
          limbs[dst + 2] = limbs[src + 2]!
          limbs[dst + 3] = limbs[src + 3]!
          sp++
          break
        }
        case OP.SWAP1: {
          const a = (sp - 1) << 2
          const b = (sp - 2) << 2
          for (let i = 0; i < 4; i++) {
            const t = limbs[a + i]!
            limbs[a + i] = limbs[b + i]!
            limbs[b + i] = t
          }
          break
        }
        case OP.ADD: {
          sp--
          const a = sp << 2
          const b = (sp - 1) << 2
          let carry = 0n
          for (let i = 0; i < 4; i++) {
            const sum = limbs[a + i]! + limbs[b + i]! + carry
            limbs[b + i] = sum
            carry = sum >> 64n
          }
          break
        }
        case OP.SUB: {
          sp--
          const a = sp << 2
          const b = (sp - 1) << 2
          let borrow = 0n
          for (let i = 0; i < 4; i++) {
            const diff = limbs[a + i]! - limbs[b + i]! - borrow
            if (diff < 0n) {
              limbs[b + i] = diff + (1n << 64n)
              borrow = 1n
            } else {
              limbs[b + i] = diff
              borrow = 0n
            }
          }
          break
        }
        case OP.MUL: {
          sp--
          const a = sp << 2
          const b = (sp - 1) << 2
          out[0] = 0n
          out[1] = 0n
          out[2] = 0n
          out[3] = 0n
          for (let i = 0; i < 4; i++) {
            const ai = limbs[a + i]!
            if (ai === 0n) continue
            let carry = 0n
            for (let j = 0; i + j < 4; j++) {
              const prod = out[i + j]! + ai * limbs[b + j]! + carry
              out[i + j] = prod
              carry = prod >> 64n
            }
          }
          limbs[b] = out[0]!
          limbs[b + 1] = out[1]!
          limbs[b + 2] = out[2]!
          limbs[b + 3] = out[3]!
          break
        }
        case OP.AND: {
          sp--
          const a = sp << 2
          const b = (sp - 1) << 2
          limbs[b] = limbs[a]! & limbs[b]!
          limbs[b + 1] = limbs[a + 1]! & limbs[b + 1]!
          limbs[b + 2] = limbs[a + 2]! & limbs[b + 2]!
          limbs[b + 3] = limbs[a + 3]! & limbs[b + 3]!
          break
        }
        case OP.OR: {
          sp--
          const a = sp << 2
          const b = (sp - 1) << 2
          limbs[b] = limbs[a]! | limbs[b]!
          limbs[b + 1] = limbs[a + 1]! | limbs[b + 1]!
          limbs[b + 2] = limbs[a + 2]! | limbs[b + 2]!
          limbs[b + 3] = limbs[a + 3]! | limbs[b + 3]!
          break
        }
        case OP.XOR: {
          sp--
          const a = sp << 2
          const b = (sp - 1) << 2
          limbs[b] = limbs[a]! ^ limbs[b]!
          limbs[b + 1] = limbs[a + 1]! ^ limbs[b + 1]!
          limbs[b + 2] = limbs[a + 2]! ^ limbs[b + 2]!
          limbs[b + 3] = limbs[a + 3]! ^ limbs[b + 3]!
          break
        }
        case OP.LT: {
          sp--
          const a = sp << 2
          const b = (sp - 1) << 2
          let res = 0n
          for (let i = 3; i >= 0; i--) {
            const va = limbs[a + i]!
            const vb = limbs[b + i]!
            if (va !== vb) {
              res = va < vb ? 1n : 0n
              break
            }
          }
          limbs[b] = res
          limbs[b + 1] = 0n
          limbs[b + 2] = 0n
          limbs[b + 3] = 0n
          break
        }
        case OP.EQ: {
          sp--
          const a = sp << 2
          const b = (sp - 1) << 2
          const diff =
            (limbs[a]! ^ limbs[b]!) |
            (limbs[a + 1]! ^ limbs[b + 1]!) |
            (limbs[a + 2]! ^ limbs[b + 2]!) |
            (limbs[a + 3]! ^ limbs[b + 3]!)
          limbs[b] = diff === 0n ? 1n : 0n
          limbs[b + 1] = 0n
          limbs[b + 2] = 0n
          limbs[b + 3] = 0n
          break
        }
        case OP.SHL: {
          sp--
          const a = sp << 2
          const b = (sp - 1) << 2
          const hi = limbs[a + 1]! | limbs[a + 2]! | limbs[a + 3]!
          const shiftBig = limbs[a]!
          if (hi !== 0n || shiftBig >= 256n) {
            limbs[b] = 0n
            limbs[b + 1] = 0n
            limbs[b + 2] = 0n
            limbs[b + 3] = 0n
          } else if (shiftBig !== 0n) {
            const shift = Number(shiftBig)
            const wordShift = shift >>> 6
            const bitShift = BigInt(shift & 63)
            if (bitShift === 0n) {
              for (let i = 3; i >= wordShift; i--) limbs[b + i] = limbs[b + i - wordShift]!
              for (let i = wordShift - 1; i >= 0; i--) limbs[b + i] = 0n
            } else {
              const inv = 64n - bitShift
              for (let i = 3; i > wordShift; i--) {
                limbs[b + i] =
                  (limbs[b + i - wordShift]! << bitShift) | (limbs[b + i - wordShift - 1]! >> inv)
              }
              limbs[b + wordShift] = limbs[b]! << bitShift
              for (let i = wordShift - 1; i >= 0; i--) limbs[b + i] = 0n
            }
          }
          break
        }
        case OP.SHR: {
          sp--
          const a = sp << 2
          const b = (sp - 1) << 2
          const hi = limbs[a + 1]! | limbs[a + 2]! | limbs[a + 3]!
          const shiftBig = limbs[a]!
          if (hi !== 0n || shiftBig >= 256n) {
            limbs[b] = 0n
            limbs[b + 1] = 0n
            limbs[b + 2] = 0n
            limbs[b + 3] = 0n
          } else if (shiftBig !== 0n) {
            const shift = Number(shiftBig)
            const wordShift = shift >>> 6
            const bitShift = BigInt(shift & 63)
            const limit = 3 - wordShift
            if (bitShift === 0n) {
              for (let i = 0; i <= limit; i++) limbs[b + i] = limbs[b + i + wordShift]!
              for (let i = limit + 1; i < 4; i++) limbs[b + i] = 0n
            } else {
              const inv = 64n - bitShift
              for (let i = 0; i < limit; i++) {
                limbs[b + i] =
                  (limbs[b + i + wordShift]! >> bitShift) | (limbs[b + i + wordShift + 1]! << inv)
              }
              limbs[b + limit] = limbs[b + 3]! >> bitShift
              for (let i = limit + 1; i < 4; i++) limbs[b + i] = 0n
            }
          }
          break
        }
        case OP.DIV: {
          sp--
          const bVal = this.readWordAt(sp - 1)
          const res = bVal === 0n ? 0n : this.readWordAt(sp) / bVal
          this.writeWordAt((sp - 1) << 2, res)
          break
        }
        case OP.MOD: {
          sp--
          const bVal = this.readWordAt(sp - 1)
          const res = bVal === 0n ? 0n : this.readWordAt(sp) % bVal
          this.writeWordAt((sp - 1) << 2, res)
          break
        }
        case OP.MLOAD: {
          const off = program[pc++]!
          const dst = sp << 2
          limbs[dst + 3] = view.getBigUint64(off, false)
          limbs[dst + 2] = view.getBigUint64(off + 8, false)
          limbs[dst + 1] = view.getBigUint64(off + 16, false)
          limbs[dst] = view.getBigUint64(off + 24, false)
          sp++
          break
        }
        case OP.MSTORE: {
          const off = program[pc++]!
          const src = --sp << 2
          view.setBigUint64(off, limbs[src + 3]!, false)
          view.setBigUint64(off + 8, limbs[src + 2]!, false)
          view.setBigUint64(off + 16, limbs[src + 1]!, false)
          view.setBigUint64(off + 24, limbs[src]!, false)
          break
        }
        default:
          throw new Error(`unknown op ${op}`)
      }
    }
    this.sp = sp
  }
}

interface LockstepCandidate {
  sp: number
  memory: Uint8Array
  reset(): void
  step(program: Program, pc: number): number
  run(program: Program): void
  readWordAt(index: number): bigint
}

function assertLockstepMatch(
  oracle: BigIntStackMachine,
  other: LockstepCandidate,
  program: Program,
  name: string,
): void {
  oracle.reset()
  other.reset()
  let pc = 0
  let stepIdx = 0
  while (pc < program.length) {
    const op = program[pc]!
    const nextOracle = oracle.step(program, pc)
    const nextOther = other.step(program, pc)
    if (nextOracle !== nextOther) {
      throw new Error(`${name} step=${stepIdx} op=${op}: pc ${nextOracle} vs ${nextOther}`)
    }
    if (oracle.sp < 0 || oracle.sp !== other.sp) {
      throw new Error(`${name} step=${stepIdx} op=${op}: sp ${oracle.sp} vs ${other.sp}`)
    }
    for (let i = 0; i < oracle.sp; i++) {
      const a = oracle.readWordAt(i)
      const b = other.readWordAt(i)
      if (a !== b) {
        throw new Error(
          `${name} step=${stepIdx} op=${op}: stack[${i}] 0x${a.toString(16)} vs 0x${b.toString(16)}`,
        )
      }
    }
    for (let i = 0; i < MEM_BYTES; i++) {
      if (oracle.memory[i] !== other.memory[i]) {
        throw new Error(`${name} step=${stepIdx} op=${op}: memory[${i}] mismatch`)
      }
    }
    pc = nextOracle
    stepIdx++
  }
  if (oracle.sp !== 0) {
    throw new Error(`${name}: program did not finish with sp=0 (got ${oracle.sp})`)
  }
  // Verify fast run() matches step() final memory + sp
  oracle.run(program)
  other.run(program)
  if (oracle.sp !== 0 || other.sp !== 0) {
    throw new Error(`${name}: run() sp mismatch ${oracle.sp} vs ${other.sp}`)
  }
  for (let i = 0; i < MEM_BYTES; i++) {
    if (oracle.memory[i] !== other.memory[i]) {
      throw new Error(`${name}: run() memory[${i}] mismatch`)
    }
  }
}

const mixedProgram = buildMixedProgram(256)
const arithmeticProgram = buildArithmeticProgram(256)
const memoryProgram = buildMemoryProgram(256)

const oracle = new BigIntStackMachine()
const u32 = new Uint32StackMachine()
const u64 = new Uint64StackMachine()

for (const [prog, label] of [
  [mixedProgram, 'mixed'],
  [arithmeticProgram, 'arithmetic'],
  [memoryProgram, 'memory'],
] as const) {
  assertLockstepMatch(oracle, u32, prog, `uint32 ${label}`)
  assertLockstepMatch(oracle, u64, prog, `uint64 ${label}`)
}

describe('stack limb bake-off', () => {
  bench('stack bigint mixed', () => {
    oracle.run(mixedProgram)
  })
  bench('stack uint32 mixed', () => {
    u32.run(mixedProgram)
  })
  bench('stack uint64 mixed', () => {
    u64.run(mixedProgram)
  })

  bench('stack bigint arithmetic', () => {
    oracle.run(arithmeticProgram)
  })
  bench('stack uint32 arithmetic', () => {
    u32.run(arithmeticProgram)
  })
  bench('stack uint64 arithmetic', () => {
    u64.run(arithmeticProgram)
  })

  bench('stack bigint memory', () => {
    oracle.run(memoryProgram)
  })
  bench('stack uint32 memory', () => {
    u32.run(memoryProgram)
  })
  bench('stack uint64 memory', () => {
    u64.run(memoryProgram)
  })
})
