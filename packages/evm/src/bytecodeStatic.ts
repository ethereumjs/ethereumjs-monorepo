import { Address, bytesToHex, equalsBytes, hexToBytes } from '@ethereumjs/util'

import { opcodeImmediateByteCount } from './opcodes/immediateWidth.ts'

import type { PrefixedHexString } from '@ethereumjs/util'

const EIP7702_PREFIX = new Uint8Array([0xef, 0x01, 0x00])
const EIP1167_PREFIX = new Uint8Array([0x36, 0x3d, 0x3d, 0x37, 0x3d, 0x3d, 0x3d, 0x36, 0x3d, 0x73])
const EIP1167_SUFFIX = new Uint8Array([
  0x5a, 0xf4, 0x3d, 0x82, 0x80, 0x3e, 0x90, 0x3d, 0x91, 0x60, 0x2b, 0x57, 0xfd, 0x5b, 0xf3,
])

const EIP1967_SLOTS = {
  implementation: hexToBytes('0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc'),
  beacon: hexToBytes('0xa3f0ad74e5423aebfd80d3ef4346578335a9a72aeaee59ff6cb3582b35133d50'),
  admin: hexToBytes('0xb53127684a568b3173ae13b9f8a6016e243e63b6e8ee1178d6a717850b5d6103'),
} as const

/** One instruction discovered while walking legacy EVM bytecode. */
export type BytecodeInstruction = {
  pc: number
  opcode: number
  immediate: Uint8Array
}

/**
 * Walk legacy EVM bytecode without interpreting immediate operands as opcodes.
 *
 * Immediate widths come from every opcode EIP module in this build (for example EIP-8024
 * `DUPN` / `SWAPN` / `EXCHANGE` at `0xe6`-`0xe8`), regardless of hardfork. In code written
 * for a fork without those EIPs, these bytes are invalid opcodes with no immediate, so the
 * walk can drift out of step with execution. Use for static heuristics, not jump analysis.
 */
export function* walkBytecode(code: Uint8Array): Generator<BytecodeInstruction> {
  for (let pc = 0; pc < code.length; ) {
    const opcode = code[pc]!
    const width = opcodeImmediateByteCount(opcode)
    const end = Math.min(code.length, pc + 1 + width)
    yield { pc, opcode, immediate: code.subarray(pc + 1, end) }
    pc += 1 + width
  }
}

/** Parse a spec-exact EIP-7702 delegation designator. */
export function parseEip7702Delegation(code: Uint8Array): Address | undefined {
  if (
    code.length !== EIP7702_PREFIX.length + 20 ||
    !equalsBytes(code.subarray(0, EIP7702_PREFIX.length), EIP7702_PREFIX)
  ) {
    return undefined
  }
  return new Address(new Uint8Array(code.subarray(EIP7702_PREFIX.length)))
}

/** Parse the implementation address from a spec-exact EIP-1167 minimal proxy. */
export function parseEip1167Proxy(code: Uint8Array): Address | undefined {
  const targetOffset = EIP1167_PREFIX.length
  const suffixOffset = targetOffset + 20
  if (
    code.length !== suffixOffset + EIP1167_SUFFIX.length ||
    !equalsBytes(code.subarray(0, targetOffset), EIP1167_PREFIX) ||
    !equalsBytes(code.subarray(suffixOffset), EIP1167_SUFFIX)
  ) {
    return undefined
  }
  return new Address(new Uint8Array(code.subarray(targetOffset, suffixOffset)))
}

/**
 * Report whether bytecode pushes the standard EIP-1967 implementation, beacon, or admin slots.
 */
export function hasEip1967ProxySlots(code: Uint8Array): {
  implementation: boolean
  beacon: boolean
  admin: boolean
} {
  const result = { implementation: false, beacon: false, admin: false }
  for (const instruction of walkBytecode(code)) {
    if (instruction.opcode !== 0x7f || instruction.immediate.length !== 32) continue
    if (equalsBytes(instruction.immediate, EIP1967_SLOTS.implementation)) {
      result.implementation = true
    } else if (equalsBytes(instruction.immediate, EIP1967_SLOTS.beacon)) {
      result.beacon = true
    } else if (equalsBytes(instruction.immediate, EIP1967_SLOTS.admin)) {
      result.admin = true
    }
  }
  return result
}

function isDispatcherComparison(code: Uint8Array, pc: number): boolean {
  const end = Math.min(code.length, pc + 12)
  for (let i = pc; i < end; ) {
    const opcode = code[i]!
    const step = 1 + opcodeImmediateByteCount(opcode)
    if (opcode === 0x14 || opcode === 0x03) return true
    if (opcode === 0x10 || opcode === 0x11) {
      for (let j = i + step; j < Math.min(end, i + 7); ) {
        const nextOp = code[j]!
        if (nextOp === 0x57) return true
        j += 1 + opcodeImmediateByteCount(nextOp)
      }
    }
    i += step
  }
  return false
}

/** Extract unique `PUSH4` selectors used by common Solidity dispatcher patterns. */
export function extractBytecodeSelectors(code: Uint8Array): PrefixedHexString[] {
  const selectors: PrefixedHexString[] = []
  const seen = new Set<string>()
  for (const instruction of walkBytecode(code)) {
    if (
      instruction.opcode !== 0x63 ||
      instruction.immediate.length !== 4 ||
      !isDispatcherComparison(code, instruction.pc + 5)
    ) {
      continue
    }
    const selector = bytesToHex(instruction.immediate)
    if (!seen.has(selector)) {
      seen.add(selector)
      selectors.push(selector)
    }
  }
  return selectors
}
